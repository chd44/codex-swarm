// Only a caller can add constraints. No policy field is an execution grant.
import {createHash} from 'node:crypto';
import {matchesCommand} from './review-state.js';
export const stamp=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ensure=(ok,message)=>{if(!ok)throw Error(message);};
const distinct=a=>Array.isArray(a)&&a.every(x=>typeof x==='string'&&x.trim())&&new Set(a).size===a.length;
export function impactedTasks(s,owner){
  const ids=new Set([owner]);
  for(let count=-1;count!==ids.size;){
    count=ids.size;
    for(const t of s.tasks)if(t.dependencies.some(id=>ids.has(id)))ids.add(t.id);
  }
  return s.tasks.filter(t=>ids.has(t.id));
}

// The same fixed eligibility rules are used to advertise capability and to
// choose a recovery. Actual work still needs fresh evidence and free turns.
export function correctionLimit(s){
  const w=s.projectReview?.workflow;
  if(w?.singlePass!==false||!w.traceCommands||!w.noMail||s.operationGrants||
     !Number.isSafeInteger(s.maxReworks)||s.maxReworks<1)return 0;
  return Math.min(2,s.maxReworks);
}
export function correctionCapability(s){
  const limit=correctionLimit(s);
  if(!limit)return;
  const local=[];
  for(const t of s.tasks){
    const c=s.projectReview.controls.find(x=>x.member===t.id);
    if(t.assignment!=='worker'||t.workspace!=='worktree'||s.mode!=='workspace-write'||
       !c?.write?.length||!c.checks?.length||t.reviewOf||t.checkKind)continue;
    const downstream=impactedTasks(s,t.id).filter(x=>x!==t);
    if(!downstream.length||downstream.some(x=>x.assignment!=='verifier'||x.reviewOf||x.phase||
      x.checkKind&&!['combined','independent'].includes(x.checkKind)))continue;
    local.push({member:t.id,checks:[...c.checks],affected:[t.id,...downstream.map(x=>x.id)],requiredTurns:downstream.length+2});
  }
  return {limit,local,turnBudget:s.turnBudget??null,arbitration:true,
    rule:'程序按失败回执在原工作树退回唯一责任岗，保留其他分支及首轮记录。指定命令首次执行的本地失败需要已确认的退出码、原件和交付范围。收件人不得自行重试。修正需改变交付，原岗重新执行原检查，全部关联验证使用新版本。未知执行、缺证、预算不足或重复退回停止。',
    evidence:'保留原轮次的来源与执行回执。终审独立查看 priorAttempts 里的实际原始报告、差异、命令与输出。当前版本所有指定检查必须成功。machine.corrections 单列原失败退出码、初次和修正轮次及相关岗位。overlap 按初次执行的真实记录。可核实的终审分歧使用独立会话仲裁，不能覆盖执行失败。'};
}
export function localAssessment(s,t){
  return t!==s.planner&&t?.assignment==='worker'&&t.workspace==='worktree'&&!!t.worktree&&
    s.tasks.includes(t)&&!!correctionCapability(s)?.local.some(x=>x.member===t.id);
}
export const localSchema={type:'object',additionalProperties:false,required:['outcome','report'],properties:{
  outcome:{type:'string',enum:['complete','repair','blocked']},report:{type:'string'}
}};
export function policy(s,bind=false){
  const cfg=s.projectReview,w=cfg?.workflow;
  if(!cfg||!Object.hasOwn(cfg,'workflow'))return;
  ensure(w&&Object.keys(w).sort().join()==='actors,noMail,parallel,singlePass,traceCommands'&&
    [w.noMail,w.singlePass,w.traceCommands].every(v=>typeof v==='boolean')&&Array.isArray(w.parallel)&&
    Array.isArray(w.actors)&&w.actors.length===cfg.controls?.length&&distinct(w.actors.map(x=>x?.member)),'流程配置不完整');
  const ids=w.actors.map(x=>x.member);
  if(bind)ensure(s.tasks.length===ids.length,'存在未授权成员');
  for(const a of w.actors){
    ensure(Object.keys(a).sort().join()==='after,assignment,member'&&cfg.controls.some(c=>c.member===a.member)&&
      ['worker','verifier'].includes(a.assignment)&&distinct(a.after)&&a.after.every(x=>ids.includes(x)&&x!==a.member),'责任或依赖越界');
    if(bind){
      const t=s.tasks.find(t=>t.id===a.member);
      ensure(t?.assignment===a.assignment&&distinct(t.dependencies)&&stamp([...t.dependencies].sort())===stamp([...a.after].sort()),'角色或依赖与预先锁定的责任不符 '+a.member);
    }
  }
  ensure(w.actors.some(x=>x.assignment==='verifier')&&w.parallel.every(group=>distinct(group)&&group.length>1&&group.every(id=>ids.includes(id))),'缺少独立核对或并行组无效');
  // A dependency contradicting an overlap is impossible even with spare slots.
  const predecessors=new Map(w.actors.map(a=>[a.member,new Set(a.after)]));
  for(const id of ids){
    const prior=predecessors.get(id);
    for(const dep of prior)for(const other of predecessors.get(dep))prior.add(other);
    ensure(!prior.has(id),'岗位依赖形成循环');
  }
  for(const group of w.parallel){
    ensure(!group.some(id=>group.some(peer=>predecessors.get(id).has(peer))),'并行组包含先后依赖');
    ensure(group.length<=(s.parallelLimit??Infinity),'并行组超过并发上限');
  }
  if(w.noMail)ensure(!s.messages?.length&&!s.pendingProgress?.length&&!s.unsent?.length,'出现禁止的通信');
  return w;
}
// A task can start *after* an earlier audit. Check both when assigning
// the review identity and when validating the complete persisted sequence.
export function auditIdentity(s,rows,key){
  const ids=rows.map(h=>h[key]);
  ensure(distinct(ids),'审查身份无效或重复');
  const assigned=new Set([s.planner,...s.tasks].map(t=>t?.[key]).filter(Boolean));
  ensure(ids.every(id=>!assigned.has(id)),'审查不得复用规划或执行岗位的会话或轮次');
}
export function stageGate(s,a,next){
  const w=policy(s,true);
  if(!w?.singlePass)return;
  const rows=a.history,sequence=['discover','align',...(a.confirmation?['align']:[]),'final'];
  const path=[...rows.map(x=>x.stage),...(next?[next]:[])];
  ensure(path.length<=sequence.length&&path.every((stage,i)=>sequence[i]===stage)&&
    (next||path.length===sequence.length),'审查流程越界，未授权额外阶段');
  for(const k of ['thread','turn'])auditIdentity(s,rows,k);
  if(a.confirmation){
    ensure(rows[1]?.outcome==='clarify'&&Object.keys(a.answers).length&&
      stamp(a.answers)===stamp(a.confirmation.answers),'答复与原确认不符');
  }
  if(!next||next==='final'){
    ensure(rows[sequence.length-2]?.outcome==='working'&&!a.alignment.issues.length&&
      !a.alignment.hold.length&&(!a.dispute&&!a.repairs?.length),'尚有未解决事项');
    if(!next)ensure(rows.at(-1).outcome==='passed','终审未通过');
  }
}
function confirmEdits(s,t,r){
  const edits=(r?.actions||[]).filter(x=>x.kind==='fileChange');
  if(!edits.length)return;
  const slots=s.projectReview.controls?.find(c=>c.member===t.id)?.write?.length||0;
  const valid=i=>Number.isSafeInteger(i)&&i>=0&&i<slots;
  ensure(t.assignment==='worker'&&t.workspace==='worktree'&&s.mode==='workspace-write'&&r.turn===t.turn&&
    distinct(r.actions.filter(x=>x.kind==='fileChange'||x.fingerprint).map(x=>x.id)),'文件编辑来源无效 '+t.id);
  edits.forEach(({id,edit:x},i)=>{
    ensure(/^[a-f0-9]{64}$/.test(id)&&x?.status==='completed'&&
      Number.isSafeInteger(x.start)&&Number.isSafeInteger(x.end)&&r.start<=x.start&&x.start<=x.end&&x.end<=r.end&&
      Array.isArray(x.targets)&&x.targets.length>0&&x.targets.every(a=>valid(a.slot)&&
        ['add','update','delete'].includes(a.op)&&(a.to===undefined||a.op==='update'&&valid(a.to))),
      '@'+t.id+' 第 '+(i+1)+' 项文件编辑未成功或回执不完整');
  });
}
// Classify the operation, not the quality of the product. A failed
// counterexample can expose either a real defect or a faulty test input.
export function reviewFailure(s,t){
  const r=t.projectTrace;
  if(!s.projectReview?.workflow?.traceCommands||t.assignment!=='verifier'||!t.turn||
     r?.turn!==t.turn||!Array.isArray(r.outcomes))return;
  const index=r.outcomes.findIndex(x=>x?.success===false);
  if(index<0)return;
  const checks=s.projectReview.controls?.find(c=>c.member===t.id)?.checks;
  const ops=Array.isArray(r.actions)?r.actions.filter(x=>x?.fingerprint):[];
  const unknown={kind:'proof',label:'复核操作依据不完整',index};
  if(!checks||t.operationConflict||r.violation||!Number.isSafeInteger(r.end)||r.commands!==ops.length||
     r.steps?.length!==ops.length||r.outcomes.length!==ops.length||!distinct(ops.map(x=>x.id))||
     !r.outcomes.every((x,i)=>x?.local&&r.steps[i]?.id===ops[i].id&&Number.isInteger(r.steps[i].exit)&&
       (x.success===true?r.steps[i].exit===0:x.success===false&&r.steps[i].exit>0&&r.steps[i].exit===x.diagnostic?.exit)))return unknown;
  const failed=r.outcomes[index];
  // A failed required check can itself mark a strict trace incomplete.
  // Never use that trace as evidence for an extra probe or grant a retry.
  if(ops[index].kind==='required check'&&checks.includes(failed.check))
    return {kind:'required-check',label:'指定检查',index};
  if(r.incomplete||ops[index].kind!=='other command'||failed.check!=null||
     r.outcomes.some((x,i)=>i!==index&&!x.success)||
     !checks.every(c=>r.executed?.includes(c)&&r.outcomes.some((x,i)=>
       i<index&&x.check===c&&ops[i].kind==='required check'&&x.success)))return unknown;
  return {kind:'review-probe',label:'复核补充检查',index};
}

