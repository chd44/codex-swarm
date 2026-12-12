import {taskCwd} from './worktrees.mjs';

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
    const s=this.s=host.s;
    delete s.maxConcurrency; // retired v1.2 constant, never a user setting
    validateLimits(s.parallelLimit,s.turnBudget);
    s.turnsUsed??=0;
    if(s.cooldownUntil)this.scheduleRecovery();
  }
  // Single-slot groups can collect all of their senders' progress first.
  // Re-evaluate on each tick; never add dependency edges or wait on stopped work.
  launchOrder(){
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
    return left-s.tasks.filter(x=>x.status==='queued'&&x.recheckReserved).length;
  }
  remaining(t){
    const s=this.s;
    if(s.cooldownUntil>Date.now())return 0;
    const running=s.tasks.filter(t=>['starting','running','stopping'].includes(t.status)).length+this.host.mailroom.jobs.size;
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
    delete t.recheckReserved;
    this.s.turnsUsed++;
    return true;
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
