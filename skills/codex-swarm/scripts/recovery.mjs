import {uncertain} from './reconcile.mjs';
import {digest} from './evidence-core.mjs';
import {checkLedger} from './runtime-ledger.mjs';
import {verifyAssignedCopies} from './project-proof.mjs';
import {validateGrants} from './assigned-sources.mjs';
import {activeTask} from './retry.js';
import {verifyAllOriginals} from './material-review.mjs';
import {verifyParallelBase,checkJoint,snapshotCwd,worktreeDiff} from './worktrees.mjs';

// A connection is not a submission. Only a locally reserved, paid-turn-free
// worker with an unchanged contract and no observable effects is replaceable.
function eligible(s,t){
  const cap=Math.min(2,s.maxReworks??2);
  return s.coreId&&s.ledger?.id&&s.mode==='read-only'&&!s.projectReview&&!s.independent&&
    Number.isSafeInteger(cap)&&cap>0&&(t.restorations||[]).length<cap&&s.tasks.includes(t)&&
    t.status==='starting'&&t.assignment==='worker'&&['inherit','read-only'].includes(t.workspace)&&
    !t.turn&&!t.stopRequested&&!t.reviewOf&&!t.checkKind&&!t.worktree&&!t.environmentWait&&
    !t.reworkCount&&!t.continuation&&!t.localRepair&&!t.evidenceRepair&&!t.mailThread&&
    !t.operationConflict&&!t.primaryOperations?.length&&!t.result&&!t.projectTrace&&
    Number.isSafeInteger(s.turnsUsed)&&s.turnsUsed>0&&(s.turnBudget==null||s.turnsUsed<=s.turnBudget)&&
    !s.messages?.some(m=>(m.from===t.id||m.to===t.id)&&m.status!=='superseded')&&
    !s.operationLog?.some(x=>x.member===t.id)&&!s.pendingProgress?.length&&!s.unsent?.length;
}
function setupStamp(s,t){
  return digest([s.ledger.id,s.coreId,s.contractVersion,s.goal,s.cwd,s.runDir,s.mode,s.acceptance?.revision,
    s.workspaceOnly,s.operationGrants,s.turnBudget,s.maxReworks,t.id,t.model,t.effectiveModel,t.effort,
    t.thread,t.instruction,t.workspace,t.dependencies,t.restorations,
    (t.dependencies||[]).map(id=>{
      const x=s.tasks.find(row=>row.id===id);return [id,x?.turn,x?.status,x?.result,x?.verdict];
    }),s.workspaceReceipts?.filter(x=>x.owner===t.id)]);
}
export function prepareWorker(s,t){
  if(!eligible(s,t)||!t.thread||t.requestState!=='reserved')return false;
  t.prepared={stamp:setupStamp(s,t)};
  t.requestState='prepared';
  return true;
}
function restore(t,reason){
  (t.restorations??=[]).push({reason,at:Date.now(),...(t.prepared?{stamp:t.prepared.stamp}:{})});
  delete t.prepared;delete t.requestState;
  Object.assign(t,{status:'queued',thread:null,turn:null,effectiveModel:null,error:'',stalled:false});
}
export function retrySetup(s,t,error){
  if(s.paused||s.connection!=='ready'||!['ECONNRESET','ETIMEDOUT','EPIPE'].includes(error?.code)||
     !eligible(s,t)||t.thread||t.requestState!=='reserved')return false;
  restore(t,'setup-failed');return true;
}
// No turn/start RPC precedes the durable submitted checkpoint. Only this
// narrow pre-transport window is safe to requeue without asking the owner.
export function recover(s){
  const changes=[];
  if(s.tasks.some(t=>t.requestState==='prepared'&&activeTask(t)))checkLedger(s);
  if(s.coreId&&s.goal){
    validateGrants(s);
    verifyAssignedCopies(s);
    if(s.projectAudit?.active){
      s.projectAudit.state='blocked';
      s.projectAudit.error='项目审查中断，未确认的轮次不能自动重放';
      delete s.projectAudit.active;
    }
    for(const op of s.operationLog||[])if(op.status==='submitted'){
      op.status='unknown';op.ok=false;
    }
    verifyAllOriginals(s);
    if(s.routing?.parallelBase&&!s.tasks.some(t=>t.worktree?.appliedTree))verifyParallelBase(s);
    for(const t of s.tasks){
      if(t.verdict?.kind!=='pass'||!t.snapshot)continue;
      if(t.checkKind==='combined'){
        if(!s.tasks.some(x=>t.dependencies.includes(x.id)&&x.worktree?.appliedTree))checkJoint(s,t);
      }else if(t.reviewOf){
        const w=s.tasks.find(x=>x.id===t.reviewOf);
        if(w?.worktree?.appliedTree)continue;
        snapshotCwd(s,t);
        if(!w||worktreeDiff(s,w).revision!==t.verdict.revision)throw Error('原工作树与验收版本不一致');
      }
    }
  }
  for(const t of [s.planner,...s.tasks].filter(Boolean)){
    if(!activeTask(t))continue;
    const prepared=eligible(s,t)&&t.requestState==='prepared'&&t.thread&&t.prepared?.stamp===setupStamp(s,t);
    const safe=s.ledger&&s.mode==='read-only'&&s.turnsUsed>0&&t!==s.planner&&t.status==='starting'&&
      t.requestState==='reserved'&&!t.turn&&!t.thread&&!t.environmentWait&&!t.evidenceRepair&&!t.localRepair&&
      !t.stopRequested&&!t.continuation&&!t.operationConflict&&!t.primaryOperations?.length&&
      !s.operationLog?.some(x=>x.member===t.id)&&!s.projectReview?.workflow?.singlePass&&
      (t.restorations||[]).length<Math.min(2,s.maxReworks??2)&&
      !s.messages?.some(m=>(m.from===t.id||m.to===t.id)&&m.status!=='superseded');
    t.stalled=false;
    if(safe||prepared){
      s.turnsUsed--;
      restore(t,prepared?'empty-thread':'reserved');
      changes.push([t,'retry','服务重开，尚未发出执行请求，已恢复排队']);
    }else{
      t.status='stopped';t.error='上次会话已结束，无法确认副作用，未自动重放';
      uncertain(s,t);
      changes.push([t,'stopped',t.error]);
    }
  }
  return changes;
}
