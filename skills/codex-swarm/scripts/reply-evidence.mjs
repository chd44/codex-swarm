import {observeOperation} from './operations.mjs';
import {recordedOperations} from './evidence-core.mjs';
import {copyTargets} from './acceptance.mjs';
import {forwardIssue} from './outbox.mjs';
export function replyEvidence(s,member){
  const files=s.materialContract?.[member]?.files;
  if(!s.taskContract?.items)return;
  return {sources:Object.keys(files||{}),conditions:s.taskContract.items
    .filter(r=>r.group==='conditions'&&r.member===member&&(!r.command||r.replyTo)).map(r=>r.quote)};
}
export function trackReplyCommand(s,job,method,p){
  const {m}=job;
  if(!m.turn||p.turnId!==m.turn||!p.item.id||!m.id||!m.dispatchId||m.inline)return;
  const declared=cmd=>s.acceptance?.conditions?.some(r=>r.member===m.to&&r.replyTo===m.from&&r.command===cmd)||
    replyEvidence(s,m.to)?.conditions.some(text=>text.split(/[^a-zA-Z0-9_. -]+/).some(part=>part.trim()===cmd));
  observeOperation(job,m,method,p,declared,op=>{
    (m.replyOperations??=[]).push({...op,turn:m.turn,dispatchId:m.dispatchId,mailId:m.id});
  });
}
// A draft can see its own coverage, but it is never a final receipt.
export function draftCoverage(s,m,member,turn,draft){
  if(!m||m.inline||!m.id||!m.dispatchId||!turn||m.turn!==turn||m.to!==member||
     m.status!=='delivering'||m.stopRequested)return '';
  const evidence=replyEvidence(s,member);
  if(!evidence?.conditions.length)return '';
  const sentences=Array.from(new Intl.Segmenter('und',{granularity:'sentence'}).segment(draft)).length;
  const operations=recordedOperations(m,Date.now())??[];
  return '\n机械检查未判定语义和格式。按本人适用约束核对草稿内容、句数和操作证据。分句数是估计。仅列已记录的本轮声明操作，缺记录不证明未执行，勿据此重复操作或声称已完成。以下为核对数据：'+
    JSON.stringify({conditions:evidence.conditions,sentences,operations});
}

export const evidenceScope='按原件区分事实、要求、拟采取的行动和实际结果。只有原件或本轮可核实的执行记录能证明完成，不能从措施推断已执行。';

// A new reply turn may no longer have the original assignment in context.
// Reattach only the recipient's constraints for a contracted request.
export function replyContext(s,member,letter){
  const items=s.taskContract?.items;
  if(!Array.isArray(items))return '';
  const direct=items.some(r=>r.member===letter.from&&(
    (r.group==='sends'&&r.to===member&&r.body===letter.body)||
    (r.group==='letters'&&r.sendTo===member&&r.exact===letter.body)));
  const origin=s.forwardContract?.[letter.from]?.[member];
  const copy=origin&&letter.to===member&&letter.parentId&&
    copyTargets(s,letter.from,origin).includes(member)&&!forwardIssue(s,letter);
  if(!direct&&!copy)return '';
  const conditions=items.filter(r=>r.group==='conditions'&&r.member===member&&(!r.command||r.replyTo)).map(r=>r.quote);
  const evidence=replyEvidence(s,member);
  const scope=evidence?.sources.length?'本轮是独立回信，主任务题号和材料交付模板不沿用，除非本信明确要求。仅可核对本人原件 '+
    JSON.stringify(evidence.sources)+'。若引用来源，按实际取材标注。'+evidenceScope:'';
  return conditions.length?'\n本岗原始约束 '+JSON.stringify(conditions)+'。'+scope+
    '本轮只执行适用于该信的回信要求。如明确要求执行命令，按授权将该命令单独执行，不与其他操作拼接，等待结束后再答复。若限定只回一个值，仅提交该值本身及所需单位，不复述问题，不加说明或句末标点。保留值本身的标点。':'';
}
