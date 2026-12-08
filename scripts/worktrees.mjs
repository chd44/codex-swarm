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
  if(!t.worktree && (state.mode!=='workspace-write' || t.workspace!=='worktree'))return state.cwd;
  let root;
  try { root=value(state.cwd,['rev-parse','--show-toplevel']); }
  catch(e){if(!t.worktree && e.message.includes('not a git repository'))return state.cwd;throw e;}
  const subdir=path.relative(fs.realpathSync(root),fs.realpathSync(state.cwd));
  let dir;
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
  for(const name of subdir.split(path.sep).filter(Boolean)){
    if(name==='..')throw Error('工作目录超出 Git 根目录');
    dir=path.join(dir,name);
    try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
    if(!fs.lstatSync(dir).isDirectory())throw Error('工作树子路径不是目录：'+name);
  }
  return dir;
}
// Snapshot tracked and non-ignored untracked files without modifying either real index.
function review(state,t) {
  const dir=verified(state,t);
  const tmp=fs.mkdtempSync(path.join(state.runDir,'review-'));
  try {
    const options={index:path.join(tmp,'index')};
    git(dir,['read-tree','HEAD'],options);
    git(dir,['add','-A','--','.'],options);
    const tree=git(dir,['write-tree'],options).toString().trim();
    const base=t.worktree.appliedTree || t.worktree.base;
    const args=['diff','--no-ext-diff','--no-textconv','--no-renames',base,tree];
    const patch=git(dir,[...args,'--binary','--full-index','--src-prefix=a/','--dst-prefix=b/','--']);
    const names=git(dir,[...args,'--name-only','-z','--']);
    const files=new TextDecoder('utf-8',{fatal:true}).decode(names).split('\0').filter(Boolean);
    const revision=createHash('sha256').update(base).update(tree).update(patch).digest('hex');
    return {revision,tree,base,files,patch};
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
export function worktreeDiff(state,t) {
  const {revision,files,patch}=review(state,t);
  return {revision,files,diff:patch.toString()};
}
export function applyWorktree(state,t,revision) {
  const change=review(state,t);
  if(!revision || change.revision!==revision)throw Error('改动已变化，请重新查看 Diff');
  if(!change.files.length)throw Error('没有待合回的改动');
  const root=fs.realpathSync(value(state.cwd,['rev-parse','--show-toplevel']));
  const run=fs.realpathSync(state.runDir);
  for(const file of change.files){
    const target=path.join(root,file);
    if(target===run || target.startsWith(run+path.sep) || run.startsWith(target+path.sep))
      throw Error('改动涉及蜂群运行目录');
  }
  // Refuse changes to touched paths in the user's index or checkout since our baseline.
  const paths=['--',...change.files];
  const tmp=fs.mkdtempSync(path.join(state.runDir,'compare-'));
  try {
    const options={index:path.join(tmp,'index')};
    git(root,['read-tree',change.base],options);
    if(git(root,['diff','--cached','--name-only','-z','HEAD',...paths]).length ||
       git(root,['diff','--name-only','-z',change.base,...paths],options).length)
      throw Error('主工作区或暂存区的同名文件已有改动，请先处理冲突');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  if(/(^|\n)(?:old mode|new mode|new file mode|deleted file mode) 160000|^index .* 160000$/m.test(change.patch.toString()))
    throw Error('子模块改动须单独审阅合并');
  git(root,['apply','--check','--binary','--whitespace=nowarn','-'],{input:change.patch});
  git(root,['apply','--binary','--whitespace=nowarn','-'],{input:change.patch});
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
  delete t.worktree;
}
