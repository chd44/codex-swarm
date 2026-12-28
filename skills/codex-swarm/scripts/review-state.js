const {historicalRecoveries}=require('./review-history.cjs');
// Authoritative in Node, including offline status and historical snapshots.
const digest=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
const {outcomeLabel,reviewConsumed,partialEnabled,reportWorker,triageReviewer,partialSource}=require('./review-view.js');
// Old records used failed both for
// runtime errors and for completed checks that must keep the gate closed.
function executionStatus(t){
  const execution=t.verdict?.execution||t.reviewExecution,kind=t.verdict?.kind||t.verdictKind;
  if(execution)return execution;
  if(t.status==='failed'&&kind==='return')return 'done';
  if(t.status==='failed'&&kind==='blocked')return 'unknown';
  return t.status;
}

// Same evidence rules at verdict creation and after restoring a saved turn.
// Accept a verbatim command or the app server's exact shell wrapper.
// A trailing operator, a different command or a substring is not evidence.
function matchesCommand(actual,expected){
  if(typeof actual!=='string'||typeof expected!=='string'||!expected)return false;
  if(actual===expected)return true;
  return shellArgument(actual)===expected;
}
function shellArgument(actual){
  const shell=/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -(?:l?c) (.+)$/su.exec(actual);
  if(!shell)return false;
  // The CLI switches between quoted fragments around ! and apostrophes.
  // Decode exactly one literal argument. No expansion or trailing operator.
  const word=shell[1];
  let value='',quote='';
  for(let i=0;i<word.length;i++){
    const c=word[i];
    if(!quote){
      if(c==="'"||c==='"')quote=c;
      else if(c==='\\'&&word[i+1]==="'"){value+="'";i++;}
      else return false;
    }else if(c===quote)quote='';
    else if(quote==='"'&&c==='\\'){
      if(!/^[\\$"`]$/u.test(word[++i]??''))return false;
      value+=word[i];
    }else if(quote==='"'&&/[!$`]/u.test(c))return false;
    else value+=c;
  }
  return !quote&&value?value:null;
}
// Validate stored receipts without trusting derived fields.
// A success can resolve only one earlier failure and cannot stand in for a
// missing required command. Receipt hashes and source files are checked by
// the engine, never by model-supplied output or presentation fields.
function intactReceipt(c){
  const p=c?.proof;
  if(!p||!['receipt','command','result','target','coverage','environment','seal'].every(k=>/^[0-9a-f]{64}$/.test(p[k])))return false;
  const {seal,...facts}=p;
  return digest([c.id,c.status,c.exitCode,facts])===seal;
}
function auditStamp(t){
  const r=t.snapshot||t.checkEvidence;
  return digest([t.id,t.turn,t.thread,r.revision||r.inputVersion||r.scopeVersion,r.commands,r.retests.links,r.required]);
}
function auditMatches(t,r){
  const a=r.retests.audit;
  if(a?.state!=='accepted'||a.boundary?.workspace!=='read-only'||a.boundary?.networkAccess!==false||a.boundary?.approval!=='never'||!a.submitted||!a.thread||a.thread===t.thread||!a.turn||a.turn===t.turn||
    !Array.isArray(a.votes)||!a.votes.length||!a.votes.every(v=>v?.verdict==='equivalent'&&v.basis)||
    !a.stamp||!a.decision)return false;
  return a.stamp===auditStamp(t)&&
    a.decision===digest([a.stamp,a.thread,a.turn,a.votes]);
}
// One derivation, used during observation and again on load. A failed
// attempt consumes one target, even if its replacement is incomplete.
function deriveLinks(commands){
  const groups=new Map(),links=[];
  for(const [index,c] of commands.entries()){
    const p=c.proof;
    if(!['suite','helper','read'].includes(p?.mode))continue;
    if(!groups.has(p.target))groups.set(p.target,[]);
    groups.get(p.target).push(index);
  }
  for(const indexes of groups.values()){
    if(indexes.length<2||!indexes.some(i=>commands[i].exitCode))continue;
    const [failed,...rest]=indexes,original=commands[failed],a=original.proof;
    const bad=()=>({links,invalid:'补测失败、覆盖不符、执行重叠或已达一次补测上限'});
    if(!original.exitCode||original.status!=='failed'||!Number.isSafeInteger(a.start)||a.start>=a.end||
       (a.mode!=='read'&&rest.length!==1))return bad();
    const seen=new Set();
    for(const i of rest){
      const c=commands[i],b=c.proof;
      if(c.status!=='completed'||c.exitCode!==0||!b.verified||a.gap||b.gap||
        a.coverage!==b.coverage||a.obligation!==b.obligation||!Number.isSafeInteger(b.start)||
        a.end>=b.start||b.end<=b.start)return bad();
      if(a.mode==='read'){
        if(!['launch','input'].includes(a.cause)||a.command===b.command||!b.representation||
           !b.positions?.length||a.count!==b.count||a.count>48)return bad();
        for(const j of b.positions){
          if(!Number.isSafeInteger(j)||j<0||j>=a.count||seen.has(j))return bad();
          seen.add(j);
        }
      }else if(a.mode==='suite'){
        if(a.cause!=='runner'||a.command!==b.command)return bad();
      }else if(!['comparison','calculation'].includes(a.cause)||!a.driver||a.driver!==b.driver||
        a.control!==b.control||a.shape===b.shape||b.control===b.shape||a.checks?.length<2||
        a.checks.length!==b.checks?.length||a.checks.some((x,k)=>x.input!==b.checks[k].input||
          x.expected!==b.checks[k].expected||b.checks[k].actual!==x.expected))return bad();
    }
    if(a.mode==='read'&&seen.size!==a.count)continue;
    const retry=rest.at(-1);
    links.push({failed,retry,originalId:original.id,retestId:commands[retry].id,
      ...(rest.length>1?{steps:rest.map(index=>({index,id:commands[index].id}))}:{})});
  }
  return {links};
}
function intactLinks(t,r){
  const {commands:cs,retests:log}=r;
  if(!Array.isArray(cs)||!Array.isArray(log?.links)||log.member!==t.id||log.turn!==t.turn||
    !log.version||log.version!==(r.revision||r.inputVersion||r.scopeVersion)||
    new Set(cs.map(c=>c?.id)).size!==cs.length)return false;
  if(log.format!==5)return !cs.some(c=>c?.proof?.binding===5);
  if(cs.some(c=>!c?.id||!intactReceipt(c)||c.proof.binding!==5||c.proof.scope!==log.version))return false;
  const derived=deriveLinks(cs);
  return (!derived.invalid||!!log.invalid)&&digest(derived.links)===digest(log.links);
}
function recoveredChecks(t){
  const r=t.snapshot||t.checkEvidence,log=r?.retests,ok=new Set();
  if(!log?.enabled||log.invalid||r.invalidCheck||r.pendingChecks?.length||r.singlePass||!intactLinks(t,r))return ok;
  if(log.format!==5)return historicalRecoveries(t,r,intactReceipt,auditMatches);
  for(const link of log.links){
    const a=r.commands[link.failed].proof;
    if(a.mode!=='helper'||auditMatches(t,r)&&log.audit.votes.some(v=>
      v.originalId===link.originalId&&v.retestId===link.retestId&&v.target===a.target))ok.add(link.originalId);
  }
  return ok;
}
function executionStamp(t){
  const {execution:{seal,...body},commands}=t.snapshot||t.checkEvidence;
  return digest([t.id,t.thread,t.turn,body,commands.map(c=>[c.id,c.exitCode,c.status,c.proof?.seal])]);
}
function executionAgrees(t,record,requireClaim=true){
  const book=record?.execution;
  if(!book)return !t.receiptProtocol&&!record?.confirmation&&!record?.retests?.requiresReceipt;
  if(![1,2].includes(book.version)||book.fault||!book.closed||!book.seal||book.owner!==t.id||
    !Array.isArray(book.items)||!Array.isArray(book.exits)||!Array.isArray(record.commands)||
    book.items.length!==record.commands.length||book.exits.length!==record.commands.length||
    book.items.some(x=>!x?.started||!x.finished))return false;
  const exits=record.commands.map(c=>c.exitCode).sort((a,b)=>a-b);
  if(exits.some((x,i)=>x!==book.exits[i]))return false;
  return record.commands.every(intactReceipt)&&book.seal===executionStamp(t)&&
    (!requireClaim||book.version===1||!record.declarationError&&record.confirmation===digest([book.seal,book.exits]));
}
function evidenceProblem(t,pass){
  const record=t.snapshot||t.checkEvidence;
  if(!executionAgrees(t,record))return '执行记录与复核提交不一致、未确认或原始证据缺失';
  if(!Array.isArray(record?.commands)||record.invalidCheck||record.pendingChecks?.length)
    return '检查记录不完整、冲突或不在验收快照内';
  if(!record.commands.length&&t.checkKind!=='independent')return '没有观察到检查命令执行完成';
  if((t.phase||record.scriptRetry)&&(!Array.isArray(record.required)||!record.required.length||
      record.required.some(cmd=>!record.commands.some(c=>matchesCommand(c?.command,cmd)))))
    return '指定回归或历史反例未完整执行';
  if(pass&&record.retests&&!intactLinks(t,record))return '补测来源或回执已变化';
  if(pass&&record.retests?.invalid)return record.retests.invalid;
  if(pass&&record.retests?.audit?.state==='blocked')return record.retests.audit.reason||'补测依据不完整';
  const resolved=recoveredChecks(t);
  if(pass&&record.commands.some(c=>(c?.exitCode!==0||c.status!=='completed')&&!resolved.has(c?.id)))
    return '本轮有检查未成功完成，无法确认通过';
}

// This is the only ordering for per-item checks and the whole verdict.
// An unrecognised observation is never evidence for release.
const priority=['blocked','return','waiting','pass'];
function settle(rows){
  if(!rows.length||rows.some(row=>!priority.includes(row?.kind)))
    return {kind:'blocked',category:'待确认',reason:'缺少有效核验结果'};
  return priority.map(kind=>rows.find(row=>row.kind===kind)).find(Boolean);
}

function productScope(t){return !!(t.reviewOf||t.phase||t.snapshot||['combined','workspace'].includes(t.checkKind));}
// A nonzero comparison can be a counterexample without a test-runner
// banner. Only the independent, itemized review can attest to the report.
// This never reclassifies the command or makes its result consumable.
function confirmedDefectReport(t,r,decision){
  const v=t.verdict;
  if(decision?.kind!=='pass'||decision.product!=='failed'||v.execution!=='done'||
     evidenceProblem(t,false)||r.retests?.invalid||r.retests?.audit?.state==='blocked'||
     !v.evidence.every(e=>e.kind==='pass'||e.source==='commands'))return false;
  const failures=r.commands.filter(c=>c.status!=='completed'||c.exitCode!==0);
  if(!failures.length)return false;
  if(failures.every(c=>c.proof?.cause==='product'))return true;

  // An opaque exit alone is insufficient. Require a single attributable
  // observation, the original answer and the separate reviewer's assessment.
  const [c]=failures,p=c.proof;
  if(failures.length!==1||p?.cause!=='unknown'||!p.pins?.length||p.scope!==r.inputVersion||
     c.status!=='failed'||!(c.exitCode>0&&c.exitCode<126)||c.diagnosed||c.diagnostic?.output!=='present'||
     r.commands.some(other=>other!==c&&other.proof?.command===p.command))return false;
  return t.checkKind==='independent'&&t.receiptProtocol===1&&r.execution?.version===2&&
    r.execution.subject===digest(p.pins)&&intactLinks(t,r)&&
    v.items?.some(row=>row.question&&row.turn&&row.member!==t.id&&row.requirement&&
      row.missingPremise===null&&row.proof?.kind==='pass'&&row.semantic?.kind==='pass');
}
function reviewOutcomes(t,decision){
  const v=t.verdict;
  const code=productScope(t);
  const record=t.snapshot||t.checkEvidence;
  const failed=record?.commands?.some(c=>c?.proof?.cause==='product');
  const confirmedReport=!code&&v.kind==='blocked'&&confirmedDefectReport(t,record,decision);
  const report=code?'not_applicable':v.kind==='pass'||confirmedReport?'passed':v.kind==='return'?'failed':'blocked';
  const product=failed||decision?.product==='failed'||code&&v.kind==='return'?'failed':
    v.kind!=='pass'?'unknown':code?'passed':
    decision?.product==='passed'&&record?.commands?.some(c=>c.proof?.verified&&!c.proof.control&&c.proof.mode!=='read')?'passed':
    decision?.product==='not_applicable'?'not_applicable':'unknown';
  return {report,product};
}
// A completed decision is bound to its typed evidence and to the frozen
// objective. Never trust a stale approval, even in an offline projection.
function decisionStamp(t){
  const r=t.snapshot||t.checkEvidence;
  const {seal,...decision}=t.verdict;
  return digest([t.id,t.turn,t.thread,t.phase,t.reviewOf,t.checkKind,t.dependencies,t.instruction,
    r.execution?.seal,r.confirmation,r.material,r.comparator,r.retests,r.required,t.result,decision]);
}
function validDecision(t,record){
  return !!record&&!!t.verdict.seal&&t.verdict.seal===decisionStamp(t)&&
    t.verdict.inputVersion===record.inputVersion&&executionAgrees(t,record);
}
function reviewStage(t){
  try{return stageFor(t);}catch{return 'blocked';}
}
function stageFor(t){
  const v=t.verdict,kind=v?.kind||t.verdictKind,execution=executionStatus(t);
  if(!t.checkKind&&!t.reviewOf&&!v&&!kind)return null;
  if(['queued','starting','running','stopping'].includes(t.status))return 'checking';
  if(t.status==='stopped'||execution==='stopped')return 'stopped';
  if(execution==='failed')return 'failed';
  const record=t.snapshot||t.checkEvidence;
  if(v&&(v.turn??null)!==(t.turn??null))return 'blocked';
  if(v&&(t.snapshot||record?.revision!==undefined)&&v.revision!==record.revision)return 'blocked';
  if(kind==='waiting'&&v?.pendingAudit)return 'checking';
  if(v?.evidence!==undefined&&(!Array.isArray(v.evidence)||settle(v.evidence).kind!==kind))return 'blocked';
  if(v?.inputVersion&&v.inputVersion!==record?.inputVersion)return 'blocked';
  if(kind==='waiting')return 'checking';
  if(v&&['pass','return'].includes(kind)&&(v.seal||record?.execution?.version===2)&&
    !validDecision(t,record))return 'blocked';
  if(kind==='return')return 'returned';
  if(kind==='pass'&&v?.outcomes&&productScope(t)&&
     (v.outcomes.product!=='passed'||v.outcomes.report!=='not_applicable'))return 'blocked';
  if(v&&kind==='pass'&&record?.retests?.links?.length){
    const ids=[...recoveredChecks(t)],row=v.evidence?.find(x=>x.source==='commands');
    if(!ids.length||ids.length!==record.retests.links.length||!row||row.kind!=='pass'||
       v.checks?.recovered!==ids.length||JSON.stringify(row.recovered)!==JSON.stringify(ids))return 'blocked';
  }
  // Compact historical frames have only verdictKind, never the raw commands.
  // A legacy pass can predate command logging. Never ignore evidence that is present.
  if(v&&kind==='pass'&&(v.turn||t.receiptProtocol||record?.commands!==undefined||record?.invalidCheck||record?.pendingChecks?.length)
     &&evidenceProblem(t,true))return 'blocked';
  return kind==='pass'&&t.status==='done'&&execution==='done'?'passed':'blocked';
}

function deliveryState(t){
  const stage=reviewStage(t);
  const ready=t.status==='done'&&(stage===null||stage==='passed'&&t.verdict?.kind==='pass');
  return {stage,ready};
}
function deliveryReady(t){return t?.status==='done'&&deliveryState(t).ready;}

// Keep compact history display-only. A damaged current pass invalidates
// the corresponding final frames, never an earlier completed round.
function projectMember(t,receiptProtocol){
  const assessed=receiptProtocol&&!t.receiptProtocol?{...t,receiptProtocol}:t;
  const view={...deliveryState(assessed),execution:executionStatus(t)};
  const member={...t,reviewView:view};
  const v=t.verdict,r=t.checkEvidence;
  // A correctly reported defect remains blocked overall. Validate its
  // positive label too, without granting it the authority of a pass.
  const split=v?.kind==='blocked'&&(v.seal||
    r?.execution?.subject&&v.outcomes?.report==='passed');
  if(view.stage==='blocked'&&(['pass','return'].includes(v?.kind||t.verdictKind)||
     split&&!validDecision(t,r))){
    const reason='验收依据不完整或已经变化，原结论不可用';
    if(t.verdict)member.verdict={kind:'blocked',execution:view.execution,turn:t.turn,reason};
    if(t.verdictKind)member.verdictKind='blocked';
    delete member.outcomes;delete member.checkProgress;delete member.checks;
  }
  return member;
}
function projectReviews(s){
  const invalid=new Set(),tasks=(s.tasks||[]).map(t=>{
    const row=projectMember(t,s.receiptProtocol);
    if(row.verdict!==t.verdict)invalid.add(t.id);
    return row;
  });
  const timeline=(s.timeline||[]).slice();
  for(let i=timeline.length-1;i>=0;i--){
    const e=timeline[i],a=e.agent;
    if(!a)continue;
    if(!a.verdictKind&&!a.verdict)invalid.delete(a.id);
    if(invalid.has(a.id)&&a.verdictKind){
      const agent=projectMember({...a,verdictKind:'blocked',checks:undefined,outcomes:undefined});
      timeline[i]={...e,agent,kind:['reviewPassed','reviewReturned'].includes(e.kind)?'reviewBlocked':e.kind,message:'原记录的执行依据已失效'};
    }else timeline[i]={...e,agent:projectMember(a)};
  }
  return {...s,tasks,timeline};
}
module.exports={auditStamp,decisionStamp,executionStamp,executionAgrees,productScope,reviewOutcomes,outcomeLabel,deriveLinks,intactLinks,auditMatches,recoveredChecks,shellArgument,settle,partialEnabled,reportWorker,triageReviewer,partialSource,deliveryState,reviewConsumed,reviewStage,deliveryReady,executionStatus,evidenceProblem,matchesCommand,projectReviews};

if(require.main===module){
  const input=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  const rows=Array.isArray(input)?input:input.tasks;
  process.stdout.write(JSON.stringify(rows.map(t=>{
    const member=projectMember(t,input.receiptProtocol);
    return {...member.reviewView,...(member.verdict!==t.verdict?{verdict:member.verdict}:{})};
  })));
}