export function confirmSteps(s,t){
  if(!s.projectReview?.workflow?.traceCommands)return;
  const r=t.projectTrace,ops=r?.actions?.filter(y=>y.fingerprint)??[];
  // Report the earliest adverse observation. Never include arbitrary
  // commands, filenames, outputs or the worker's own interpretation.
  const failed=r?.turn===t.turn&&Array.isArray(r?.outcomes)?r.outcomes.findIndex(x=>x?.success===false):-1;
  if(failed>=0){
    const x=r.outcomes[failed],code=x.diagnostic?.exit;
    const category=['命令不可用','权限不足','语法错误','断言失败','缺少模块','文件不存在','只读目录','执行异常','操作超时'].includes(x.category)?x.category:'原因待确认';
    const label=reviewFailure(s,t)?.label;
    throw Error('@'+t.id+' 第 '+(failed+1)+' 项操作未通过 · '+(label?label+' · ':'')+(Number.isInteger(code)?'退出码 '+code:'退出状态未确认')+' · '+category);
  }
  confirmEdits(s,t,r);
  // If all the operation data is status-only, require a separately bound
  // prescribed check. An arbitrary silent command cannot prove a computation.
  const prescribed=s.projectReview.controls?.find(c=>c.member===t.id)?.checks||[];
  ensure(!r?.steps?.length||r.steps.some((x,i)=>!x.statusOnly||
    ops[i]?.kind==='required check'&&prescribed.includes(r.outcomes?.[i]?.check)&&r.executed?.includes(r.outcomes[i].check)),
    '只有退出状态，缺少可核实的计算或指定检查 '+t.id);
  ensure(r&&r.turn===t.turn&&!r.violation&&!r.incomplete&&Number.isSafeInteger(r.end)&&
    r.commands>0&&r.commands===r.steps?.length&&r.commands===r.outcomes?.length&&ops.length===r.commands&&
    r.outcomes.every(x=>x.local&&x.success)&&distinct(ops.map(x=>x.id))&&
    r.steps.every((x,i)=>/^[a-f0-9]{64}$/.test(x.hash)&&x.exit===0&&x.id===ops[i].id),'缺少实际成功操作或存在失败 '+t.id);
}
export function facts(s){
  const w=policy(s,true);
  if(!w)return;
  ensure(!s.paused&&(!Number.isFinite(s.turnBudget)||s.turnsUsed<=s.turnBudget),'额度或暂停状态不允许交付');
  const map=new Map(s.tasks.map(t=>[t.id,t]));
  const records=w.actors.map(a=>{
    const t=map.get(a.member),r=t.projectTrace;
    ensure(t.status==='done'&&t.thread&&t.turn&&r?.turn===t.turn&&r.policy?.profile&&
      t.model&&t.model===t.effectiveModel&&Number.isSafeInteger(r.start)&&Number.isSafeInteger(r.end)&&r.end>=r.start,'缺少同一岗位的身份或时序证明 '+t.id);
    if(a.assignment==='verifier'){
      const v=t.verdict;
      ensure(v?.turn===t.turn&&v.kind==='pass'&&v.evidence?.length&&v.evidence.every(x=>x.kind==='pass'),'独立复核证据未通过 '+t.id);
    }
    for(const id of a.after)ensure(map.get(id).projectTrace?.end<=r.start,'上游未按时完成 '+id);
    if(w.singlePass)ensure(!t.reviewAttempts?.length&&!t.reworkCount&&!t.scriptRetry,'首次验收发生额外尝试');
    confirmSteps(s,t);
    return {member:t.id,assignment:t.assignment,turn:t.turn,after:a.after,model:t.effectiveModel,
      profile:r.policy.profile,read:r.reads,checks:r.executed,commands:r.commands,start:r.start,end:r.end};
  });
  ensure(distinct(records.map(r=>r.turn))&&distinct(s.tasks.map(t=>t.thread)),'岗位复用了会话或轮次');
  const registries=s.tasks.filter(t=>t.workspace==='worktree').map(t=>t.projectTrace.policy.registry);
  ensure(distinct(registries.map(x=>x?.directoryId))&&distinct(registries.map(x=>x?.workspaceId))&&
    registries.every(x=>x.sourceId&&x.directoryId!==x.sourceId),'开发岗登记目录或工作区发生复用');
  const overlaps=w.parallel.map(ids=>{
    // An original parallel obligation still needs positive overlap of
    // actual first attempts. A sequential correction cannot create it.
    const earlier=w.singlePass?[]:(s.projectAudit?.corrections||[]).flatMap(c=>c.before);
    const group=ids.map(x=>earlier.find(t=>t.id===x)||map.get(x).projectTrace);
    const ms=Math.min(...group.map(t=>t.end))-Math.max(...group.map(t=>t.start));
    ensure(ms>0,'缺少实际并行时间');
    return {ids,ms,...(group.some(x=>earlier.includes(x))?{initial:true,turns:group.map(x=>x.turn)}:{})};
  });
  const corrections=(s.projectAudit?.corrections||[]).map(c=>({
    owner:c.owner,kind:c.proof.kind,previousExit:c.proof.exit,
    originalTurn:c.before.find(x=>x.id===c.owner).turn,replacementTurn:map.get(c.owner).turn,
    affected:c.before.map(x=>x.id),waiting:c.waiting,priorVersion:c.proof.revision,receipt:c.seal
  }));
  return {records,overlaps,mail:s.messages?.length||0,...(registries.length?{registries}:{}),
    ...(corrections.length?{corrections}:{})};
}
// A previously verified row may survive a clarification only if neither an
// owner nor any of its inputs are affected. Interfaces are always rechecked.
export function impacted(s,a){
  if(!a.alignment||!s.projectReview.workflow)return;
  const affected=new Set([...a.alignment.hold,...(a.amendments||[]).map(x=>x.member)]);
  for(let n=-1;n!==affected.size;){
    n=affected.size;
    for(const t of s.tasks)if(t.dependencies.some(x=>affected.has(x)))affected.add(t.id);
  }
  const keep=a.alignment.rows.filter(x=>x.status==='covered'&&x.owners.length&&x.owners.every(id=>!affected.has(id)));
  return {keep,ids:a.reading.checks.filter(c=>!keep.some(x=>x.id===c.id)).map(c=>c.id)};
}
export function recovery(s,kind){
  const strict=s.projectReview?.workflow?.singlePass;
  const action=({clarify:'ask',align:'verify',replan:'repair-duty',relocate:'repair-source',working:'dispatch'})[kind];
  if(strict&&(['replan','relocate'].includes(kind)||kind==='align'&&s.projectAudit?.dispute))
    return {kind,action:'stop',reason:'锁定流程禁止新增独立轮次'};
  return {kind,action:action||'stop'};
}

