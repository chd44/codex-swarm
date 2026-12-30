import fs from 'node:fs';
import path from 'node:path';
import {backend,runRestricted} from './isolation.mjs';
import {createHash} from 'node:crypto';
import {snapshotCwd} from './worktrees.mjs';
import {observeCheck} from './gates.mjs';
import {excerpts} from './materials.mjs';
const hash=data=>createHash('sha256').update(data).digest('hex');

function readCheck(root,relative){
  const full=path.join(root,relative);
  const st=fs.lstatSync(full);
  if(!st.isFile()||st.nlink!==1||fs.realpathSync(full)!==full||st.size>1048576)
    throw Error('检查脚本不是可信的基线普通文件');
  return hash(fs.readFileSync(full));
}
export function pinChecks(tasks,root){
  for(const t of tasks.filter(t=>t.checks)){
    if(t.checks.length>5)throw Error('每轮最多五项独立检查');
    t.pins=t.checks.map(line=>{
      const match=/^python3 -IB ([a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.py)$/.exec(line);
      if(!match)throw Error('受限检查只接受 python3 -IB 相对脚本.py');
      return {file:match[1],sha256:readCheck(root,match[1])};
    });
  }
}
export function runGuard(h,t,command){
  if(Object.keys(command).some(k=>!['op','id'].includes(k)))throw Error('只执行计划中已固定的检查');
  const pending=t.status==='starting'&&t.lease?.op==='assign';
  if(!t.snapshot||!t.pins?.length||t.submission&&!pending||
      !(pending||t.status==='running')||(pending?t.lease.guard:t.probe?.guard))
    throw Error('需要尚未检查的独立复核轮次');
  const root=snapshotCwd(h.s,t);
  excerpts(h.s,t,root);
  const results=[];
  for(const pin of t.pins){
    if(readCheck(root,pin.file)!==pin.sha256||readCheck(h.s.cwd,pin.file)!==pin.sha256)
      throw Error('指定检查脚本已变化');
    const r=runRestricted(root,pin.file,pin.sha256);
    const {restricted}=r;
    const ok=restricted&&!r.error&&!r.signal&&r.status===0;
    results.push({restricted,ok,backend,file:pin.file,sha256:pin.sha256,exit:r.status,error:r.error?.code||r.signal||null,
      digest:hash(JSON.stringify([r.stdout,r.stderr]))});
    if(!ok)break;
  }
  snapshotCwd(h.s,t);
  const guard={backend,snapshot:t.snapshot.digest,revision:t.snapshot.revision,round:t.round+(pending?1:0),results,
    ok:results.length===t.pins.length&&results.every(r=>r.ok)};
  if(pending)t.lease.guard=guard;
  else applyGuard(t,guard);
  h.record(t,'reviewCheck',guard.ok?'系统只读检查通过':'系统只读检查未通过，禁止合回');
  return guard;
}
export function applyGuard(t,guard){
  if(guard.revision!==t.snapshot.revision||guard.round!==t.round)throw Error('受限检查不属于本次验收');
  t.probe.guard=guard;
  if(!guard.ok)t.probe.invalid=true;
  else for(const [index,r] of guard.results.entries()){
    const dir=t.snapshot.key;
    observeCheck(t,{kind:'guarded',key:r.digest,check:r.restricted,exit:r.exit,cwd:dir,checkIndex:index},dir);
  }
}
export function checkGuard(s,t){
  const guard=t.probe?.guard;
  if(!guard?.ok||!backend||guard.backend!==backend||guard.snapshot!==t.snapshot?.digest||guard.revision!==t.snapshot.revision||guard.round!==t.round||
     guard.results.length!==t.checks.length||guard.results.length!==t.pins?.length||
     !guard.results.every((r,i)=>r.ok===true&&r.restricted===true&&r.exit===0&&r.backend===backend&&
       r.file===t.pins[i].file&&r.sha256===t.pins[i].sha256&&t.checks[i]==='python3 -IB '+r.file))
    throw Error('缺少当轮系统只读检查');
  for(const pin of t.pins||[])if(readCheck(s.cwd,pin.file)!==pin.sha256)throw Error('验收检查基线已变化');
}
