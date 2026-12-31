import {deliveryReady} from './review-state.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const windows=process.platform==='win32';
const protectPortableWrites=state=>process.platform!=='darwin'||state.projectReview?.workflow;
const noHooks=windows?'NUL':'/dev/null';
const gitPath=file=>windows?file.replaceAll('\\','/'):file;
const gitRelative=(root,file)=>gitPath(path.relative(root,file));
const real=file=>fs.realpathSync.native(file);

// Git for Windows prints forward slashes even when Node uses backslashes.
export function sameWorktreePath(a,b,platform=process.platform){
  if(platform!=='win32'||typeof a!=='string'||typeof b!=='string')return a===b;
  const normalize=file=>path.win32.normalize(file).toLowerCase();
  return normalize(a)===normalize(b);
}
const samePath=(a,b)=>sameWorktreePath(a,b);
const within=(parent,file)=>{
  const relative=path.relative(parent,file);
  return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
};
const decodePaths=buffer=>new TextDecoder('utf-8',{fatal:true}).decode(buffer).split('\0').filter(Boolean);

function gitExecutable(env,cwd){
  if(!windows)return 'git';
  const searchPath=Object.entries(env).find(([key])=>key.toLowerCase()==='path')?.[1]||'';
  for(const entry of searchPath.split(path.delimiter)){
    const folder=entry.replace(/^"|"$/g,'');
    // Ignore PATH entries that rely on the process or per-drive cwd.
    if(!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(folder))continue;
    const executable=path.join(folder,'git.exe');
    if(!fs.statSync(executable,{throwIfNoEntry:false})?.isFile())continue;
    const resolved=real(executable);
    if(!within(cwd,resolved)&&!samePath(folder,process.cwd()))return resolved;
  }
  throw Error('未在绝对 PATH 目录找到 Git for Windows');
}

function git(cwd,args,{index,input,objects}={}) {
  const env={...process.env,LC_ALL:'C'};
  for(const key of Object.keys(env))
    if(/^GIT_/i.test(key)&&key.toUpperCase()!=='GIT_CEILING_DIRECTORIES')delete env[key];
  // Git for Windows accepts NUL, not the Win32 device path returned by os.devNull.
  env.GIT_CONFIG_GLOBAL=windows?'NUL':os.devNull;
  env.GIT_CONFIG_NOSYSTEM='1';
  env.GIT_TERMINAL_PROMPT='0';
  env.GIT_OPTIONAL_LOCKS='0';
  if(objects){
    env.GIT_OBJECT_DIRECTORY=gitPath(objects);
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES=JSON.stringify(gitPath(path.join(common(cwd),'objects')));
  }
  if(index)env.GIT_INDEX_FILE=gitPath(index);
  const flags=['--literal-pathspecs','-c','core.hooksPath='+noHooks,'-c','core.fsmonitor=false',
    '-c','worktree.useRelativePaths=false',...(windows?['-c','core.filemode=false','-c','core.protectNTFS=true']:[]),'-C',gitPath(cwd)];
  try {
    return execFileSync(gitExecutable(env,cwd),[...flags,...args],{env,input,stdio:['pipe','pipe','pipe'],maxBuffer:16*1024*1024,timeout:60000});
  } catch(error) {
    throw new Error(error.stderr?.toString().trim() || error.message,{cause:error});
  }
}
const value=(cwd,args)=>git(cwd,args).toString().replace(/\r?\n$/,'');
function optionalSetting(cwd,key){
  try{return value(cwd,['config','--get',key]);}
  catch(error){if(error.cause?.status!==1||error.cause.stderr?.length)throw error;}
}
const common=cwd=>real(value(cwd,['rev-parse','--path-format=absolute','--git-common-dir']));
const rootOf=cwd=>real(value(cwd,['rev-parse','--show-toplevel']));
const present=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const realDirectory=file=>present(file)?.isDirectory()&&samePath(real(file),file);

function worktreeRecord(cwd,dir){
  return git(cwd,['worktree','list','--porcelain','-z']).toString().split('\0\0')
    .map(record=>record.split('\0')).find(record=>record[0].startsWith('worktree ')&&samePath(record[0].slice(9),dir));
}

