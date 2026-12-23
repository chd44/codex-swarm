import {verifiedInputCopies} from './project-proof.mjs';
import {projectSources} from './project-review.mjs';
// The panel supplies the workspace. The browser can select only standard run IDs.
// Disk/Git operations run off the shared listener, never in a Codex execution thread.
import fs from 'node:fs';
import {identity} from './core-identity.mjs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {atomic, key, lock, storageBlocker, read} from './run-state.mjs';
import {discardStorageTree, verifyStorageTree, snapshotCwd} from './worktrees.mjs';

const valid=id=>typeof id==='string'&&/^\d{8}-\d{6}-[0-9a-f]{6}$/.test(id);
const settings='.storage-v1.json';
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false});
const safeDir=p=>stat(p)?.isDirectory()&&fs.realpathSync(p)===p;
const regular=p=>{const s=stat(p);return s?.isFile()&&s.nlink===1;};
const hash=()=>createHash('sha256');
const previews=new WeakMap(),busy=new WeakSet();

function offload(data){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:data});
    worker.once('error',()=>reject(Error('无法启动数据检查')));
    worker.once('message',m=>m.error?reject(Error(m.error)):resolve(m.result));
    worker.once('exit',()=>reject(Error('数据检查中断，请刷新核对')));
  });
}

export async function storageRequest(panel,input){
  if(busy.has(panel))throw Error('正在处理，请稍候');
  if(!panel.owns()||panel.closed||!input||typeof input!=='object')throw Error('需要有效的管理看板');
  const {op,id,pinned,days,mode,ids,ticket}=input;
  let request;
  switch(op){
    case 'list':request={op};break;
    case 'pin':
      if(!valid(id)||typeof pinned!=='boolean')throw Error('保留选项无效');
      request={op,id,pinned};break;
    case 'retention':
      if(!Number.isInteger(days)||days<1||days>3650)throw Error('保留天数须为 1 至 3650 的整数');
      request={op,days};break;
    case 'preview':
      if(!['files','all'].includes(mode)||!Array.isArray(ids)||!ids.length||ids.length>500||
          !ids.every(valid)||new Set(ids).size!==ids.length)throw Error('请选择 1 至 500 个不同的蜂巢');
      previews.delete(panel);
      request={op,mode,ids};break;
    case 'cancel':
    case 'confirm':{
      const plan=previews.get(panel);
      if(!plan||plan.ticket!==ticket||Date.now()>=plan.until)throw Error('预览已失效，请重新核对');
      previews.delete(panel);
      if(op==='cancel')return {ok:true};
      request={op,mode:plan.mode,items:plan.items};break;
    }
    default:throw Error('无法识别的数据操作');
  }
  busy.add(panel);
  try{
    const result=await offload({cwd:panel.cwd,dir:panel.dir,request});
    if(op!=='preview')return result;
    const {items,rows,total}=result;
    if(!items.some(i=>i.stamp))return {rows,total,mode};
    const plan={ticket:key(),until:Date.now()+120000,mode,items};
    previews.set(panel,plan);
    return {ticket:plan.ticket,mode,rows,total};
  }finally{busy.delete(panel);}
}

function preferences(root){
  const file=path.join(root,settings);
  if(!stat(file))return {version:1,days:30,pins:[]};
  if(regular(file)){
    const p=read(root,settings);
    if(p?.version===1&&Number.isInteger(p.days)&&p.days>=1&&p.days<=3650&&
       Array.isArray(p.pins)&&p.pins.every(valid))return p;
  }
  throw Error('无法确认保留设置，未清理任何记录');
}

function bindings(root){
  const linked=new Set();
  for(const name of fs.readdirSync(root)){
    if(!/^\.chat-[a-f0-9]{64}$/.test(name))continue;
    const file=path.join(root,name);
    if(!regular(file)||stat(file).size>200)return null;
    const id=fs.readFileSync(file,'utf8').trim();
    if(!valid(id))return null;
    linked.add(id);
  }
  return linked;
}

