import {pendingCompletion} from './reconcile.mjs';
import {stale} from './d10-recovery.mjs';
import fs from 'node:fs';
import {checkLedger} from './runtime-ledger.mjs';
import {coreId,identity,verifyRuntime,matchesRuntime} from './core-identity.mjs';
import {verifyRun} from './acceptance.mjs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {fork} from 'node:child_process';

// Retain the same open lock description in the child. No replacement
// listener may take ownership until all accepted work is checkpointed.
function executor(env,data,fd){
  const child=fork(new URL('./execution.mjs',import.meta.url),[],{
    env,execArgv:[],serialization:'advanced',stdio:['ignore','ignore','ignore',fd,'ipc']
  });
  const waiting=[];
  let listening=false;
  child.postMessage=m=>listening?child.send(m,()=>{}):waiting.push(m);
  child.once('message',()=>{
    listening=true;
    for(const m of waiting.splice(0))child.postMessage(m);
  });
  child.send({...data,owner:process.pid},()=>{});
  return child;
}
import {atomic,checkLegacy,checkOwner,key,lock,hasPendingWork,needsExecution,needsPanel,owns,read,registration} from './run-state.mjs';

const {version,panelProtocol:protocol,engineBuild=1}=createRequire(import.meta.url)('../package.json');
const offline=new Set(['retry_preview','pause','limits','worktree_diff','worktree_apply','worktree_discard','remove']);
export class Panel {
  constructor(dir,url,shared,context){
    this.dir=dir;
    this.shared=shared;
    this.context=context;
    this.token=key();this.view='view-'+key(20);
    this.lastActive=Date.now();
    this.lock=lock(dir,'service');
    try{
      const previous=checkOwner(dir);
      const s=read(dir);
      if(!Array.isArray(s.tasks)||!path.isAbsolute(s.cwd)||!fs.statSync(s.cwd).isDirectory())
        throw Error('运行记录或工作区无效');
      checkLegacy(dir,s);
      this.idleSeconds=s.idleSeconds??3600;
      this.cwd=s.cwd;
      // Detached collection is limited to isolated reads. No background
      // worktree, scratch, project, approval or managed side effects.
      this.collect=s.mode==='read-only'&&s.workspaceOnly===true&&!s.privateScratch&&
        !s.projectReview&&!s.independent&&!s.operationGrants;
      if(JSON.stringify(registration(dir))!==JSON.stringify(previous))throw Error('面板登记在启动时已变化');
      this.historyOnly=!matchesRuntime(s.runtime);
      const start=!shared||(!context.browse&&(needsExecution(s)||!this.historyOnly&&pendingCompletion(s)));
      // Decide under the service lock. A stale chat link must never start queued work.
      if(context.browse && (!shared||!this.historyOnly&&hasPendingWork(s)))throw Error('此蜂巢尚有待执行工作，未自动恢复。请检查状态并明确要求继续。');
      if(start){
        verifyRuntime(s,identity);verifyRun(s);checkLedger(s);
        s.runDir=dir;s.swarmVersion=version;s.connection='正在连接';
        s.idleSeconds=this.idleSeconds;
        atomic(dir,'state.json',s);
      }
      atomic(dir,'session.json',{url,pid:process.pid,token:this.token,shared,protocol,diagnostics:1,...(this.collect?{collect:true}:{})});
      if(start)this.wake(false);
    }catch(e){
      this.release();
      throw e;
    }
  }
  owns(){return owns(this.dir,this.token);}
  touch(){this.lastActive=Date.now();}
  validator(viewOnly){
    // State is atomically replaced. Polling an unchanged history needs only
    // a stat, without retaining the full record for every open panel.
    const {ino,size,mtimeNs}=fs.statSync(path.join(this.dir,'state.json'),{bigint:true});
    const id=[this.token,viewOnly,viewOnly?'':this.runner?.approvals?.map(c=>c.key).join(','),ino,size,mtimeNs,this.error,!!this.runner,this.runner?.ready].join('/');
    return '"'+createHash('sha256').update(id).digest('hex')+'"';
  }
  state(){
    const s=read(this.dir);
    return {...s,retryConfirmation:true,runDir:this.dir,models:s.models||[],messages:s.messages||[],idleSeconds:this.idleSeconds,
      backendIdleSeconds:s.backendIdleSeconds??30,panelVersion:version,engineBuild,panelCore:coreId,panelIdentity:identity,executionIdentity:this.runner?.identity,experimentalApi:this.runner?.experimentalApi,
      connection:this.error || (!this.runner||this.runner.local?'idle':this.runner.ready?s.connection:'正在连接')};
  }
  wake(cold,local=false,operation){
    if(this.closed||!this.owns())throw Error('面板已关闭或被替换');
    const saved=read(this.dir);
    verifyRuntime(saved,identity);
    if(cold)verifyRun(saved);
    const env={...process.env,PATH:this.context.path,PWD:this.cwd};
    delete env.CODEX_THREAD_ID;
    if(this.context.thread)env.CODEX_THREAD_ID=this.context.thread;
    const data={expected:identity,dir:this.dir,token:this.token,cold,shared:this.shared,local,operation};
    const worker=this.collect&&!local?executor(env,data,this.lock):
      new Worker(new URL('./execution.mjs',import.meta.url),{workerData:data,env});
    const runner=this.runner={worker,pending:new Map(),sequence:0,local};
    if(operation!=='retry_preview')this.error=null;
    runner.exit=new Promise(resolve=>worker.once('exit',code=>{
      if(code!==0 && !runner.error)runner.error='执行后端异常退出，请检查本次运行';
      if(!cold||runner.ready)this.error=runner.error;
      this.runner=null;
      runner.unlock?.();
      for(const req of runner.pending.values())req.reject(Error(runner.error||'执行已中断，请先检查保存的记录'));
      resolve();
    }));
    if(local)runner.gate=runner.exit;
    worker.on('error',()=>{runner.error='本次运行的执行后端异常，请检查运行记录';});
    worker.on('message',m=>{
      if(m.type==='negotiated')runner.experimentalApi=m.experimentalApi;
      if(m.type==='identity')runner.identity=m.identity;
      if(m.type==='approvals')runner.approvals=m.cards;
      if(m.type==='ready')runner.ready=true;
      if(m.type==='failed')runner.error=m.error;
      if(m.type==='response'){
        const req=runner.pending.get(m.id);
        runner.pending.delete(m.id);
        if(m.error)req.reject(Error(m.error));else req.resolve(m.result);
      }
      if(m.type==='quiet'&&!this.closed&&!runner.pending.size&&!runner.gate){
        this.lastActive=Math.max(this.lastActive,m.lastWork);
        if(!m.sleep && Date.now()-this.lastActive<this.idleSeconds*1000)return;
        // A command that races with the idle signal waits for the old child
        // to exit or reject sleep. It is sent exactly once, to one worker.
        runner.gate=new Promise(resolve=>{runner.unlock=resolve;});
        worker.postMessage({type:'sleep'});
      }
      if(m.type==='busy'){runner.unlock();runner.gate=null;}
    });
    return runner;
  }
  async action(action){
    while(this.runner?.gate)await this.runner.gate;
    if(this.closed||!this.owns())throw Error('面板已关闭或被替换');
    if(this.historyOnly)throw Error('历史任务的引擎版本不符，仅可查看');
    verifyRuntime(read(this.dir),identity);
    if(!this.runner&&['retry','retry_preview'].includes(action.op))verifyRun(read(this.dir));
    if(action.op==='retry'&&!/^[a-f0-9]{64}$/.test(action.confirmation||''))
      throw Error('请先查看最新预览并重新确认');
    // Reject stale cold commands offline. The live engine checks again after connection.
    if(!this.runner&&action.op==='retry'){
      let current;
      try{current=await this.action({...action,op:'retry_preview',confirmation:undefined,version:read(this.dir).version});}
      catch(e){throw Error(stale+'。'+e.message);}
      if(current.confirmation!==action.confirmation)throw Error(stale);
      while(this.runner?.gate)await this.runner.gate;
      if(this.closed||!this.owns())throw Error('面板已关闭或被替换');
    }
    const runner=this.runner||this.wake(true,offline.has(action.op),action.op);
    const id=++runner.sequence;
    return new Promise((resolve,reject)=>{
      runner.pending.set(id,{resolve,reject});
      runner.worker.postMessage({id,action});
    });
  }
  expired(){
    if(this.runner||!this.idleSeconds||Date.now()-this.lastActive<this.idleSeconds*1000)return false;
    const id=this.validator(false);
    if(this.held===id)return false;
    if(!needsPanel(read(this.dir)))return true;
    this.held=id;
    return false;
  }
  release(){
    try{if(this.owns())fs.rmSync(path.join(this.dir,'session.json'),{force:true});}
    finally{fs.closeSync(this.lock);}
  }
  async close(){
    this.closed=true;
    if(this.runner){
      this.runner.worker.postMessage({type:'stop'});
      await this.runner.exit;
    }
    this.release();
  }
}
