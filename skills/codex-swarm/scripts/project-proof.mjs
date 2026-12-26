import {manualTargets} from './outbox.mjs';
export {tableViews} from './table-views.mjs';
import {matchLines,verifyLines,frozenCopies,confirmCopies} from './output-lines.mjs';
import {attemptDetails,attemptRefs} from './project-attempts.mjs';
import {source} from './assigned-sources.mjs';
import fs from 'node:fs';
import {snapshotCwd,taskCwd,projectDiff,projectOwnership,registryEvidence} from './worktrees.mjs';
import {commandInfo} from './review-protocol.mjs';
import {observe,policy,observations,stamp,rejectedCheck,correctionLimit,correctionCapability} from './project-policy.mjs';
// Model selects a source and a line range. Only the engine copies the quote.
import {createHash} from 'node:crypto';
const digest=text=>createHash('sha256').update(text).digest('hex');
function fail(){throw Error('项目审查引用了无效的原文位置');}
export function indexSources(goal,files){
  const index=new Map();
  for(const {id,text} of goal)index.set(id,{source:id,lines:[text],goal:true});
  files.forEach(({file,text},i)=>index.set('f'+(i+1),{source:file,lines:text.split('\n')}));
  return index;
}
export function locate(table,value){
  if(!Array.isArray(value?.checks))fail();
  const checks=value.checks.map(item=>{
    const {first,last,source,ref,type,...rest}=item;
    const row=table.get(source);
    if(!table.get(ref)?.goal||!row||row.goal&&ref!==source||!row.goal&&type==='explicit'||
       Object.hasOwn(rest,'quote')||![first,last].every(Number.isSafeInteger)||
       first<1||last<first||last>row.lines.length||last-first>=16)fail();
    const quote=row.lines.slice(first-1,last).join('\n').replace(/\r$/,'');
    if(!quote.trim()||!row.goal&&(row.source===ref||Buffer.byteLength(quote)>4096))fail();
    return {ref,type,...rest,source:row.source,quote};
  });
  return {...value,checks};
}
// A dependency report is delivered by the engine. Only reviewers get
// operational receipts. Commands require the full upstream read scope.
export function transfer(s,t){
  const results=[...(t.dependencies||[])];
  const receipts=t.checkKind||t.reviewOf||t.assignment==='verifier'?[...results]:[];
  const steps=s.projectReview?.workflow?.traceCommands?receipts.filter(id=>{
    const from=s.tasks.find(x=>x.id===id),to=control(s,t);
    return from&&to&&control(s,from)?.read.every(file=>to.read.includes(file));
  }):[];
  // History follows the intersection of the original read scope and the
  // direct review route. A report-only dependency never grants a patch.
  const priorAttempts=correctionLimit(s)&&t.assignment==='verifier'&&t.workspace==='read-only'?steps.filter(id=>{
    const from=s.tasks.find(x=>x.id===id);
    if(from?.assignment!=='worker')return false;
    if(s.mode==='read-only')return from.workspace==='read-only'&&!control(s,from)?.write?.length;
    return s.mode==='workspace-write'&&from.workspace==='worktree'&&
      t.checkKind==='combined'&&(t.codeSources||results).includes(id);
  }):[];
  return {to:t.id,results,receipts,steps,...(priorAttempts.length?{priorAttempts}:{})};
}
// Source obligations and produced artifacts have distinct origins. Use
// only bound dependencies with a real review route. Never expose a path to
// a sibling checkout. Actual snapshot and ownership checks still apply.
export function dutyMaterials(s,t){
  const c=control(s,t);
  if(!c)return;
  const snapshotInputs=[];
  if(t.assignment==='verifier'&&t.workspace==='read-only'&&s.mode==='workspace-write'){
    const code=t.checkKind==='combined'?(t.codeSources||t.dependencies):t.reviewOf?[t.reviewOf]:[];
    for(const id of code){
      const upstream=s.tasks.find(x=>x.id===id);
      if(!t.dependencies.includes(id)||upstream?.workspace!=='worktree'||upstream.assignment!=='worker')
        throw Error('复核快照的来源与依赖不符');
      const files=control(s,upstream)?.write;
      if(!files?.length)throw Error('缺少上游交付声明');
      snapshotInputs.push({from:id,outputs:[...files]});
    }
  }
  const copies=s.projectReview.copies?.filter(r=>r.member===t.id);
  return {member:t.id,...(copies?.length?{copies}:{}),requiredOriginals:[...c.read],ownOutputs:[...c.write],requiredChecks:[...c.checks],snapshotInputs};
}
export function obligations(s){
  const w=s.projectReview?.workflow;
  if(!w)return s.privateScratch?['roster','isolation','dependencyOrder','independentReview']:[];
  return ['roster','isolation','dependencyOrder','independentReview',
    ...(w.noMail?['noMail']:[]),...(w.parallel.length?['overlap']:[]),
    ...(w.singlePass?['stageSequence']:[]),...(correctionLimit(s)?['boundedRecovery']:[]),...(w.traceCommands?['successfulCommands']:[])];
}
export function lineAuthor(s,t){
  return !!(s.projectReview?.workflow?.traceCommands&&s.mode==='workspace-write'&&
    t.assignment==='worker'&&t.workspace==='worktree'&&control(s,t)?.write.length&&s.tasks.includes(t));
}
export function capabilities(s){
  const members=s.tasks.filter(t=>lineAuthor(s,t)).map(t=>t.id);
  const textComparison=members.length?{tool:'swarm_check_lines',members,
    scope:'在原件登记后逐字核对本人新增或有权读取并改动的 UTF-8 文本。只按本人提交的预期完整行在当前文件内各出现一次核对。回执含位置与文件版本，不代替原件计算、指定命令或独立复验。'}:undefined;
  const handoffs=[],correction=correctionCapability(s);
  for(const t of s.tasks){
    if(s.mode==='read-only'&&t.dependencies?.length){
      handoffs.push({to:t.id,kind:'reports',code:[],reports:[...t.dependencies]});continue;
    }
    if(t.workspace!=='read-only')continue;
    if(t.checkKind==='combined')handoffs.push({to:t.id,kind:t.checkKind,code:t.codeSources||t.dependencies,reports:t.reportSources||[]});
    else if(t.reviewOf)handoffs.push({to:t.id,kind:'single',code:[t.reviewOf],reports:[]});
  }
  return {workflow:s.projectReview?.workflow,...(s.projectReview?.workflow?{materials:s.tasks.map(t=>dutyMaterials(s,t))}:{controls:s.projectReview?.controls}),mode:s.mode,base:s.routing?.parallelBase??null,writerCapacity:s.routing?.writerCapacity??null,
    ...(s.privateScratch?{testStorage:{
      evidence:s.projectReview?.workflow?.traceCommands?'bound-steps':'status-only',
      receipt:'workspaceId 只标识只读输入目录。scratchId 是实际核准的独占临时目录标识。不同岗不得复用同一 scratchId。status-only 只核对运行状态，不提供原始命令及输出。bound-steps 仅按实际授权转交运行证据。',
      roles:s.tasks.map(t=>t.id),policy:'每个执行和复核岗位启动前创建单独 TMPDIR，仅该目录可写，源码只读。仅供合成测试，退出清理。规划和项目审查不运行测试。禁止联网和岗位另派助手。原文若禁止临时写入仍然有效。',
      enforcement:'固定探针验证临时写入和只读保护。实际线程必须返回对应隔离配置、唯一写入目录、禁网和禁止授权的回执，核对失败不会交付任务。能力不是已通过测试的证据。'
    }}:{}),
    parallelLimit:s.parallelLimit??null,handoffs,...(textComparison?{textComparison}:{}),...(correction?{correction}:{}),
    ...(s.projectReview?.workflow&&s.mode==='workspace-write'?{reviewStorage:{
      index:'private temporary GIT_INDEX_FILE',objects:'private temporary GIT_OBJECT_DIRECTORY',
      baseline:'原对象库仅作只读备用来源。各岗在本次运行区独立登记 Git 工作树，登记只写入该岗私有的管理目录。差异和快照在临时对象库构建，用后删除。手动合回单独授权。'
    }}:{}),
    ...(handoffs.some(h=>h.kind==='combined')?{jointSnapshot:{
      construction:'仅同一基线且未合回的工作树差异。临时独立 Git 索引读取基线，在该索引上应用不相交的补丁，生成树对象并导出独立只读快照。不会合并分支、更新工作区或提交。',
      verification:'比较基线、联合树、各岗文件范围和差异摘要。复核及交付时重新验证。不能据此声明成员的执行已通过。'
    }}:{}),
    ...(s.projectReview?.workflow?{obligations:obligations(s),transfers:s.tasks.map(t=>transfer(s,t))}:s.privateScratch?{obligations:obligations(s)}:{}),
    dispatch:{actor:"engine",members:s.tasks.map(t=>({id:t.id,after:t.dependencies||[]})),
      reports:"每条依赖由引擎在下游启动时注入上游结果，不依赖工蜂发信或再派工。",
      ...(s.privateScratch?{communication:{
        noMail:s.projectReview?.workflow?.noMail===true,
        rules:'原文和岗位权限始终生效。以下仅列引擎侧主动发信的收件人限制，不构成发信要求或授权。空数组不能主动发信。依赖报告由引擎自动交付，非成员主动发送。禁止外部联网不影响本地依赖交接。',
        allowedTargets:s.tasks.map(t=>{
          const peers=s.projectReview?.workflow?.noMail?new Set():manualTargets(s,t);
          return {member:t.id,targets:peers?[...peers]:'受原目标、工具和现有权限限制'};
        })
      }}:{}),
      limits:"如果原要求限制成员通信，限制只适用于对应主体。若原文明示禁止引擎交接则必须保留冲突。"}};
}

