import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function git(cwd,args,{index,input}={}) {
  const env={...process.env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0'};
  for (const key of ['GIT_DIR','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_WORK_TREE']) delete env[key];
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
function location(state,t) {
  if(!/^[a-zA-Z0-9_-]+$/.test(t.id) || !state.runDir)throw Error('工作树运行目录或编号无效');
  const parent=path.join(fs.realpathSync(state.runDir),'worktrees');
  fs.mkdirSync(parent,{recursive:true});
  if(fs.realpathSync(parent)!==parent)throw Error('工作树目录不能是符号链接');
  return path.join(parent,t.id);
}
function verified(state,t) {
  if(!t.worktree || state.mode!=='workspace-write')throw Error('没有可管理的工作树');
  const dir=location(state,t);
  if(dir!==t.worktree.path || fs.realpathSync(dir)!==dir ||
    fs.realpathSync(value(dir,['rev-parse','--show-toplevel']))!==dir ||
    common(dir)!==common(state.cwd) ||
    !git(state.cwd,['worktree','list','--porcelain','-z']).toString().split('\0').includes('worktree '+dir))
    throw Error('工作树路径或 Git 登记已变化，请检查后再操作');
  return dir;
}
export function verifyParallelBase(state){
  const expected=state.routing?.parallelBase;
  if(!expected)return;
  if(value(state.cwd,['rev-parse','--verify','HEAD^{commit}'])!==expected||
     value(state.cwd,['--no-literal-pathspecs','status','--porcelain','--untracked-files=normal','--','.',':(exclude)work/codex-swarm']))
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
    git(root,['worktree','add','--detach',dir,base]);
    t.worktree={path:dir,base};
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
function review(state,t,filesOnly=false) {
  const dir=verified(state,t);
  const tmp=fs.mkdtempSync(path.join(state.runDir,'review-'));
  try {
    const options={index:path.join(tmp,'index')};
    git(dir,['read-tree','HEAD'],options);
    git(dir,['add','-A','--','.'],options);
    const tree=git(dir,['write-tree'],options).toString().trim();
    const base=t.worktree.appliedTree || t.worktree.base;
    const args=['diff','--no-ext-diff','--no-textconv','--no-renames',base,tree];
    const names=git(dir,[...args,'--name-only','-z','--']);
    const files=new TextDecoder('utf-8',{fatal:true}).decode(names).split('\0').filter(Boolean);
    if(filesOnly)return files.length;
    const patch=git(dir,[...args,'--binary','--full-index','--src-prefix=a/','--dst-prefix=b/','--']);
    const revision=createHash('sha256').update(base).update(tree).update(patch).digest('hex');
    return {revision,tree,base,files,patch};
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
export function reviewFileCount(state,t){return review(state,t,true);}
export function worktreeDiff(state,t) {
  const {revision,files,patch}=review(state,t);
  return {revision,files,diff:patch.toString()};
}
// A reviewer runs in a private export of the same Git tree used by Diff.
// Keep an independent index and never hand the writer's live path to a reviewer.
export function makeSnapshot(state,source,expectedRevision) {
  const {revision,tree,files}=review(state,source);
  if(expectedRevision&&revision!==expectedRevision)throw Error('验收版本已变化，请重新验收');
  if(!files.length)throw Error('工作树没有待验收的改动');
  return exportSnapshot(state,source.worktree.path,{revision,tree,files});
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
  const tmp=fs.mkdtempSync(path.join(state.runDir,'combine-'));
  try{
    const options={index:path.join(tmp,'index')};
    git(dir,['read-tree',base],options);
    // Applying all patches at once, without -3 or --reject, must succeed.
    git(dir,['apply','--cached','--binary','--whitespace=nowarn','-'],{...options,input:Buffer.concat(patches)});
    const tree=git(dir,['write-tree'],options).toString().trim();
    const revision=createHash('sha256').update(JSON.stringify([base,parts,tree])).digest('hex');
    return {...exportSnapshot(state,dir,{tree,files,revision}),parts};
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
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
  for(const [i,p] of parts.entries()){
    const w=state.tasks.find(x=>x.id===p.id);
    if(!w?.worktree||w.id!==code[i]||w.status!=='done'||w.worktreeDiscarded)
      throw Error('联合验收的来源已变化');
    const delta=review(state,w);
    if(delta.revision===p.revision&&delta.tree===p.tree)continue;
    if(w.worktree.appliedTree===p.tree&&delta.tree===p.tree){
      const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
      const tmp=fs.mkdtempSync(path.join(state.runDir,'joint-applied-'));
      try{
        const opt={index:path.join(tmp,'index')};
        git(root,['read-tree',p.tree],opt);
        if(!git(root,['diff','--no-ext-diff','--no-textconv','--name-only','-z',p.tree,'--',...p.files],opt).length)continue;
      }finally{fs.rmSync(tmp,{recursive:true,force:true});}
    }
    throw Error('@'+w.id+' 的改动已变化，请重新联合验收');
  }
  seen.set(task,'checked');
}
function exportSnapshot(state,dir,{revision,tree,files}){
  const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
  const sub=path.relative(root,fs.realpathSync(state.cwd));
  if(sub&&files.some(f=>!f.startsWith(sub+'/')))throw Error('快照含授权目录之外的改动');
  const base=fs.realpathSync(state.runDir);
  const dest=fs.mkdtempSync(path.join(base,'snapshot-'));
  const tmp=fs.mkdtempSync(path.join(base,'snapshot-index-'));
  try{
    const options={index:path.join(tmp,'index')};
    const subtree=sub?tree+':'+sub:tree;
    git(dir,['read-tree',subtree],options);
    const entries=git(dir,['ls-files','--stage','-z'],options).toString().split('\0').filter(Boolean);
    if(entries.some(e=>!/^1(?:00644|00755|20000) /.test(e)))throw Error('快照暂不支持子模块');
    // The original repository may enclose runDir. Stop git discovery at the export.
    git(dest,['init','--quiet','--template=']);
    git(dir,['checkout-index','--all','--prefix='+dest+path.sep],options);
    const digest=snapshotDigest(dest);
    return {key:path.basename(dest),revision,digest,files:files.map(f=>sub?f.slice(sub.length+1):f)};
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
function snapshotDigest(root) {
  const hash=createHash('sha256');
  function scan(dir) {
    for(const name of fs.readdirSync(dir).sort()){
      const file=path.join(dir,name),st=fs.lstatSync(file);
      if(name==='.git'&&dir===root&&st.isDirectory())continue;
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
  git(state.cwd,['worktree','add','--detach',tree.path,tree.base]);
  t.worktree=tree;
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
  const records=git(state.cwd,['worktree','list','--porcelain','-z']).toString().split('\0\0');
  const registration=records.find(r=>r.startsWith('worktree '+dir+'\0'))?.split('\0');
  check(oid(base)&&registration?.includes('HEAD '+base)&&registration.includes('detached')&&
    !registration.some(s=>s.startsWith('locked'))&&!git(dir,['diff','--cached','--name-only','-z','--']).length);
  if(appliedTree)check(oid(appliedTree)&&value(dir,['rev-parse','--verify',baselineRef(state,t)])===appliedTree);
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
     git(dir,['status','--porcelain','--untracked-files=all','--ignored']).length)
    throw Error('@'+t.id+' 的工作树有改动或提交，请先审阅并显式丢弃工作树');
}
export function discardWorktree(state,t,force=false) {
  const dir=verified(state,t);
  if(!force)requireClean(state,t);
  git(state.cwd,['worktree','remove',...(force?['--force']:[]),dir]);
  if(t.worktree.appliedTree)git(state.cwd,['update-ref','-d',baselineRef(state,t)]);
  delete t.worktree;
}