// Ephemeral observations go only to the original project reviewers. Persist
// bounded receipts, never raw command text or output in the runtime ledger.
const traces=new WeakMap();
export function observe(s,t,item,record,cwd){
  if(!s.projectReview?.workflow?.traceCommands)return;
  const r=t.projectTrace,cmd=item.command,out=item.aggregatedOutput;
  // A null aggregate from a completed, bound operation is an exit receipt,
  // never a blank file, proof of a value, or evidence of reading an input.
  const statusOnly=out===null&&Object.hasOwn(item,'aggregatedOutput')&&item.status==='completed'&&
    item.exitCode===0&&record?.local===true&&!record.outputSeen&&!record.name&&
    typeof cmd==='string'&&record.fingerprint===createHash('sha256').update(cmd).digest('hex');
  if(typeof cmd!=='string'||!cmd.trim()||(!statusOnly&&typeof out!=='string')||!Number.isInteger(item.exitCode)||
    Buffer.byteLength(cmd)+Buffer.byteLength(out??'')>24576||
    /(?:authorization:\s*bearer|-----BEGIN .*PRIVATE KEY|(?:password|api_key|access_token)\s*=)/i.test(cmd+'\n'+out)){
    r.incomplete=true;return;
  }
  const row={member:t.id,turn:t.turn,source:s.projectStamp,id:stamp(item.id),
    representation:'provider-display',command:cmd,output:out,exit:item.exitCode,
    status:item.status,local:record?.local===true&&item.cwd===cwd,...(statusOnly?{statusOnly:true}:{})};
  const entries=traces.get(r)||[];
  if(Buffer.byteLength(JSON.stringify([...entries,row]))>65536){r.incomplete=true;return;}
  entries.push(row);traces.set(r,entries);
  (r.steps??=[]).push({id:createHash('sha256').update(item.id).digest('hex'),hash:stamp(row),exit:item.exitCode,...(statusOnly?{statusOnly:true}:{})});
}
export function observations(s,t){
  if(!s.projectReview?.workflow?.traceCommands)return;
  const r=t.projectTrace,rows=traces.get(r),ops=r?.actions?.filter(y=>y.fingerprint)??[];
  ensure(rows?.length&&rows.length===r.commands&&rows.every((x,i)=>x.member===t.id&&x.turn===t.turn&&
    x.source===s.projectStamp&&x.statusOnly===r.steps[i].statusOnly&&stamp(x)===r.steps[i].hash&&
    x.status==='completed'&&x.local&&x.exit===0&&r.outcomes?.[i]?.success&&r.outcomes[i].local&&
    createHash('sha256').update(x.command).digest('hex')===ops[i]?.fingerprint),'完整步骤已失效，不得重放命令 '+t.id);
  return rows;
}