// Raw command strings, outputs and paths must never enter durable telemetry.
// Recognize direct, successful reads of named originals, never infer a read
// from a reference in an arbitrary script or from a worker's own claim.
const pending=new WeakMap();

// A routing declaration does not prove delivery. Bind the actual submitted
// text to this turn and its dependency versions. Do not retain raw inputs.
function transferBinding(s,t){
  const route=transfer(s,t);
  const versions=route.results.map(id=>{
    const from=s.tasks.find(x=>x.id===id);
    if(from?.status!=='done'||!from.turn||!from.thread||from.projectTrace?.turn!==from.turn)
      throw Error('上游交接版本未就绪 '+id);
    return {member:id,turn:from.turn,result:stamp(from.result),version:stamp([
      from.thread,from.verdict,from.snapshot?.revision,from.projectTrace])};
  });
  const priorAttempts=attemptRefs(s,route.priorAttempts||[]);
  return {recipient:t.id,...(priorAttempts.length?{priorAttempts}:{}),source:s.projectStamp,thread:t.thread,revision:t.snapshot?.revision,
    results:route.results,receipts:route.receipts,steps:route.steps,versions};
}
const tracksInput=(s,t)=>s.projectReview?.workflow&&s.planner!==t&&t.dependencies?.length;
function payload(items){
  return stamp(items.map(x=>[x.text??null,x.url??x.imageUrl??null]));
}
export function stageTransfer(s,t,input,context,reports,channel){
  if(!tracksInput(s,t))return;
  const cache=pending.get(t),late=!!t.checkEvidence?.discovery;
  if(!cache||cache.delivery||!t.thread||channel!==(late?'swarm_requirements':'turn/start')||
    late&&(!t.checkEvidence.discovery.questions||t.projectTrace?.turn!==t.turn))
    throw Error('交接顺序或对象不符');
  const binding=transferBinding(s,t);
  const first=input[0]?.text;
  const {text,data}=context;
  let cursor=0;
  if(!data||!text?.endsWith(JSON.stringify(data))||!first?.endsWith(text)||binding.results.length!==reports.length||
    !reports.every((r,i)=>{
      if(r.member!==binding.results[i]||!r.text)return false;
      const at=first.indexOf(r.text,cursor);
      cursor=at+r.text.length;
      return at>=0&&cursor<=first.length-text.length;
    }))
    throw Error('交接缺少上游答复');
  const get=id=>s.tasks.find(x=>x.id===id);
  const upstream=binding.receipts.map(id=>proof(s,get(id)));
  const steps=s.projectReview.workflow.traceCommands?binding.steps.flatMap(id=>observations(s,get(id))):[];
  if(stamp(data.upstream)!==stamp(upstream)||stamp(data.steps??[])!==stamp(steps))
    throw Error('交接缺少执行回执或步骤');
  const prior=attemptDetails(s,transfer(s,t).priorAttempts||[]);
  if(stamp(data.priorAttempts??[])!==stamp(prior))throw Error('历史执行交接缺失或变化');
  cache.delivery={...binding,channel,payload:payload(input),bytes:Buffer.byteLength(first),
    stepCount:steps.length};
}
// Registration responses travel through the tool channel, not turn/start.
export function confirmDisclosure(s,t,contentItems){
  if(!tracksInput(s,t))return;
  const cache=pending.get(t);
  if(!cache?.delivery||cache.sent||cache.delivery.channel!=='swarm_requirements'||
    cache.delivery.payload!==payload(contentItems)||t.projectTrace?.turn!==t.turn)
    throw Error('登记后交接未确认');
  cache.sent=true;
}
function closeTransfer(s,t,log){
  if(!tracksInput(s,t))return;
  const cache=pending.get(t),delivery=cache?.delivery;
  if(!delivery||delivery.thread!==t.thread||!log.end||
    (delivery.channel==='swarm_requirements'&&(!cache.sent||!log.actions?.some(x=>x.kind==='swarm_requirements')))){
    log.incomplete=true;return;
  }
  const row={...delivery,turn:t.turn};
  log.handoff={...row,stamp:stamp(row)};
}
export function verifyTransfer(s,t){
  if(!tracksInput(s,t))return;
  const r=t.projectTrace,{stamp:signature,...body}=r?.handoff||{};
  const {channel,payload:hash,bytes,stepCount,turn,...binding}=body;
  if(!r?.end||r.incomplete||r.turn!==turn||turn!==t.turn||!turn||
    channel!==(t.checkEvidence?.discovery?'swarm_requirements':'turn/start')||
    !Number.isSafeInteger(bytes)||bytes<1||!Number.isSafeInteger(stepCount)||stepCount<0||
    !/^[a-f0-9]{64}$/.test(hash)||stamp(body)!==signature||
    stamp(binding)!==stamp(transferBinding(s,t)))throw Error('依赖交接回执缺失或已变化 '+t.id);
}

