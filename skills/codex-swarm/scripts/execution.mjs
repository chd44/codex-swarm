// Only a hive that needs to do work has an execution thread. Blocking Git
// checks, model connections and ephemeral thread IDs are local to this hive.
import {parentPort,workerData} from 'node:worker_threads';
import {EventEmitter} from 'node:events';
import {Codex,Swarm} from './engine.mjs';
import {atomic,completionClock,needsExecution,needsPanel,owns,read} from './run-state.mjs';

const {dir,token,cold,shared,local}=workerData;
const state=read(dir);
const trackCompletion=completionClock(state);
state.runDir=dir;
state.idleSeconds??=3600;
state.backendIdleSeconds??=30;
state.connection=local?'idle':'正在连接';
const api=local?new EventEmitter():new Codex(state.cwd);
let timer,closed=false,actions=0,lastWork=Date.now(),writable=!cold||local;
const send=message=>parentPort.postMessage(message);
function flush(){
  clearTimeout(timer);timer=null;
  trackCompletion();
  if(!closed && writable && owns(dir,token))atomic(dir,'state.json',state);
}
function save(){
  if(closed)return;
  lastWork=Date.now();
  trackCompletion(lastWork);
  if(!timer)timer=setTimeout(flush,150);
}
const interrupted=[];
for(const t of [state.planner,...state.tasks].filter(Boolean)){
  if(['starting','running','stopping'].includes(t.status)){
    interrupted.push(t);t.status='stopped';t.stalled=false;t.error='上次会话已结束，可重新运行';
  }
}
const swarm=new Swarm(api,state,save,flush);
for(const t of interrupted)swarm.log(t,t.error,'stopped');

function busy(){
  return actions || api.pending.size || state.connection==='正在连接' || needsExecution(state) ||
    swarm.mailroom.jobs.size || swarm.mailroom.injections.size;
}
const idleDelay=1000*Math.min(state.backendIdleSeconds,state.idleSeconds||Infinity);
const clock=local?null:setInterval(()=>{
  // Losing a registration is not permission to stop active work or give up the lock.
  swarm.checkStalls();
  if(busy())lastWork=Date.now();
  else if(Date.now()-lastWork>=idleDelay){
    const sleep=Date.now()-lastWork>=state.backendIdleSeconds*1000;
    if(sleep||!needsPanel(state))send({type:'quiet',lastWork,sleep});
  }
},500);

function stop(sleep){
  if(closed)return;
  if(local){closed=true;clearTimeout(timer);clearTimeout(swarm.dispatch.timer);parentPort.close();return;}
  // The listener gates new commands during sleep. Check once again in case
  // a late completion scheduled more work before the gate was closed.
  if(sleep && (busy()||Date.now()-lastWork<idleDelay))return send({type:'busy'});
  closed=true;
  clearInterval(clock);clearTimeout(timer);clearTimeout(swarm.dispatch.timer);
  api.removeAllListeners('disconnect');api.removeAllListeners('notice');
  if(!sleep){
    if(needsPanel(state)){state.pausedBeforeClose??=state.paused;state.paused=true;}
    else swarm.thawIdle();
    swarm.mailroom.disconnect('服务关闭，本次通信已停止');
    for(const t of swarm.all())if(['starting','running','stopping'].includes(t.status)){
      t.status='stopped';t.stalled=false;swarm.log(t,'面板关闭','stopped');
    }
    swarm.stopPending();
  }
  if(shared && state.connection==='ready')state.connection='idle';
  trackCompletion();
  if(writable && owns(dir,token))atomic(dir,'state.json',state);
  // Keep the run lock through the child's exit, including a slow SIGTERM.
  if(api.process.exitCode===null && api.process.signalCode===null && api.process.pid){
    const kill=setTimeout(()=>api.process.kill('SIGKILL'),2000);
    api.process.once('exit',()=>clearTimeout(kill));
    api.process.kill();
  }
  api.disconnect(Error('执行后端已停止'));
  parentPort.close();
}
if(!local)process.on('exit',()=>{
  if(api.process.exitCode===null && api.process.signalCode===null && api.process.pid)api.process.kill();
});

async function start(){
  flush();
  try{
    const models=await api.initialize();
    if(closed || !owns(dir,token))return;
    if(!models.length)throw Error('Codex 没有返回可用模型');
    state.models=models;
    if(!state.goal)state.queenSettings=swarm.queenSettings();
    writable=true;
    state.connection='ready';swarm.thawIdle();swarm.changed();
    if(state.initialGoal && !state.goal){
      const goal=state.initialGoal;delete state.initialGoal;await swarm.begin(goal);
    }
    if(closed)return;
    swarm.tick();flush();
    send({type:'ready'});
  }catch(e){
    if(closed)return;
    state.connection=e.message;
    if(writable){swarm.changed();flush();}
    send({type:'failed',error:e.message});
    stop(false);
  }
}

// Offline controls run in one short-lived thread. With connection='idle',
// Swarm.tick cannot dispatch work, even when the command unpauses a hive.
const started=local?null:start();
parentPort.on('message',async message=>{
  if(message.type==='stop')return stop(false);
  if(message.type==='sleep')return stop(true);
  const {id,action}=message;
  actions++;
  try{
    await started;
    if(closed||!owns(dir,token))throw Error('面板正在关闭或已被替换');
    if(!local && state.connection!=='ready')throw Error(state.connection);
    const result=await swarm.action(action);
    flush();
    send({type:'response',id,result:result??{ok:true}});
  }catch(e){
    send({type:'response',id,error:e.message});
  }finally{actions--;lastWork=Date.now();if(local)stop(false);}
});
