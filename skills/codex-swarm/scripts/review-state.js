// Shared by the engine and the panel. Old records used failed both for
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
  const shell=/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -(?:l?c) (.+)$/u.exec(actual);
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
  return !quote&&value===expected;
}
function evidenceProblem(t,pass){
  const record=t.snapshot||t.checkEvidence;
  if(!Array.isArray(record?.commands)||record.invalidCheck||record.pendingChecks?.length)
    return '检查记录不完整、冲突或不在验收快照内';
  if(!record.commands.length&&t.checkKind!=='independent')return '没有观察到检查命令执行完成';
  if((t.phase||record.scriptRetry)&&(!Array.isArray(record.required)||!record.required.length||
      record.required.some(cmd=>!record.commands.some(c=>matchesCommand(c?.command,cmd)))))
    return '指定回归或历史反例未完整执行';
  if(pass&&record.commands.some(c=>c?.exitCode!==0||c.status!=='completed'))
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

function reviewStage(t){
  const v=t.verdict,kind=v?.kind||t.verdictKind,execution=executionStatus(t);
  if(!t.checkKind&&!t.reviewOf&&!v&&!kind)return null;
  if(['queued','starting','running','stopping'].includes(t.status))return 'checking';
  if(t.status==='stopped'||execution==='stopped')return 'stopped';
  if(execution==='failed')return 'failed';
  const record=t.snapshot||t.checkEvidence;
  if(v&&(v.turn??null)!==(t.turn??null))return 'blocked';
  if(v&&(t.snapshot||record?.revision!==undefined)&&v.revision!==record.revision)return 'blocked';
  if(v?.evidence!==undefined&&(!Array.isArray(v.evidence)||settle(v.evidence).kind!==kind))return 'blocked';
  if(v?.inputVersion&&v.inputVersion!==record?.inputVersion)return 'blocked';
  if(kind==='waiting')return 'checking';
  if(kind==='return')return 'returned';
  // Compact historical frames have only verdictKind, never the raw commands.
  // A legacy pass can predate command logging. Never ignore evidence that is present.
  if(v&&kind==='pass'&&(v.turn||record?.commands!==undefined||record?.invalidCheck||record?.pendingChecks?.length)
     &&evidenceProblem(t,true))return 'blocked';
  return kind==='pass'&&t.status==='done'&&execution==='done'?'passed':'blocked';
}

// Once any member outside the group consumes its result, retrying a
// single verifier cannot safely reopen the original delivery.
function reviewConsumed(tasks,writer){
  const group=new Set([writer.id,...tasks.filter(t=>t.reviewOf===writer.id).map(t=>t.id)]);
  return tasks.some(t=>!group.has(t.id)&&t.status!=='queued'&&t.dependencies.some(id=>group.has(id)));
}

function deliveryState(t){
  const stage=reviewStage(t);
  const ready=t.status==='done'&&(stage===null||stage==='passed'&&t.verdict?.kind==='pass');
  return {stage,ready};
}
function deliveryReady(t){return t?.status==='done'&&deliveryState(t).ready;}

// The panel can describe eligibility. Only the engine validates the report stamp.
function partialEnabled(s){return s.partialReviews===true&&s.mode==='read-only'&&!s.independent;}
function reportWorker(t){return t?.assignment==='worker'&&!t.checkKind&&!t.reviewOf&&!t.phase&&!t.worktree&&!t.helperFor;}
function triageReviewer(s,t){return partialEnabled(s)&&t.assignment==='verifier'&&t.checkKind==='independent'&&!t.reviewOf&&!t.phase;}
function partialSource(t){
  return reportWorker(t)&&t.status==='failed'&&!!t.turn&&t.partialReport?.turn===t.turn&&!!t.partialReport.stamp;
}

if(typeof module!=='undefined')module.exports={settle,partialEnabled,reportWorker,triageReviewer,partialSource,deliveryState,reviewConsumed,reviewStage,deliveryReady,executionStatus,evidenceProblem,matchesCommand};

// Offline status and diagnostics use exactly the same stages as the
// engine and browser. Read one batch from stdin, never run the commands.
if(typeof module!=='undefined'&&typeof require!=='undefined'&&require.main===module){
  const rows=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify(rows.map(t=>({stage:reviewStage(t),execution:executionStatus(t)}))));
}