// Only inspect the files that belong to this run. Never descend into a link,
// mount or directory owned by another project. Count allocated file blocks.
const inputName=name=>/^inputs-[0-9a-f]{32}$/.test(name);
function checkedInputs(s,dir=s.runDir){
  const names=fs.readdirSync(dir).filter(inputName);
  if(!names.length)return [];
  const copies=verifiedInputCopies({...s,runDir:dir},s.operationGrants?.scope==='assigned'?undefined:projectSources(s));
  if(names.length!==copies.length||copies.some(x=>!names.includes(path.basename(x.dir))))
    throw Error('资料目录与已登记岗位不一致');
  return copies;
}
function inventory(dir){
  const sizes={history:0,trees:0,snapshots:0},names=[],fingerprint=hash();
  const base=stat(dir);
  let danger='';
  function walk(folder,group){
    for(const name of fs.readdirSync(folder).sort()){
      const file=path.join(folder,name),s=fs.lstatSync(file,{bigint:true});
      const parent=folder===dir;
      let bucket=group;
      if(parent){
        if(inputName(name)&&s.isDirectory())bucket='history';
        else if(name==='worktrees'&&s.isDirectory())bucket='trees';
        else if(/^snapshot-[a-zA-Z0-9]{6}$/.test(name)&&s.isDirectory())bucket='snapshots';
        else if(!['state.json','session.json','launch.lock','service.lock'].includes(name)||!s.isFile())
          danger='有无法识别的文件，需人工核对';
        else if(name.endsWith('.lock')&&s.size!==0n)danger='锁文件内容异常';
        if(bucket!=='history')names.push(name);
      }
      if(s.dev!==BigInt(base.dev)||s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile())||
          (s.isFile()&&s.nlink!==1n)){
        danger='有链接、挂载或特殊文件，未纳入清理';continue;
      }
      // Lock files can be created when reserving a previously offline record.
      if(!(parent&&['launch.lock','service.lock'].includes(name)&&s.size===0n)){
        fingerprint.update(JSON.stringify([path.relative(dir,file),String(s.ino),String(s.size),
          String(s.ctimeNs),String(s.mtimeNs),String(s.mode)]));
      }
      if(s.isDirectory())walk(file,bucket);
      else sizes[bucket]+=Number(s.blocks)*512;
    }
  }
  fingerprint.update(JSON.stringify([base.dev,base.ino]));
  walk(dir,'history');
  return {sizes,names,danger,fingerprint};
}

// Each joint source must be the exact tree already checked against the main workspace.
function appliedSnapshot(t,writers){
  const {revision,parts}=t.snapshot;
  if(!revision||t.verdict?.kind!=='pass'||t.verdict.revision!==revision)return false;
  if(t.checkKind==='combined'){
    return Array.isArray(parts)&&parts.length>1&&parts.length===t.dependencies.length&&
      new Set(t.dependencies).size===parts.length&&parts.every((p,i)=>p.id===t.dependencies[i]&&p.tree&&
        writers.some(w=>w.id===p.id&&w.worktree.appliedTree===p.tree));
  }
  const w=writers.find(w=>w.id===t.reviewOf);
  return w?.acceptance?.stage==='applied'&&w.acceptance.revision===revision;
}

// A cached "0 pending" is only a hint. Recheck Git, including ignored files,
// and verify each exported copy against the digest from the review.
function verifyCopies(s,names){
  const tasks=[s.planner,...s.tasks],dir=s.runDir;
  try{checkedInputs(s);}catch{return '资料副本、原件或目录已变化，请核对';}
  const writers=tasks.filter(t=>t.worktree),copies=tasks.filter(t=>t.snapshot);
  const treeDir=path.join(dir,'worktrees');
  const trees=names.includes('worktrees')?fs.readdirSync(treeDir):[];
  const snaps=names.filter(n=>n.startsWith('snapshot-'));
  const registries=writers.filter(t=>t.worktree.registry).map(t=>t.id+'.admin');
  if(trees.length!==writers.length+registries.length||registries.some(n=>!trees.includes(n))||snaps.length!==copies.length||
      new Set(writers.map(t=>t.id)).size!==writers.length||
      new Set(copies.map(t=>t.snapshot.key)).size!==copies.length)
    return '有未登记的工作树或快照';
  try{
    for(const t of writers){
      if(!trees.includes(t.id)||!safeDir(path.join(treeDir,t.id))||
          !regular(path.join(treeDir,t.id,'.git')))return '工作树登记已变化';
      verifyStorageTree(s,t);
    }
  }catch{return '工作树或已合回的文件有变化，无法确认副本可移除';}
  try{
    for(const t of copies){
      if(!snaps.includes(t.snapshot.key)||!appliedSnapshot(t,writers))return '快照仍有关联复核';
      const snap=snapshotCwd(s,t);
      // The exported snapshot is an empty Git repository with no commits.
      const meta=path.join(snap,'.git');
      if(fs.readdirSync(meta).some(n=>!['HEAD','config','objects','refs'].includes(n))||
          fs.readdirSync(path.join(meta,'objects')).some(n=>!['info','pack'].includes(n))||
          fs.readdirSync(path.join(meta,'refs')).some(n=>!['heads','tags'].includes(n))||
          ['objects/info','objects/pack','refs/heads','refs/tags'].some(n=>fs.readdirSync(path.join(meta,n)).length))
        return '快照里有额外的 Git 数据';
    }
  }catch{return '复核快照已变化或无法验证';}
  return '';
}