export function prepareTrace(t,cwd,files,policy){
  const originals=new Map();
  for(const {file,text} of files){
    originals.set(file,digest(text));
  }
  pending.set(t,{cwd,policy,originals,items:new Map(),edits:new Map()});
  delete t.projectTrace;
}
function directRead(item,cache){
  if(!cache||cache.cwd!==item.cwd||typeof item.command!=='string')return;
  const shell=item.command.match(/^\/(?:usr\/)?bin\/(?:zsh|bash|sh) -c '([^'\n]+)'$/);
  const raw=shell?.[1]??item.command;
  const name=raw.match(/^(?:\/bin\/)?cat (?:-- )?([A-Za-z0-9_][A-Za-z0-9_.\/-]*)$/)?.[1];
  return cache.originals.has(name)?name:undefined;
}
// The patch tool and command runner have separate start/completion events.
// Only keep operation types and offsets into the locked output list. Do not
// persist paths, diff text or service messages from a patch.
function editTargets(s,t,cache,changes){
  const write=control(s,t)?.write;
  if(!cache||s.mode!=='workspace-write'||t.workspace!=='worktree'||t.assignment!=='worker'||
     !write?.length||!Array.isArray(changes)||!changes.length||changes.length>256)return;
  const slot=raw=>{
    if(typeof raw!=='string'||!raw||raw.includes('\0')||raw.split(path.sep).includes('..'))return -1;
    const file=path.relative(cache.cwd,path.resolve(cache.cwd,raw));
    return write.indexOf(file);
  };
  const targets=[];
  for(const change of changes){
    const op=change?.kind?.type,index=slot(change?.path);
    if(index<0||!['add','update','delete'].includes(op))return;
    const move=change.kind.move_path??change.kind.movePath;
    const row={op,slot:index};
    if(move!=null){
      const to=slot(move);
      if(op!=='update'||to<0)return;
      row.to=to;
    }
    targets.push(row);
  }
  return targets;
}
function editEvent(s,t,method,item,cache,log,now){
  const key=digest(item.id),targets=editTargets(s,t,cache,item.changes);
  const previous=cache?.edits.get(key);
  if(method==='item/started'){
    log.other++;
    if(!cache||previous||cache.edits.size>=256){log.incomplete=true;return;}
    if(!targets&&item.changes?.length)log.violation=true;
    const edit={start:now,status:'inProgress',targets:targets||[]};
    cache.edits.set(key,edit);
    (log.actions??=[]).push({kind:'fileChange',id:key,edit});
  }else if(method==='item/completed'){
    if(!previous||previous.end!==undefined){log.incomplete=true;return;}
    previous.end=now;
    previous.status=['completed','failed','declined'].includes(item.status)?item.status:'unknown';
    if(previous.status!=='completed')log.incomplete=true;
    if(!targets||previous.targets.length&&stamp(previous.targets)!==stamp(targets))log.violation=true;
    else previous.targets=targets;
  }
}
export function traceProject(s,t,method,p,now){
  const turn=p.turnId||p.turn?.id;
  if(!s.projectReview||s.planner===t||!turn||t.turn!==turn)return;
  if(method==='turn/started'){
    if(t.projectTrace?.turn!==turn)t.projectTrace={turn,start:now,reads:[],commands:0,other:0,policy:pending.get(t)?.policy,executed:[],outcomes:[]};
    return;
  }
  const log=t.projectTrace;
  if(log?.turn!==turn||log.end!=null)return;
  if(method==='turn/completed'){
    if(p.turn.status==='completed'&&now>=log.start)log.end=now;
    if([...pending.get(t)?.items.values()||[]].some(x=>x.done===undefined))log.incomplete=true;
    if([...pending.get(t)?.edits.values()||[]].some(x=>x.status!=='completed'))log.incomplete=true;
    closeTransfer(s,t,log);
    pending.delete(t);
    return;
  }
  if(method==='item/commandExecution/outputDelta'&&s.projectReview.workflow?.traceCommands){
    const record=pending.get(t)?.items.get(p.itemId);
    if(!record||record.done!==undefined||typeof p.delta!=='string')log.incomplete=true;
    else if(p.delta.length)record.outputSeen=true;
    return;
  }
  const item=p.item,cache=pending.get(t);
  if(item?.type==='fileChange'&&s.projectReview.workflow?.traceCommands){
    if(method!=='item/started'&&method!=='item/completed')return;
    if(typeof item.id!=='string'||!item.id.trim()){log.incomplete=true;return;}
    editEvent(s,t,method,item,cache,log,now);return;
  }
  if(!item?.id||['agentMessage','reasoning','userMessage'].includes(item.type))return;
  if(method==='item/started'){
    if(item.type!=='commandExecution'){
      log.other++;
      if(control(s,t)){
        const kind=item.type==='dynamicToolCall'?item.tool:item.type;
        (log.actions??=[]).push({kind,id:digest(item.id)});
        if(!['dynamicToolCall','fileChange','plan'].includes(item.type))log.violation=true;
      }
      if(['collabAgentToolCall','webSearch'].includes(item.type)&&control(s,t))log.violation=true;
      return;
    }
    log.commands++;
    if(!cache||cache.items.size>=256||cache.items.has(item.id)){log.incomplete=true;return;}
    const check=control(s,t)?.checks.find(c=>matchesCommand(item.command,c));
    cache.items.set(item.id,{fingerprint:digest(item.command||""),name:directRead(item,cache),check,local:item.cwd===cache.cwd,at:now});
  }else if(method==='item/completed'&&item.type==='commandExecution'){
    const record=cache?.items.get(item.id);
    if(!record){log.incomplete=true;return;}
    const {name}=record;
    if(record.done===undefined)observe(s,t,item,record,cache.cwd);
    if(control(s,t)){
      if(record.fingerprint!==digest(item.command||''))log.incomplete=true;
      if(record.done===undefined)(log.actions??=[]).push({kind:record.check?'required check':name?'direct read':'other command',id:digest(item.id),fingerprint:record.fingerprint,start:record.at,end:now});
    }
    const match=!!name&&name===directRead(item,cache)&&item.status==='completed'&&item.exitCode===0&&
      typeof item.aggregatedOutput==='string'&&digest(item.aggregatedOutput)===cache.originals.get(name);
    if(record.done!==undefined&&record.done!==match)log.incomplete=true;
    const ack=JSON.stringify([item.status,item.exitCode,typeof item.aggregatedOutput,
      typeof item.aggregatedOutput==='string'?digest(item.aggregatedOutput):null,item.cwd===cache.cwd,record.check?matchesCommand(item.command,record.check):null]);
    if(record.done!==undefined){if(record.ack!==ack)log.incomplete=true;return;}
    record.ack=ack;record.done=match;
    const local=record.local&&item.cwd===cache.cwd;
    const ok=local&&item.status==='completed'&&item.exitCode===0&&now>=record.at;
    if(record.check){
      if(ok&&matchesCommand(item.command,record.check))log.executed.push(record.check);
      else if(s.projectReview.workflow?.singlePass===false&&(t.checkKind==='combined'||
        t.assignment==='worker'&&t.workspace==='worktree')&&local&&now>=record.at&&
        item.status==='failed'&&Number.isSafeInteger(item.exitCode)&&item.exitCode>0&&item.exitCode<126&&
        matchesCommand(item.command,record.check)){
        // An observed, negative result is complete evidence of rejection,
        // never a successful check and never an authorization to rerun.
        (log.rejectedChecks??=[]).push(record.check);
      }else log.incomplete=true;
    }
    const failure=!ok&&typeof item.command==='string'?commandInfo(item.command,item):undefined;
    log.outcomes.push({local,success:ok,durationMs:item.durationMs??null,check:record.check,
      ...(failure?{diagnostic:failure.diagnostic,category:failure.failure}:{} )});
    if(match&&!log.reads.includes(name))log.reads.push(name);
  }
}
export function proof(s,t){
  const log=t.projectTrace?.turn===t.turn?t.projectTrace:null;
  return {member:t.id,model:t.effectiveModel,effort:t.effort,turn:t.turn,
    sandboxRequested:t.workspace==='read-only'?'read-only':s.mode,
    handoff:log?.handoff,lineChecks:log?.lineChecks,steps:log?.steps,actions:log?.actions||[],policy:log?.policy,executed:log?.executed||[],outcomes:log?.outcomes,sourceReceipt:log?.sourceReceipt,violation:log?.violation,
    start:log?.start,end:log?.end,reads:log?.incomplete?[]:log?.reads||[],commands:log?.commands,otherTools:log?.other,
    incomplete:!!log?.incomplete||!Number.isSafeInteger(log?.start)||!Number.isSafeInteger(log?.end)||log.end<log.start,mail:(s.messages||[]).filter(m=>m.from===t.id||m.to===t.id).length,
    base:t.worktree?.base,privateRegistry:log?.policy?.registry,storage:t.snapshot?.storage,parts:t.snapshot?.parts,comparison:t.snapshot?.comparison};
}

