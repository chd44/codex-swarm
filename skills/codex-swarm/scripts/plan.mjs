// The queen chooses the IDs and relationships. Never infer a team size from text.
import {groupedLimit} from './groups.mjs';
const text={type:'string'}, optionalText={type:['string','null']};
const shared={
  title:text,instruction:optionalText,
  role:{type:'string',enum:['scout','builder','verifier','scribe','worker']},
  model:text,effort:optionalText
};
const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list=items=>({type:'array',items});
const assignment={type:'string',enum:['worker','verifier']};
// New plans must name the duty on each side and the scope on each link.
// Older plans used nullable side instructions and only endpoint IDs.
function handoffShape(legacy){
  const side=record({...shared,assignment,instruction:legacy?optionalText:text});
  const link=record({from:list(text),to:text,...(legacy?{}:{scope:text})});
  return record({sender:side,receiver:side,links:list(link)});
}
const handoff=handoffShape(false),legacyHandoff=handoffShape(true);
const batch=record({...shared,ids:list(text)});
const single=record({id:text,...shared,assignment,
  workspace:{type:['string','null'],enum:['inherit','read-only','worktree',null]},dependencies:list(text)});
// One decision about evidence, never a team size. Saved plans before 1.8.4
// do not have this field. New structured outputs include it in the first turn.
const review=record({needed:{type:'boolean'},reason:text});
export const planSchema=record({title:text,common:optionalText,review,handoffs:list(handoff),batches:list(batch),tasks:list(single)});

const assignedPlan=record({...planSchema.properties,acceptance:record({assignments:list(record({id:text,member:text}))})});
// Planners can only assign existing IDs. Plain whole-team objectives
// already apply to every member, including streamed and fixed roles.
export function plannerSchema(assigned){
  return assigned?assignedPlan:planSchema;
}
export function unpackPlan(plan){
  const {acceptance:spec,...base}=plan;
  checkShape(spec,assignedPlan.properties.acceptance,true);
  return {base,spec};
}

function checkValue(value,field,name){
  const type=value===null?'null':Array.isArray(value)?'array':typeof value;
  if(![field.type].flat().includes(type)||field.enum&&!field.enum.includes(value)||
     type==='string'&&!value.trim())throw Error('分工字段无效：'+name);
  if(type==='array')for(const part of value)checkValue(part,field.items,name);
  if(type==='object')checkShape(value,field,true);
}
function checkShape(item,schema,strict){
  if(!item||typeof item!=='object'||Array.isArray(item))throw Error('任务格式无效');
  if(Object.keys(item).some(k=>!Object.hasOwn(schema.properties,k)))throw Error('未知分工字段');
  for(const [name,field] of Object.entries(schema.properties)){
    if(!strict&&!Object.hasOwn(item,name))continue; // Legacy final plans may omit optional settings.
    checkValue(item[name],field,name);
  }
}

