// Pure rules shared by the panel and the engine. Never execute a saved preview.
function activeTask(t){return ['starting','running','stopping'].includes(t.status);}
function chainOf(m){return m.chain||m.id;}
function reservedRechecks(tasks,excluded){
  return tasks.filter(t=>t.status==='queued'&&t.recheckReserved&&!excluded?.has(t.id)).length;
}

function dependents(tasks){
  const children=new Map(tasks.map(t=>[t.id,[]]));
  for(const t of tasks)for(const id of t.dependencies||[])children.get(id)?.push(t);
  return children;
}

// Visit each edge once, including when the roster is in reverse order.
function dependencyOrder(tasks){
  const children=dependents(tasks);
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

function retryImpact(tasks,target,mail){
  const plan=target.id==='@plan',order=plan?[]:dependencyOrder(tasks);
  if(!order)return null;
  const affected=new Set([target.id]);
  for(const t of order)if(t.dependencies.some(id=>affected.has(id)))affected.add(t.id);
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

if(typeof module!=='undefined')module.exports={activeTask,chainOf,reservedRechecks,dependencyOrder,retryImpact};
