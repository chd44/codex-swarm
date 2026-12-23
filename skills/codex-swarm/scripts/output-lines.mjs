// Compare already authored, authorized text. Never evaluate a pattern,
// invoke a shell, or return a file body or an expected line in a receipt.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {stamp} from './project-policy.mjs';
const requireValue=x=>{if(!x)throw Error('交付文本回读未通过');};
const max=256*1024;
function read(dir,file){
  requireValue(typeof file==='string'&&file.length&&file.split('/').every(x=>x&&!x.startsWith('.')));
  const target=path.resolve(dir,file);
  requireValue(path.relative(dir,target)===file&&fs.realpathSync(target)===target);
  const st=fs.lstatSync(target);
  requireValue(st.isFile()&&st.nlink===1&&st.size<=max);
  const fd=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const s=fs.fstatSync(fd);
    requireValue(s.isFile()&&s.nlink===1&&s.size===st.size&&s.dev===st.dev&&s.ino===st.ino);
    const buf=Buffer.alloc(s.size+1);
    requireValue(fs.readSync(fd,buf,0,buf.length,0)===s.size);
    const bytes=buf.subarray(0,s.size);
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    requireValue(!text.includes('\0'));
    const rows=text.split(/\r\n|[\r\n]/u);
    if(rows.at(-1)==='')rows.pop();
    return {rows,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }finally{fs.closeSync(fd);}
}
// Reopening the same author's tree makes an output look pre-existing.
// Only an earlier sealed creation in this exact workspace may explain it.
function previousCreation(s,t,file,slot){
  if(s.projectReview.workflow.singlePass!==false)return false;
  return !!s.projectAudit?.corrections?.some(({seal,...body})=>{
    if(body.owner!==t.id||seal!==stamp([s.contractVersion,s.projectStamp,body]))return false;
    const old=body.before.find(x=>x.id===t.id),r=old?.receipt;
    const p=r?.runtime?.policy,initial=p?.initialOutputs?.[slot];
    return old?.turn&&old.turn!==t.turn&&r?.owner?.member===t.id&&r.owner.files.includes(file)&&
      r.runtime.member===t.id&&r.runtime.turn===old.turn&&p?.owner===t.id&&p.workspaceId&&
      p.workspaceId===t.projectTrace.policy?.workspaceId&&initial?.file===file&&initial.state==='absent';
  });
}
function binding(s,t,c,slot){
  const file=c?.write?.[slot];
  const initial=t.projectTrace.policy?.initialOutputs?.[slot];
  requireValue(s.projectReview.workflow.traceCommands&&t.worktree?.registry&&t.assignment==='worker'&&
    t.workspace==='worktree'&&s.mode==='workspace-write'&&s.tasks.includes(t)&&
    Number.isSafeInteger(slot)&&file&&initial?.file===file&&
    (initial.state==='absent'||initial.state==='file'&&(c.read.includes(file)||previousCreation(s,t,file,slot))));
  return file;
}
function receipt(s,t,slot,content,lines){
  requireValue(Array.isArray(lines)&&lines.length>0&&lines.length<=64&&new Set(lines).size===lines.length&&
    lines.every(x=>typeof x==='string'&&x.trim()&&!/[\r\n\0]/.test(x))&&Buffer.byteLength(JSON.stringify(lines))<=16384);
  const {rows,bytes,sha256}=content;
  const positions=lines.map(line=>{
    const i=rows.indexOf(line);
    requireValue(i>=0&&i===rows.lastIndexOf(line));
    return i+1;
  });
  return {slot,positions,bytes,physicalLines:rows.length,sha256,
    claim:stamp([s.projectStamp,t.id,t.turn,slot,sha256,positions,lines])};
}
export function matchLines(s,t,c,dir,args,changes){
  requireValue(args&&Object.keys(args).sort().join()==='file,lines'&&changes.changed.includes(args.file));
  const slot=c.write.indexOf(args.file);
  const file=binding(s,t,c,slot);
  return receipt(s,t,slot,read(dir,file),args.lines);
}
export function verifyLines(s,t,c,dir,observed){
  const actions=observed.actions.filter(x=>x.kind==='swarm_check_lines');
  const checks=observed.lineChecks;
  requireValue(actions.length&&actions.length<=64&&Array.isArray(checks)&&checks.length===actions.length);
  for(const check of checks){
    const file=binding(s,t,c,check.slot);
    const content=read(dir,file);
    requireValue(Array.isArray(check.positions));
    const lines=check.positions.map(n=>content.rows[n-1]);
    requireValue(stamp(check)===stamp(receipt(s,t,check.slot,content,lines)));
  }
}

// An optional caller-locked constraint. Both files must already be in the
// same author's scope. Resolve from the frozen input, never the submission.
function pinned(ok){
  if(!ok)throw Error('原件复制范围、唯一位置或逐字内容不符');
}
const plain=x=>typeof x==='string'&&!/[\r\n\0]/u.test(x)&&Buffer.from(x).toString('utf8')===x&&Buffer.byteLength(x)<=4096;
const position=n=>Number.isSafeInteger(n)&&n>=1&&n<=max;
function boundary(line,token,offset,fallback){
  if(!token)return fallback;
  const i=line.indexOf(token,offset);
  pinned(i>=offset&&line.indexOf(token,i+1)===-1);
  return i;
}
export function frozenCopies(s,files,member){
  const cfg=s.projectReview;
  if(!cfg||!Object.hasOwn(cfg,'copies'))return [];
  const rules=cfg.copies,targets=new Set(),resolved=[];
  pinned(s.workspaceOnly===true&&s.mode==='workspace-write'&&cfg.workflow?.traceCommands&&
    Array.isArray(rules)&&rules.length>0&&rules.length<=64);
  for(const r of rules){
    pinned(r&&Object.keys(r).sort().join()===
      'left,member,output,outputLine,prefix,right,source,sourceLine,suffix');
    const c=cfg.controls.find(x=>x.member===r.member);
    pinned(c?.read.includes(r.source)&&c.write.includes(r.output)&&
      cfg.workflow.actors.some(a=>a.member===r.member&&a.assignment==='worker')&&
      [r.sourceLine,r.outputLine].every(position)&&[r.prefix,r.suffix,r.left,r.right].every(plain));
    const key=JSON.stringify([r.output,r.outputLine]);
    pinned(!targets.has(key));targets.add(key);
    if(member!==undefined&&r.member!==member)continue;
    const doc=files.find(x=>x.file===r.source);
    pinned(doc);
    const rows=doc.text.split(/\r\n|[\r\n]/u);
    const line=rows[r.sourceLine-1];
    pinned(typeof line==='string'&&line.length);
    const start=boundary(line,r.left,0,0)+r.left.length;
    const stop=boundary(line,r.right,start,line.length);
    pinned(stop>start);
    const text=r.prefix+line.slice(start,stop)+r.suffix;
    pinned(plain(text));
    resolved.push({source:r.source,file:r.output,position:r.outputLine,text});
  }
  pinned(Buffer.byteLength(JSON.stringify(resolved))<=65536);
  return resolved;
}
export function confirmCopies(s,t,c,dir,files,onlyFile){
  const seen=new Map();
  for(const rule of frozenCopies(s,files,t.id)){
    if(onlyFile!==undefined&&onlyFile!==rule.file)continue;
    const file=binding(s,t,c,c.write.indexOf(rule.file));
    if(!seen.has(file))seen.set(file,read(dir,file));
    pinned(seen.get(file).rows[rule.position-1]===rule.text);
  }
}
