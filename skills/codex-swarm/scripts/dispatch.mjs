import {grouped,rotation} from './groups.mjs';
import {partialInputs} from './partial-reviews.mjs';
import {deliveryReady} from './review-state.js';
import {activeTask,reservedRechecks} from './retry.js';
import {taskCwd} from './worktrees.mjs';

// The journal is synchronous. A real panel must still own the run and
// acknowledge the save before any model action can cross the transport.
// Stand-alone in-memory clients have no runtime identity or durable log.
export class DispatchSaveError extends Error {}
export function commitDispatch(host){
  let result;
  if(!host.dispatchSaveFailed||!host.s.paused){
    try{result=host.checkpoint();}catch{result=false;}
  }else result=false;
  if(result===true||(!host.s.runtime&&!host.s.ledger&&result!==false&&!result?.then)){
    delete host.dispatchSaveFailed;
    return;
  }
  host.dispatchSaveFailed=true;
  host.s.paused=true;
  throw new DispatchSaveError('派工记录未能保存，已暂停调度，未发送本次请求');
}

// A thread may open asynchronously. A slot reserved before that handshake
// is not permission to submit after the user changes limits or pauses.
// Active primaries and independent replies already include their own slot.
export function submissionHold(host,explicitPaused=false){
  const s=host.s;
  if(s.paused&&!explicitPaused)return '调度已暂停';
  // Standalone transports without a runtime or durable ledger do not
  // expose a connection state. A persisted panel must always be ready.
  if(s.connection!=='ready'&&(s.runtime||s.ledger||s.connection!==undefined))return '后端未就绪';
  if(s.cooldownUntil>Date.now())return '服务限流';
  if(s.turnBudget!=null&&s.turnsUsed>s.turnBudget)return '轮次预算已调整';
  const used=s.tasks.filter(activeTask).length+host.mailroom.jobs.size+(s.projectAudit?.active?1:0);
  if(used>Math.min(s.parallelLimit??Infinity,s.recoveryLimit??Infinity))return '并发上限已调整';
  return '';
}

// The plan controls demand. Limits can only reduce the ready set, never create work.
export function validateLimits(parallelLimit,turnBudget){
  for(const value of [parallelLimit,turnBudget]){
    if(value!=null&&(!Number.isSafeInteger(value)||value<1))throw Error('上限应为正整数，留空表示自动');
  }
}

export function isThrottle(error){
  const code=error?.codexErrorInfo??error?.data?.codexErrorInfo;
  return error?.status===429 || error?.code===429 || error?.data?.status===429 ||
    /(?:\b429\b|too many requests|rate[_ -]?limit(?:ed|Exceeded)?|usageLimitExceeded|请求过于频繁|请求限流)/i
      .test([typeof code==='string'?code:Object.keys(code||{}).join(' '),error?.message??error].join(' '));
}