// An earlier rejected check may accompany a repair as negative evidence.
// Do not present it through the successful observations channel.
export function priorCommands(s,t){
  const rejected=t.projectTrace?.rejectedChecks;
  if(!rejected?.length)return observations(s,t);
  ensure(rejected.length===1,'无法定位首次失败的检查');
  rejectedCheck(s,t,rejected[0]);
  return traces.get(t.projectTrace);
}

// Dedicated proof for a single confirmed negative mandatory check. This
// never satisfies confirmSteps or supplies observations to a passing gate.
export function rejectedCheck(s,t,command){
  const r=t.projectTrace,snap=t.snapshot,rows=traces.get(r),ops=r?.actions?.filter(x=>x.fingerprint)||[];
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const own=t.assignment==='worker'&&t.workspace==='worktree'&&!t.checkKind&&!t.reviewOf;
  if(own)confirmEdits(s,t,r);
  ensure(r?.turn===t.turn&&rows?.length&&rows.length===r.commands&&r.commands===ops.length&&
    r.commands===r.steps?.length&&distinct(ops.map(x=>x.id))&&!r.incomplete&&!r.violation&&
    (own||r.commands===snap?.commands?.length&&!snap.invalidCheck&&!snap.pendingChecks?.length&&
      !r.actions.some(x=>x.kind==='fileChange')),'退回检查记录未绑定');
  let rejected;
  rows.forEach((x,i)=>{
    const saved=snap?.commands?.[i],out=r.outcomes[i];
    ensure(x.member===t.id&&x.turn===t.turn&&x.source===s.projectStamp&&x.local&&out.local&&
      (own||ops[i].id===hash(saved.id)&&x.id===stamp(saved.id)&&saved.exitCode===x.exit&&x.status===saved.status)&&
      hash(x.command)===ops[i].fingerprint&&stamp(x)===r.steps[i].hash&&ops[i].id===r.steps[i].id&&
      r.steps[i].exit===x.exit,'退回检查与本轮回执不一致');
    if(x.exit===0&&x.status==='completed'&&out.success)return;
    ensure(!rejected&&!out.success&&x.exit>0&&x.exit<126&&x.status==='failed'&&out.check===command&&
      ops[i].kind==='required check'&&matchesCommand(x.command,command),'非指定命令或检查状态未知');
    rejected={exit:x.exit,operation:ops[i].id,command:hash(command),evidence:r.steps[i].hash};
  });
  ensure(rejected,'没有实际失败的指定检查');
  return rejected;
}

// Route only from structured outcomes. Do not infer authority from prose.
export function fault(s,t){
  const trace=t.projectTrace;
  if(t.environmentWait)return {kind:'environment',action:'wait-for-probe'};
  if(trace?.violation||trace?.incomplete||t.operationConflict)return {kind:'proof',action:'stop'};
  const failure=reviewFailure(s,t);
  if(failure?.kind==='proof')return {kind:'proof',action:'stop'};
  if(failure?.kind==='review-probe'&&!t.verdict?.correctedProbe)return {kind:'review-probe',action:'stop'};
  if(t.verdict?.kind==='return')return {kind:'delivery',action:'original-owner'};
  if(t.verdict?.correctedProbe)return {kind:'review-script',action:'independent-recheck'};
  if(t.verdict?.kind==='blocked')return {kind:'review-evidence',action:'stop'};
  if(t.status==='failed'||t.status==='stopped')return {kind:'execution',action:'stop'};
}
export function automatic(s,t,kind){
  if(s.projectReview?.workflow?.singlePass)return false;
  return fault(s,t)?.kind===kind;
}
