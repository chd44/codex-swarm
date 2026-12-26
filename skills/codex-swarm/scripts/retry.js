// Pure rules shared by the panel and the engine. Never execute a saved preview.
function activeTask(t){return ['starting','running','stopping'].includes(t.status);}
function chainOf(m){return m.chain||m.id;}
function reservedRechecks(tasks,excluded){
  return tasks.filter(t=>t.status==='queued'&&t.recheckReserved&&!excluded?.has(t.id)).length;
}

const handle=id=>id==='@plan'?'@coordinator':id==='@user'?'你':'@'+id;

// Live reasons come from the scheduler. A recorded frame may only have dependencies.
function waitInfo(t,{byId,blocked,pending:waitingFor},paused){
  if(t.status!=='queued')return null;
  const {kind,targets=[],mailTurns}=t.waiting||{};
  const reasons=[],names=ids=>ids.map(handle).join('、');
  const add=(code,ids,text)=>{
    const reason={kind:code,ids,text};
    if(code===kind)reasons.unshift(reason);
    else reasons.push(reason);
  };
  const auditText={projectBlocked:'项目复核受阻，已停止派工。请查看项目复核原因',projectReview:'正在核对项目分工与执行环境',projectClarify:'等待本人回答项目复核问题'}[kind];
  if(auditText)add(kind,[],auditText);
  else if(kind==='disconnected')add('schedule',[],'等待 Codex 重新连接');
  else{
    const deps=waitingFor?.(t)||[];
    const broken=kind==='blocked'?targets:deps.filter(id=>blocked.has(id));
    const pending=kind==='dependency'?targets:deps.filter(id=>!blocked.has(id));
    if(kind==='discarded')add('blocked',targets,'上游 '+names(targets)+' 的工作树已丢弃，需重跑或修改依赖');
    else if(broken.length)add('blocked',broken,'上游 '+names(broken)+' 没有完成，需先重跑');
    if(paused||kind==='paused')add('paused',[],'调度已暂停');
    if(pending.length)add('task',pending,'等 '+names(pending)+' 的任务完成');
  }
  if(!reasons.length){
    const why=kind||(t.waitingMail?.length?'mail':'slot');
    const ids=why==='mail'&&!targets.length?t.waitingMail||[]:targets,who=names(ids);
    const text={busy:'等 '+who+' 结束通信再复核',mail:'等 '+who+' 回信',workspace:'等 '+who+' 完成共享目录写入',
      review:ids.some(id=>byId.get(id)?.reviewRequired)?'请为 '+who+' 添加只读验收成员':'等 '+who+' 完成验收',
      budget:mailTurns?'处理回信还差 '+mailTurns+' 轮，请打开用量保护':'当前轮次预算不足，请核对复验预留和用量保护',
      rate:'服务限流，等待恢复派单',limit:'等待自设并发上限腾出位置'}[why];
    add(text?why:'schedule',ids,text||'等待调度');
  }
  return {kind:reasons[0].kind,reasons,text:reasons.map(r=>r.text).join('；')};
}

function recoveryAdvice(t,wait,delivery){
  if(t.status==='failed')return '执行失败 · '+(t.error||'未取得完整结果')+'。先核对记录和文件，再选择续做或重跑。';
  if(t.status==='stopped')return '执行已中断 · 请先检查已保存的输出与文件，再选择恢复方式。';
  if(activeTask(t)&&t.stalled||delivery?.stalled)
    return '疑似停滞 · 超过活动时限，仍可能在执行。先查看动态，必要时停止并等待结束，避免重复派工。';
  if(wait){
    if(t.waiting?.kind==='disconnected')return '等待重新连接 · 请检查后端连接，暂时不要重复派工。';
    if(wait.kind==='projectBlocked'||wait.kind==='projectClarify')return wait.text;
    const blocked=['blocked','budget','discarded'].includes(wait.kind);
    return (blocked?'等待处理':'正常等待')+' · '+wait.text+
      (blocked?'。请先处理上面的阻塞原因。':wait.kind==='paused'?'。准备好后恢复调度。':'。无需重复派工。');
  }
  return '';
}