// These declarations impose additional verification obligations. Neither a
// declaration nor a model reply can grant file, network or shell permission.
import path from 'node:path';
import {matchesCommand} from './review-state.js';
export function control(s,t){
  return s.projectReview?.controls?.find(c=>c.member===t.id);
}
const uniqueStrings=xs=>Array.isArray(xs)&&xs.every(x=>typeof x==='string'&&!!x.trim())&&new Set(xs).size===xs.length;
export function controls(s,bind=false){
  const cfg=s.projectReview;
  if(!cfg||!Object.hasOwn(cfg,'controls'))return;
  const rows=cfg.controls;
  if(!Array.isArray(rows)||!rows.length||!uniqueStrings(rows.map(c=>c?.member)))throw Error('项目证据岗位缺失或重复');
  const seen=new Set();
  for(const c of rows){
    if(Object.keys(c).sort().join(',')!=='checks,member,read,write'||!uniqueStrings(c.read)||!uniqueStrings(c.write)||
       !uniqueStrings(c.checks)||c.read.some(n=>!cfg.files.includes(n))||
       c.checks.some(cmd=>cmd.length>256||!s.goal.includes(cmd)||!/^[a-zA-Z][\w-]*(?: [a-zA-Z0-9_./-]+)*$/.test(cmd)))
      throw Error('项目核对须绑定原件和原目标中的明确命令');
    for(const file of c.write){
      const id=file.normalize('NFD').toLowerCase();
      if(s.mode!=='workspace-write'||path.isAbsolute(file)||path.normalize(file)!==file||
        file.split('/').some(x=>!x||x.startsWith('.')||x==='work'||x==='node_modules')||seen.has(id))throw Error('项目交付越界或冲突');
      seen.add(id);
    }
    if(bind){
      const t=s.tasks.find(t=>t.id===c.member);
      if(!t||c.write.length&&!(t.workspace==='worktree'&&t.assignment==='worker')||
         !c.write.length&&s.mode==='workspace-write'&&t.workspace!=='read-only')throw Error('核对清单与实际工作区不一致 '+c.member);
    }
  }
  policy(s,bind);
  if(bind&&rows.length!==s.tasks.length)throw Error('有未绑定的岗位');
}
export function confirmPolicy(s,t,cwd,reply,reviewTmp=false){
  const p=reply?.sandbox;
  const writer=t.workspace==='worktree'&&s.mode==='workspace-write';
  // reviewTmp is set only after prepareEnvironment.check validated its
  // one private scratch root against the actual thread/start reply.
  const root=t.worktree?.path;
  const scoped=!writer||root&&s.runDir&&root===path.join(s.runDir,'worktrees',t.id)&&
    root!==s.cwd&&(cwd===root||cwd.startsWith(root+path.sep));
  const valid=scoped&&reply?.cwd===cwd&&p?.networkAccess===false&&reply.approvalPolicy==='never'&&
    (writer?p.type==='workspaceWrite'&&p.excludeTmpdirEnvVar===true&&p.excludeSlashTmp===true&&
      Array.isArray(p.writableRoots)&&p.writableRoots.every(q=>q===cwd):
      p.type==='readOnly'||reviewTmp&&p.type==='workspaceWrite');
  if(!valid){
    if(s.workspaceOnly||s.projectReview?.controls)throw Error('服务实际隔离边界不符合项目要求');
    return;
  }
  return {networkAccess:false,approval:'never',workspace:writer?'private worktree':reviewTmp?'read-only snapshot + private scratch':'read-only',
    cwdConfirmed:true,workspaceId:digest(cwd),owner:t.id};
}
// Only compare this reader's authorized originals. A changed file is not
// automatically an error: the reviewer judges the permitted edit.
function compareOriginals(s,t,rows,cwd){
  if(!s.projectReview?.workflow||!t.snapshot)return;
  const dir=snapshotCwd(s,t);
  if(cwd!==undefined&&dir!==cwd)throw Error('原件与快照执行目录不符');
  return compareBytes(dir,rows);
}
function compareBytes(dir,rows){
  return rows.map(({file,text})=>{
    const target=path.resolve(dir,file);
    if(path.relative(dir,target)!==file||file.split('/').some(x=>!x||x.startsWith('.')))
      throw Error('原件与快照路径不符');
    const st=fs.lstatSync(target,{throwIfNoEntry:false});
    if(!st)return {file,missing:true};
    if(!st.isFile()||st.nlink!==1||fs.realpathSync(target)!==target||st.size>16*1024*1024)
      throw Error('无法核实原件与快照的字节');
    const bytes=fs.readFileSync(target,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW});
    const original=Buffer.from(text);
    return {file,originalBytes:original.length,originalSha256:digest(original),
      snapshotBytes:bytes.length,snapshotSha256:digest(bytes),identical:original.equals(bytes),
      originalPrefix:original.equals(bytes.subarray(0,original.length))};
  });
}
// A diagnostic, never an acceptance or a substitute for running the
// requested checks. Re-evaluate on every call; never persist file bodies.
export function inspectChanges(s,t,files){
  const c=control(s,t),cache=pending.get(t),r=t.projectTrace;
  if(!s.projectReview?.workflow||s.mode!=='workspace-write'||t.workspace!=='worktree'||
    !t.worktree?.registry||t.assignment!=='worker'||!c?.write.length||!cache||
    !t.turn||r?.turn!==t.turn||t.status!=='running'||r.end!=null||s.paused||
    !(cache.cwd===t.worktree.path||cache.cwd.startsWith(t.worktree.path+path.sep)))
    throw Error('只允许本轮已绑定的开发岗核对');
  if(c.read.length&&(!r.sourceReceipt||r.sourceReceipt.turn!==t.turn||r.sourceReceipt.stamp!==s.projectStamp))
    throw Error('请先核对本轮原件');
  const rows=c.read.map(file=>{
    const row=files.find(x=>x.file===file);
    if(!row||cache.originals.get(file)!==digest(row.text))throw Error('原件已变化');
    return row;
  });
  const owner=projectOwnership(s,t,projectDiff(s,t));
  if(owner.files.some(file=>!c.write.includes(file)))throw Error('存在超出本人范围的变化');
  return {member:t.id,revision:owner.revision,changed:owner.files,
    pending:c.write.filter(name=>!owner.files.includes(name)),comparison:compareBytes(cache.cwd,rows)};
}
// The same worktree, read receipt and owner checks as swarm_changes.
// This does not add a successful command to the worker's evidence.
export function compareLines(s,t,files,args){
  const status=inspectChanges(s,t,files),r=t.projectTrace;
  const dir=pending.get(t).cwd;
  if((r.lineChecks?.length||0)>=64||r.policy?.workspaceId!==digest(dir)||taskCwd(s,t)!==dir)
    throw Error('文本回读超出授权范围');
  confirmCopies(s,t,control(s,t),dir,files,args?.file);
  const item=matchLines(s,t,control(s,t),dir,args,status);
  (r.lineChecks??=[]).push(item);
  return item;
}
// This is a property of the original text. A quoted field may span lines,
// and a header, separator or blank line need not be a data record.
function physicalLines(text){
  let count=0;
  for(const _ of text.matchAll(/\r\n|[\r\n]/gu))count++;
  return count+Number(!!text&&!/[\r\n]$/u.test(text));
}
// Measurements come from decoded, byte-preserving UTF-8 inputs, never
// from the length of their JSON encoding or a worker's report.
function measure({file,text},detailed){
  return {file,sha256:digest(text),bytes:Buffer.byteLength(text),
    ...(detailed?{physicalLines:physicalLines(text)}:{})};
}
function sameReceipt(m,r,detailed){
  return r?.file===m.file&&m.sha256===r.sha256&&m.bytes===r.bytes&&
    (!detailed||m.physicalLines===r.physicalLines);
}
// Called only after verifiedDelivery has checked the real snapshot for
// each role. Keep measured identity separate from semantic correctness.
export function verifiedSources(s,files){
  return files.map(input=>{
    const m=measure(input,true),readBy=[],verifiedCopies=[];
    for(const t of s.tasks){
      const r=t.projectTrace?.sourceReceipt;
      const mention=r?.files?.find(x=>x.file===m.file);
      if(!mention)continue;
      if(r.member!==t.id||r.turn!==t.turn||r.stamp!==s.projectStamp||!sameReceipt(m,mention,true))
        throw Error('原件票据无法绑定到当前交付 '+t.id);
      readBy.push(t.id);
      const v=r.comparison?.find(x=>x.file===m.file);
      if(!v)continue;
      if(v.missing){verifiedCopies.push({member:t.id,state:'missing'});continue;}
      if(v.originalBytes!==m.bytes||v.originalSha256!==m.sha256||
         v.identical!==(v.snapshotBytes===m.bytes&&v.snapshotSha256===m.sha256)||
         v.identical&&!v.originalPrefix||v.originalPrefix&&!v.identical&&v.snapshotBytes<=m.bytes)
        throw Error('原件与快照的度量不一致 '+t.id);
      verifiedCopies.push({member:t.id,bytes:v.snapshotBytes,
        state:v.identical?'identical':v.originalPrefix?'appended':'different'});
    }
    return {...m,readBy,verifiedCopies,text:input.text};
  });
}
export function recordRead(s,t,files){
  const c=control(s,t),log=t.projectTrace,cache=pending.get(t);
  if(!c||!cache||!t.turn||log?.turn!==t.turn||t.status!=='running'||log.end!=null||s.paused||
     t.checkEvidence?.discovery&&!t.checkEvidence.discovery.questions)throw Error('只允许在独立登记后的有效主轮次读取');
  if(log.sourceReceipt&&s.projectReview?.workflow?.singlePass){log.violation=true;throw Error('已经交付原件，禁止重复读取留痕');}
  const rows=c.read.map(file=>{
    const row=files.find(x=>x.file===file);
    if(!row||cache.originals.get(file)!==digest(row.text))throw Error('未能核实指定原件');
    return row;
  });
  const comparison=compareOriginals(s,t,rows,cache.cwd);
  const measured=!!s.projectReview.workflow;
  const receipts=rows.map(row=>measure(row,measured));
  const copies=frozenCopies(s,rows,t.id);
  const originals=rows.map((row,i)=>{
    const outputCopies=copies.filter(x=>x.source===row.file).map(({source,...rest})=>rest);
    return {...row,...(comparison?{comparison:comparison[i]}:{}),...(outputCopies.length?{outputCopies}:{})};
  });
  let response=JSON.stringify(originals);
  if(Buffer.byteLength(response)>256*1024)throw Error('原件无法完整返回');
  if(measured){
    const annotated=JSON.stringify(originals.map((row,i)=>({...row,bytes:receipts[i].bytes,physicalLines:receipts[i].physicalLines})));
    if(Buffer.byteLength(annotated)<=256*1024)response=annotated;
  }
  log.sourceReceipt={turn:t.turn,member:t.id,stamp:s.projectStamp,...(comparison?{comparison}:{}),files:receipts};
  for(const r of rows)if(!log.reads.includes(r.file))log.reads.push(r.file);
  return response;
}
function controlEvidence(s,t,observed,originals){
  const c=control(s,t);
  if(!c)return;
  if(observed.policy?.profile){
    const actions=observed.actions;
    if(actions.length!==observed.commands+observed.otherTools||observed.commands!==observed.outcomes.length||
       new Set(actions.map(x=>x.id)).size!==actions.length)throw Error('操作记录不完整或重复 '+t.id);
  }
  if(!observed.policy?.cwdConfirmed||observed.policy.owner!==t.id||observed.policy.networkAccess!==false||
     observed.policy.approval!=='never'||observed.incomplete||observed.violation)throw Error('缺少有效的执行隔离记录 '+t.id);
  if(s.projectReview.workflow&&t.workspace==='worktree'){
    const reg=registryEvidence(s,t);
    if(reg.workspaceId!==observed.policy.workspaceId||stamp(reg)!==stamp(observed.policy.registry))
      throw Error('登记身份与实际工作区不符 '+t.id);
  }
  if(s.projectReview.copies?.some(r=>r.member===t.id)){
    if(!t.worktree?.registry||t.workspace!=='worktree')throw Error('原件复制岗位不符');
    confirmCopies(s,t,c,taskCwd(s,t),originals);
  }
  if(observed.lineChecks||observed.actions?.some(x=>x.kind==='swarm_check_lines')){
    if(!t.worktree?.registry||t.workspace!=='worktree')throw Error('文本回读来源不符');
    verifyLines(s,t,c,taskCwd(s,t),observed);
  }
  if(readView(s,t)&&s.runDir&&observed.policy?.profile){
    const dir=verifyDirectory(s,t,originals,readerRoot(s,t));
    if(digest(dir)!==observed.policy.workspaceId)throw Error('资料岗位与只读目录不符');
  }
  if(c.read.some(file=>!observed.reads.includes(file)))throw Error('缺少指定原件读取证据 '+t.id);
  if(c.read.length){
    const receipt=observed.sourceReceipt;
    if(receipt?.member!==t.id||receipt.turn!==t.turn||receipt.stamp!==s.projectStamp||
       receipt.files?.length!==c.read.length||c.read.some((file,i)=>{
         const r=originals.find(x=>x.file===file),v=receipt.files[i];
         return !r||!sameReceipt(measure(r,!!s.projectReview.workflow),v,!!s.projectReview.workflow);
       }))throw Error('原件读取回执与岗位、版本或轮次不符 '+t.id);
    if(s.projectReview?.workflow&&t.snapshot){
      const rows=c.read.map(file=>originals.find(x=>x.file===file));
      if(JSON.stringify(receipt.comparison)!==JSON.stringify(compareOriginals(s,t,rows)))
        throw Error('原件与快照比较记录已变化 '+t.id);
    }
  }
  return c;
}
export function verifyRejected(s,t,files){
  const observed=proof(s,t),c=controlEvidence(s,t,observed,files);
  verifyTransfer(s,t);
  const failed=t.projectTrace?.rejectedChecks;
  if(t.assignment==='worker'){
    const patch=projectDiff(s,t),owner=projectOwnership(s,t,patch);
    if(!patch.diff||patch.diff.includes('GIT binary patch')||!c?.write?.length||c.write.length!==owner.files.length||
      owner.files.some(x=>!c.write.includes(x)))throw Error('失败检查未绑定到本人交付范围');
  }else if(t.checkKind!=='combined'||c?.write?.length)throw Error('失败检查来源无效');
  if(!c||failed?.length!==1||observed.executed.length+1!==c.checks.length||
     c.checks.some(cmd=>[...observed.executed,...failed].filter(x=>x===cmd).length!==1))
    throw Error('联合检查未完整执行或失败来源不唯一');
  return rejectedCheck(s,t,failed[0]);
}
export function verifyControl(s,t,observed,changed=[],originals=[]){
  const c=controlEvidence(s,t,observed,originals);
  if(!c)return;
  if(c.checks.some(cmd=>observed.executed.filter(x=>x===cmd).length!==1))throw Error('缺少唯一成功的指定命令 '+t.id);
  if(changed.length!==c.write.length||changed.some(n=>!c.write.includes(n)))throw Error('实际改动与分岗范围不一致 '+t.id);
}

