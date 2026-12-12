// A batch is a shared read-only assignment for independent, named inputs.
// The queen chooses the IDs. Never derive a worker count by splitting user text.
const text={type:'string'};
const shared={
  title:text,instruction:text,
  role:{type:'string',enum:['scout','builder','verifier','scribe','worker']},
  model:text,effort:{type:['string','null']}
};
const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list=items=>({type:'array',items});
const batch=record({...shared,ids:list(text)});
const single=record({id:text,...shared,assignment:{type:'string',enum:['worker','verifier']},
  workspace:{type:['string','null'],enum:['inherit','read-only','worktree',null]},dependencies:list(text)});
export const planSchema=record({title:text,batches:list(batch),tasks:list(single)});

function checkShape(item,schema,strict){
  if(!item||typeof item!=='object'||Array.isArray(item))throw Error('任务格式无效');
  if(Object.keys(item).some(k=>!Object.hasOwn(schema.properties,k)))throw Error('未知分工字段');
  for(const [name,field] of Object.entries(schema.properties)){
    if(!strict&&!Object.hasOwn(item,name))continue; // Legacy final plans may omit optional settings.
    const value=item[name];
    const type=value===null?'null':Array.isArray(value)?'array':typeof value;
    if(![field.type].flat().includes(type)||field.enum&&!field.enum.includes(value)||
      type==='string'&&!value.trim()||type==='array'&&value.some(x=>typeof x!=='string'||!x.trim()))
      throw Error('分工字段无效：'+name);
  }
}

export function expandPlan(plan,partial=false){
  if(!plan||typeof plan!=='object'||Object.keys(plan).some(k=>!Object.hasOwn(planSchema.properties,k))||
     (plan.title!=null&&typeof plan.title!=='string')||
     (!partial&&!Array.isArray(plan.tasks))||('batches' in plan&&!Array.isArray(plan.batches)))throw Error('计划格式无效');
  const tasks=[];
  for(const group of plan.batches||[]){
    checkShape(group,batch,true);
    if(!group.ids.length)throw Error('批次缺少成员编号');
    for(const id of group.ids){
      tasks.push({id,title:group.title+' '+id,role:group.role,assignment:'worker',model:group.model,
        effort:group.effort,workspace:'read-only',dependencies:[],
        instruction:'只处理总目标中编号为 '+id+' 的一项。'+group.instruction});
    }
  }
  for(const item of plan.tasks||[]){
    checkShape(item,single,partial);
    tasks.push(item);
  }
  return tasks;
}

// Track lexical context across chunk boundaries. Only a closed top-level task
// or a whole batch ID followed by a delimiter can yield a candidate. Parse a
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
      if(this.stack==='{[{['&&c===',')suffix=']}]}';
      if(this.stack==='{[{['&&c===']')suffix='}]}';
      if(c===']'||c==='}')this.stack=this.stack.slice(0,-1);
      if(!suffix)continue;
      const stop=this.offset+(c===','?0:1);
      try{
        const candidate=JSON.parse(text.slice(0,stop)+suffix);
        // A dependencies array in a normal task has the same nesting as ids.
        if(suffix!==']}'&&(!candidate.batches?.at(-1)?.ids||candidate.tasks))continue;
        snapshot=candidate;
      }catch{ /* Unsupported order or syntax: leave final validation to the engine. */ }
    }
    return snapshot;
  }
}