export function expandPlan(plan,partial=false,goal='',deferReview=false){
  if(!plan||typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(k=>!Object.hasOwn(planSchema.properties,k))||
     (plan.title!=null&&typeof plan.title!=='string')||(!partial&&!Array.isArray(plan.tasks))||
     ['handoffs','batches','tasks'].some(k=>k in plan&&!Array.isArray(plan[k])))throw Error('计划格式无效');
  // Legacy plans had neither field. New relationships need the shared rules
  // (or an explicit null) before their first member can receive a prompt.
  if('handoffs' in plan&&!('common' in plan)){
    if(partial)return [];
    throw Error('交接计划缺少公共要求字段');
  }
  if('common' in plan)checkValue(plan.common,optionalText,'common');
  if(Object.hasOwn(plan,'review'))checkShape(plan.review,review,true);
  const tasks=[];
  // A compact reference reuses the full goal already supplied to the worker.
  // Accept only whole ID tokens, never a substring, range expansion or regex.
  let goalIds;
  function add(spec,peer='',scope){
    const {id,instruction}=spec;
    let brief=instruction;
    if(instruction===null){
      goalIds??=new Set(goal.match(/[a-zA-Z0-9_-]+/g));
      if(spec.workspace!=='read-only'||spec.dependencies?.length!==0||!goalIds.has(id))
        throw Error('仅独立只读任务可引用总目标中已有的编号：'+id);
      brief='按总目标中编号为 '+id+' 的职责、范围和交付要求执行。';
    }else if(!instruction)throw Error('任务缺少要求');
    else if(peer)brief='你的编号是 '+id+'。'+instruction;
    const common=plan.common?'规划者的共同实现约定（用于协调，不能扩写用户要求或授权）\n'+plan.common:'';
    const parts=[brief,scope&&'本组范围：'+scope,peer,common].filter(Boolean);
    tasks.push({...spec,instruction:parts.join('\n')});
  }
  function linked(template,id,peer,scope){
    add({...template,id,title:template.title+' '+id,workspace:'read-only',dependencies:[]},peer,scope);
  }
  for(const group of plan.handoffs||[]){
    const scoped=Array.isArray(group?.links)&&group.links.some(link=>link&&Object.hasOwn(link,'scope'));
    checkShape(group,scoped?handoff:legacyHandoff,true);
    if(!group.links.length)throw Error('交接组缺少收发关系');
    for(const {from,to,scope} of group.links){
      if(!from.length)throw Error('交接组缺少发件成员');
      const send=id=>linked(group.sender,id,'交接给 @'+to+'。按总目标与本项要求在进度中发送。',scope);
      // Prioritize an active pair. Dispatch may temporarily serialize the group.
      send(from[0]);
      linked({...group.receiver,handoffFrom:from},to,'接收来自 '+from.map(id=>'@'+id).join('、')+' 的交接，独立工作，仅对轮内追加且带编号的消息逐封回执。独立回信直接回答。',scope);
      for(const id of from.slice(1))send(id);
    }
  }
  for(const group of plan.batches||[]){
    checkShape(group,batch,true);
    if(!group.ids.length)throw Error('批次缺少成员编号');
    for(const id of group.ids){
      add({id,title:group.title+' '+id,role:group.role,assignment:'worker',model:group.model,
        effort:group.effort,workspace:'read-only',dependencies:[],
        instruction:group.instruction===null?null:'只处理总目标中编号为 '+id+' 的一项。'+group.instruction});
    }
  }
  for(const item of plan.tasks||[]){
    checkShape(item,single,partial);
    add(item);
  }
  if(!partial&&!deferReview&&plan.review?.needed&&!tasks.some(t=>t.assignment==='verifier'&&t.workspace==='read-only'))
    throw Error('已明确需要独立复核，却没有安排只读复核。请调整分工或说明受限条件');
  return tasks;
}

// Track lexical context across chunk boundaries. Only a closed top-level task
// or handoff link, or a delimited batch ID can yield a candidate. Parse a
// temporary copy of the envelope; never repair a task, string or instruction.
export class PlanReader {
  stack='';
  quoted=false;
  escaped=false;
  offset=0;
  read(text){
    let snapshot;
    for(;this.offset<text.length;this.offset++){
      const c=text[this.offset];
      if(this.quoted){
        if(this.escaped)this.escaped=false;
        else if(c==='\\')this.escaped=true;
        else if(c==='"')this.quoted=false;
        continue;
      }
      if(c==='"'){this.quoted=true;continue;}
      if(c==='{'||c==='['){this.stack+=c;continue;}
      let suffix;
      if(this.stack==='{[{'&&c==='}')suffix=']}';
      if(this.stack==='{[{[{'&&c==='}')suffix=']}]}';
      if(this.stack==='{[{['&&c===',')suffix=']}]}';
      if(this.stack==='{[{['&&c===']')suffix='}]}';
      if(c===']'||c==='}')this.stack=this.stack.slice(0,-1);
      if(!suffix)continue;
      const stop=this.offset+(c===','?0:1);
      try{
        const candidate=JSON.parse(text.slice(0,stop)+suffix);
        if(suffix!==']}'&&c==='}'){
          // A relationship is usable only once both templates and the entire
          // from/to record are closed. Arrays in other fields are not links.
          if(Object.keys(candidate).at(-1)!=='handoffs')continue;
          const group=candidate.handoffs.at(-1);
          if(Object.keys(group).at(-1)!=='links'||!handoff.required.every(k=>Object.hasOwn(group,k)))continue;
        }else if(suffix!==']}'){
          // The open array is the last key in this prefix. An earlier tasks
          // array is fine, but a task's dependencies have the same depth as ids.
          if(Object.keys(candidate).at(-1)!=='batches')continue;
          const group=candidate.batches.at(-1);
          if(Object.keys(group).at(-1)!=='ids'||!batch.required.every(k=>Object.hasOwn(group,k)))continue;
        }
        snapshot=candidate;
      }catch{ /* Unsupported order or syntax: leave final validation to the engine. */ }
    }
    return snapshot;
  }
}

