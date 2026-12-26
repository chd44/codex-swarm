// Use actual duties, not a model's display role. A verifier can own a
// general constraint but cannot supply an answer it is meant to review.
export const ownerGuide='主问题 questions 只能分给 worker，绝不能分给 verifier。每个执行岗至少一问，并由独立复核岗直接依赖。普通条件可由相关岗位负责，sends 由独立复核岗负责并依赖收件人。';
export function eligible(s,tasks,item){
  const reviewers=tasks.filter(t=>t.assignment==='verifier'||t.checkKind==='independent');
  const covered=new Set(reviewers.flatMap(t=>t.dependencies||[]));
  return tasks.filter(t=>{
    if(item.group==='conditions'&&!item.command)return true;
    if(item.group==='sends')return reviewers.includes(t)&&t.dependencies?.includes(item.to);
    if(reviewers.includes(t)||!covered.has(t.id))return false;
    if(item.group!=='questions')return true;
    const sources=Object.hasOwn(s.materialContract||{},t.id)?s.materialContract[t.id].primary:null;
    return sources?sources.includes(item.source):item.source===null;
  }).map(t=>t.id);
}

export function choiceSchema(entries){
  return {type:'object',additionalProperties:false,required:entries.map(x=>x.id),
    properties:Object.fromEntries(entries.map(({id,options})=>[id,{type:'string',enum:options}]))};
}

export function validateChoices(entries,choices){
  if(!choices||typeof choices!=='object'||Array.isArray(choices)||Object.keys(choices).length!==entries.length)
    throw Error('只允许填写待定的责任编号');
  for(const {id,options} of entries)
    if(!Object.hasOwn(choices,id)||!options.includes(choices[id]))throw Error('责任人不符合要求 '+id);
}

// Never choose a substitute by position. An invalid explicit lock, absent
// source grant, duplicate or missing ID is not a license to change scope.
export function checkOwners(s,tasks,questions){
  const rows=[];
  for(const item of questions){
    const options=eligible(s,tasks,{...item,group:'questions'});
    if(options.includes(item.member))continue;
    const role=tasks.find(t=>t.id===item.member);
    const reason=!role?'岗位不存在':role.assignment==='verifier'||role.checkKind?'复核岗不能负责主问题':'主材料不符';
    const locked=s.taskContract.items.find(x=>x.id===item.id)?.member;
    rows.push({id:item.id,member:item.member,reason,options,locked});
  }
  if(!rows.length)return;
  const error=Error(rows.map(r=>'问题 '+r.id+' @'+r.member+' '+r.reason).join('；'));
  if(!s.fixedPlan&&rows.every(r=>!r.locked&&r.options.length))error.ownership=rows;
  throw error;
}
