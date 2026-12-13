// Files shared by the HTTP listener and the execution thread. A dormant
// panel owns only a registration and lock. Its saved history is read on demand.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';

export const key=(bytes=32)=>randomBytes(bytes).toString('hex');
export const read=(dir,name='state.json')=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));

export function registration(dir,name='session.json'){
  try{return read(dir,name);}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export function owns(dir,token,name='session.json'){
  try{
    const entry=registration(dir,name);
    return entry?.pid===process.pid && entry.token===token;
  }catch{return false;}
}
export function atomic(dir,name,data){
  const file=path.join(dir,name),temp=file+'.'+key(8)+'.new';
  fs.writeFileSync(temp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  try{fs.renameSync(temp,file);}
  finally{fs.rmSync(temp,{force:true});}
}

// flock is associated with the open file description. Python locks its
// duplicate (fd 3) and exits. Node keeps the original until detach or exit.
export function lock(dir,name){
  const fd=fs.openSync(path.join(dir,name+'.lock'),'a',0o600);
  try{
    const result=spawnSync(process.env.CODEX_SWARM_PYTHON||'python3',[
      '-I','-S','-c','import fcntl; fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)'
    ],{stdio:['ignore','ignore','pipe',fd]});
    if(result.status!==0)throw Error('无法取得独占锁，请检查已有服务或 Python 环境');
    return fd;
  }catch(error){fs.closeSync(fd);throw error;}
}
export function checkOwner(dir,name='session.json'){
  const previous=registration(dir,name);
  if(previous!==null){
    if(!Number.isSafeInteger(previous.pid)||previous.pid<=0)throw Error('面板登记无效');
    try{process.kill(previous.pid,0);throw Error('原面板仍在运行');}
    catch(e){if(e.code!=='ESRCH')throw e;}
  }
  return previous;
}

export function checkLegacy(dir,state){
  // Older versions could lose their registration while the process was alive.
  if(state.idleSeconds!=null || !(state.runDir || state.connection || state.swarmVersion))return;
  const ps=spawnSync('ps',['-axww','-o','pid=,command='],{encoding:'utf8',maxBuffer:16*1024*1024});
  if(ps.status!==0)throw Error('无法检查旧版服务，请允许读取本机进程后重试');
  const current=fs.statSync(dir,{bigint:true});
  for(const line of ps.stdout.split('\n')){
    const match=line.match(/^\s*(\d+)\s+(?:\S+\/)?node\s+.*?server\.mjs (\/.+)$/);
    if(!match||Number(match[1])===process.pid)continue;
    // ps retains the original spelling (for example /var vs /private/var).
    // Compare the actual directories too, including symlinks and bind mounts.
    const other=fs.statSync(match[2],{bigint:true,throwIfNoEntry:false});
    if(match[2]===dir||match[2]===state.runDir||
        (other && other.dev===current.dev && other.ino===current.ino))
      throw Error('该运行目录仍有旧版服务，请先检查原面板');
  }
}

export function needsExecution(s){
  return !!s.initialGoal || [s.planner,...s.tasks].filter(Boolean).some(t=>
    !['done','stopped','failed'].includes(t.status) ||
    ['checking','reworking'].includes(t.acceptance?.stage) || t.acceptance?.waitingForLimits) ||
    !!s.messages?.some(m=>['queued','delivering'].includes(m.status)) || !!s.pendingProgress?.length;
}
export function needsPanel(s){
  return needsExecution(s)||s.tasks.some(t=>t.worktree?.pendingFiles>0);
}

// Only the manager can request workspace summaries. Do not include prompts,
// deliveries, credentials, thread IDs or paths from sibling runs.
export async function usageHistory(cwd,dir){
  const root=path.join(cwd,'work','codex-swarm');
  const io=fs.promises;
  if(path.dirname(dir)!==root || await io.realpath(root)!==root)return [];
  const entries=await io.readdir(root,{withFileTypes:true});
  const rows=[];
  for(const name of entries.filter(e=>e.isDirectory()&&/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(e.name))
      .map(e=>e.name).sort().reverse()){
    if(name===path.basename(dir))continue;
    const file=path.join(root,name,'state.json');
    try{
      if(!(await io.lstat(file)).isFile()||await io.realpath(file)!==file)continue;
      const s=JSON.parse(await io.readFile(file,'utf8'));
      if(s.cwd!==cwd||!Array.isArray(s.tasks))continue;
      const u=s.usage,t=u?.total;
      rows.push({name,title:typeof s.title==='string'?s.title.slice(0,100):'',
        partial:!!(u?.legacy||u?.missing),total:t?{
          totalTokens:t.totalTokens,credits:t.credits,unpricedTokens:t.unpricedTokens
        }:null});
    }catch{ /* Removed or unreadable runs must not block the current panel. */ }
  }
  return rows;
}
