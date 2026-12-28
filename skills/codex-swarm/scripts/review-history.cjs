// Completed pre-138 records only. Never propose new links, queue a vote,
// run a check or mint an approval from an archived observation.
function historicalRecoveries(t,r,intact,audited){
  const {commands,retests:log}=r,ids=new Set();
  const row=t.verdict?.evidence?.find(e=>e.source==='commands');
  if(t.verdict?.kind!=='pass'||row?.kind!=='pass'||![undefined,2,3,4].includes(log.format))return ids;
  const used=new Set();
  for(const link of log.links){
    const first=commands[link.failed],a=first?.proof;
    if(!intact(first)||first.status!=='failed'||!(first.exitCode>0)||first.id!==link.originalId||
       !row.recovered?.includes(first.id)||a.scope!==log.version||ids.has(first.id))return new Set();
    const steps=link.steps||[{id:link.retestId,index:link.retry}];
    const group=commands.filter(c=>c.proof?.target===a.target);
    if(steps.at(-1)?.id!==link.retestId||steps.at(-1).index!==link.retry||
      group.length!==steps.length+1||group[0]!==first)return new Set();
    const positions=new Set();
    for(const [i,step] of steps.entries()){
      const c=commands[step.index],b=c?.proof;
      if(!intact(c)||c!==group[i+1]||used.has(c.id)||step.id!==c.id||
        c.exitCode!==0||c.status!=='completed'||!b.verified||a.scope!==b.scope||
        a.environment!==b.environment||a.coverage!==b.coverage||a.mode!==b.mode||
        a.objective!==b.objective||a.obligation!==b.obligation||a.end>=b.start||
        a.gap||b.gap||a.binding!==b.binding)return new Set();
      if(a.mode==='read'){
        if(!['input','launch'].includes(a.cause)||a.count!==b.count||a.count>48||
           a.command===b.command||log.format===4&&!b.representation)return new Set();
        for(const j of b.positions??Array.from({length:b.count},(_,k)=>k)){
          if(!Number.isInteger(j)||j<0||j>=a.count||positions.has(j))return new Set();
          positions.add(j);
        }
      }else if(a.mode==='suite'){
        if(a.cause!=='runner'||a.command!==b.command)return new Set();
      }else if(a.mode!=='helper'||!audited(t,r)||!log.audit.votes.some(v=>
        v.originalId===first.id&&v.retestId===c.id&&v.target===a.target))return new Set();
      used.add(c.id);
    }
    if(a.mode==='read'&&positions.size!==a.count)return new Set();
    ids.add(first.id);
  }
  return ids;
}
module.exports={historicalRecoveries};
