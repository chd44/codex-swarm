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
function evidenceProblem(t,pass){
  const record=t.snapshot||t.checkEvidence;
  if(!Array.isArray(record?.commands)||record.invalidCheck||record.pendingChecks?.length)
    return '检查记录不完整、冲突或不在验收快照内';
  if(!record.commands.length&&t.checkKind!=='independent')return '没有观察到检查命令执行完成';
  if(pass&&record.commands.some(c=>c?.exitCode!==0||c.status!=='completed'))
    return '本轮有检查未成功完成，无法确认通过';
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

if(typeof module!=='undefined')module.exports={deliveryState,reviewConsumed,reviewStage,deliveryReady,executionStatus,evidenceProblem};
