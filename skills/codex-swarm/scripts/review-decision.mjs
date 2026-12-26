import {reviewFailure} from './project-policy.mjs';
import {readSubmission} from './review-submission.mjs';
import {legacyDecision} from './review-protocol.mjs';
import {auditItems,itemSummary} from './material-review.mjs';
import {finishTriage} from './partial-reviews.mjs';
import {evaluate} from './review-evidence.mjs';
import {checkJoint,snapshotCwd} from './worktrees.mjs';

export function finishReview(reviews,t,confirmed,stopping,invalid){
  const snap=t.snapshot||t.checkEvidence||(invalid?{}:null);
  if(!snap)return;
  const {revision}=snap;
  const structured=reviews.s.reviewProtocol===2;
  const submitted=t.result;
  const decision=confirmed&&(structured?readSubmission(t):legacyDecision(t,snap));
  let kind='blocked',reason=structured?'缺少有效的结构化复核结论或快照版本不符':
    revision?'缺少与当前快照匹配的唯一验收结论':'缺少明确的独立复核结论';
  let correctedProbe,items;
  if(decision){
    if(structured)t.result=decision.report;
    reason=decision.reason?.slice(0,1200);
    if(snap.triage?.ids.length){
      reason=finishTriage(t);
    }else if(decision.kind==='blocked'){
      if(decision.category==='测试脚本')correctedProbe=reviews.correctedProbe(t,decision.correction);
    }else{
      if(t.phase==='blind'){
        const probes=decision.probes;
        if(!probes.length||probes.some(cmd=>!cmd||cmd.length>4096))snap.invalidCheck=true;
        else snap.required=[...new Set([...(snap.required||[]),...probes])];
      }
      kind=decision.category?'blocked':decision.kind;
    }
  }else if(stopping||t.status!=='done')reason='验收被中断或执行失败';
  const validation={routes:decision?.routes};
  try{
    if(invalid)throw invalid;
    if(decision?.problem)throw Error(decision.problem);
    if(decision?.finding?.quote&&!reviews.host.mailroom.supportsFinding(decision.finding))
      throw Error('退回引文与责任成员的交付范围不符');
    reviews.validateInputs(t);
    if(decision?.items){
      items=auditItems(reviews.s,t,reviews.host.mailroom,decision.items);
    }
    if(t.checkKind==='combined')checkJoint(reviews.s,t);
    else if(t.reviewOf)snapshotCwd(reviews.s,t);
  }
  catch(e){delete t.reviewNotes;validation.error=e.message||'无法核实本轮验收输入';}
  let category=decision?.category||(kind==='blocked'?'待确认':null);
  const result=evaluate(reviews.host.mailroom,t,{kind,reason,category},items,decision?.coverage,validation);
  const {mailAudit,textAudit,factAudit,duties}=result;
  if(snap.triage&&result.evidence.some(e=>e.source==='commands'&&e.kind==='blocked'))delete t.reviewNotes;
  ({kind,reason,category}=result);
  const failure=reviewFailure(reviews.s,t);
  if(failure?.kind==='review-probe'){
    kind='blocked';
    category=category==='测试脚本'?'测试脚本':'待确认';
    reason='复核补充检查未通过，尚不能据此认定交付错误。'+(reason||'');
  }
  if(kind==='return'&&t.phase==='blind')t.counterexamples=[...snap.required];
  t.verdict={revision,kind,reason,turn:t.turn,execution:t.status,evidence:result.evidence};
  if(failure)t.verdict.failedOperation={kind:failure.kind,number:failure.index+1};
  if(structured&&decision)t.verdict.submission={kind:decision.kind,reason:decision.reason,...(decision.basis?{basis:decision.basis}:{}),...(decision.finding?{finding:decision.finding}:{})};
  if(snap.graded){
    t.verdict.severity=kind==='return'?'defect':kind==='blocked'?'blocked':
      decision?.advisory?'advisory':'clean';
  }
  if(snap.inputVersion)t.verdict.inputVersion=snap.inputVersion;
  if(decision?.coverage)t.verdict.coverage=decision.coverage;
  if(duties.length)t.verdict.duties=duties;
  if(mailAudit)t.verdict.mailAudit=mailAudit;
  if(textAudit)t.verdict.textAudit={checked:textAudit.checked,differences:textAudit.differences};
  if(factAudit)t.verdict.factAudit=factAudit;
  if(items){
    t.verdict.items=items;
    t.verdict.submission.items=decision.items;
    t.result+='\n\n'+itemSummary(items);
  }
  if(kind==='return'&&!category)category=reviews.s.mode==='read-only'?'交付内容':'交付代码';
  if(category)t.verdict.category=category;
  if(correctedProbe&&category==='测试脚本')t.verdict.correctedProbe=correctedProbe;
  if(t.scriptRetry)t.verdict.recheck=true;
  const minor=kind==='return'&&!items&&decision?.minor;
  if(minor&&t.checkKind==='independent'&&snap.commands.length){
    const {owners}=minor;
    if(new Set(owners).size===owners.length&&owners.every(id=>t.dependencies.includes(id)))
      t.verdict.minor=minor;
  }
  delete t.localRecheck;
  const prior=reviews.s.timeline?.findLast(e=>e.kind==='removed'&&e.agent.id===t.id||
    e.kind==='reviewReturned'&&(e.from||e.agent.id)===t.id);
  if(prior?.kind==='reviewReturned')t.verdict.recheck=true;
  if(kind==='waiting'){
    t.verdict.pending=submitted;
    reviews.host.record(t,'activity',reason);
    return;
  }
  const [event,label]={pass:['reviewPassed',t.verdict.recheck?'复验通过':'复核通过'],return:['reviewReturned','退回修改'],blocked:['reviewBlocked','验收受阻']}[kind];
  if(t.checkKind&&kind!=='pass'&&t.status==='done'){
    t.status='failed';
    t.error=label+' · '+reason;
  }
  const outcome=t.verdict.severity==='advisory'?'通过并留有建议':label;
  const tally=(factAudit?.orders.length&&factAudit.orders.every(r=>r.status==='pass')?' · '+factAudit.orders.length+' 岗时序相符':'')+
    (mailAudit&&!mailAudit.differences.length?' · 系统核对 '+mailAudit.actual+' 封投递相符':'')+
    (textAudit&&!textAudit.differences.length?' · '+textAudit.checked+' 项文字相符':'');
  reviews.host.record(t.reviewOf?reviews.source(t):t,event,outcome+tally+' · '+reason,t.reviewOf?t.id:null,{revision,round:snap.round});
}
