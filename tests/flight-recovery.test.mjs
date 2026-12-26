import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {atomic,read} from '../skills/codex-swarm/scripts/run-state.mjs';
import {admit,lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
const server=fileURLToPath(new URL('../skills/codex-swarm/scripts/server.mjs',import.meta.url));
async function until(fn){
 for(let i=0;i<160;i++){if(fn())return;await delay(50);}
 assert.fail('timeout: '+fn);
}
function sample(ctx){
 const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'flight-test-')));
 const dir=path.join(cwd,'work','codex-swarm','.test','demo');
 fs.mkdirSync(dir,{recursive:true});
 const tasks=['source','reader','audit'].map((id,i)=>{
  const role=i===2?'verifier':'worker';
  return {id,title:id,role,assignment:role,model:'stub',effort:'high',workspace:'read-only',dependencies:['source','reader'].slice(0,i),instruction:'核对 '+id};
 });
 const goal='检查输入。根据输入复算。';
 const taskContract=lockContract(goal,{items:['检查输入','根据输入复算'].map((quote,i)=>({id:'q'+i,kind:'question',member:tasks[i].id,quote}))});
 const state={cwd,runtime:identity,mode:'read-only',workspaceOnly:true,goal:'',initialGoal:goal,tasks:[],paused:false,
  turnBudget:3,parallelLimit:1,version:1,defaultModel:'stub',taskContract,reviewProtocol:2,mailProtocol:2,idleSeconds:300,
  routing:{needsReview:true,selected:'swarm'},fixedPlan:{tasks,groups:[{id:'a',members:['source']},{id:'b',members:['reader','audit']}],title:'test',review:{needed:true,reason:'verify'}}};
 Object.assign(state,admit(state,goal));atomic(dir,'state.json',state);
 fs.writeFileSync(path.join(cwd,'codex'),`#!/usr/bin/env node
 const fs=require('node:fs'),send=m=>console.log(JSON.stringify(m));
 const input=require('node:readline').createInterface({input:process.stdin});
 input.on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  if(!id)return;
  if(method==='model/list')return send({id,result:{data:[{id:'stub',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}});
  if(method==='thread/start'){
   const thread={id:require('node:crypto').randomUUID()};
   return send({id,result:{thread,model:'stub',cwd:params.cwd,approvalPolicy:'never',activePermissionProfile:{id:params.config.default_permissions},sandbox:{type:'readOnly',networkAccess:false}}});
  }
  if(method==='turn/start'){
    const n=fs.existsSync('starts')?fs.readFileSync('starts').length:0;
    fs.appendFileSync('starts','x');const turn={id:'turn-'+n},threadId=params.threadId;
    send({id,result:{turn}});send({method:'turn/started',params:{threadId,turn}});
    if(n)return;
    const timer=setInterval(()=>{
     if(!fs.existsSync('release'))return;
     clearInterval(timer);
     const item={type:'agentMessage',phase:'final_answer',text:'47',id:'x'};
     send({method:'item/completed',params:{threadId,turnId:turn.id,item}});
     send({method:'turn/completed',params:{threadId,turn:{...turn,status:'completed',items:[item]}}});
     const usage={method:'thread/tokenUsage/updated',params:{threadId,turnId:turn.id,tokenUsage:{total:{inputTokens:35,cachedInputTokens:5,outputTokens:10,reasoningOutputTokens:2,totalTokens:45}}}};
     setTimeout(()=>{send(usage);send(usage)},250);
    },40);
    input.on('close',()=>clearInterval(timer));
    return;
  }
  send({id,result:{}});
 });
`,{mode:0o755});
 const children=[];
 const open=()=>{
  const p=spawn(process.execPath,[server,dir],{cwd,env:{...process.env,PATH:cwd+path.delimiter+process.env.PATH},stdio:'ignore'});
  children.push(p);return p;
 };
 ctx.after(async()=>{
  fs.writeFileSync(path.join(cwd,'release'),'');
  for(const p of children)if(p.exitCode===null&&!p.signalCode){const end=once(p,'exit');p.kill();await end;}
  fs.rmSync(cwd,{recursive:true,force:true});
 });
 return {dir,cwd,open};
}
test('a killed service drains accepted work, late usage and no extra downstream requests',async ctx=>{
 const {dir,cwd,open}=sample(ctx);
 const p=open();
 await until(()=>read(dir).tasks[0]?.status==='running'||read(dir).tasks[0]?.status==='failed');
 const old=read(dir);assert.equal(old.tasks[0].status,'running',old.tasks[0].error);
 const end=once(p,'exit');p.kill('SIGKILL');await end;
 fs.writeFileSync(path.join(cwd,'release'),'');
 await until(()=>read(dir).tasks[0].status==='done'&&read(dir).usage.total.totalTokens===45);
 const s=read(dir);checkLedger(s);
 assert.equal(s.tasks[0].result,'47');assert.equal(s.tasks[0].turn,old.tasks[0].turn);
 assert.equal(s.tasks[1].status,'queued');assert.equal(s.turnsUsed,1);
 assert.equal(s.usage.missing,0);assert.equal(fs.readFileSync(path.join(cwd,'starts')).length,1);
 await until(()=>read(dir).drain?.finished);
 await delay(400);
 open();
 await until(()=>read(dir).tasks[1].status==='running');
 const resumed=read(dir);checkLedger(resumed);
 assert.equal(resumed.tasks[0].result,'47');assert.equal(resumed.turnsUsed,2);
 assert.equal(fs.readFileSync(path.join(cwd,'starts')).length,2);
});

test('a collector cannot start a new thread, retry a turn or steer after panel loss',async()=>{
 const {Codex}=await import('../skills/codex-swarm/scripts/transport.mjs');
 const api=Object.create(Codex.prototype);
 api.mayDispatch=()=>false;
 for(const op of ['thread/start','turn/start','turn/steer','thread/resume'])
   await assert.rejects(api.call(op,{}),/已断开/);
});
