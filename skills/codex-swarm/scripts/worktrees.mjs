import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function git(cwd,args,{index,input,objects}={}) {
  const env={...process.env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0'};
  for (const key of ['GIT_DIR','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_WORK_TREE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  if(objects){
    env.GIT_OBJECT_DIRECTORY=objects;
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES=JSON.stringify(path.join(common(cwd),'objects'));
  }
  if(objects)env.GIT_OPTIONAL_LOCKS='0';
  if(index)env.GIT_INDEX_FILE=index;
  try {
    return execFileSync('git',['--literal-pathspecs','-c','core.hooksPath=/dev/null','-C',cwd,...args],
      {env,input,stdio:['pipe','pipe','pipe'],maxBuffer:16*1024*1024,timeout:60000});
  } catch(error) {
    throw new Error(error.stderr?.toString().trim() || error.message);
  }
}
const value=(cwd,args)=>git(cwd,args).toString().trimEnd();
const common=cwd=>fs.realpathSync(value(cwd,['rev-parse','--path-format=absolute','--git-common-dir']));
function location(state,t,create=true) {
  if(!/^[a-zA-Z0-9_-]+$/.test(t.id) || !state.runDir)throw Error('工作树运行目录或编号无效');
  const parent=path.join(fs.realpathSync(state.runDir),'worktrees');
  if(create)fs.mkdirSync(parent,{recursive:true});
  if(fs.realpathSync(parent)!==parent)throw Error('工作树目录不能是符号链接');
  return path.join(parent,t.id);
}
// A locked project uses a separate bare registry per writer. Git still
// creates a real detached linked worktree, but the source has no new
// registration, reference or loose object. Its object database is read only.
const registryPath=dir=>dir+'.admin';
function sourceObjects(state){
  const objects=fs.realpathSync(path.join(common(state.cwd),'objects'));
  if(/[\r\n]/.test(objects))throw Error('原对象库路径无法作为只读基线');
  return objects+'\n';
}
function registryDigest(dir){
  const root=registryPath(dir);
  if(fs.realpathSync(root)!==root||!fs.lstatSync(root).isDirectory()||
     fs.lstatSync(path.join(root,'.git'),{throwIfNoEntry:false}))throw Error('工作树管理目录已变化');
  const links=path.join(root,'worktrees');
  const registered=fs.lstatSync(links,{throwIfNoEntry:false});
  if(registered&&(!registered.isDirectory()||fs.realpathSync(links)!==links||
     fs.readdirSync(links).some(id=>id!==path.basename(dir))))throw Error('工作树管理登记已变化');
  return snapshotDigest(root,new Set([links]));
}
function ownerRepository(state,t,dir){
  if(!t.worktree?.registry){
    if(state.projectReview?.workflow)throw Error('缺少私有工作树登记');
    return state.cwd;
  }
  const repo=registryPath(dir);
  if(!state.projectReview?.workflow||registryDigest(dir)!==t.worktree.registry||
     fs.readFileSync(path.join(repo,'objects/info/alternates'),'utf8')!==sourceObjects(state))
    throw Error('独立工作树管理目录或来源已变化');
  return repo;
}
function addDetached(state,dir,base){
  if(!state.projectReview?.workflow){
    git(state.cwd,['worktree','add','--detach',dir,base]);return {path:dir,base};
  }
  const repo=registryPath(dir);
  const format=value(state.cwd,['rev-parse','--show-object-format']);
  if(!['sha1','sha256'].includes(format))throw Error('无法确认 Git 对象格式');
  const alternate=sourceObjects(state);
  fs.mkdirSync(repo,{mode:0o700});
  try{
    git(repo,['init','--bare','--quiet','--template=','--object-format='+format,'.']);
    fs.writeFileSync(path.join(repo,'objects/info/alternates'),alternate,{flag:'wx',mode:0o600});
    const registry=registryDigest(dir);
    git(repo,['worktree','add','--detach',dir,base]);
    return {path:dir,base,registry};
  }catch(error){
    // Never orphan an existing checkout if Git failed after registering it.
    if(!fs.existsSync(dir)&&!fs.existsSync(path.join(repo,'worktrees')))
      fs.rmSync(repo,{recursive:true,force:true});
    throw error;
  }
}
function verified(state,t) {
  if(!t.worktree || state.mode!=='workspace-write')throw Error('没有可管理的工作树');
  const dir=location(state,t,false);
  const repo=ownerRepository(state,t,dir);
  if(dir!==t.worktree.path || fs.realpathSync(dir)!==dir ||
    fs.realpathSync(value(dir,['rev-parse','--show-toplevel']))!==dir ||
    common(dir)!==common(repo) ||
    !git(repo,['worktree','list','--porcelain','-z']).toString().split('\0').includes('worktree '+dir))
    throw Error('工作树路径或 Git 登记已变化，请检查后再操作');
  return dir;
}
// The registry content digest is an integrity check, not its identity.
// Two clean worktrees deliberately share an identical registry template.
export function registryEvidence(s,t){
  const dir=verified(s,t);
  const info=folder=>{
    const st=fs.statSync(folder,{bigint:true});
    if(!st.isDirectory())throw Error('登记目录不可用');
    return createHash('sha256').update(st.dev+':'+st.ino).digest('hex');
  };
  const directoryId=info(common(dir)),sourceId=info(common(s.cwd));
  const root=fs.realpathSync(value(s.cwd,['rev-parse','--show-toplevel']));
  const workspace=path.join(dir,path.relative(root,fs.realpathSync(s.cwd)));
  if(!t.worktree.registry||directoryId===sourceId||fs.realpathSync(workspace)!==workspace)
    throw Error('工作树登记未独立');
  return {owner:t.id,directoryId,sourceId,workspaceId:createHash('sha256').update(workspace).digest('hex')};
}
export function verifyParallelBase(state){
  const expected=state.routing?.parallelBase;
  if(!expected)return;
  if(value(state.cwd,['rev-parse','--verify','HEAD^{commit}'])!==expected||
     value(state.cwd,['--no-optional-locks','--no-literal-pathspecs','status','--porcelain','--untracked-files=normal','--','.',':(exclude)work/codex-swarm']))
    throw Error('并行基线已变化，请重新确认分工');
}

export function taskCwd(state,t) {
  if(t.reviewOf||t.checkKind==='combined')return snapshotCwd(state,t);
  if(t.worktreeDiscarded)throw Error('该工作树已丢弃，请显式重跑成员以从当前 HEAD 重建');
  if(!t.worktree && (state.mode!=='workspace-write' || t.workspace!=='worktree'))return state.cwd;
  let root;
  try { root=value(state.cwd,['rev-parse','--show-toplevel']); }
  catch(e){if(!state.routing?.parallelBase&&!t.worktree && e.message.includes('not a git repository'))return state.cwd;throw e;}
  const subdir=path.relative(fs.realpathSync(root),fs.realpathSync(state.cwd));
  let dir;
  const newTree=!t.worktree;
  if(t.worktree){
    dir=verified(state,t);
  }else{
    verifyParallelBase(state);
    dir=location(state,t);
    const base=value(root,['rev-parse','--verify','HEAD^{commit}']);
    if(fs.existsSync(dir))throw Error('工作树目标目录已存在，请先检查');
    t.worktree=addDetached(state,dir,base);
  }
  // An untracked workspace directory may not exist at HEAD. Never follow a
  // checkout symlink when recreating missing directory components.
  try {
    for(const name of subdir.split(path.sep).filter(Boolean)){
      if(name==='..')throw Error('工作目录超出 Git 根目录');
      dir=path.join(dir,name);
      try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
      if(!fs.lstatSync(dir).isDirectory())throw Error('工作树子路径不是目录：'+name);
    }
    return dir;
  } catch(error) {
    if(newTree)discardWorktree(state,t,true);
    throw error;
  }
}
// Snapshot tracked and non-ignored untracked files without modifying either real index.
const privateStorage='private-index-and-objects';
function scratchIndex(tmp,isolated){
  const options={index:path.join(tmp,'index')};
  if(isolated){
    options.objects=path.join(tmp,'objects');
    fs.mkdirSync(options.objects,{mode:0o700});
  }
  return options;
}
function review(state,t,filesOnly=false,preview=false,consume=null) {
  const dir=verified(state,t);
  const tmp=fs.mkdtempSync(path.join(preview?os.tmpdir():state.runDir,'review-'));
  try {
    const options=scratchIndex(tmp,preview||state.projectReview?.workflow);
    git(dir,['read-tree','HEAD'],options);
    git(dir,['add','-A','--','.'],options);
    const tree=git(dir,['write-tree'],options).toString().trim();
    const base=t.worktree.appliedTree || t.worktree.base;
    const args=['diff','--no-ext-diff','--no-textconv','--no-renames',base,tree];
    const names=git(dir,[...args,'--name-only','-z','--'],options);
    const files=new TextDecoder('utf-8',{fatal:true}).decode(names).split('\0').filter(Boolean);
    if(filesOnly)return files.length;
    const patch=git(dir,[...args,'--binary','--full-index','--src-prefix=a/','--dst-prefix=b/','--'],options);
    const revision=createHash('sha256').update(base).update(tree).update(patch).digest('hex');
    const delta={revision,tree,base,files,patch};
    return consume?consume(delta,options.objects):delta;
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
export function reviewFileCount(state,t,preview=false){return review(state,t,true,preview);}
export function worktreeDiff(state,t) {
  const {revision,files,patch}=review(state,t);
  return {revision,files,diff:patch.toString()};
}
// A reviewer runs in a private export of the same Git tree used by Diff.
// Keep an independent index and never hand the writer's live path to a reviewer.
export function makeSnapshot(state,source,expectedRevision) {
  return review(state,source,false,false,({revision,tree,files},objects)=>{
    if(expectedRevision&&revision!==expectedRevision)throw Error('验收版本已变化，请重新验收');
    if(!files.length)throw Error('工作树没有待验收的改动');
    return exportSnapshot(state,source.worktree.path,{revision,tree,files},objects);
  });
}

// Compose independent deltas in a private Git index. Neither the working
// directories nor their actual indexes are used as the integration target.
export function jointSnapshot(state,sources){
  const parts=[],patches=[],files=[],seen=new Set();
  let base;
  for(const source of sources){
    const part=review(state,source);
    if(source.worktree.appliedTree||base&&base!==part.base)throw Error('联合验收需要同一基线下尚未合回的改动');
    if(!part.files.length)throw Error('@'+source.id+' 暂无实际改动可验收');
    base=part.base;
    for(const file of part.files){
      const key=file.normalize('NFD').toLowerCase();
      if(seen.has(key))throw Error('联合验收遇到文件冲突：'+file);
      seen.add(key);files.push(file);
    }
    patches.push(part.patch);
    parts.push({id:source.id,revision:part.revision,tree:part.tree,files:part.files});
  }
  const dir=sources[0].worktree.path;
  return compose(state,dir,base,patches,(tree,options)=>{
    const revision=createHash('sha256').update(JSON.stringify([base,parts,tree])).digest('hex');
    const data=jointPatch(state,dir,base,tree,options);
    const exported=exportSnapshot(state,dir,{tree,files,revision},options.objects);
    const comparison={base,tree,sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length};
    return {...exported,parts,comparison};
  });
}

// Private Git objects never need to survive a review. Reproduce the exact
// tree from checked source deltas when a resumed task needs a comparison.
function compose(state,dir,base,patches,consume,publish=false){
  const tmp=fs.mkdtempSync(path.join(state.runDir,'combine-'));
  try{
    const options=scratchIndex(tmp,state.projectReview?.workflow&&!publish);
    git(dir,['read-tree',base],options);
    git(dir,['apply','--cached','--binary','--whitespace=nowarn','-'],{...options,input:Buffer.concat(patches)});
    const tree=git(dir,['write-tree'],options).toString().trim();
    return consume(tree,options);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}

// Regenerate the diff from immutable Git objects, not the current writer
// files. The snapshot and provenance are checked again at final review.
function jointPatch(s,dir,base,tree,options){
  if(![base,tree].every(x=>/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x)))throw Error('联合基线标识无效');
  const sub=path.relative(fs.realpathSync(value(s.cwd,['rev-parse','--show-toplevel'])),fs.realpathSync(s.cwd));
  return git(dir,['diff','--no-ext-diff','--no-textconv','--no-color','--no-renames',
    '--full-index','--src-prefix=a/','--dst-prefix=b/',...(sub?['--relative='+sub]:[]),base,tree,'--',sub||'.'],options);
}
function checkComparison(s,t,patches){
  const {parts,comparison:c,revision}=t.snapshot;
  if(!c){
    if(s.coreId)throw Error('联合验收缺少冻结基线');
    return;
  }
  const actor=s.tasks.find(x=>x.id===parts[0].id);
  if(!actor?.worktree||actor.worktree.base!==c.base||
     createHash('sha256').update(JSON.stringify([c.base,parts,c.tree])).digest('hex')!==revision)
    throw Error('联合验收基线或版本已变化');
  const dir=verified(s,actor);
  const bytes=s.projectReview?.workflow?compose(s,dir,c.base,patches,(tree,options)=>{
    if(tree!==c.tree)throw Error('联合树重建不一致');
    return jointPatch(s,dir,c.base,tree,options);
  }):jointPatch(s,dir,c.base,c.tree);
  if(bytes.length!==c.bytes||createHash('sha256').update(bytes).digest('hex')!==c.sha256)
    throw Error('联合验收基线差异不一致');
  return bytes;
}
export function comparisonPage(s,t,page=0){
  if(t.checkKind!=='combined'||!t.snapshot?.comparison||!Number.isSafeInteger(page)||page<0)
    throw Error('无效的联合验收请求');
  const data=checkJoint(s,t);
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
  const size=16384,pages=Math.max(1,Math.ceil(text.length/size));
  if(page>=pages)throw Error('超出差异页数');
  const {base,tree,sha256}=t.snapshot.comparison;
  return {base,tree,revision:t.snapshot.revision,sha256,page,pages,diff:text.slice(page*size,(page+1)*size)};
}

// An earlier manual application may have advanced one writer's baseline.
// Accept it only while the reviewed files still match the actual workspace.
export function reportStamp(state,id){
  const t=state.tasks.find(w=>w.id===id);
  if(!t||t.workspace!=='read-only'||t.status!=='done'||!t.turn||
     ((t.reviewOf||t.checkKind)&&t.verdict?.kind!=='pass'))throw Error('@'+id+' 的报告未就绪');
  return createHash('sha256').update(JSON.stringify([id,t.turn,t.result,t.verdict,t.snapshot?.revision])).digest('hex');
}
export function checkJoint(state,task,seen=new Map()){
  if(seen.get(task)==='checked')return;
  if(seen.has(task))throw Error('联合验收的来源存在循环');
  seen.set(task,'checking');
  const parts=task.snapshot?.parts;
  const code=task.codeSources||task.dependencies;
  if(task.reportSources){
    const reports=task.reportSources;
    if(!task.codeSources||reports.length!==task.snapshot?.reports?.length||
      new Set([...code,...reports]).size!==task.dependencies.length||
      task.dependencies.some(id=>!code.includes(id)&&!reports.includes(id))||
      reports.some((id,i)=>reportStamp(state,id)!==task.snapshot.reports[i]))
      throw Error('只读报告已变化，请重新联合验收');
    for(const id of reports){
      const upstream=state.tasks.find(x=>x.id===id);
      if(upstream.checkKind==='combined')checkJoint(state,upstream,seen);
    }
  }
  if(!parts?.length||parts.length!==code.length)throw Error('联合验收缺少来源记录');
  snapshotCwd(state,task);
  const patches=[];
  for(const [i,p] of parts.entries()){
    const w=state.tasks.find(x=>x.id===p.id);
    if(!w?.worktree||w.id!==code[i]||w.status!=='done'||w.worktreeDiscarded)
      throw Error('联合验收的来源已变化');
    const delta=review(state,w);
    if(delta.revision===p.revision&&delta.tree===p.tree){
      if(state.projectReview?.workflow)patches.push(delta.patch);
      continue;
    }
    if(w.worktree.appliedTree===p.tree&&delta.tree===p.tree){
      const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
      if(state.projectReview?.workflow){
        const original=review(state,{...w,worktree:{...w.worktree,appliedTree:undefined}});
        if(original.revision!==p.revision||original.tree!==p.tree)throw Error('已合回差异与原快照不符');
        patches.push(original.patch);
      }
      const tmp=fs.mkdtempSync(path.join(state.runDir,'joint-applied-'));
      try{
        const opt={index:path.join(tmp,'index')};
        git(root,['read-tree',p.tree],opt);
        if(!git(root,['diff','--no-ext-diff','--no-textconv','--name-only','-z',p.tree,'--',...p.files],opt).length)continue;
      }finally{fs.rmSync(tmp,{recursive:true,force:true});}
    }
    throw Error('@'+w.id+' 的改动已变化，请重新联合验收');
  }
  const bytes=checkComparison(state,task,patches);
  seen.set(task,'checked');
  return bytes;
}
function exportSnapshot(state,dir,{revision,tree,files},objects){
  const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
  const sub=path.relative(root,fs.realpathSync(state.cwd));
  if(sub&&files.some(f=>!f.startsWith(sub+'/')))throw Error('快照含授权目录之外的改动');
  const base=fs.realpathSync(state.runDir);
  const dest=fs.mkdtempSync(path.join(base,'snapshot-'));
  const tmp=fs.mkdtempSync(path.join(base,'snapshot-index-'));
  try{
    const options={index:path.join(tmp,'index'),objects};
    const subtree=sub?tree+':'+sub:tree;
    git(dir,['read-tree',subtree],options);
    const entries=git(dir,['ls-files','--stage','-z'],options).toString().split('\0').filter(Boolean);
    if(entries.some(e=>!/^1(?:00644|00755|20000) /.test(e)))throw Error('快照暂不支持子模块');
    // The original repository may enclose runDir. Stop git discovery at the export.
    git(dest,['init','--quiet','--template=']);
    git(dir,['checkout-index','--all','--prefix='+dest+path.sep],options);
    const digest=snapshotDigest(dest);
    return {key:path.basename(dest),revision,digest,...(objects?{storage:privateStorage}:{}),files:files.map(f=>sub?f.slice(sub.length+1):f)};
  }catch(e){
    fs.rmSync(dest,{recursive:true,force:true});
    throw e;
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}

// Feed the same bytes into snapshot and Git blob digests without allocating
// a second copy of a large export in the panel or its storage worker.
function hashFile(digest,file,size){
  const buffer=Buffer.allocUnsafe(Math.min(size+1,65536));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    let n;
    while((n=fs.readSync(fd,buffer,0,buffer.length,null)))digest.update(buffer.subarray(0,n));
  }finally{fs.closeSync(fd);}
}
function snapshotDigest(root,exclude=null) {
  const hash=createHash('sha256');
  function scan(dir) {
    for(const name of fs.readdirSync(dir).sort()){
      const file=path.join(dir,name),st=fs.lstatSync(file);
      if(exclude?.has(file)||name==='.git'&&dir===root&&(exclude||st.isDirectory()))continue;
      hash.update(JSON.stringify([path.relative(root,file),st.mode,st.isFile()?st.size:null]));
      if(st.isDirectory())scan(file);
      else if(st.isSymbolicLink()){
        const link=fs.readlinkSync(file);
        let target;
        try{target=fs.realpathSync(file);}catch{throw Error('快照含无效链接');}
        if(path.isAbsolute(link)||!within(root,path.resolve(dir,link))||!within(root,target)||within(path.join(root,'.git'),target))
          throw Error('快照链接超出验收目录');
        hash.update(JSON.stringify(link));
      }else if(st.isFile())hashFile(hash,file,st.size);
      else throw Error('快照含不支持的文件');
    }
  }
  scan(root);
  return hash.digest('hex');
}

export function snapshotCwd(state,t) {
  const snap=t.snapshot;
  if(t.workspace!=='read-only'||!snap||!/^snapshot-[a-zA-Z0-9]{6}$/.test(snap.key))
    throw Error('验收快照不可用，请重新验收');
  if(state.projectReview?.workflow&&snap.storage!==privateStorage)
    throw Error('缺少审查快照的独立索引和对象库记录，请重新验收');
  const dir=path.join(fs.realpathSync(state.runDir),snap.key);
  if(!fs.existsSync(dir)||fs.realpathSync(dir)!==dir||!fs.lstatSync(path.join(dir,'.git'),{throwIfNoEntry:false})?.isDirectory()||
     snapshotDigest(dir)!==snap.digest)throw Error('快照缺失或已变化，请重新验收');
  return dir;
}

// Resolve existing directory components even when the leaf is a new file.
function canonicalTarget(file){
  if(fs.existsSync(file))return fs.realpathSync.native(file);
  const parent=path.dirname(file);
  if(parent===file)return file;
  return path.join(canonicalTarget(parent),path.basename(file));
}
const within=(parent,file)=>file===parent || file.startsWith(parent+path.sep);
// Directory identity also covers case and normalization aliases on macOS filesystems.
function hasAncestor(file,identity){
  for(let p=file;;p=path.dirname(p)){
    const stat=fs.statSync(p,{throwIfNoEntry:false});
    if(stat && stat.dev===identity.dev && stat.ino===identity.ino)return true;
    if(p===path.dirname(p))return false;
  }
}
function baselineRef(state,t){
  const key=createHash('sha256').update(fs.realpathSync(state.runDir)).digest('hex');
  return 'refs/codex-swarm/'+key+'/'+t.id;
}
export function restoreCleanWorkspace(state,t,tree){
  const dir=location(state,t);
  if(tree.path!==dir||fs.existsSync(dir))throw Error('恢复目标已变化');
  t.worktree={...tree,...addDetached(state,dir,tree.base)};
  if(tree.appliedTree)git(state.cwd,['update-ref',baselineRef(state,t),tree.appliedTree]);
}
export function applyWorktree(state,t,revision) {
  const change=review(state,t);
  if(!revision || change.revision!==revision)
    throw Object.assign(Error('改动已变化，请重新查看 Diff'),{code:'REVISION_CHANGED'});
  if(!change.files.length)throw Error('没有待合回的改动');
  const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
  const run=fs.realpathSync.native(state.runDir);
  const workspace=fs.realpathSync.native(state.cwd);
  const runIdentity=fs.statSync(run);
  for(const file of change.files){
    const leaf=path.join(root,file);
    const target=path.join(canonicalTarget(path.dirname(leaf)),path.basename(leaf));
    const resolved=canonicalTarget(leaf);
    if(!within(workspace,target)||!within(workspace,resolved))throw Error('改动超出授权工作目录');
    const targetIdentity=fs.statSync(resolved,{throwIfNoEntry:false});
    if(within(target,run)||within(run,target)||hasAncestor(resolved,runIdentity)||
       (targetIdentity?.isDirectory() && hasAncestor(run,targetIdentity)))
      throw Error('改动涉及蜂群运行目录');
  }
  // Refuse changes to touched paths in the user's index or checkout since our baseline.
  const paths=['--',...change.files];
  const tmp=fs.mkdtempSync(path.join(state.runDir,'compare-'));
  try {
    const options={index:path.join(tmp,'index')};
    git(root,['read-tree',change.base],options);
    const moved=git(root,['diff','--name-only','-z',t.worktree.base,'HEAD',...paths]);
    if((moved.length && git(root,['diff','--name-only','-z',change.base,'HEAD','--',...moved.toString().split('\0').filter(Boolean)]).length) ||
       git(root,['diff','--cached','--name-only','-z','HEAD',...paths]).length ||
       git(root,['diff','--name-only','-z',change.base,...paths],options).length)
      throw Error('主工作区或暂存区的同名文件已有改动，请先处理冲突');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  if(/(^|\n)(?:old mode|new mode|new file mode|deleted file mode) 160000|^index .* 160000$/m.test(change.patch.toString()))
    throw Error('子模块改动须单独审阅合并');
  git(root,['apply','--check','--binary','--whitespace=nowarn','-'],{input:change.patch});
  // Only an explicitly requested, validated application may materialize
  // reviewed objects in the repository for its persistent baseline ref.
  if(state.projectReview?.workflow)compose(state,root,change.base,[change.patch],tree=>{
    if(tree!==change.tree)throw Error('合回前重建的版本不一致');
  },true);
  git(root,['update-ref',baselineRef(state,t),change.tree]);
  try{
    git(root,['apply','--binary','--whitespace=nowarn','-'],{input:change.patch});
  }catch(error){
    const old=t.worktree.appliedTree;
    git(root,old?['update-ref',baselineRef(state,t),old]:['update-ref','-d',baselineRef(state,t)]);
    throw error;
  }
  t.worktree.appliedTree=change.tree;
}
// Applied worktrees remain dirty relative to HEAD. Prove that their exact
// contents match our recorded Git tree and that every delivered path still
// matches in the main workspace. This check must not run git add, change an
// index, apply filters, or treat ignored files as expendable.
function matchesBlob(file,entry){
  const s=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!entry)return !s;
  if(!s?.isFile()||s.nlink!==1||fs.realpathSync(file)!==file||
     !!(s.mode&0o100)!==(entry.mode==='100755'))return false;
  const digest=createHash(entry.oid.length===64?'sha256':'sha1');
  digest.update('blob '+s.size+'\0');
  hashFile(digest,file,s.size);
  return digest.digest('hex')===entry.oid;
}
export function verifyStorageTree(state,t){
  const dir=verified(state,t),{base,appliedTree}=t.worktree;
  const check=ok=>{if(!ok)throw Error('工作树或已合回的内容已变化');};
  const oid=id=>typeof id==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);
  const decode=buffer=>new TextDecoder('utf-8',{fatal:true}).decode(buffer).split('\0').filter(Boolean);
  const records=git(ownerRepository(state,t,dir),['worktree','list','--porcelain','-z']).toString().split('\0\0');
  const registration=records.find(r=>r.startsWith('worktree '+dir+'\0'))?.split('\0');
  check(oid(base)&&registration?.includes('HEAD '+base)&&registration.includes('detached')&&
    !registration.some(s=>s.startsWith('locked'))&&!git(dir,['diff','--cached','--name-only','-z','--']).length);
  if(appliedTree)check(oid(appliedTree)&&value(state.cwd,['rev-parse','--verify',baselineRef(state,t)])===appliedTree);
  const entries=new Map();
  for(const row of decode(git(dir,['ls-tree','-r','-z','--full-tree',appliedTree||base]))){
    const m=/^(100644|100755) blob ([0-9a-f]+)\t(.+)$/s.exec(row);
    check(m&&oid(m[2])&&!path.isAbsolute(m[3])&&!m[3].split('/').includes('..'));
    entries.set(m[3],{mode:m[1],oid:m[2]});
  }
  if(appliedTree){
    const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
    const files=decode(git(dir,['diff','--no-ext-diff','--no-textconv','--no-renames',
      '--name-only','-z',base,appliedTree,'--']));
    for(const name of files){
      const file=path.join(root,name);
      check(within(state.cwd,file)&&!within(path.join(state.cwd,'work','codex-swarm'),file)&&
        canonicalTarget(path.dirname(file))===path.dirname(file)&&matchesBlob(file,entries.get(name)));
    }
  }
  function scan(folder){
    for(const name of fs.readdirSync(folder)){
      if(folder===dir&&name==='.git')continue;
      const file=path.join(folder,name),rel=path.relative(dir,file);
      if(fs.lstatSync(file).isDirectory())scan(file);
      else{
        check(entries.has(rel)&&matchesBlob(file,entries.get(rel)));
        entries.delete(rel);
      }
    }
  }
  scan(dir);check(!entries.size);
}

export function discardStorageTree(state,t){
  verifyStorageTree(state,t);
  // Only a byte-for-byte verified applied copy needs Git's dirty-tree option.
  discardWorktree(state,t,!!t.worktree.appliedTree);
}

export function requireClean(state,t) {
  if(!t.worktree)return;
  const dir=verified(state,t);
  if(value(dir,['rev-parse','HEAD'])!==t.worktree.base ||
     git(dir,['--no-optional-locks','status','--porcelain','--untracked-files=all','--ignored']).length)
    throw Error('@'+t.id+' 的工作树有改动或提交，请先审阅并显式丢弃工作树');
}
export function discardWorktree(state,t,force=false) {
  const dir=verified(state,t);
  if(!force)requireClean(state,t);
  const repo=ownerRepository(state,t,dir);
  git(repo,['worktree','remove',...(force?['--force']:[]),dir]);
  if(t.worktree.registry){
    if(registryDigest(dir)!==t.worktree.registry||
       fs.existsSync(path.join(repo,'worktrees'))&&fs.readdirSync(path.join(repo,'worktrees')).length)
      throw Error('工作树管理区存在额外记录，已保留');
    fs.rmSync(repo,{recursive:true});
  }
  if(t.worktree.appliedTree)git(state.cwd,['update-ref','-d',baselineRef(state,t)]);
  delete t.worktree;
}

// Never stage preview data into the project's index or object store.
export function retryFiles(state,t,keep){
  const dir=verified(state,t);
  const head=value(dir,['rev-parse','HEAD']);
  if(head!==t.worktree.base||git(dir,['branch','--show-current']).length)
    throw Error('工作树基线或分支已变化，请检查后重新确认');
  if(keep&&(t.worktree.appliedTree||git(dir,['ls-files','--unmerged','-z']).length||
    git(dir,['ls-files','--others','--ignored','--exclude-standard','-z']).length))
    throw Error('工作树已合回、存在冲突或含无法核实的忽略文件，请先检查');
  const index=value(dir,['ls-files','--stage','-z']);
  const digest=snapshotDigest(dir,new Set());
  const stamp=[head,index,digest,value(state.cwd,['rev-parse','HEAD'])];
  if(!keep)return {stamp};
  const {files,patch,revision}=review(state,t,false,true);
  return {stamp:[...stamp,revision],files,diff:patch.toString()};
}

export function retryWorkspace(state){
  const root=fs.realpathSync(state.cwd);
  const run=state.runDir&&fs.realpathSync(state.runDir);
  let head;
  try{head=value(root,['rev-parse','--verify','HEAD']);}
  catch(e){if(!e.message.includes('not a git repository')&&!e.message.includes('Needed a single revision'))throw e;}
  const exclude=new Set([run,path.join(root,'work','codex-swarm')]);
  return [head,snapshotDigest(root,exclude)];
}

// Reconstruct the reviewed version even after the user manually applies
// one of several disjoint trees. Never accept arbitrary changes as baseline.
export function projectDiff(s,t){
  if(!t.worktree.appliedTree)return worktreeDiff(s,t);
  verifyStorageTree(s,t);
  const original={...t,worktree:{...t.worktree,appliedTree:undefined}};
  const delta=review(s,original);
  if(delta.tree!==t.worktree.appliedTree)throw Error('已合回工作树与原验收不符');
  return {revision:delta.revision,files:delta.files,diff:delta.patch.toString()};
}
export function appliedSources(s){
  const map=new Map();
  for(const t of s.tasks)if(t.worktree?.appliedTree){
    const root=fs.realpathSync(value(s.cwd,['rev-parse','--show-toplevel']));
    for(const name of projectDiff(s,t).files){
      const rel=path.relative(fs.realpathSync(s.cwd),path.join(root,name));
      if(!s.projectReview.files.includes(rel))continue;
      if(map.has(rel))throw Error('已合回的工作树存在交叠');
      map.set(rel,git(root,['show',t.worktree.base+':'+name]));
    }
  }
  return map;
}

// Check original ownership even after another disjoint part was applied.
export function projectOwnership(s,t,patch){
  const dir=verified(s,t);
  if(value(dir,['rev-parse','HEAD'])!==t.worktree.base||git(dir,['branch','--show-current']).length)
    throw Error('工作树已切换或提交，禁止沿用原交付');
  const root=fs.realpathSync(value(s.cwd,['rev-parse','--show-toplevel']));
  const files=patch.files.map(file=>path.relative(fs.realpathSync(s.cwd),path.join(root,file)));
  if(files.some(file=>file==='..'||file.startsWith('../')||path.isAbsolute(file)))throw Error('交付超出授权目录');
  return {member:t.id,base:t.worktree.base,revision:patch.revision,files,headUnchanged:true};
}