// A missing lock file is normal on older records. Inspect existing locks
// without creating files during a list or preview. Confirmation takes both.
function occupied(dir){
  for(const name of ['launch','service']){
    if(!stat(path.join(dir,name+'.lock')))continue;
    try{fs.closeSync(lock(dir,name,true));}
    catch{return '目录正被占用，请稍后重试';}
  }
  return '';
}

function inspect(ctx,id){
  const {root,cwd,current,prefs,linked}=ctx;
  const dir=path.join(root,id);
  if(!valid(id)||!safeDir(dir)||stat(dir).dev!==stat(root).dev)return null;
  const row={id,title:'未命名蜂巢',at:null,current:id===current,pinned:prefs.pins.includes(id),
    bound:linked===null||linked.has(id),history:0,trees:0,snapshots:0,total:0,reason:'',valid:false};
  try{
    if(!regular(path.join(dir,'state.json')))throw Error();
    const s=read(dir);
    if(s.cwd!==cwd||s.runDir&&s.runDir!==dir)return null;
    if(!['read-only','workspace-write'].includes(s.mode)||!Array.isArray(s.tasks))throw Error();
    row.valid=true;
    row.title=typeof s.title==='string'&&s.title.trim()?s.title.trim().slice(0,100):row.title;
    row.at=Number.isSafeInteger(s.completedAt)&&s.completedAt>0&&s.completedAt<=Date.now()?s.completedAt:null;
    const {sizes,names,danger,fingerprint}=inventory(dir);
    Object.assign(row,sizes);
    row.total=sizes.history+sizes.trees+sizes.snapshots;
    row.reason=row.pinned?'永久保留':row.current?'当前看板':stat(path.join(dir,'session.json'))?'看板在线或登记未释放':
      danger||storageBlocker(s)||(s.runDir!==dir||!Number.isFinite(s.idleSeconds)||s.connection!=='idle'?
        '无法核实后台状态':(!ctx.confirming&&occupied(dir))||verifyCopies(s,names));
    const stamp=fingerprint.update(JSON.stringify(s)).digest('hex');
    return {row,s,stamp};
  }catch{
    row.reason='记录缺失或状态不明';
    row.valid=false;
    return {row};
  }
}

function selected(ctx,id,mode){
  const checked=inspect(ctx,id);
  if(!checked)return {row:{id,title:'记录不可用',reason:'记录已移走或路径不匹配',bytes:0}};
  const {row}=checked;
  if(!row.reason&&mode==='all'&&row.bound)row.reason='仍有聊天绑定，请先在原聊天接回其他蜂巢';
  if(!row.reason&&mode==='files'&&!row.trees&&!row.snapshots)row.reason='没有可清理的工作树或快照';
  row.bytes=row.reason?0:mode==='all'?row.total:row.trees+row.snapshots;
  return checked;
}

function reserve(dir,name){
  const file=path.join(dir,name+'.lock');
  if(stat(file)&&!regular(file))throw Error('锁文件不安全');
  return lock(dir,name);
}

// Mutate only a reserved run. Keep history valid between individual removals.
// Never recursively delete a run directory with unrecognized user files.
function clean(ctx,checked,mode){
  const {s}=checked,dir=s.runDir;
  const checkpoint=()=>{
    s.version=(Number.isSafeInteger(s.version)?s.version:0)+1;
    atomic(dir,'state.json',s);
  };
  for(const t of s.tasks.filter(t=>t.worktree)){
    discardStorageTree(s,t);
    t.worktreeDiscarded=true;
    checkpoint();
  }
  for(const t of s.tasks.filter(t=>t.snapshot)){
    const snap=snapshotCwd(s,t);
    fs.rmSync(snap,{recursive:true});
    // Keep the evidence bound to its revision, never the removed checkout's key.
    const {revision,commands}=t.snapshot;
    t.checkEvidence={revision,commands};
    delete t.snapshot;
    checkpoint();
  }
  const trees=path.join(dir,'worktrees');
  if(stat(trees))fs.rmdirSync(trees);
  if(mode==='files')return;
  if(bindings(ctx.root)?.has(checked.row.id)!==false)throw Error('聊天绑定发生变化');
  if(fs.readdirSync(dir).some(n=>!inputName(n)&&!['state.json','launch.lock','service.lock'].includes(n)))throw Error('内容已变化');
  // An atomic rename prevents a launcher from attaching to a half-deleted run.
  const stage=path.join(ctx.root,'.removing-'+key(16));
  fs.renameSync(dir,stage);
  try{
    const inputs=checkedInputs(s,stage);
    for(const copy of inputs){
      const parents=new Set();
      for(const file of copy.files){
        for(let p=path.dirname(file);p!==copy.dir;p=path.dirname(p))parents.add(p);
        fs.unlinkSync(file);
      }
      for(const p of [...parents].sort((a,b)=>b.length-a.length))fs.rmdirSync(p);
      fs.rmdirSync(copy.dir);
    }
    const files=fs.readdirSync(stage);
    if(files.some(n=>!['state.json','launch.lock','service.lock'].includes(n)||!regular(path.join(stage,n))))
      throw Error('内容已变化');
    for(const name of ['launch.lock','service.lock','state.json'])fs.unlinkSync(path.join(stage,name));
    fs.rmdirSync(stage);
  }catch(error){
    if(!stat(dir)&&stat(stage))fs.renameSync(stage,dir);
    throw error;
  }
}