// A reader cannot be given directory-wide access to a caller's workspace.
// Use the same verified originals as the dynamic read tool. Reject changes,
// extra files and links on reuse, including at final verification.
const assignedReader=(s,t)=>s.operationGrants?.scope==='assigned'&&t!==s.planner&&s.tasks.includes(t);
const copiesFor=(s,t)=>s.operationGrants.inputs.filter(r=>r.member===t.id).map(r=>source(s,r));
const readList=(s,t)=>assignedReader(s,t)?
    s.operationGrants.inputs.filter(r=>r.member===t.id).map(r=>r.file):control(s,t).read;
function readView(s,t){
  return (assignedReader(s,t)||control(s,t))&&t.workspace!=='worktree'&&!t.reviewOf&&t.checkKind!=='combined';
}
function originalPath(cwd,file){
  if(!file||path.relative(cwd,path.resolve(cwd,file))!==file||
     file.split(path.sep).some(n=>!n||n.startsWith('.')||n==='work'||n==='node_modules'))
    throw Error('岗位原件路径越界');
  return path.join(cwd,file);
}
function readerRoot(s,t){
  const version=assignedReader(s,t)?s.contractVersion:s.projectStamp;
  if(!readView(s,t)||!version||!s.runDir?.startsWith(path.join(s.cwd,'work')+path.sep)||
     fs.realpathSync(s.runDir)!==s.runDir)throw Error('资料目录未绑定');
  return path.join(s.runDir,'inputs-'+stamp([t.id,version,readList(s,t)]).slice(0,32));
}
export function verifyDirectory(s,t,rows,dir){
  if(dir!==readerRoot(s,t)||!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir)
    throw Error('只读原件目录不符');
  const files=new Map(readList(s,t).map(file=>[originalPath(dir,file),rows.find(r=>r.file===file)]));
  const parents=new Set();
  for(const file of files.keys())for(let p=path.dirname(file);p!==dir;p=path.dirname(p))parents.add(p);
  const visit=folder=>{
    for(const name of fs.readdirSync(folder)){
      const p=path.join(folder,name),st=fs.lstatSync(p);
      if(st.isDirectory()&&parents.has(p)){visit(p);continue;}
      const row=files.get(p);
      if(!row||!st.isFile()||st.nlink!==1||st.size!==Buffer.byteLength(row.text)||
         !fs.readFileSync(p,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW}).equals(Buffer.from(row.text)))
        throw Error('只读原件副本已变化');
      files.delete(p);
    }
  };
  visit(dir);
  if(files.size)throw Error('只读原件副本缺失');
  return dir;
}
// A complete history removal may discard only byte-identical, known inputs.
// Never discover delete targets by walking arbitrary directory contents.
export function verifiedInputCopies(s,rows){
  return s.tasks.filter(t=>readView(s,t)).flatMap(t=>{
    const root=readerRoot(s,t);
    if(assignedReader(s,t)){
      if(!fs.lstatSync(root,{throwIfNoEntry:false})&&!s.workspaceReceipts?.some(r=>r.owner===t.id)&&!t.thread)return [];
      rows=copiesFor(s,t);
    }
    const dir=verifyDirectory(s,t,rows,root);
    return [{dir,files:readList(s,t).map(file=>originalPath(dir,file))}];
  });
}
export function verifyAssignedCopies(s){
  if(s.operationGrants?.scope!=='assigned'||!s.runDir||!s.tasks.length)return;
  const receipts=s.workspaceReceipts||[];
  if(!receipts.length&&!s.tasks.some(t=>t.thread))return;
  for(const item of receipts){
    const role=s.tasks.find(t=>t.id===item.owner);
    if(!role||item.workspaceId!==digest(readerRoot(s,role)))throw Error('原件目录与岗位回执不符');
  }
  for(const t of s.tasks){
    if(t.thread&&!receipts.some(r=>r.owner===t.id&&r.thread===t.thread))
      throw Error('缺少本轮原件目录回执');
  }
  verifiedInputCopies(s);
}
export function readerDirectory(s,t,rows){
  const dir=readerRoot(s,t);
  if(!fs.lstatSync(dir,{throwIfNoEntry:false})){
    if(assignedReader(s,t)&&(t.thread||s.workspaceReceipts?.some(r=>r.owner===t.id)))throw Error('已使用的材料目录缺失');
    fs.mkdirSync(dir,{mode:0o700});
    for(const file of readList(s,t)){
      const p=originalPath(dir,file),row=rows.find(x=>x.file===file);
      if(!row)throw Error('缺少已授权的原件');
      fs.mkdirSync(path.dirname(p),{mode:0o700,recursive:true});
      if(fs.realpathSync(path.dirname(p))!==path.dirname(p))throw Error('只读原件目录含链接');
      fs.writeFileSync(p,row.text,{flag:'wx',mode:0o400});
    }
  }
  return verifyDirectory(s,t,rows,dir);
}
export function roleDirectory(s,t,cwd,originals){
  if(!readView(s,t)||cwd!==s.cwd)return cwd;
  return readerDirectory(s,t,assignedReader(s,t)?copiesFor(s,t):originals(s));
}
// A restricted member cannot use external skills. Keep discovery if a
// project may supply its own. Check only directory entries, never walk links.
function localSkills(root){
  try{
    return ['.agents','.codex'].some(name=>fs.lstatSync(path.join(root,name),{throwIfNoEntry:false}));
  }catch{return true;}
}
const memoryOptions=()=>({memories:{use_memories:false,generate_memories:false}});
// These are per-thread overrides, not a permission boundary. In particular
// a read-only task can still need a shell to check data or run tests.
export function sessionOptions({config={},local=false,noShell=false,roots=[]}={}){
  const options={...config,...memoryOptions(),allow_login_shell:false};
  if(local||noShell)options.features={...config.features,multi_agent:false};
  if(local){
    options.features.apps=false;
    options.web_search='disabled';
    if(!roots.some(localSkills))options.skills={...config.skills,include_instructions:false};
  }
  if(noShell)Object.assign(options.features,{shell_tool:false,unified_exec:false});
  return options;
}
// Pin the same system interpreter for preflight and the worker. Never
// derive a directory grant from a project, task, PATH entry or virtualenv.
export function executionRuntime(interpreter=process.env.CODEX_SWARM_PYTHON){
  const filesystem={':minimal':'read',[process.execPath]:'read'},env={};
  if(process.platform==='darwin'){
    filesystem['/System/Library/OpenSSL/openssl.cnf']='read';
    const m=/^(\/Library\/Frameworks\/Python\.framework\/Versions\/(3\.\d+))\/bin\/python3(?:\.\d+)?$/u.exec(interpreter||'');
    if(m){
      const [,base,version]=m,bin=path.join(base,'bin');
      const roots=[bin,base+'/Python',base+'/lib/python'+version,base+'/Resources/Python.app'];
      const executable=bin+'/python'+version;
      if(roots.every(p=>fs.existsSync(p)&&fs.realpathSync(p)===p&&fs.statSync(p).uid===0)&&
        [interpreter,bin+'/python3'].every(p=>fs.existsSync(p)&&fs.realpathSync(p)===executable)&&
        fs.statSync(executable).uid===0){
        for(const p of roots)filesystem[p]='read';
        Object.assign(env,{PATH:[bin,process.env.PATH||'/usr/bin:/bin'].join(path.delimiter),
          PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:''});
      }
    }
  }
  return {filesystem,env};
}
// Grant only the runtime and the assigned read surface. In particular a
// scratch profile is not an authorization to inherit its root read access.
// A caller may request a directory boundary even without a project file
// inventory. Bind every start (including a restored letter) to its own
// resolved location before passing any user material to the service.
function bindLocal(s,t,cwd){
  if(fs.realpathSync.native(cwd)!==cwd||fs.realpathSync.native(s.runDir)!==s.runDir||
     fs.realpathSync.native(s.cwd)!==s.cwd||path.dirname(s.cwd)===s.cwd)
    throw Error('工作区路径包含链接或无效目录');
  if(t===s.planner){
    if(cwd!==s.cwd||t.workspace==='worktree')throw Error('规划工作区不符');
    return;
  }
  if(!s.tasks.includes(t))throw Error('工作区岗位已失效');
  if(assignedReader(s,t)){
    if(!s.workspaceOnly||s.mode!=='read-only'||!['inherit','read-only'].includes(t.workspace)||t.worktree||t.snapshot)
      throw Error('原件必须交付到本岗只读目录');
    verifyDirectory(s,t,copiesFor(s,t),cwd);
    return;
  }
  if(t.workspace==='worktree'){
    const root=path.join(s.runDir,'worktrees',t.id);
    if(path.basename(t.id)!==t.id||t.id==='.'||t.id==='..'||s.mode!=='workspace-write'||
       t.assignment!=='worker'||t.reviewOf||t.checkKind||t.role==='verifier'||
       t.worktree?.path!==root||!(cwd===root||cwd.startsWith(root+path.sep)))
      throw Error('工作区限定要求独立工作树');
  }else if(t.reviewOf||t.checkKind==='combined'){
    if(t.workspace!=='read-only'||!/^snapshot-[a-zA-Z0-9_-]+$/u.test(t.snapshot?.key||'')||
       cwd!==path.join(s.runDir,t.snapshot.key))
      throw Error('验收工作区与快照不符');
  }else if(cwd!==s.cwd||s.mode==='workspace-write'&&t.workspace!=='read-only'){
    throw Error('工作区限定不允许共享写入或跨目录执行');
  }
}
export function boundary(s,t,cwd,config={}){
  const binding=control(s,t);
  if(!binding&&!s.workspaceOnly)return config;
  if(!binding)bindLocal(s,t,cwd);
  const writer=t.workspace==='worktree',store=path.join(s.cwd,'work');
  if(!s.runDir?.startsWith(store+path.sep)||path.resolve(cwd)!==cwd||
    (cwd!==s.cwd&&!cwd.startsWith(s.runDir+path.sep))||writer&&cwd===s.cwd)
    throw Error('无法绑定执行目录');
  if(readView(s,t)&&s.projectStamp&&cwd!==readerRoot(s,t))
    throw Error('资料岗位只能使用已绑定的只读目录');
  const base=config.permissions?.[config.default_permissions];
  const runtime=executionRuntime();
  const filesystem={...runtime.filesystem,[store]:'none',
    [path.join(s.cwd,'.git')]:'none',[path.join(cwd,'.git')]:'none'};
  if(Object.keys(runtime.env).length){
    const shell=config.shell_environment_policy||{};
    config={...config,shell_environment_policy:{...shell,set:{...shell.set,...runtime.env}}};
  }
  if(cwd!==s.cwd)filesystem[cwd]=writer?'write':'read';
  else if(binding)for(const file of binding.read||[])filesystem[originalPath(cwd,file)]='read';
  else if(s.operationGrants?.scope!=='assigned')filesystem[cwd]='read';
  const tmp=config.shell_environment_policy?.set?.TMPDIR;
  if(tmp&&base?.filesystem?.[tmp]==='write'){
    if(!path.isAbsolute(tmp)||path.resolve(tmp)!==tmp||path.basename(tmp)!=='tmp'||
       !path.basename(path.dirname(tmp)).startsWith('swarm-verify-'))throw Error('验收临时目录无效');
    filesystem[tmp]='write';
  }
  const name='role_'+digest(JSON.stringify([t.id,filesystem])).slice(0,20);
  // Avoid resolving module parents through a denied store. No parent
  // directory is made readable; the original command remains unchanged.
  // A writer's self-check and a downstream check import from separate
  // checkouts under the same denied ancestor. Apply the same Node resolver
  // settings to each nested role, independently of its mandatory commands.
  if(cwd!==s.cwd&&(s.workspaceOnly||s.projectReview?.workflow||binding.checks.some(cmd=>cmd.split(' ')[0]==='node'))){
    const shell=config.shell_environment_policy||{};
    config={...config,shell_environment_policy:{...shell,set:{...shell.set,
      NODE_OPTIONS:'--preserve-symlinks-main --preserve-symlinks'}}};
  }
  return {...config,...memoryOptions(),default_permissions:name,permissions:{[name]:{filesystem,network:{enabled:false}}},
    features:{...config.features,multi_agent:false}};
}
// Presence is scoped to declared outputs only. Do not list directories,
// read contents or follow links during startup.
export function outputInventory(s,t,cwd){
  if(!s.projectReview?.workflow||t.workspace!=='worktree')return;
  const reg=registryEvidence(s,t);
  if(reg.workspaceId!==digest(cwd))throw Error('登记位置与实际执行目录不符');
  return control(s,t).write.map(file=>{
    let current=cwd;
    const parts=file.split('/');
    for(const [i,name] of parts.entries()){
      if(!name||name.startsWith('.'))throw Error('交付文件名无效');
      current=path.join(current,name);
      const stat=fs.lstatSync(current,{throwIfNoEntry:false});
      if(!stat)return {file,state:'absent'};
      if(i===parts.length-1?(!stat.isFile()||stat.nlink!==1):!stat.isDirectory())
        throw Error('交付路径包含链接或非预期的文件');
    }
    return {file,state:'file'};
  });
}
export function initialOutputs(t){return pending.get(t)?.policy?.initialOutputs;}
export function confirmBoundary(s,t,cwd,reply,env){
  const policy=confirmPolicy(s,t,cwd,reply,!!env);
  if(!control(s,t)&&!s.workspaceOnly)return policy;
  const expected=boundary(s,t,cwd,env?.config).default_permissions;
  if(reply.activePermissionProfile?.id!==expected||reply.activePermissionProfile.extends!=null)
    throw Error('服务未确认项目岗位权限配置');
  if(s.privateScratch&&t!==s.planner){
    // Only fingerprint a directory the provider actually returned. The
    // profile name includes the role and cannot prove unique storage.
    const tmp=env?.config?.shell_environment_policy?.set?.TMPDIR;
    const p=reply.sandbox;
    if(!tmp||p.type!=='workspaceWrite'||p.excludeTmpdirEnvVar!==true||p.excludeSlashTmp!==true||
       p.writableRoots?.length!==1||p.writableRoots[0]!==tmp)
      throw Error('独立临时目录与线程回执不符');
    policy.scratchId=digest(tmp);
  }
  const writer=s.projectReview?.workflow&&t.workspace==='worktree';
  const registry=writer?registryEvidence(s,t):undefined;
  const initialOutputs=writer?outputInventory(s,t,cwd):undefined;
  return {...policy,...(writer?{registry,initialOutputs}:{}),profile:expected,denied:['unassigned files outside runtime and role scope','run store except own checkout','repository metadata'],
    delegation:'multi_agent disabled by profile request'};
}
