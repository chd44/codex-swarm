import {checkLink,intentFor,needsAnswer,receiptProblem} from './conversation.mjs';
import {operationChecks} from './evidence-core.mjs';
import {evidenceProblem,settle} from './review-state.js';
export {settle};

// Only a real operation from this review turn counts. A queued letter
// keeps the gate closed. No reply is required to prove dispatch.
export function requiredDispatch(s,t){
  return (s.acceptance?.sends||[]).filter(r=>r.member===t.id).map(({member,to,body})=>{
    const records=s.messages.filter(m=>m.from===member&&m.to===to&&m.status!=='superseded'&&
      t.turn&&(m.issuedTurn===t.turn||m.sourceTurn===t.turn));
    const [m]=records;
    const result=(kind,reason)=>({member,to,kind,mailId:m?.id,reason:'@'+member+' → @'+to+' '+reason});
    if(records.length!==1||m.body!==body||m.sourceTurn)return result('return','必发核对信缺失、重复或原文及方式不符');
    if(!m.id||!m.dispatchId||!['queued','delivering','handled','delivered'].includes(m.status))
      return result('blocked','无法确认核对信投递');
    if(m.status==='queued'&&['failed','stopped'].includes(s.tasks.find(x=>x.id===to)?.status))
      return result('blocked','收件人不可用，核对信未送达');
    if(m.status==='queued'||m.status==='delivering'&&!m.deliveredAt)return result('waiting','等待投递');
    if(s.coreId&&needsAnswer(intentFor(s,m))){
      const reason=receiptProblem(s,m);
      if(reason)return result(m.status==='delivering'?'waiting':'blocked',reason);
      if(!t.checkEvidence?.receipts?.some(r=>r.id===m.id))
        return result('blocked','要求独立核对的回信未提供给复核岗');
    }
    return result('pass','已投递');
  });
}

const labels={prefix:'前缀不符',suffix:'结尾不符',exact:'原文不符',lastLine:'末行不符',singleLine:'应为单行',sourceAny:'缺少指定材料编号',missing:'缺少原文'};
function textReason({member,field,peer,check,expected}){
  const scope=field==='reply'?'回复 @'+peer:field==='body'?'发给 @'+peer:'主任务';
  const sample=check==='sourceAny'?'，任选其一 '+expected.join('、').slice(0,100):typeof expected==='string'?'，要求 '+JSON.stringify(expected.slice(0,100)):'';
  return '@'+member+' '+scope+' '+labels[check]+sample;
}
function deliveryReason({from,to,expected,actual,check,origin,detail}){
  if(detail)return '@'+from+' → @'+to+' '+detail;
  if(check==='source')return '@'+from+' 转交给 @'+to+' 的来源或回信轮次与 @'+origin+' 来信不符';
  return '@'+from+' → @'+to+' 约定 '+expected+' 封，实际 '+actual+' 封';
}

// Mailroom observes real envelopes once. The old audit summaries are
// retained for the panel, never interpreted as a second verdict.
function communication(mailroom,t,add){
  const s=mailroom.host.s,plan=s.acceptance;
  if(s.coreId&&plan)for(const m of mailroom.reviewLetters(t.dependencies)){
    if(!t.dependencies.includes(m.from)&&!t.dependencies.includes(m.to))continue;
    const problem=checkLink(s,m);
    add('conversation',m.id,problem?'blocked':'pass',problem||'通信轮次与来源一致',
      {member:m.from,peer:m.to,mailId:m.id,sourceTurn:m.issuedTurn||m.sourceTurn,category:'通信'});
  }
  const mailAudit=mailroom.audit(t,({from,to,expected,actual,mailIds},errors)=>{
    const copy=plan?.copies.find(r=>r.member===from&&r.to===to);
    add('delivery',copy?.id||'mail:'+from+'>'+to,errors.length?'return':'pass',
      errors.length?'系统核对投递不符，'+errors.map(deliveryReason).join('；'):'投递相符',
      {member:from,peer:to,expected,actual,mailIds,category:'通信'});
  });
  const textAudit=mailroom.auditText(t,({member,field,peer,mailId},errors)=>{
    const rule=field==='body'?plan?.letters?.find(r=>r.member===member&&r.sendTo===peer):
      field==='reply'?plan?.replies?.find(r=>r.member===member&&r.replyTo===peer):null;
    add(field,rule?.id||[field,member,peer].filter(Boolean).join(':'),errors.length?'return':'pass',
      errors.length?'系统核对文字不符，'+errors.map(textReason).join('；'):'文字核对相符',
      {member,peer,mailId,category:'文字格式'});
  });
  const factAudit=mailroom.facts(t,textAudit);
  for(const x of factAudit?.orders||[])
    add('order','order:'+x.member,x.status,'@'+x.member+' 时序核验 · '+x.reason,
      {member:x.member,sourceTurn:x.turn,category:'时间顺序'});
  const duties=requiredDispatch(s,t);
  for(const d of duties){
    const rule=plan.sends.find(r=>r.member===d.member&&r.to===d.to);
    add('dispatch',rule.id||'send:'+d.member+'>'+d.to,d.kind,d.reason,
      {member:d.member,peer:d.to,mailId:d.mailId,category:'复核岗通信'});
  }
  return {mailAudit,textAudit,factAudit,duties};
}

