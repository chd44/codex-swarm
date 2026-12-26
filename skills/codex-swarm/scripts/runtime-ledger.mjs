// Persist the last projection and its transitions atomically with state.json.
// No paths, prompts, raw commands, model deltas or credentials in transitions.
import {digest,envelope} from './evidence-core.mjs';
import {coreId} from './core-identity.mjs';
import {deliveryReady,reviewStage} from './review-state.js';
import {randomUUID} from 'node:crypto';

function projection(s){
  const rows=new Map();
  function put(key,value){
    if(rows.has(key))throw Error('运行对象编号重复');
    rows.set(key,value);
  }
  const tasks=s.tasks||[],audit=s.projectAudit;
  const recovery={
    ...(s.drain?{serviceInterruptions:s.drain.count}:{}),
    restored:tasks.reduce((sum,t)=>sum+(t.restorations?.length||0),0),
    reworks:tasks.reduce((sum,t)=>sum+(t.reworkCount||0),0),
    disputes:audit?.history?.filter(row=>row.conflict).length||0,
    plans:(s.planner?.corrections?.length||0)+(audit?.repairs?.length||0),
    rechecks:tasks.reduce((sum,t)=>sum+(t.reviewAttempts?.length||0),0),
    retryRecorded:!!s.timeline?.some(item=>item.kind==='retry')
  };
  put('run',{core:coreId,goal:s.contractVersion,recovery,
    ...(s.drain?{drain:digest(s.drain)}:{}),
    ...(s.fixedPlan?.groups?{lastDispatchGroup:s.lastDispatchGroup??null}:{}),
    ...(s.workspaceOnly?{workspaceOnly:true,profiles:digest(s.workspaceReceipts||[])}:{}),plan:s.acceptance?.revision,paused:!!s.paused,
    turns:s.turnsUsed??0,limit:s.turnBudget??null,parallel:s.parallelLimit??null,
    outstanding:!!(s.pendingProgress?.length||s.unsent?.length),pending:digest([s.pendingProgress||[],s.unsent||[],s.cooldownUntil,s.recoveryLimit,s.maxReworks,s.usage,s.operationLog])});
  if(s.projectReview)put('project',{state:s.projectAudit?.state||'pending',stamp:digest([s.projectReview,s.projectAudit])});
  for(const t of [s.planner,...s.tasks].filter(Boolean)){
    const live=['starting','running','stopping'].includes(t.status);
    put('member/'+t.id,{state:t.status,turn:t.turn??null,review:reviewStage(t),gate:t.acceptance?.stage??null,
      ready:deliveryReady(t),stamp:digest([...(t.unsubmittedThreads?[t.unsubmittedThreads]:[]),...(t.planningBaseline?[t.planningBaseline]:[]),t.projectTrace,t.effectiveModel,t.continuation,t.primaryOperations,t.operationConflict,t.requestState,t.prepared,t.restorations,t.thread,t.dependencies,t.checkKind,t.reviewOf,t.phase,t.role,t.mailModel,t.mailThread,t.codeSources,t.reportSources,t.assignment,t.workspace,t.instruction,t.model,t.effort,
        t.worktree?.base,t.worktree?.path,t.worktree?.appliedTree,...(t.worktree?.registry?[t.worktree.registry]:[]),t.recheckReserved,t.localRepair,t.evidenceRepair,
        live?null:t.result,t.snapshot,t.checkEvidence,t.verdict,t.acceptance])});
  }
  for(const op of s.operationLog||[]){
    put('operation/'+op.id,{state:op.status,turn:op.turn,member:op.member,stamp:digest(op)});
  }
  for(const m of s.messages||[]){
    put('letter/'+m.id,{state:m.status,turn:m.turn??null,parent:m.parentId??null,operation:m.dispatchId??null,
      sender:m.from,recipient:m.to,stamp:digest([envelope(m,[m.to]),m.replyOperations,m.turnOutcome,m.readyAt])});
  }
  return rows;
}
function transition(index,key,value){
  if(value===null)index.delete(key);
  else index.set(key,value);
}
function summary(index){
  let state='passed',members=0;
  const waiting=[],blocked=[];
  for(const [key,row] of index){
    if(key==='run')continue;
    if(key==='project'){
      if(row.state==='blocked'||row.state==='clarify')blocked.push(key);
      else if(row.state!=='passed')waiting.push(key);
      continue;
    }
    if(key.startsWith('operation/')){
      if(row.state==='submitted')waiting.push(key);
      else if(row.state!=='completed')blocked.push(key);
      continue;
    }
    if(key.startsWith('member/')){
      members++;
      if(row.ready&&(!row.gate||['passed','applied'].includes(row.gate)))continue;
      if(['queued','starting','running','stopping'].includes(row.state)||row.review==='checking'||
        ['checking','reworking'].includes(row.gate))waiting.push(key);
      else blocked.push(key);
    }else if(['queued','delivering'].includes(row.state))waiting.push(key);
    else if(!['superseded','handled','delivered'].includes(row.state))blocked.push(key);
  }
  if(index.get('run')?.outstanding)blocked.push('run');
  if(blocked.length)state='blocked';
  else if(members<2||waiting.length||index.get('run')?.paused)state='waiting';
  const recovery=index.get('run')?.recovery||{};
  const outcome=state==='blocked'?'needs-attention':state==='waiting'?'pending':
    Object.values(recovery).some(Boolean)?'recovered':'first-pass';
  return {state,waiting,blocked,outcome,recovery};
}
export function replay(s){
  const j=s.ledger;
  if(!j?.id||!Array.isArray(j.events))throw Error('缺少运行事件');
  const index=new Map();
  let head=j.id,n=0;
  for(const e of j.events){
    const {seal,...row}=e;
    if(e.n!==++n||seal!==digest([head,row]))throw Error('运行事件顺序或内容变化');
    transition(index,row.key,row.value);
    head=seal;
  }
  if(j.head!==head||digest(summary(index))!==digest(j.summary))throw Error('运行状态与事件不一致');
  return index;
}
export function checkLedger(s){
  if(!s.ledger){
    if(s.coreId&&s.goal&&s.planner)throw Error('无法核实已执行轮次，请使用原始运行记录');
    return new Map();
  }
  const index=replay(s),rows=projection(s);
  if(index.size!==rows.size||[...rows].some(([key,value])=>digest(value)!==digest(index.get(key))))
    throw Error('运行快照或授权与事件不一致，未恢复');
  return index;
}
export class Ledger {
  static initialize(s){
    if(s.ledger)throw Error('不能覆盖运行记录');
    const l=new Ledger({});
    l.s=s;
    return l.commit();
  }
  constructor(s){
    this.s=s;
    this.index=checkLedger(s);
  }
  commit(){
    const s=this.s;
    if(!s.coreId)return;
    if(s.coreId!==coreId)throw Error('引擎版本不一致');
    const id=s.ledger?.id||randomUUID();
    const j=s.ledger??={id,head:id,events:[]};
    const rows=projection(s);
    const append=(key,value)=>{
      const row={n:j.events.length+1,at:Date.now(),key,value};
      j.head=digest([j.head,row]);
      j.events.push({...row,seal:j.head});
      transition(this.index,key,value);
    };
    for(const key of this.index.keys())if(!rows.has(key))append(key,null);
    for(const [key,row] of rows)if(digest(this.index.get(key)??null)!==digest(row))append(key,row);
    j.summary=summary(this.index);
    return j.summary;
  }
}
