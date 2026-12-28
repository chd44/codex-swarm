// Constraints the local ledger can enforce without launching a second agent.
export function validateLimits(...limits){
  for(const n of limits)if(n!=null&&(!Number.isSafeInteger(n)||n<1))throw Error('上限应为正整数');
}
export function validateReview(task,tasks){
  const checks=task.checks;
  const needs=task.assignment==='verifier'&&tasks.some(t=>t.workspace==='worktree'&&task.dependencies.includes(t.id));
  if(!needs){
    if(checks!==undefined)throw Error('固定检查仅适用于有代码快照的复核岗');
    return;
  }
  if(!Array.isArray(checks)||!checks.length||new Set(checks).size!==checks.length||
    checks.some(c=>typeof c!=='string'||!c.trim()||c!==c.trim()||/[\r\n\0]/.test(c)||c.length>4096))
    throw Error('代码复核需预先指定独立、非空且不重复的检查命令');
}
export function validateCoverage(rows,tasks){
  if(rows===undefined)return;
  if(!Array.isArray(rows)||!rows.length)throw Error('交付清单不能为空');
  const ids=new Set();
  for(const row of rows){
    if(!row||typeof row.id!=='string'||!/^[\w.-]{1,80}$/.test(row.id)||ids.has(row.id)||
       typeof row.text!=='string'||!row.text.trim()||!tasks.some(t=>t.id===row.owner&&t.assignment==='worker'))
      throw Error('每条要求需唯一编号、内容和有效的责任岗');
    ids.add(row.id);
  }
}
export function requirementsFor(t,s){
  const owners=t.assignment==='verifier'?t.dependencies:[t.id];
  return s.requirements.filter(row=>owners.includes(row.owner));
}
export function checkCoverage(s,t,covers){
  const expected=requirementsFor(t,s);
  if(!expected.length&&covers===undefined)return;
  if(!Array.isArray(covers)||covers.length!==expected.length||expected.some(x=>!covers.includes(x.id)))
    throw Error('交付漏项或包含其他岗位的要求');
}
export function observeCheck(t,e,dir){
  const record=t.probe;
  if(e.check!==true||!e.key||e.exit!==0||t.submission||e.cwd!==dir){
    record.invalid=true;
    return;
  }
  // A successful unrelated inspection is never a substitute for a planned check.
  if(e.kind!=='guarded')return;
  const i=e.checkIndex;
  if(Number.isSafeInteger(i)&&i>=0&&i<t.checks.length&&!record.seen.includes(i))record.seen.push(i);
}

