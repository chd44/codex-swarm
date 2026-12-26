// Groups are an ordering overlay on an immutable roster, never a source of
// grants. IDs, not titles, define the partition. Only the dispatcher spends.
import {eligible} from './ownership.mjs';
import {dependencyOrder} from './retry.js';
export const normalLimit=20, groupedLimit=50;
const requireGroup=(ok,message)=>{if(!ok)throw Error('分组计划：'+message);};
export function grouped(s){return !!s.fixedPlan&&Object.hasOwn(s.fixedPlan,'groups');}
export function rosterLimit(s){return grouped(s)?groupedLimit:normalLimit;}
export function groupLimits(parallel,budget){
  requireGroup(Number.isSafeInteger(parallel)&&parallel>=1&&parallel<=groupedLimit&&
    Number.isSafeInteger(budget)&&budget>0,'须明确并发上限和轮次预算');
}
export function validateGroups(s){
  if(!grouped(s))return;
  const {tasks,groups,review,handoffs,batches,acceptance}=s.fixedPlan;
  requireGroup(s.mode==='read-only'&&s.workspaceOnly===true&&review?.needed===true&&
    !s.independent&&!handoffs?.length&&!batches?.length,'须使用限定工作区、有独立复核的固定只读名单');
  requireGroup(Array.isArray(tasks)&&tasks.length>0&&tasks.length<=groupedLimit&&
    Array.isArray(groups)&&groups.length>0&&groups.length<=tasks.length,'名单或组数无效');
  groupLimits(s.parallelLimit,s.turnBudget);
  // Reserve for the worst case: a recipient may finish its initial task
  // before the letter arrives, requiring a separate turn.
  const workerLetters=Object.values(s.mailContract||{}).flatMap(row=>Object.values(row));
  requireGroup(workerLetters.every(n=>Number.isSafeInteger(n)&&n>=0),'发信额度无效');
  const replies=workerLetters.reduce((sum,n)=>sum+n,0)+
    (s.taskContract?.items||[]).filter(x=>x.group==='sends').length;
  requireGroup(s.turnBudget>=tasks.length+replies+(s.projectReview?3:0),'轮次不足以覆盖岗位和必需复核');
  const valid=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]+$/.test(x)&&!['all','coordinator'].includes(x);
  const ids=new Set(tasks.map(t=>t?.id));
  requireGroup(ids.size===tasks.length&&tasks.every(t=>valid(t?.id)&&t.workspace==='read-only'&&
    ['worker','verifier'].includes(t.assignment)&&Array.isArray(t.dependencies)&&
    new Set(t.dependencies).size===t.dependencies.length&&t.dependencies.every(id=>ids.has(id)))&&
    dependencyOrder(tasks),'重复或非法岗位、写入申请或依赖冲突');
  for(const [sender,routes] of Object.entries(s.mailContract||{})){
    requireGroup(ids.has(sender)&&Object.keys(routes).every(to=>to!==sender&&ids.has(to)),
      '通信双方必须是名单中的不同岗位');
  }
  const used=new Set(),names=new Set();
  for(const g of groups){
    requireGroup(valid(g?.id)&&!names.has(g.id)&&Object.keys(g).length===2&&
      Array.isArray(g.members)&&g.members.length>0,'组名重复、空组或额外权限字段');
    names.add(g.id);
    for(const id of g.members){
      requireGroup(ids.has(id)&&!used.has(id),'未知岗位或重复归组');
      used.add(id);
    }
  }
  requireGroup(used.size===ids.size,'存在未归组岗位');
  const assignments=acceptance?.assignments??[];
  requireGroup(Array.isArray(assignments)&&s.taskContract?.items?.length,'缺少任务清单');
  const assigned=new Map(assignments.map(row=>[row?.id,row?.member]));
  requireGroup(assigned.size===assignments.length,'重复指定负责人');
  const responsible=new Set();
  for(const item of s.taskContract.items){
    const owner=item.member??assigned.get(item.id);
    requireGroup((!assigned.has(item.id)||assigned.get(item.id)===owner)&&
      eligible(s,tasks,item).includes(owner),'须明确所有责任人并覆盖独立复核 '+item.id);
    if(item.group==='questions')responsible.add(owner);
    assigned.delete(item.id);
  }
  requireGroup(!assigned.size&&tasks.every(t=>t.assignment==='worker'?responsible.has(t.id):
    t.dependencies.length&&t.dependencies.every(id=>responsible.has(id))),'执行或复核责任不完整');
}

// Give each group one actual reservation per pass. A blocked head does not
// consume the group's slot. Queue order inside a group follows the roster.
export function* rotation(s){
  const groups=s.fixedPlan.groups;
  const groupFor=new Map(groups.flatMap((g,i)=>g.members.map(id=>[id,i])));
  const queues=groups.map(()=>[]);
  for(const t of s.tasks)if(t.status==='queued')queues[groupFor.get(t.id)].push(t);
  const start=groups.findIndex(g=>g.id===s.lastDispatchGroup)+1;
  let pending=true;
  while(pending){
    pending=false;
    for(let offset=0;offset<groups.length;offset++){
      const queue=queues[(start+offset)%groups.length];
      while(queue.length){
        const task=queue.shift(),before=s.turnsUsed;
        yield task;
        if(s.turnsUsed!==before)break;
      }
      if(queue.length)pending=true;
    }
  }
}