function apply(ctx,mode,item){
  const row={...item.row,done:false};
  if(!item.stamp)return row;
  const dir=path.join(ctx.root,row.id),fds=[];
  try{
    if(!safeDir(dir)||!regular(path.join(dir,'state.json'))||stat(dir).dev!==stat(ctx.root).dev)
      return {...row,reason:'记录已移走或路径已变化'};
    // Normal runs already have both locks. For an older run, check the plan
    // before creating either file, then verify it again under the locks.
    if(!stat(path.join(dir,'launch.lock'))||!stat(path.join(dir,'service.lock'))){
      ctx.linked=bindings(ctx.root);
      const before=selected(ctx,row.id,mode);
      if(before.row.reason||before.stamp!==item.stamp)
        return {...row,reason:before.row.reason||'预览后内容已变化，请重新预览'};
    }
    fds.push(reserve(dir,'launch'));
    fds.push(reserve(dir,'service'));
    ctx.linked=bindings(ctx.root);
    const fresh=selected(ctx,row.id,mode);
    if(fresh.row.reason||fresh.stamp!==item.stamp)
      return {...row,reason:fresh.row.reason||'预览后内容已变化，请重新预览'};
    clean(ctx,fresh,mode);
    return {...row,done:true};
  }catch{
    return {...row,reason:'目录正忙或清理未完成，请刷新核对'};
  }finally{for(const fd of fds)fs.closeSync(fd);}
}

function manage({cwd,dir,request:r}){
  const root=path.join(cwd,'work','codex-swarm','.'+identity.channel),current=path.basename(dir);
  if(!valid(current)||path.dirname(dir)!==root||!safeDir(root)||!safeDir(dir)||
      !regular(path.join(dir,'state.json'))||read(dir).cwd!==cwd)throw Error('只支持当前项目的标准运行目录');
  // Git status is an inspection here and must not refresh users' indexes.
  process.env.GIT_OPTIONAL_LOCKS='0';
  const mutating=['pin','retention','confirm'].includes(r.op);
  const fd=mutating?reserve(root,'.storage'):null;
  try{
    const prefs=preferences(root);
    const ctx={cwd,dir,root,current,prefs,linked:bindings(root),confirming:r.op==='confirm'};
    switch(r.op){
      case 'list':{
        const rows=[];
        for(const id of fs.readdirSync(root).filter(valid).sort().reverse()){
          const info=inspect(ctx,id);
          if(info)rows.push(info.row);
        }
        return {rows,days:prefs.days};
      }
      case 'pin':
        if(!inspect(ctx,r.id)?.row.valid)throw Error('无法核实这条记录');
        prefs.pins=prefs.pins.filter(id=>id!==r.id);
        if(r.pinned)prefs.pins.push(r.id);
        atomic(root,settings,prefs);
        return {ok:true};
      case 'retention':
        prefs.days=r.days;
        atomic(root,settings,prefs);
        return {ok:true};
      case 'preview':{
        const items=r.ids.map(id=>{
          const {row,stamp}=selected(ctx,id,r.mode);
          return {row,stamp:row.reason?null:stamp};
        });
        const rows=items.map(i=>i.row);
        return {items,rows,total:rows.reduce((n,r)=>n+r.bytes,0)};
      }
      case 'confirm':{
        const rows=r.items.map(i=>apply(ctx,r.mode,i));
        return {rows,total:rows.reduce((n,r)=>n+(r.done?r.bytes:0),0)};
      }
    }
  }finally{if(fd!==null)fs.closeSync(fd);}
}
if(!isMainThread){
  try{parentPort.postMessage({result:manage(workerData)});}
  catch(error){
    const message=error.message||'';
    parentPort.postMessage({error:/^(只支持当前项目|无法核实这条记录|无法确认保留设置)/.test(message)
      ?message:'无法安全读取项目数据，请核对权限与占用后重试'});
  }
}