export class Dispatch {
  constructor(host){
    this.host=host;
    this.unclaimed=new WeakMap();
    const s=this.s=host.s;
    delete s.maxConcurrency; // retired v1.2 constant, never a user setting
    validateLimits(s.parallelLimit,s.turnBudget);
    s.turnsUsed??=0;
    if(s.cooldownUntil)this.scheduleRecovery();
  }
  readiness(t,byId,waits){
    const partial=partialInputs(this.s,t,byId);
    const holds=this.host.reviews.holds(t);
    const deps=t.dependencies.filter(id=>!deliveryReady(byId.get(id))&&!partial.includes(id));
    const busy=deps.length?[]:this.host.busySources(t,byId);
    const blockers=new Set();
    const ready=!holds.length&&!deps.length&&!busy.length;
    if(ready)this.host.mailroom.pendingFor(t,waits,blockers);
    return {partial,holds,deps,busy,ready:ready&&!blockers.size,mail:[...blockers]};
  }
  // Single-slot groups can collect all of their senders' progress first.
  // Re-evaluate on each tick; never add dependency edges or wait on stopped work.
  launchOrder(){
    if(grouped(this.s))return rotation(this.s);
    const {tasks,parallelLimit,recoveryLimit}=this.s;
    if(parallelLimit!==1&&recoveryLimit!==1)return tasks;
    const byId=new Map(tasks.map(t=>[t.id,t]));
    const ordered=new Set();
    for(const t of tasks){
      if(t.status==='queued')for(const id of t.handoffFrom||[]){
        const sender=byId.get(id);
        if(sender?.status==='queued'&&!sender.dependencies.length)ordered.add(sender);
      }
      ordered.add(t);
    }
    return ordered;
  }
  // Only new model turns use budget. Inline messages join an already funded turn.
  // A repair promises one new primary turn per reviewer. Only a queued
  // reviewer can spend its own reservation. Limits lowered by the user still
  // take precedence, even if that temporarily pauses some rechecks.
  available(t){
    const s=this.s;
    if(s.turnBudget==null)return Infinity;
    const left=s.turnBudget-s.turnsUsed;
    if(t?.status==='queued'&&t.recheckReserved)return left;
    return left-reservedRechecks(s.tasks);
  }
  remaining(t){
    const s=this.s;
    if(s.cooldownUntil>Date.now())return 0;
    const running=s.tasks.filter(activeTask).length+this.host.mailroom.jobs.size;
    return Math.max(0,Math.min(
      Math.min(s.parallelLimit??Infinity,s.recoveryLimit??Infinity)-running,
      this.available(t)));
  }
  shared(t){
    return this.s.mode==='workspace-write'&&t!==this.s.planner&&t.workspace!=='read-only'&&!t.worktree;
  }
  writer(){
    return this.s.tasks.find(t=>this.shared(t)&&this.host.busy(t));
  }
  reason(t){
    const s=this.s;
    if(this.available(t)<=0)return 'budget';
    if(s.cooldownUntil>Date.now())return 'rate';
    if(this.shared(t)&&this.writer())return 'workspace';
    if(this.remaining(t)<=0)return s.recoveryLimit?'rate':'limit';
    return null;
  }
  // The slot has already been reserved. Recheck mutable limits after the
  // asynchronous thread handshake, without charging the same attempt twice.
  assertReviewStart(t){
    const s=this.s;
    if(s.paused||s.connection!=='ready'||s.turnBudget!=null&&s.turnsUsed>s.turnBudget||
       s.cooldownUntil>Date.now()||t.dependencies.some(id=>{
         const source=s.tasks.find(x=>x.id===id);
         return !source||this.host.busy(source);
       }))throw Error('[环境] 派工条件变化，未启动验收，请重新核对');
  }
  reserve(t){
    if(this.remaining(t)<=0)return false;
    // A worktree request outside Git falls back to the shared directory. Only
    // release the lock once the new checkout really exists. Never redirect mail
    // on an existing shared thread to a newly created worktree.
    if(t.status==='queued'&&t.workspace==='worktree'&&this.shared(t)&&this.writer()){
      try{taskCwd(this.s,t);}
      catch{return false;} // Retry through launch after the writer exits, logging failures there.
    }
    if(this.reason(t))return false;
    if(grouped(this.s)){
      const group=this.s.fixedPlan.groups.find(g=>g.members.includes(t.id));
      if(!group)return false;
      this.s.lastDispatchGroup=group.id;
    }
    this.unclaimed.set(t,{recheck:!!t.recheckReserved});
    delete t.recheckReserved;
    this.s.turnsUsed++;
    return true;
  }
  // Only a live, locally held permit can release a slot. It is discarded
  // before RPC submission and must never be reconstructed after a crash.
  claim(t){
    const slot=this.unclaimed.get(t);
    this.unclaimed.delete(t);
    return slot;
  }
  release(t,slot){
    if(!slot||slot.released||this.s.turnsUsed<=0)throw Error('无法核实尚未提交的预留轮次');
    slot.released=true;
    this.s.turnsUsed--;
    if(slot.recheck)t.recheckReserved=true;
  }
  throttle(error){
    if(!isThrottle(error))return false;
    const s=this.s;
    if(s.cooldownUntil>Date.now())return true;
    s.backoffSeconds=Math.min(120,(s.backoffSeconds||5)*2);
    s.cooldownUntil=Date.now()+s.backoffSeconds*1000;
    s.recoveryLimit=1;
    this.scheduleRecovery();
    this.host.changed();
    return true;
  }
  scheduleRecovery(){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{
      if(this.s.connection!=='ready')return;
      this.host.tick();this.host.changed();
    },Math.max(1,this.s.cooldownUntil-Date.now()+1));
    this.timer.unref();
  }
  success(){
    const s=this.s;
    if(!s.recoveryLimit||s.cooldownUntil>Date.now())return;
    delete s.cooldownUntil;
    delete s.backoffSeconds;
    s.recoveryLimit*=2;
    if(s.recoveryLimit>=Math.min(s.parallelLimit??Infinity,s.tasks.length+1))delete s.recoveryLimit;
  }
}