// Git pathnames always use /. Windows aliases would otherwise allow different
// Git entries to overwrite each other, or name a device instead of a file.
export function validateWorktreePaths(names,platform=process.platform){
  const paths=new Map(), win=platform==='win32';
  for(const name of names){
    const parts=name.split('/');
    if(parts.some(part=>!part||part==='.'||part==='..'||
       (win&&(/[\x00-\x1f<>:"\\|?*]|[. ]$/u.test(part)||
        /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(part)))))
      throw Error('Git 路径无法安全写入：'+name);
    for(let i=1;i<=parts.length;i++){
      const prefix=parts.slice(0,i).join('/');
      const key=prefix.normalize('NFD').toLowerCase();
      const folder=i<parts.length;
      const previous=paths.get(key);
      if(previous&&(previous.prefix!==prefix||previous.folder!==folder||!folder))
        throw Error('Git 文件或目录路径冲突：'+name);
      paths.set(key,{prefix,folder});
    }
  }
}

function checkFilterAttributes(dir,files,options={},cached=false){
  if(!files.length)return;
  const attributes=decodePaths(git(dir,['check-attr',...(cached?['--cached']:[]),'-z','--stdin','filter'],
    {...options,input:Buffer.from(files.join('\0')+'\0')}));
  for(let i=0;i<attributes.length;i+=3)
    if(!['unspecified','unset'].includes(attributes[i+2]))throw Error('工作树含需要外部 Git 滤镜的路径：'+attributes[i]);
}

function location(state,t,create=true) {
  if(!/^[a-zA-Z0-9_-]+$/.test(t.id) || !state.runDir)throw Error('工作树运行目录或编号无效');
  const parent=path.join(real(state.runDir),'worktrees');
  if(create)fs.mkdirSync(parent,{recursive:true});
  if(!realDirectory(parent))throw Error('工作树目录不能是符号链接');
  return path.join(parent,t.id);
}
// A locked project uses a separate bare registry per writer. Git still
// creates a real detached linked worktree, but the source has no new
// registration, reference or loose object. Its object database is read only.
const registryPath=dir=>dir+'.admin';
function sourceObjects(state){
  const objects=gitPath(real(path.join(common(state.cwd),'objects')));
  if(/[\r\n]/.test(objects))throw Error('原对象库路径无法作为只读基线');
  return objects+'\n';
}
function registryDigest(dir){
  const root=registryPath(dir);
  if(!realDirectory(root)||
     fs.lstatSync(path.join(root,'.git'),{throwIfNoEntry:false}))throw Error('工作树管理目录已变化');
  const links=path.join(root,'worktrees');
  const registered=fs.lstatSync(links,{throwIfNoEntry:false});
  if(registered&&(!realDirectory(links)||
     fs.readdirSync(links).some(id=>!samePath(id,path.basename(dir)))))throw Error('工作树管理登记已变化');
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
function checkBaseAttributes(repo,dir,base,names){
  const check=fs.mkdtempSync(path.join(path.dirname(dir),'attributes-'));
  try{
    const options={index:path.join(check,'index')};
    git(repo,['read-tree',base],options);
    checkFilterAttributes(repo,names,options,true);
  }finally{fs.rmSync(check,{recursive:true,force:true});}
}
function addDetached(state,dir,base){
  const names=[];
  if(protectPortableWrites(state)){
    const baseFiles=decodePaths(git(state.cwd,['ls-tree','-r','--full-tree','-z',base]));
    for(const entry of baseFiles){
      if(windows&&!/^(?:100644|100755) blob /.test(entry))throw Error('Windows 工作树暂不支持 Git 链接或子模块');
      names.push(entry.slice(entry.indexOf('\t')+1));
    }
    if(windows)validateWorktreePaths(names);
  }
  if(!state.projectReview?.workflow){
    if(protectPortableWrites(state))checkBaseAttributes(state.cwd,dir,base,names);
    git(state.cwd,['worktree','add','--detach',gitPath(dir),base]);return {path:dir,base};
  }
  const repo=registryPath(dir);
  const format=value(state.cwd,['rev-parse','--show-object-format']);
  if(!['sha1','sha256'].includes(format))throw Error('无法确认 Git 对象格式');
  const alternate=sourceObjects(state);
  fs.mkdirSync(repo,{mode:0o700});
  try{
    git(repo,['init','--bare','--quiet','--template=','--object-format='+format,'.']);
    fs.writeFileSync(path.join(repo,'objects/info/alternates'),alternate,{flag:'wx',mode:0o600});
    for(const key of ['core.autocrlf','core.eol']){
      const setting=optionalSetting(state.cwd,key);
      if(setting)git(repo,['config','--local',key,setting]);
    }
    if(windows)git(repo,['config','--local','core.filemode','false']);
    checkBaseAttributes(repo,dir,base,names);
    const registry=registryDigest(dir);
    git(repo,['worktree','add','--detach',gitPath(dir),base]);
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
  const pointer=path.join(dir,'.git');
  if(!samePath(dir,t.worktree.path)||!realDirectory(dir)||!present(pointer)?.isFile())
    throw Error('工作树或 Git 路径已变化');
  if(t.worktree.registry){
    const metadata=path.join(repo,'worktrees',t.id);
    const target=/^gitdir: ([^\r\n]+)\r?\n$/.exec(fs.readFileSync(pointer,'utf8'))?.[1];
    if(!target||!realDirectory(metadata)||!samePath(path.resolve(dir,target),metadata)||
      fs.readdirSync(metadata).some(name=>present(path.join(metadata,name))?.isSymbolicLink()))
      throw Error('工作树 Git 登记指针已变化');
  }
  if(!samePath(rootOf(dir),dir)||!samePath(common(dir),common(repo))||!worktreeRecord(repo,dir))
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
  const root=rootOf(s.cwd);
  const workspace=path.join(dir,path.relative(root,fs.realpathSync(s.cwd)));
  if(!t.worktree.registry||directoryId===sourceId||!realDirectory(workspace))
    throw Error('工作树登记未独立');
  return {owner:t.id,directoryId,sourceId,workspaceId:createHash('sha256').update(workspace).digest('hex')};
}
export function verifyParallelBase(state,existing){
  const expected=state.routing?.parallelBase??existing?.worktree?.base;
  if(!expected)return;
  if(existing){
    const dir=verified(state,existing);
    if(existing.worktree.base!==expected||value(dir,['rev-parse','HEAD'])!==expected||
       value(state.cwd,['rev-parse','HEAD'])!==expected)
      throw Error('并行基线已变化，请重新确认分工');
    return;
  }
  if(protectPortableWrites(state)){
    const root=rootOf(state.cwd);
    checkFilterAttributes(root,decodePaths(git(root,['ls-files','--cached','-z'])));
  }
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
    if(present(dir)||(state.projectReview?.workflow&&present(registryPath(dir))))throw Error('工作树目标目录已存在，请先检查');
    t.worktree=addDetached(state,dir,base);
  }
  // An untracked workspace directory may not exist at HEAD. Never follow a
  // checkout symlink when recreating missing directory components.
  try {
    for(const name of subdir.split(path.sep).filter(Boolean)){
      if(name==='..')throw Error('工作目录超出 Git 根目录');
      dir=path.join(dir,name);
      try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
      if(!realDirectory(dir))throw Error('工作树子路径不是目录：'+name);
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
function checkCheckout(state,t,dir,discard=false){
  const registration=worktreeRecord(ownerRepository(state,t,dir),dir);
  if(!registration?.includes('HEAD '+t.worktree.base)||!registration.includes('detached')||
     registration.some(s=>s.startsWith('locked')))
    throw Error('工作树基线、分支或锁已变化，请保留改动并核对原提交');
  if(git(dir,['diff','--cached','--no-ext-diff','--no-textconv','--name-only','-z','--']).length)
    throw Error(discard?'工作树有已暂存的改动，请另存需要的文件，取消暂存后重新预览丢弃':
      '工作树存在已暂存的改动，请保留文件并取消暂存后再提交交付');
}
// Git can fail during add before a gitlink exists, even in a brand new nested
// repository. Never descend into linked directories or nested metadata.
function refuseNestedRepositories(root){
  const todo=[root];
  while(todo.length){
    const dir=todo.pop();
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(entry.name.toLowerCase()==='.git'){
        if(dir===root&&entry.name==='.git')continue;
        throw Error('工作树内有嵌套 Git 仓库或子模块，请先移出并单独审阅，已保留文件');
      }
      if(entry.isDirectory()){
        const child=path.join(dir,entry.name);
        if(realDirectory(child))todo.push(child);
      }
    }
  }
}

// A rejected reservation never grants deletion on its own. Bind the preview
// to the managed checkout, its registration, index and *all* on-disk bytes,
// including ignored files and entries outside a nested workspace.
export function rejectedTree(state,t){
  if(t.workspace!=='worktree'||t.status!=='queued'||t.round!==0||!t.worktree||!t.rejectedStart||
     t.applied||t.worktree.appliedTree||t.lease||t.thread||t.submission||t.turns.length)
    throw Error('仅允许丢弃首次派工已拒绝、未启动且未合回的工作树');
  const dir=verified(state,t);
  try{
    verifyParallelBase(state,t);
    checkCheckout(state,t,dir,true);
  }catch(error){
    throw Error('无法丢弃工作树。'+error.message,{cause:error});
  }
  refuseNestedRepositories(dir);
  const admin=real(value(dir,['rev-parse','--absolute-git-dir']));
  const pointer=path.join(dir,'.git');
  if(!samePath(path.dirname(admin),path.join(common(dir),'worktrees'))||
     !present(path.join(admin,'gitdir'))?.isFile()||
     !samePath(real(path.resolve(admin,fs.readFileSync(path.join(admin,'gitdir'),'utf8').trimEnd())),pointer))
    throw Error('工作树管理登记不匹配，未丢弃');
  const entries=decodePaths(git(dir,['ls-files','-v','--stage','-z']));
  if(entries.some(line=>!/^H (100644|100755|120000) [a-f0-9]+ 0\t/.test(line)))
    throw Error('索引含特殊标记、冲突或子模块，请先单独核查');
  const changes=decodePaths(git(dir,['status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignored']));
  if(!changes.length)throw Error('工作树没有待丢弃的改动，请直接 assign');
  const identity=[dir,admin,pointer].map(p=>{
    const st=fs.lstatSync(p,{bigint:true});
    return [st.dev.toString(),st.ino.toString()];
  });
  let contents;
  try{contents=snapshotDigest(dir,new Set())}
  catch(error){throw Error('无法预览丢弃，工作树含越界或无效链接，或有文件无法核实。请先另存并检查。',{cause:error})}
  const revision=createHash('sha256').update(JSON.stringify([state.runDir,t.id,t.rejectedStart,t.worktree,
    identity,admin,fs.readFileSync(pointer,'utf8'),entries,changes,contents])).digest('hex');
  return {remove:dir,files:changes.map(line=>line.slice(3)),changes,revision};
}

function review(state,t,filesOnly=false,preview=false,consume=null) {
  const dir=verified(state,t);
  refuseNestedRepositories(dir);
  checkCheckout(state,t,dir);
  const tmp=fs.mkdtempSync(path.join(preview?os.tmpdir():state.runDir,'review-'));
  try {
    const options=scratchIndex(tmp,preview||state.projectReview?.workflow);
    git(dir,['read-tree','HEAD'],options);
    const candidates=protectPortableWrites(state)?
      [...new Set(decodePaths(git(dir,['ls-files','--cached','--others','--exclude-standard','-z'],options)))]:[];
    if(protectPortableWrites(state))checkFilterAttributes(dir,candidates,options);
    if(windows){
      validateWorktreePaths(candidates);
      for(const name of candidates){
        const file=path.join(dir,name);
        const existing=present(file);
        if((existing&&!existing.isFile())||gitRelative(dir,canonicalTarget(file))!==name)
          throw Error('Windows 工作树含链接、重解析点或路径大小写冲突：'+name);
      }
    }
    git(dir,['add','-A','--','.'],options);
    const tree=git(dir,['write-tree'],options).toString().trim();
    const base=t.worktree.appliedTree || t.worktree.base;
    const args=['diff','--no-ext-diff','--no-textconv','--no-renames',base,tree];
    if(process.platform==='linux'){
      // Inspect both modes, including deletion and conversion to a regular file.
      const rows=decodePaths(git(dir,[...args,'--raw','-z','--'],options));
      if(rows.some((row,i)=>i%2===0&&/^:(?:120000 |[0-7]{6} 120000 )/.test(row)))
        throw Error('Linux 工作树含符号链接改动，请单独审阅合并后再交付');
    }
    const names=git(dir,[...args,'--name-only','-z','--'],options);
    const files=decodePaths(names);
    validateWorktreePaths(files);
    if(windows)validateWorktreePaths(decodePaths(git(dir,['ls-tree','-rz','--name-only',tree],options)));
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
  const parts=[],patches=[],files=[];
  let base;
  for(const source of sources){
    const part=review(state,source);
    if(source.worktree.appliedTree||base&&base!==part.base)throw Error('联合验收需要同一基线下尚未合回的改动');
    if(!part.files.length)throw Error('@'+source.id+' 暂无实际改动可验收');
    base=part.base;
    files.push(...part.files);
    patches.push(part.patch);
    parts.push({id:source.id,revision:part.revision,tree:part.tree,files:part.files});
  }
  validateWorktreePaths(files);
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
  const sub=gitRelative(rootOf(s.cwd),real(s.cwd));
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
  if(!t||t.workspace!=='read-only'||!t.turn||!deliveryReady(t))throw Error('@'+id+' 的报告未就绪');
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
      const root=rootOf(state.cwd);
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
  const root=rootOf(state.cwd);
  const sub=gitRelative(root,real(state.cwd));
  if(sub&&files.some(f=>!f.startsWith(sub+'/')))throw Error('快照含授权目录之外的改动');
  const base=real(state.runDir);
  const dest=fs.mkdtempSync(path.join(base,'snapshot-'));
  const tmp=fs.mkdtempSync(path.join(base,'snapshot-index-'));
  try{
    const options={index:path.join(tmp,'index'),objects};
    git(dir,['read-tree',tree],options);
    const entries=decodePaths(git(dir,['ls-files','--stage','-z'],options)).map(entry=>{
      const tab=entry.indexOf('\t');
      return {mode:entry.slice(0,entry.indexOf(' ')),name:entry.slice(tab+1)};
    }).filter(entry=>!sub||entry.name.startsWith(sub+'/'));
    if(!entries.length||entries.some(({mode})=>!(windows?/^100(?:644|755)$/:/^1(?:00644|00755|20000)$/).test(mode)))
      throw Error('快照为空或含当前系统无法安全导出的链接或子模块');
    const names=entries.map(entry=>entry.name);
    if(windows)validateWorktreePaths(names);
    if(sub){
      // Checkout at the original repository-relative path so scoped Git
      // attributes still select the correct working-tree representation.
      const checkout=path.join(tmp,'export');
      git(dir,['checkout-index','-z','--stdin','--prefix='+gitPath(checkout)+'/'],
        {...options,input:Buffer.from(names.join('\0')+'\0')});
      fs.rmdirSync(dest);
      fs.renameSync(path.join(checkout,sub),dest);
    }else{
      git(dir,['checkout-index','--all','--prefix='+gitPath(dest)+'/'],options);
    }
    // The original repository may enclose runDir. Stop git discovery at the export.
    git(dest,['init','--quiet','--template=']);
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
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try{
    let n;
    while((n=fs.readSync(fd,buffer,0,buffer.length,null)))digest.update(buffer.subarray(0,n));
  }finally{fs.closeSync(fd);}
}
function checkedLink(root,file){
  const bytes=fs.readlinkSync(file,{encoding:'buffer'});
  const link=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const target=path.resolve(path.dirname(file),link);
  const unsafe=p=>!within(root,p)||path.relative(root,p).split(path.sep).some(x=>x.toLowerCase()==='.git');
  if(windows||path.isAbsolute(link)||link.split(path.sep).some(x=>x.toLowerCase()==='.git')||unsafe(target))
    throw Error('快照链接超出验收目录');
  let actual;
  try{actual=real(file);}catch{throw Error('快照含无效链接');}
  if(unsafe(actual))throw Error('快照链接超出验收目录');
  return bytes;
}
function snapshotDigest(root,exclude=null) {
  const hash=createHash('sha256');
  function scan(dir) {
    for(const name of fs.readdirSync(dir).sort()){
      const file=path.join(dir,name),st=fs.lstatSync(file);
      if(exclude?.has(file)||name==='.git'&&dir===root&&(exclude||st.isDirectory()))continue;
      hash.update(JSON.stringify([path.relative(root,file),st.mode,st.isFile()?st.size:null]));
      if(st.isDirectory()&&realDirectory(file))scan(file);
      else if(st.isSymbolicLink()&&!windows){
        hash.update(JSON.stringify(checkedLink(root,file).toString()));
      }else if(st.isFile()&&samePath(real(file),file))hashFile(hash,file,st.size);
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
  const dir=path.join(real(state.runDir),snap.key);
  if(!realDirectory(dir)||!realDirectory(path.join(dir,'.git'))||
     snapshotDigest(dir)!==snap.digest)throw Error('快照缺失或已变化，请重新验收');
  return dir;
}

// Resolve existing directory components even when the leaf is a new file.
function canonicalTarget(file){
  if(present(file))return real(file);
  const parent=path.dirname(file);
  if(parent===file)return file;
  return path.join(canonicalTarget(parent),path.basename(file));
}
// Directory identity also covers case and normalization aliases on macOS filesystems.
function hasAncestor(file,identity){
  for(let p=file;;p=path.dirname(p)){
    const stat=fs.statSync(p,{bigint:true,throwIfNoEntry:false});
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
  if(!samePath(tree.path,dir)||present(dir)||present(registryPath(dir)))throw Error('恢复目标已变化');
  t.worktree={...tree,...addDetached(state,dir,tree.base)};
  if(tree.appliedTree)git(state.cwd,['update-ref',baselineRef(state,t),tree.appliedTree]);
}
export function applyWorktree(state,t,revision) {
  const change=review(state,t);
  if(!revision || change.revision!==revision)
    throw Object.assign(Error('改动已变化，请重新查看 Diff'),{code:'REVISION_CHANGED'});
  if(!change.files.length)throw Error('没有待合回的改动');
  const root=rootOf(state.cwd);
  const run=fs.realpathSync.native(state.runDir);
  const workspace=fs.realpathSync.native(state.cwd);
  const runIdentity=fs.statSync(run,{bigint:true});
  for(const file of change.files){
    const leaf=path.join(root,file);
    const candidate=path.join(t.worktree.path,file);
    if(process.platform==='darwin'&&present(candidate)?.isSymbolicLink()){
      const link=checkedLink(taskCwd(state,t),candidate).toString();
      const destination=canonicalTarget(path.resolve(path.dirname(leaf),link));
      if(!within(workspace,destination)||within(run,destination)||
          path.relative(root,destination).split(path.sep).some(x=>x.toLowerCase()==='.git'))
        throw Error('合回链接超出授权目录');
    }
    const parent=path.dirname(leaf);
    const target=path.join(canonicalTarget(parent),path.basename(leaf));
    const resolved=canonicalTarget(leaf);
    if(!samePath(parent,path.dirname(target))||present(leaf)?.isSymbolicLink()||!samePath(leaf,resolved)||
       (windows&&gitRelative(root,resolved)!==file))
      throw Error('改动路径经过链接或重解析点');
    if(!within(workspace,target)||!within(workspace,resolved))throw Error('改动超出授权工作目录');
    const targetIdentity=fs.statSync(resolved,{bigint:true,throwIfNoEntry:false});
    if(within(target,run)||within(run,target)||hasAncestor(resolved,runIdentity)||
       (targetIdentity?.isDirectory() && hasAncestor(run,targetIdentity)))
      throw Error('改动涉及蜂群运行目录');
  }
  // Refuse changes to touched paths in the user's index or checkout since our baseline.
  if(protectPortableWrites(state))checkFilterAttributes(root,change.files);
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
  if(process.platform!=='darwin'&&/^((?:old mode|new mode|new file mode|deleted file mode) 120000|index .* 120000)$/m.test(change.patch.toString()))
    throw Error('链接改动须单独审阅合并');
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
function matchesBlob(file,entry,root,name){
  const s=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!entry)return !s;
  if(entry.mode==='120000'){
    if(windows||!s?.isSymbolicLink()||s.nlink!==1||!realDirectory(path.dirname(file)))return false;
    const bytes=checkedLink(root,file);
    return createHash(entry.oid.length===64?'sha256':'sha1')
      .update('blob '+bytes.length+'\0').update(bytes).digest('hex')===entry.oid;
  }
  if(!s?.isFile()||s.nlink!==1||!samePath(real(file),file)||
     (!windows&&!!(s.mode&0o100)!==(entry.mode==='100755')))return false;
  const digest=createHash(entry.oid.length===64?'sha256':'sha1');
  digest.update('blob '+s.size+'\0');
  hashFile(digest,file,s.size);
  if(digest.digest('hex')===entry.oid)return true;
  // A checkout may store CRLF while the reviewed Git blob stores LF.
  // Hash this conversion ourselves so verification never invokes clean filters.
  const attrs=decodePaths(git(root,['check-attr','-z','text','eol','--',name]));
  const text=attrs[2],eol=attrs[5];
  if(text==='unset'||eol==='lf')return false;
  if(eol!=='crlf'&&optionalSetting(root,'core.autocrlf')!=='true'){
    const coreEol=optionalSetting(root,'core.eol');
    if(!['set','auto'].includes(text)||!(coreEol==='crlf'||windows&&(!coreEol||coreEol==='native')))return false;
  }
  // The blob digest includes its length. Count conversions before hashing.
  const run=sink=>{
    let previousCR='';
    hashFile({update(chunk){
      const bytes=previousCR+chunk.toString('latin1');
      previousCR=bytes.endsWith('\r')?'\r':'';
      sink(previousCR?bytes.slice(0,-1).replaceAll('\r\n','\n'):bytes.replaceAll('\r\n','\n'));
    }},file,s.size);
    if(previousCR)sink(previousCR);
  };
  let size=0;
  run(chunk=>{size+=chunk.length;});
  if(size===s.size)return false;
  const normalized=createHash(entry.oid.length===64?'sha256':'sha1').update('blob '+size+'\0');
  run(chunk=>normalized.update(chunk,'latin1'));
  return normalized.digest('hex')===entry.oid;
}
export function verifyBaselineFile(cwd,name){
  const entry=value(cwd,['ls-tree','HEAD','--',name]);
  const match=/^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(entry);
  if(!match||match[3]!==name||!matchesBlob(path.join(cwd,name),{mode:match[1],oid:match[2]},cwd,name))
    throw Error('检查脚本须由 Git HEAD 跟踪且与基线一致：'+name);
}
export function verifyStorageTree(state,t){
  const dir=verified(state,t),{base,appliedTree}=t.worktree;
  const check=ok=>{if(!ok)throw Error('工作树或已合回的内容已变化');};
  const oid=id=>typeof id==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);
  const decode=decodePaths;
  check(oid(base));
  checkCheckout(state,t,dir);
  if(appliedTree)check(oid(appliedTree)&&value(state.cwd,['rev-parse','--verify',baselineRef(state,t)])===appliedTree);
  const entries=new Map();
  for(const row of decode(git(dir,['ls-tree','-r','-z','--full-tree',appliedTree||base]))){
    const m=/^(100644|100755|120000) blob ([0-9a-f]+)\t(.+)$/s.exec(row);
    check(m&&oid(m[2])&&!path.isAbsolute(m[3])&&!m[3].split('/').includes('..'));
    entries.set(m[3],{mode:m[1],oid:m[2]});
  }
  if(appliedTree){
    const root=rootOf(state.cwd),workspace=real(state.cwd);
    const files=decode(git(dir,['diff','--no-ext-diff','--no-textconv','--no-renames',
      '--name-only','-z',base,appliedTree,'--']));
    for(const name of files){
      const file=path.join(root,name);
      check(within(workspace,file)&&!within(path.join(workspace,'work','codex-swarm'),file)&&
        samePath(canonicalTarget(path.dirname(file)),path.dirname(file))&&matchesBlob(file,entries.get(name),root,name));
    }
  }
  function scan(folder){
    for(const name of fs.readdirSync(folder)){
      if(folder===dir&&name==='.git')continue;
      const file=path.join(folder,name),rel=gitRelative(dir,file);
      if(realDirectory(file))scan(file);
      else{
        check(entries.has(rel)&&matchesBlob(file,entries.get(rel),dir,rel));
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
    throw Error('@'+t.id+' 的工作树有改动或提交，请先审阅 diff 并另存改动。'+
      (t.rejectedStart?'首次拒派可用 discard_worktree_preview 预览，再凭 ticket 和 confirmed=true 执行 discard_worktree':'请核对原基线并手动恢复工作树'));
}
export function discardWorktree(state,t,force=false) {
  const dir=verified(state,t);
  if(!force)requireClean(state,t);
  const repo=ownerRepository(state,t,dir);
  git(repo,['worktree','remove',...(force?['--force']:[]),gitPath(dir)]);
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
    const root=rootOf(s.cwd);
    for(const name of projectDiff(s,t).files){
      const rel=gitRelative(real(s.cwd),path.join(root,name));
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
  const root=rootOf(s.cwd);
  const files=patch.files.map(file=>gitRelative(real(s.cwd),path.join(root,file)));
  if(files.some(file=>file==='..'||file.startsWith('../')||path.isAbsolute(file)))throw Error('交付超出授权目录');
  return {member:t.id,base:t.worktree.base,revision:patch.revision,files,headUnchanged:true};
}