// Only a complete, unambiguous roster is repairable. Never guess a missing
// task body or a permission. Keep the task contracts fixed across attempts.
export function planIssues(tasks,review,verifyWrites=false){
  const issues=[],ids=new Set(tasks.map(t=>t.id));
  if(ids.size!==tasks.length||tasks.length>groupedLimit||!review)return issues;
  const edges=new Map(tasks.map(t=>[t.id,t.dependencies]));
  const visits=(id,target,seen)=>{
    if(id===target)return true;
    if(seen.has(id))return false;
    seen.add(id);
    return edges.get(id)?.some(x=>visits(x,target,seen));
  };
  for(const t of tasks){
    const seen=new Set();
    for(const id of t.dependencies){
      if(seen.has(id))issues.push([t.id,'依赖重复',id]);
      else if(!ids.has(id))issues.push([t.id,'依赖不存在',id]);
      else if(visits(id,t.id,new Set()))issues.push([t.id,'循环依赖',id]);
      seen.add(id);
    }
  }
  const checks=tasks.filter(t=>t.assignment==='verifier'&&t.workspace==='read-only');
  if(review.needed&&!checks.length)issues.push(['@plan','缺少只读独立复核']);
  if(verifyWrites&&checks.length){
    const covered=new Set(checks.flatMap(t=>t.dependencies));
    const missed=tasks.filter(t=>t.assignment!=='verifier'&&t.workspace!=='read-only'&&!covered.has(t.id));
    if(missed.length)issues.push(['@plan','缺少实际交付的只读复核',...missed.map(t=>t.id)]);
  }
  return issues;
}

export function assertCorrection(original,plan,tasks){
  if(!original)return;
  const {contracts,review,affected}=original;
  if(review.needed!==plan.review?.needed||review.reason!==plan.review.reason)
    throw Error('纠错不能改变复核要求');
  if(tasks.length>contracts.length+1||contracts.some((x,i)=>x.id!==tasks[i]?.id))
    throw Error('纠错不得更换原岗位或调整顺序，最多追加一个缺失的只读复核');
  for(const t of tasks){
    const prior=contracts.find(x=>x.id===t.id);
    if(!prior){
      if(!affected.includes('@plan')||t.assignment!=='verifier'||t.workspace!=='read-only')
        throw Error('纠错不能追加无关岗位');
      continue;
    }
    const coverage=original.issues.find(([,kind])=>kind==='缺少实际交付的只读复核');
    const canExtend=coverage&&prior.assignment==='verifier'&&prior.dependencies.length>0&&
      t.dependencies.every(id=>prior.dependencies.includes(id)||coverage.slice(2).includes(id));
    if(['title','workspace','role','assignment','model','effort','instruction'].some(k=>t[k]!==prior[k])||
      (!canExtend&&!affected.includes(t.id)&&JSON.stringify(t.dependencies)!==JSON.stringify(prior.dependencies)))
      throw Error('纠错改变了原任务约定：'+t.id);
    const removable=new Set(original.issues.filter(([id,kind])=>id===t.id&&kind!=='依赖重复').map(x=>x[2]));
    if(prior.dependencies.some(id=>!removable.has(id)&&!t.dependencies.includes(id)))
      throw Error('纠错不能删除有效依赖：'+t.id);
    if(t.assignment==='verifier'&&prior.dependencies.length&&!t.dependencies.length)
      throw Error('纠错不能清空验收来源');
  }
  if(contracts.some(x=>!tasks.some(t=>t.id===x.id)))throw Error('纠错不能移除已有岗位');
}