function execution(t,model,add){
  const snap=t.snapshot||t.checkEvidence;
  if(!snap)return;
  const commands=Array.isArray(snap.commands)?snap.commands:[];
  const unavailable=commands.some(c=>[126,127].includes(c.exitCode));
  const problem=evidenceProblem(t,model.kind==='pass');
  if(!commands.length&&!problem&&!t.localRecheck)return;
  const failure=problem||(model.kind==='pass'&&t.localRecheck&&!commands.length?'小修复验缺少检查命令':'');
  const failed=commands.findIndex(c=>c.status!=='completed'||c.exitCode!==0);
  const code=commands[failed]?.exitCode;
  const detail=failed>=0&&Number.isSafeInteger(code)?' · 第 '+(failed+1)+' 项退出码 '+code:'';
  // A failing reproducer may support a defect. Never store its arguments,
  // stdout or working directory in the evidence index.
  add('commands',t.phase||'checks',failure||unavailable?'blocked':'pass',
    (failure||(unavailable?'检查命令不可用':'已核对本轮命令记录'))+(failure||unavailable?detail:''),
    {category:unavailable?'环境':model.category||'待确认',
      commands:commands.map(({id,status,exitCode,failure})=>({id,status,exitCode,failure}))});
}

// Adapters emit facts, not release decisions. Keep provenance on each
// record so delayed dispatch and live review expose the same audit trail.
export function evaluate(mailroom,t,model,items=[],coverage,validation){
  const s=mailroom.host.s,plan=s.acceptance,snap=t.snapshot||t.checkEvidence;
  const evidence=[];
  function add(source,requirement,kind,reason,detail={}){
    evidence.push({source,requirement,kind,reason,member:t.id,turn:t.turn,
      version:snap?.inputVersion||snap?.revision||plan?.revision||s.taskContract?.revision,
      contract:s.taskContract?.revision,...detail});
  }
  for(const {source,requirement,kind,reason,...detail} of operationChecks(s,t))add(source,requirement,kind,reason,detail);
  if(validation||snap?.commands){
    execution(t,model,add);
  }
  if(validation){
    add(t.snapshot?'snapshot':'inputs',t.reviewOf||t.id,validation.error?'blocked':'pass',
      validation.error||'已核对本轮验收输入',{category:'待确认'});
  }
  add('review',t.id,model.kind,model.reason,{category:model.category,
    objectives:!plan?s.taskContract?.items.map(item=>item.id):undefined});
  for(const peer of t.checkEvidence?.unassignedRoutes||[]){
    const review=validation?.routes?.[peer],optional=review?.scope==='optional';
    add('scope','route:'+t.id+'>'+peer,optional?'pass':'blocked',
      '@'+peer+' '+(optional?'仅有授权，未要求发信':'核对信范围未明确或必发项漏列')+
      (review?' · '+review.reason:''),{peer,scope:review?.scope,category:'通信'});
  }
  for(const [id,r] of Object.entries(coverage||{})){
    const conditions=plan?.conditions?.filter(c=>c.id&&c.refs.includes(id)&&
      (c.member===t.id||t.dependencies.includes(c.member)))||[];
    for(const item of conditions.length?conditions:[{id}])
      add('coverage',item.id,r.kind,'原文 '+id+' · '+r.reason,{ref:id,member:item.member||t.id,category:'原文覆盖'});
  }
  for(const row of items){
    const ref=row.contractId||row.key;
    const details={claim:row.claim,member:row.member,sourceTurn:row.turn,item:row.key,mailId:row.mailId||row.proof?.mailId,
      material:row.path?row.id:undefined,sha256:row.sha256,lines:row.lines,category:'交付内容'};
    const prefix='@'+row.member+' · '+(row.question||row.id)+' · '+(details.mailId?'回执 '+details.mailId:'主任务')+' · ';
    const semantic=row.semantic||row;
    if(row.proof)add(row.method==='field'?'field':'citation',ref,row.proof.kind,prefix+row.proof.reason,
      {...details,sourceLine:row.proof.line});
    add('semantic',ref,semantic.kind,prefix+semantic.reason,details);
  }
  const audit=communication(mailroom,t,add);
  const result=settle(evidence);
  const reason=evidence.filter(r=>r.kind!=='pass').map(r=>r.reason).join('。')||model.reason;
  return {kind:result.kind,reason,category:result.kind==='pass'?null:result.category,evidence,...audit};
}