function dependents(tasks){
  const children=new Map(tasks.map(t=>[t.id,[]]));
  for(const t of tasks)for(const id of t.dependencies||[])children.get(id)?.push(t);
  return children;
}

// Propagate terminal blockers once, including across shared paths and old cycles.
// The caller supplies readiness for either a recorded frame or live execution.
function dependencyView(tasks,ready,propagate=true,accepts=()=>false){
  const byId=new Map(tasks.map(t=>[t.id,t]));
  const complete=new Set(tasks.filter(ready).map(t=>t.id));
  const blocked=new Set();
  if(propagate){
    for(const t of tasks)
      if(['failed','stopped','blocked','done'].includes(t.status)&&!complete.has(t.id))blocked.add(t.id);
    if(blocked.size){
      const children=dependents(tasks);
      for(const id of blocked)for(const child of children.get(id))
        if(child.status==='queued'&&!accepts(child,id))blocked.add(child.id);
    }
  }
  return {byId,blocked,pending:t=>(t.dependencies||[]).filter(id=>!complete.has(id)&&!accepts(t,id))};
}

// Visit each edge once, including when the roster is in reverse order.
function dependencyOrder(tasks,children=dependents(tasks)){
  const remaining=new Map(),order=[];
  for(const t of tasks){
    remaining.set(t,t.dependencies.length);
    if(!t.dependencies.length)order.push(t);
  }
  for(const t of order)for(const child of children.get(t.id)){
    remaining.set(child,remaining.get(child)-1);
    if(!remaining.get(child))order.push(child);
  }
  return children.size===tasks.length&&order.length===tasks.length?order:null;
}

function retryImpact(tasks,target,mail,groups){
  const plan=target.id==='@plan',children=plan?null:dependents(tasks);
  if(!plan&&!dependencyOrder(tasks,children))return null;
  const affected=new Set([target.id]);
  // A letter accepted in a grouped primary turn is an input to its result.
  // Add these edges only after validating the original dependency graph.
  if(!plan&&Array.isArray(groups)){
    const byId=new Map(tasks.map(t=>[t.id,t]));
    for(const m of mail){
      const recipient=byId.get(m.to);
      if(!m.inline||!m.turn||recipient?.turn!==m.turn||m.status==='superseded')continue;
      if(m.status==='handled'||m.status==='delivered'||m.accepted)
        children.get(m.from)?.push(recipient);
    }
  }
  // Mail can travel against the dependency order or form cycles.
  if(!plan)for(const id of affected)for(const child of children.get(id)||[])affected.add(child.id);
  const reset=plan?[target]:tasks.filter(t=>affected.has(t.id));
  const running=reset.filter(activeTask);

  // Only senders invalidate entire chains. Keep unrelated queued mail addressed
  // to a reset member for its next turn. In-flight replies block even on a later hop.
  const stale=new Set(mail.filter(m=>m.status!=='superseded'&&affected.has(m.from)).map(chainOf));
  const involved=m=>(plan&&target.streaming)||affected.has(m.from)||affected.has(m.to)||stale.has(chainOf(m));
  const superseded=[],retained=[];
  let delivering=false;
  for(const m of mail){
    if(m.status==='delivering'){if(involved(m))delivering=true;continue;}
    if(!['queued','handled','delivered','failed'].includes(m.status))continue;
    if(stale.has(chainOf(m)))superseded.push(m);
    else if(affected.has(m.to))(m.status==='queued'?retained:superseded).push(m);
  }
  return {affected,reset,running,involved,delivering,superseded,retained};
}

// The same affected set drives warnings in the panel and the retry guard.
function retryRisk(s,rows){
  const unknown=new Map((s.usage?.cursors||[]).filter(c=>c.request?.state==='unknown').map(c=>[c.thread,c.id]));
  return rows.filter(t=>t.thread&&unknown.get(t.thread)===t.id).map(t=>t.id);
}

if(typeof module!=='undefined')module.exports={retryRisk,recoveryAdvice,waitInfo,dependencyView,activeTask,chainOf,reservedRechecks,dependencyOrder,retryImpact};
