// A correction may refine a queued instruction. It cannot change the user
// contract, the roster, permissions, dependency edges or a launched turn.
import {indexSources,locate,dutyMaterials} from './project-proof.mjs';
function requireThat(ok,message){if(!ok)throw Error(message);}
function keys(x,list){
  requireThat(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===list.length&&list.every(k=>Object.hasOwn(x,k)),'修正字段缺失或越界');
}
export function currentDuty(s,t){
  const text=s.projectAudit?.amendments?.find(x=>x.member===t.id)?.instruction;
  const duty=!text?t.instruction:(s.fixedPlan||s.projectReview?.workflow)?t.instruction+'\n原职责和授权不变。补充执行说明如下。\n'+text:text;
  if(!s.projectReview?.workflow)return duty;
  const review=t.assignment==='verifier';
  const scope=dutyMaterials(s,t);
  requireThat(scope,'岗位未锁定');
  const limits='岗位 '+t.id+' 的材料由程序按来源区分。requiredOriginals 是必读原件，ownOutputs 是本人交付，snapshotInputs 是在只读快照中核验的上游成果，requiredChecks 是必须原样执行的检查。'+JSON.stringify(scope)+
    '。不得主动增派成员。跨岗依赖由程序按原授权交接。'+
    (t.checkKind==='combined'?'程序通过临时独立索引和对象库构造联合快照，不合并分支或提交。':'');
  const job=review?
    '独立逐项核对上游交付、完整原要求及必要前提。对照获准原件重新计算或独立验证关键结果，验证接口、边界反例及不同成果间的一致性。对照用户要求核查相关交付与反例。运行身份、派工和文件范围由程序按记录校验，明确要求本岗核对的事项仍须核对。固定检查未覆盖的必需项也要核查。权限不足或缺证时说明阻断，不能补造事实。':
    '仅在本人范围内完成原文中分配的任务，依据原始材料，不推断新口径。使用适合当前隔离环境的获准操作，事先核对输入路径和接口，不尝试访问上级仓库或其他成员的目录。';
  return [duty,limits,job].join('\n');
}
export function planNeeds(s,a,alignment){
  const gaps=alignment.issues.filter(x=>x.status==='gap');
  if(alignment.issues.some(x=>x.status==='ask'))return 'clarify';
  if(alignment.issues.some(x=>x.status==='capability')){
    requireThat(!a.dispute&&!a.resolvedDispute&&(s.planRepairLimit??2)>0,'引擎能力复核未解决，禁止改派或放行');
    return 'align';
  }
  if(!gaps.length)return 'working';
  const used=(a.repairs?.length||0)+(s.planner?.corrections?.length||0);
  requireThat(used<Math.min(2,s.planRepairLimit??2),'项目分工纠错次数已用尽');
  const key=gaps.map(x=>x.id).sort().join(',');
  requireThat(!a.repairs?.some(r=>r.key===key),'复核仍发现同一分工缺口，禁止循环派单');
  return 'replan';
}
export function assignmentDefects(s,a){
  const gaps=a.alignment.issues.filter(x=>x.status==='gap');
  const eligible=s.tasks.filter(t=>t.status==='queued'&&!t.turn&&!t.thread);
  return gaps.map(g=>{
    const row=a.alignment.rows.find(x=>x.id===g.id);
    const members=eligible.filter(t=>!row.owners.length||row.owners.includes(t.id)).map(t=>t.id);
    requireThat(members.length,'分工缺口涉及已派出或无法修订的任务');
    return {...g,members};
  });
}
export function repair(s,a,value){
  keys(value,['changes']);
  const defects=assignmentDefects(s,a);
  const used=new Set(),covered=new Set();
  requireThat(Array.isArray(value.changes)&&value.changes.length,'未提出可复核的分工修正');
  for(const row of value.changes){
    keys(row,['member','instruction','issues']);
    const {member,instruction,issues}=row;
    const task=s.tasks.find(x=>x.id===member);
    requireThat(task&&!used.has(member)&&typeof instruction==='string'&&instruction.trim()&&instruction.length<=6000&&
      instruction.trim()!==currentDuty(s,task).trim()&&Array.isArray(issues)&&issues.length&&new Set(issues).size===issues.length,'无效、重复或不变的岗位说明');
    used.add(member);
    for(const id of issues){
      requireThat(defects.some(x=>x.id===id&&x.members.includes(member)),'不能修改未受影响的岗位');
      covered.add(id);
    }
  }
  requireThat(covered.size===defects.length,'修正未覆盖全部缺口');
  const prev=a.amendments||[];
  const amendments=[...prev.filter(x=>!used.has(x.member)),...value.changes];
  const record={key:defects.map(x=>x.id).sort().join(','),defects,changes:value.changes,previous:prev};
  return {amendments,repairs:[...(a.repairs||[]),record]};
}
export function badLocations(goal,files,data){
  keys(data,['checks','impact']);
  requireThat(Array.isArray(data.checks)&&data.checks.length,'缺少独立需求');
  const table=indexSources(goal,files),invalid=[];
  data.checks.forEach((row,index)=>{
    keys(row,['first','last','source','ref','type','need','test']);
    requireThat(table.get(row.ref)?.goal,'无法纠正不存在的原文段号');
    try{locate(table,{checks:[row]});}catch{invalid.push(index);}
  });
  return invalid;
}
export function relocate(pending,value){
  keys(value,['locations']);
  const {invalid,original}=pending,seen=new Set();
  requireThat(Array.isArray(value.locations)&&value.locations.length===invalid.length,'定位修正不完整');
  const checks=original.checks.slice();
  for(const row of value.locations){
    keys(row,['index','source','first','last']);
    const {index,source,first,last}=row;
    requireThat(invalid.includes(index)&&!seen.has(index),'不得替换其他需求或原文');
    seen.add(index);
    checks[index]={...checks[index],source,first,last};
  }
  return {...original,checks};
}
