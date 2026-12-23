import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
// Isolated fault injection. Model transport is a local test double, service,
// process exit, filesystem, sockets, ledger and recovery code are real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {once,EventEmitter} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {atomic,read} from '../skills/codex-swarm/scripts/run-state.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';
import {OperationBroker} from '../skills/codex-swarm/scripts/managed-operations.mjs';
import {createHash} from 'node:crypto';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
const server=fileURLToPath(new URL('../skills/codex-swarm/scripts/server.mjs',import.meta.url));
async function until(fn){
  for(let n=0;n<320;n++){
    if(fn())return;
    await wait(50);
  }
  assert.fail('observation timed out');
}
function setup(ctx){
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-kill-')));
  const run=path.join(cwd,'work','codex-swarm','.development','sample');
  fs.mkdirSync(run,{recursive:true});
  const procs=[];
  ctx.after(async()=>{
    for(const proc of procs)if(proc.exitCode===null&&!proc.signalCode){
      const done=once(proc,'exit');proc.kill();await done;
    }
    fs.rmSync(cwd,{recursive:true,force:true});
  });
  const member=(id,status)=>({id,title:id,model:'test',role:'worker',assignment:'worker',workspace:'read-only',instruction:'read',status,
    dependencies:[],result:status==='done'?'verified':'',turn:status==='done'?'old':null,events:[]});
  const s={cwd,runDir:run,goal:'Inspect records.',mode:'read-only',idleSeconds:360,version:1,turnBudget:4,turnsUsed:1,
    tasks:[member('old','done'),member('new','queued')],planner:member('@plan','done'),messages:[],paused:false};
  const calls=path.join(cwd,'calls');
  fs.writeFileSync(calls,'');
  fs.writeFileSync(path.join(cwd,'codex'),[
    '#!/usr/bin/env node',
    'const fs=require("node:fs");',
    'require("node:readline").createInterface({input:process.stdin}).on("line",data=>{',
    ' const {method,id}=JSON.parse(data);',
    ' if(method==="turn/start")fs.appendFileSync("calls","1");',
    ' if(method==="turn/start"&&process.env.DROP==="yes")process.exit(13);',
    ' const replies={"model/list":{data:[{id:"test"}]},"thread/start":{thread:{id:"newth"}},"turn/start":{turn:{id:"started"}}};',
    ' if(id)console.log(JSON.stringify({id,result:replies[method]||{}}));',
    '});'
  ].join('\n'),{mode:0o755});
  const save=()=>{s.runtime=identity;Object.assign(s,admit(s,s.goal));Ledger.initialize(s);atomic(run,'state.json',s);};
  async function open(drop='no'){
    const proc=spawn(process.execPath,[server,run],{cwd,env:{...process.env,CODEX_HOME:cwd,CODEX_THREAD_ID:'',PATH:cwd+path.delimiter+process.env.PATH,DROP:drop},stdio:'ignore'});
    procs.push(proc);
    await until(()=>fs.existsSync(path.join(run,'session.json'))&&read(run,'session.json').pid===proc.pid);
    return proc;
  }
  async function crash(proc){
    const done=once(proc,'exit');proc.kill('SIGKILL');await done;
  }
  return {s,run,save,open,crash,calls:()=>fs.readFileSync(calls,'utf8')};
}
test('F1 transport connection drops after submission, no new turn is issued',async ctx=>{
  const f=setup(ctx);f.save();const proc=await f.open('yes');
  await until(()=>read(f.run).tasks[1].status==='failed');
  await f.crash(proc);await f.open();
  await until(()=>read(f.run).connection==='ready');
  const s=read(f.run);checkLedger(s);
  assert.equal(f.calls(),'1');assert.equal(s.tasks[0].result,'verified');
  assert.equal(s.tasks[1].status,'failed');
});
test('F2 lost command acknowledgement after timeout cannot be automatically replayed',async ctx=>{
  const {s,run}=setup(ctx);
  const goal='Run pwd\nAnswer?';
  const cmd={id:'cmd',member:'worker',kind:'primaryCommand',quote:'Run pwd',command:'pwd'};
  delete s.goal;delete s.planner;
  Object.assign(s,{tasks:[],paused:true,connection:'ready',models:[{id:'test',default:true,efforts:['high']}],
    taskContract:lockContract(goal,{items:[cmd,{id:'r',member:'worker',kind:'question',quote:'Answer?'}]}),
    fixedPlan:{title:'failure',review:{needed:true,reason:'required'},tasks:['worker','check'].map((id,i)=>({
      title:id,id,workspace:'read-only',model:'test',effort:'high',assignment:i?'verifier':'worker',
      dependencies:i?['worker']:[],role:i?'verifier':'worker',instruction:id}))}});
  s.operationGrants={commands:[{id:'cmd',member:'worker',command:'pwd',executable:'/bin/pwd',sha256:createHash('sha256').update(fs.readFileSync('/bin/pwd')).digest('hex'),timeoutMs:5000}],inputs:[]};
  const ledger=new Ledger(s);
  const host=new Swarm(new EventEmitter(),s,()=>{},()=>{ledger.commit();atomic(run,'state.json',s);return true;});
  await host.begin(goal);
  assert.equal(s.planner.status,'done',s.planner.error);
  const actor=s.tasks[0];actor.status='running';actor.turn='x';s.paused=false;
  let count=0;
  const b=new OperationBroker(host,async()=>{
    count++;
    if(read(run).operationLog[0].status!=='submitted')throw Error('missing checkpoint');
    const r=spawnSync(process.execPath,['-e','setTimeout(()=>{},4000)'],{timeout:80,killSignal:'SIGKILL'});
    if(r.error?.code==='ETIMEDOUT')throw r.error;
    return {durationMs:100,durationNs:'100000000',exitCode:0};
  });
  await assert.rejects(b.request(actor,null,'x','cmd'),/无法确认/);
  assert.throws(()=>b.request(actor,null,'x','cmd'),/禁止重放/);
  const copy=read(run);checkLedger(copy);recover(copy);
  assert.equal(copy.operationLog[0].status,'unknown');
  assert.equal(copy.tasks[0].status,'stopped');
  assert.equal(count,1);
});
test('F3 kill live swarm service during a worker turn and restart with the same budget',async ctx=>{
  const f=setup(ctx);f.save();const p=await f.open();
  await until(()=>read(f.run).tasks[1].status==='running');
  const before=read(f.run);await f.crash(p);await f.open();
  await until(()=>read(f.run).connection==='ready'&&read(f.run).tasks[1].status==='stopped');
  const s=read(f.run);checkLedger(s);
  assert.equal(s.turnsUsed,before.turnsUsed);assert.equal(f.calls(),'1');
  assert.equal(s.tasks[0].turn,'old');assert.equal(s.tasks[0].result,'verified');
  assert.equal(s.ledger.id,before.ledger.id);
});
test('F4 coordinator crash cannot convert a partial plan to a finished one',async ctx=>{
  const f=setup(ctx);f.s.planner.status='running';f.s.planner.streaming=true;
  f.s.planner.turn='in-flight';f.s.tasks[1].status='stopped';f.save();
  await f.open();await until(()=>read(f.run).connection==='ready');
  const s=read(f.run);
  assert.equal(s.planner.status,'stopped');assert.notEqual(s.ledger.summary.state,'passed');assert.equal(f.calls(),'');
});
test('F5 confirmed work survives restart, only an unsubmitted reservation returns to queue',async ctx=>{
  const f=setup(ctx);f.s.paused=true;f.s.turnsUsed=2;Object.assign(f.s.tasks[1],{status:'starting',requestState:'reserved'});
  f.save();await f.open();await until(()=>read(f.run).connection==='ready');
  const s=read(f.run);checkLedger(s);
  assert.equal(s.tasks[1].status,'queued');assert.equal(s.turnsUsed,1);
  assert.equal(s.paused,true);assert.equal(f.calls(),'');assert.equal(s.tasks[0].result,'verified');
});
test('F6 unacknowledged letter stays unconfirmed after a new service takes ownership',async ctx=>{
  const f=setup(ctx);f.s.tasks[1].status='stopped';
  f.s.messages.push({id:'lost',from:'old',to:'new',body:'dispatch',status:'delivering',turn:'unknown'});
  f.save();await f.open();await until(()=>read(f.run).connection==='ready');
  const s=read(f.run);checkLedger(s);assert.equal(s.messages[0].status,'failed');
  assert.equal(f.calls(),'');assert.notEqual(s.ledger.summary.state,'passed');
});
