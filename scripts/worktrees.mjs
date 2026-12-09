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
export function taskCwd(state,t) {
  if(t.worktreeDiscarded)throw Error('该工作树已丢弃，请显式重跑成员以从当前 HEAD 重建');
  if(!t.worktree && (state.mode!=='workspace-write' || t.workspace!=='worktree'))return state.cwd;
  let root;
  try { root=value(state.cwd,['rev-parse','--show-toplevel']); }
  catch(e){if(!t.worktree && e.message.includes('not a git repository'))return state.cwd;throw e;}
  const subdir=path.relative(fs.realpathSync(root),fs.realpathSync(state.cwd));
  let dir;
  const newTree=!t.worktree;
  if(t.worktree){
    dir=verified(state,t);
  }else{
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
  if(!revision || change.revision!==revision)throw Error('改动已变化，请重新查看 Diff');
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
