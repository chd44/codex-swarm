// Files shared by the HTTP listener and the execution thread. A dormant
// panel owns only a registration and lock. Its saved history is read on demand.
import {mailboxState} from './partial-reviews.mjs';
import {activeTask,waitInfo} from './retry.js';
import {deliveryState,deliveryReady,executionStatus} from './review-state.js';
import fs from 'node:fs';
import {identity} from './core-identity.mjs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';

export const key=(bytes=32)=>randomBytes(bytes).toString('hex');
export const read=(dir,name='state.json')=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));

export function registration(dir,name='session.json'){
  try{return read(dir,name);}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export function owns(dir,token,name='session.json',owner=process.pid){
  try{
    const entry=registration(dir,name);
    return entry?.pid===owner && entry.token===token;
  }catch{return false;}
}
export function atomic(dir,name,data){
  const file=path.join(dir,name),temp=file+'.'+key(8)+'.new';
  const fd=fs.openSync(temp,'wx',0o600);
  try{
    try{
      fs.writeFileSync(fd,JSON.stringify(data));
      if(name==='state.json')fs.fsyncSync(fd);
    }finally{fs.closeSync(fd);}
    fs.renameSync(temp,file);
    if(name==='state.json'&&process.platform!=='win32'){
      const root=fs.openSync(dir,'r');
      try{fs.fsyncSync(root);}finally{fs.closeSync(root);}
    }
  }
  finally{fs.rmSync(temp,{force:true});}
}

// flock is associated with the open file description. Python locks its
// duplicate (fd 3) and exits. Node keeps the original until detach or exit.
export function lock(dir,name,existingOnly=false){
  const fd=fs.openSync(path.join(dir,name+'.lock'),existingOnly?
    fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW:'a',0o600);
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
  const recipients=new Map([s.planner,...s.tasks].filter(Boolean).map(t=>[t.id,t]));
  return !!s.projectAudit?.active || !!s.initialGoal || [s.planner,...s.tasks].filter(Boolean).some(t=>
    !['done','stopped','failed'].includes(t.status) ||
    ['checking','reworking'].includes(t.acceptance?.stage) || t.acceptance?.waitingForLimits) ||
    !!s.messages?.some(m=>m.status==='delivering'||m.status==='queued'&&mailboxState(s,recipients.get(m.to))!=='blocked') || !!s.pendingProgress?.length;
}
// Blocked mail can sleep, but still prevents a silent recovery or service handoff.
export function hasPendingWork(s){
  return !!s.messages?.some(m=>m.status==='queued')||needsExecution(s);
}
export function needsPanel(s){
  return hasPendingWork(s)||s.tasks.some(t=>t.worktree?.pendingFiles>0);
}

export function storageBlocker(s){
  if(s.projectReview&&s.projectAudit?.state!=='passed')return '项目整体尚未通过';
  if(s.paused||s.pausedBeforeClose||s.autoPaused)return '已暂停，等待继续';
  if(!s.planner||!Array.isArray(s.tasks)||s.planner.worktree||s.planner.snapshot||
     [s.messages,s.pendingProgress,s.unsent].some(v=>v!==undefined&&!Array.isArray(v)))return '记录不完整';
  const members=[s.planner,...s.tasks];
  if(members.some(t=>!t||typeof t.id!=='string'||!t.id||t.stalled||t.streaming||
      t.waiting&&t.waiting.kind!=='none'||t.status!=='done')||s.initialGoal)
    return '仍有任务未完成或需要检查';
  if(new Set(members.map(t=>t.id)).size!==members.length)return '成员登记重复';
  if(s.messages?.some(m=>!['handled','delivered'].includes(m?.status))||
      s.pendingProgress?.length||s.unsent?.length)return '有待投递或未确认的消息';
  if(members.some(t=>t.acceptance&&t.acceptance.stage!=='applied'||t.recheckReserved||
      t.reviewOf&&(!t.verdict||!s.tasks.some(w=>w.id===t.reviewOf&&w.acceptance?.stage==='applied'))||
      !deliveryReady(t)||
      t.snapshot?.pendingChecks?.length||t.snapshot?.invalidCheck||
      t.reviewRequired&&t.acceptance?.stage!=='applied'))
    return '待复核、返工或合回';
  if(members.some(t=>t.worktree&&t.worktree.pendingFiles>0))return '有未合回的改动';
  if(members.some(t=>t.worktree&&t.worktree.pendingFiles!==0))return '工作树状态不明';
  if(needsExecution(s))return '仍有待办';
  return '';
}

// Unlike panel expiry, retention requires successful completion. Opening an old
// record, reading diagnostics or editing settings must never invent a date.
export function completionClock(s){
  let waiting=!!storageBlocker(s);
  return (now=Date.now())=>{
    const pending=!!storageBlocker(s);
    if(pending)delete s.completedAt;
    else if(waiting&&s.goal)s.completedAt=now;
    waiting=pending;
  };
}

// Only describe this registration. Never spread task, worktree or mail objects
// into the diagnostic response: they can contain prompts, paths and credentials.
function taskReason(t,s,stage,byId){
  if(t.partialReport)return '部分完成，待补测：'+t.partialReport.gap;
  if(stage==='blocked'&&t.checkEvidence?.triage?.ids.length)return t.verdict.reason;
  if(stage==='returned')return '退回修改，等待正式复验';
  if(stage==='blocked')return executionStatus(t)==='unknown'?'复核受阻，旧记录无法确认执行结果':'复核受阻，请检查本轮证据';
  if(stage==='failed'||t.status==='failed')return '执行失败，请在成员详情查看错误';
  if(t.status==='stopped')return '已停止';
  if(t.stalled)return '可能停滞，已超过 '+(s.stallSeconds??180)+' 秒没有新活动';
  if(t.status!=='queued')return ({starting:'正在启动',running:'执行中',stopping:'正在停止'})[t.status]||'状态未确认';
  return waitInfo(t,{byId},s.paused).text;
}

export function diagnose(s,{shared,panelCount,local=false}){
  const backend=local?'local':s.connection==='idle'?'idle':s.connection==='ready'?'ready':
    s.connection==='正在连接'?'connecting':'disconnected';
  const members=[s.planner,...s.tasks].filter(Boolean);
  const byId=new Map(members.map(t=>[t.id,t]));
  const tasks=[],reviews=[],files=[],mail=[];
  for(const t of members){
    const {stage,ready}=deliveryState(t);
    if(!ready){
      const reason=taskReason(t,s,stage,byId);
      tasks.push({id:t.id,status:executionStatus(t),stalled:!!t.stalled,reason});
      if(stage&&stage!=='passed')
        reviews.push({id:t.id,stage,reason:stage==='checking'?'复核进行中':reason});
    }
    const a=t.acceptance;
    if(a && (a.waitingForLimits||['checking','reworking','blocked'].includes(a.stage))){
      reviews.push({id:t.id,stage:a.stage,reason:a.waitingForLimits?'复核等待调整用量上限':
        a.stage==='checking'?'正在复核':a.stage==='reworking'?'正在返工':'复核受阻，请查看成员详情'});
    }
    if(t.worktree?.pendingFiles>0)files.push({id:t.id,count:t.worktree.pendingFiles});
    if(t.worktree?.pendingFiles===null)files.push({id:t.id,count:null,reason:'工作树状态待核对'});
  }
  for(const m of s.messages||[]){
    if(!['queued','delivering'].includes(m.status))continue;
    const target=byId.get(m.to);
    let reason;
    if(m.stalled)reason='回信可能停滞，请检查收件人';
    else if(m.status==='delivering')reason=m.accepted||m.deliveredAt!=null?'已送达，等答复':'等待投递确认';
    else if(s.paused)reason='已暂停，等待恢复调度';
    else if(mailboxState(s,target)==='blocked')reason='等收件人恢复';
    else if(s.mailBudget?.recipients?.includes(m.to))reason='处理回信还差 '+s.mailBudget.needed+' 轮';
    else if(!m.sourceTurn&&m.from!=='@user'&&mailboxState(s,target)==='waiting')reason='等收件人的主任务结束';
    else reason='排队等投递';
    mail.push({from:m.from,to:m.to,status:m.status,reason});
  }
  for(const {from,to} of s.pendingProgress||[])mail.push({from,to,status:'pending',reason:'暂存，等确认分工或发件轮次'});
  const executionPending=needsExecution(s),panelHeld=needsPanel(s);
  const active=tasks.some(activeTask);
  const trouble=tasks.some(t=>t.status==='failed'||t.stalled)||reviews.some(r=>['blocked','returned','failed'].includes(r.stage));
  const seconds=s.idleSeconds??3600;
  const unverified=files.some(f=>f.count===null);
  const known=files.reduce((n,f)=>n+(f.count??0),0);
  const held=s.projectAudit?.state==='blocked';
  if(held)reviews.push({id:'@project',stage:'blocked',reason:'项目整体复核未通过'});
  const reason=held?'项目复核受阻，已停止派工':executionPending?s.paused?'调度已暂停，仍有未完成的工作':
    s.initialGoal?'等待启动初始任务':active?'成员仍在执行任务':
    mail.length?'通信尚未结束':reviews.length?'还有待处理的复核':'仍有任务等待调度':
    mail.length?'信件保留，等待收件人恢复，后台可休眠':
    known?'有 '+(unverified?'至少 ':'')+known+' 个文件待合回，保留看板':
    unverified?'任务已结束，工作树状态待核对':
    (trouble?'有异常待核对，当前没有执行中的工作':'没有待办')+
      (seconds?'，连续无人查看 '+seconds+' 秒后自动关闭':'，未启用自动关闭');
  const next=held?'请核对项目复核中的具体原因，等待不会自动放行。':backend==='disconnected'?'执行连接异常。先核对保存记录和原看板，避免重复派工。':
    trouble?'在成员详情查看异常或复核记录，确认进度后再处理。':
    s.paused&&executionPending?'确认剩余任务与轮次，准备好后再继续调度。':
    s.mailBudget?'请检查用量保护和回信所需轮次。':
    executionPending?'查看下方的等待原因，工作结束后再检查。':
    unverified?'先在成员详情核对工作树和实际改动。':
    files.length?'在成员详情查看改动，确认后再决定是否合回。':
    backend==='ready'?'后端空闲 '+(s.backendIdleSeconds??30)+' 秒后可休眠，无需重复启动。':
    '可关闭看板，历史记录会保留。';
  return {source:'live',panelVersion:s.panelVersion,recordVersion:s.swarmVersion??null,
    shared,panelCount,backend,executionPending,panelHeld,paused:!!s.paused,turnsUsed:s.turnsUsed??0,
    tasks,mail,reviews,files,reason,next};
}

// Only the manager can request workspace summaries. Do not include prompts,
// deliveries, credentials, thread IDs or paths from sibling runs.
export async function usageHistory(cwd,dir){
  const root=path.join(cwd,'work','codex-swarm','.'+identity.channel);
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
