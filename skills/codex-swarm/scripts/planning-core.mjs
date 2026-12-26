// Only caller-provided positions are eligible for local planning. A partial
// roster asks the model for unassigned ownership, never new authority.
import {eligible,ownerGuide,choiceSchema,validateChoices} from './ownership.mjs';
import {itemized,sourceClauses} from './task-contract.mjs';
import {parseUnique} from './review-submission.mjs';

export function roster(s){
  if(!s.fixedPlan)return;
  const plan=s.fixedPlan;
  if(!itemized(s)||s.mode!=='read-only'||plan.review?.needed!==true||
     !Array.isArray(plan.tasks)||!plan.tasks.length||plan.batches?.length||plan.handoffs?.length)
    throw Error('固定岗位需要逐项只读契约、完整岗位和独立复核');
  const owners=new Map();
  for(const {id,member} of plan.acceptance?.assignments??[]){
    if(!member||owners.has(id))throw Error('无效或重复岗位分工');
    owners.set(id,member);
  }
  const missing=[];
  for(const {id,member} of s.taskContract.items){
    if(member&&owners.has(id)&&owners.get(id)!==member)throw Error('计划与指定责任人冲突');
    if(member)owners.set(id,member);
    if(!owners.has(id))missing.push(id);
  }
  if(missing.length+owners.size!==s.taskContract.items.length)throw Error('未知分工项目');
  const members=plan.tasks.map(t=>t.id);
  for(const member of owners.values())if(!members.includes(member))throw Error('责任人不在岗位中');
  const choices=[];
  for(const item of s.taskContract.items){
    const options=eligible(s,plan.tasks,item);
    const owner=owners.get(item.id);
    if(!options.length||owner&&!options.includes(owner))throw Error('责任归属无效 '+item.id+' '+(owner||'没有合格岗位'));
    if(!owner)choices.push({id:item.id,options});
  }
  const assignments=[...owners].map(([id,member])=>({id,member}));
  const {groups,...body}=plan; // group metadata remains bound in s.fixedPlan
  return {missing,choices,plan:{...body,acceptance:{assignments}},members};
}
export function ownershipSchema(s){
  return choiceSchema(roster(s).choices);
}
export function ownershipPrompt(s){
  const {plan,missing}=roster(s);
  return ownerGuide+'仅为未定责任项选择已有岗位编号，不改要求、权限或依赖。\n'+JSON.stringify({
    roles:plan.tasks.map(({id,instruction,assignment,dependencies})=>({id,instruction,assignment,dependencies})),
    items:s.taskContract.items.filter(r=>missing.includes(r.id))});
}
export function completeRoster(s,choices){
  const {missing,plan,choices:allowed}=roster(s);
  validateChoices(allowed,choices);
  for(const id of missing)plan.acceptance.assignments.push({id,member:choices[id]});
  return plan;
}

// For caller-locked projects the planner assigns original clauses, not new
// policies. Never derive a file grant from model text or from a clause.
export function mapped(s){
  return !!s.projectReview?.workflow&&!s.fixedPlan&&!itemized(s)&&s.mode==='workspace-write';
}
const clauseRows=s=>sourceClauses(s.goal,{keepLists:true});
export function mappingPrompt(s){
  return '你是分工规划岗。按完整原文把各段分配给已锁定的岗位，确定实际责任范围、模型与推理档位。每岗一次，每段至少归属一岗，通用限制可分配给多岗。依赖、授权和工作区由程序执行，不复述业务规则，不假设文件内部的内容。复核岗需关联复核指令。只负责映射已有岗位。不能分配的职责不得虚构承接人。程序将单独核对权限、工作区、交接与依赖，独立审查核对原文冲突。\n'+JSON.stringify({
    original:s.goal,clauses:clauseRows(s),actors:s.projectReview.workflow.actors,
    models:s.models.map(({id,efforts})=>({id,efforts})),budget:s.turnBudget
  });
}
export function mappingSchema(s){
  const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
  const pick=values=>({type:'string',enum:values});
  const rows=record({member:pick(s.projectReview.workflow.actors.map(a=>a.member)),
    refs:{type:'array',items:pick(clauseRows(s).map(x=>x.id))},model:pick(s.models.map(m=>m.id)),effort:{type:['string','null']}});
  return record({assignments:{type:'array',items:rows}});
}
export function mappedPlan(s,text){
  if(!mapped(s))throw Error('未锁定工作流');
  const plan=parseUnique(text),actors=s.projectReview.workflow.actors;
  if(!plan||Object.keys(plan).join()!=='assignments'||
     !Array.isArray(plan.assignments)||plan.assignments.length!==actors.length)throw Error('规划不完整或授权存在冲突');
  const clauses=clauseRows(s),ids=new Set(clauses.map(c=>c.id)),used=new Set();
  const tasks=actors.map(({member:id,assignment,after})=>{
    const row=plan.assignments.find(r=>r?.member===id);
    if(!row||Object.keys(row).sort().join()!=='effort,member,model,refs'||!Array.isArray(row.refs)||
       !row.refs.length||row.refs.length!==new Set(row.refs).size||!row.refs.every(k=>ids.has(k)))throw Error('岗位的原文分配无效 '+id);
    const {model,effort,refs}=row,entry=s.models.find(m=>m.id===model);
    if(!entry||effort!==null&&!entry.efforts?.includes(effort))throw Error('岗位设置不可用 '+id);
    const scope=s.projectReview.controls.find(c=>c.member===id);
    if(!scope||scope.write.length&&assignment!=='worker')throw Error('工作区权限与职责不符 '+id);
    const selected=clauses.filter(c=>refs.includes(c.id));
    selected.forEach(c=>used.add(c.id));
    const instruction='按完整原文中本人职责工作。通用规则始终有效，其他岗位的任务不是本人授权。具体依据如下。\n'+
      selected.map(c=>'['+c.id+'] '+c.text).join('\n');
    return {id,title:id,role:assignment,assignment,dependencies:[...after],workspace:scope.write.length?'worktree':'read-only',
      model,effort,instruction};
  });
  if(used.size!==clauses.length)throw Error('分工遗漏原文');
  return {title:s.goal.split('\n')[0].slice(0,100),common:null,review:{needed:true,reason:'独立复核锁定工作流'},
    tasks,batches:[],handoffs:[]};
}
