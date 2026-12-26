// A client message id correlates a lost acknowledgement. It never authorizes
// a second turn/start. No persistent Codex chats are used.
import {randomUUID} from 'node:crypto';
import {digest} from './evidence-core.mjs';

function localReceipt(s,t){
  return !!(s.coreId&&s.ledger?.id&&s.workspaceOnly&&s.mode==='read-only'&&s.tasks.includes(t)&&
    !s.projectReview&&!s.privateScratch&&!s.operationGrants&&!s.independent&&
    !t.worktree&&!t.reviewOf&&!t.continuation&&!t.evidenceRepair&&!t.localRepair&&!t.reworkCount&&
    ['read-only','inherit'].includes(t.workspace));
}
function binding(s,t){
  return digest([s.ledger.id,s.coreId,s.cwd,s.goal,s.contractVersion,s.acceptance?.revision,t.id,t.thread,
    t.instruction,t.workspace,t.assignment,t.model,t.effort,t.checkKind,t.dependencies.map(id=>{
      const x=s.tasks.find(row=>row.id===id);
      return [id,x?.status,x?.turn,x?.result,x?.verdict];
    })]);
}
export function register(s,t,cursor,cwd){
  if(!cursor||cursor.id!==t.id||cursor.thread!==t.thread||cursor.request)throw Error('提交记录缺失或重复');
  cursor.request={id:randomUUID(),state:'submitted',at:Date.now(),
    ...(localReceipt(s,t)?{binding:binding(s,t),cwd}:{})};
  return cursor.request.id;
}
export function receipt(s,t){
  return t.thread&&s.usage?.cursors?.find(c=>c.thread===t.thread&&c.id===t.id);
}
export function uncertain(s,t){
  const r=receipt(s,t)?.request;
  if(!r||r.ended)return false;
  r.state='unknown';
  t.error='原请求待核对，未自动重发。重跑可能再次扣费';
  return true;
}
// The journal already protects usage cursors and the task snapshot. Store
// only a digest of the final text, never a second transcript or tool payload.
export function trackDelivery(s,t,method,p){
  const r=receipt(s,t)?.request;
  if(!r?.binding||r.completion||!p.item||p.turnId!==t.turn)return;
  const item=p.item;
  if(!['agentMessage','reasoning','userMessage'].includes(item.type))r.usedTool=true;
  if(item.type!=='agentMessage')return;
  if(method==='item/completed'&&item.phase==='final_answer'&&item.id&&item.text?.trim()){
    if(r.answer&&r.answer.id!==item.id)r.ambiguous=true;
    r.answer={id:item.id,text:digest(item.text)};
  }else if(r.answer)r.ambiguous=true;
}
function eligible(s,t,c){
  return c?.request?.binding&&localReceipt(s,t)&&t.assignment==='worker'&&!t.checkKind&&!t.snapshot&&
    !t.operationConflict&&!t.primaryOperations?.length&&!c.request.usedTool&&!c.request.ambiguous&&!c.request.conflict&&
    t.requestState==='submitted'&&!t.stopRequested&&c.request.binding===binding(s,t)&&
    t.turn&&c.turn===t.turn&&c.request.answer?.text===digest(t.result)&&
    !s.messages?.some(m=>m.from===t.id||m.to===t.id)&&!s.operationLog?.some(op=>op.member===t.id)&&
    s.workspaceReceipts?.some(x=>x.thread===t.thread&&x.owner===t.id&&x.approval==='never'&&!x.networkAccess);
}
function stamp(t,c){
  return digest([c.request.id,c.request.binding,c.thread,t.turn,c.request.answer]);
}
export function sealDelivery(s,t,turn){
  const c=receipt(s,t);
  if(t.status!=='running'||turn.status!=='completed'||turn.error||turn.id!==t.turn||
     c?.request?.state!=='accepted'||!eligible(s,t,c))return false;
  c.request.completion=stamp(t,c);
  return true;
}
function ready(s,t,c){
  return c?.request?.state==='unknown'&&['failed','stopped'].includes(t.status)&&
    c.request.completion&&eligible(s,t,c)&&c.request.completion===stamp(t,c);
}
export function pendingCompletion(s){
  return s.tasks.some(t=>ready(s,t,receipt(s,t)));
}
// Dispatch is still disabled. A crash here leaves either the original
// receipt or a completed task; neither can authorize another submission.
export function reconcile(host,owns){
  const s=host.s;
  for(const t of s.tasks){
    const c=receipt(s,t);
    if(!ready(s,t,c))continue;
    if(!owns())return;
    const item={type:'agentMessage',phase:'final_answer',id:c.request.answer.id,text:t.result};
    const p={threadId:t.thread,turnId:t.turn,item};
    t.status='running';t.error='';c.request.recovered=true;
    host.log(t,'已核对本地结束回执，沿用原轮次验收','recovered');
    host.notice('item/started',p);
    host.notice('item/completed',p);
    host.notice('turn/completed',{threadId:t.thread,turn:{id:t.turn,status:'completed',items:[item]}});
  }
}
