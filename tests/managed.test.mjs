import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {operationChecks} from '../skills/codex-swarm/scripts/evidence-core.mjs';
import {OperationBroker,validateGrants} from '../skills/codex-swarm/scripts/managed-operations.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';

async function model(mail=false){
  const goal='Which day?\n'+(mail?'Verify via confirm.\n':'')+'Run pwd once.';
  const ask={kind:'question',quote:'Which day?',member:'worker',id:'question'};
  const exec={kind:mail?'replyCommand':'primaryCommand',quote:'Run pwd once.',command:'pwd',member:'worker',id:'inspect',minimumMs:5,...(mail?{replyTo:'check'}:{})};
  const executable='/bin/pwd';
  const grant={id:'inspect',member:'worker',command:'pwd',executable,timeoutMs:5000,
    sha256:createHash('sha256').update(readFileSync(executable)).digest('hex'),...(mail?{replyTo:'check'}:{})};
  const s={mode:'read-only',tasks:[],version:1,messages:[],paused:true,connection:'ready',
    models:[{id:'mock',default:true,efforts:['high']}],
    ...(mail?{reviewSend:{check:['worker']}}:{}),
    operationGrants:{commands:[grant],inputs:[]},
    taskContract:lockContract(goal,{items:[ask,...(mail?[{kind:'send',quote:'Verify via confirm.',body:'confirm',to:'worker',member:'check',id:'dispatch'}]:[]),exec]}),
    fixedPlan:{title:'sample',review:{needed:true,reason:'user'},tasks:['worker','check'].map((id,i)=>({
      title:id,id,workspace:'read-only',model:'mock',effort:'high',assignment:i?'verifier':'worker',
      dependencies:i?['worker']:[],role:i?'verifier':'worker',instruction:id}))}};
  const ledger=new Ledger(s);
  const host=new Swarm(new EventEmitter(),s,()=>{},()=>{ledger.commit();return true;});
  await host.begin(goal);
  assert.equal(s.planner.status,'done',s.planner.error);
  const [w,t]=s.tasks;
  Object.assign(w,{status:mail?'done':'running',turn:'main',result:'Friday'});s.paused=false;
  let letter;
  if(mail){
    letter={id:'letter',to:w.id,from:t.id,dispatchId:'send',turn:'followup',deliveredAt:1,started:1,status:'delivering'};
    host.mailroom.jobs.set(w.id,{m:letter});s.messages.push(letter);
  }
  const turn=letter?.turn||w.turn;
  function finish(){
    if(mail)Object.assign(letter,{status:'handled',reply:'reply',ended:Date.now()});
    w.status='done';
    if(w.primaryOperations)w.primaryOperations[0].submittedAt=Date.now();
    return operationChecks(s,t)[0];
  }
  return {s,w,t,host,finish,letter,turn,ledger};
}
const result={exitCode:0,durationNs:'5000000',durationMs:5};
for(const mail of [true,false]){
  test('one durable request shared by duplicate callers, replay and stale turn guards '+mail,async()=>{
    const {s,w,t,host,letter,turn,finish}=await model(mail);
    let calls=0;
    const broker=new OperationBroker(host,async()=>{
      assert.equal(s.operationLog[0].status,'submitted');checkLedger(s);calls++;
      return result;
    });
    const submit=()=>broker.request(w,letter,turn,'inspect');
    const receipts=await Promise.all(Array.from({length:32},submit));
    assert.equal(new Set(receipts.map(r=>r.operationId)).size,1);
    assert.equal(calls,1);
    const cold=new OperationBroker(host,async()=>assert.fail('replayed'));
    await cold.request(w,letter,turn,'inspect');
    assert.throws(()=>submitAsOther(),/授权/);
    function submitAsOther(){return broker.request(t,letter,turn,'inspect');}
    assert.throws(()=>broker.request(w,letter,'other','inspect'));
    assert.equal(finish().kind,'pass');
    s.operationLog.push({...s.operationLog[0]});
    assert.equal(finish().kind,'blocked');
    s.operationLog.pop();
    s.operationLog[0].durationNs='4999999';
    assert.equal(finish().kind,'blocked');
    s.operationLog[0].durationNs='5000000';
    s.operationLog[0].durationMs=10;
    assert.equal(finish().kind,'blocked');
  });
  test('no retry after an uncertain exit '+mail,async()=>{
    const {s,w,host,letter,turn,finish}=await model(mail);
    let calls=0;
    const broker=new OperationBroker(host,async()=>{calls++;throw Error('lost');});
    const submit=()=>broker.request(w,letter,turn,'inspect');
    await assert.rejects(submit(),/无法确认/);
    assert.throws(submit,/禁止重放/);
    assert.equal(calls,1);assert.equal(s.operationLog[0].status,'unknown');
    assert.equal(finish().kind,'blocked');
  });
}
test('no launch before persistence, no restart on cold recovery',async()=>{
  const {s,w,host,letter,turn,ledger}=await model();
  host.checkpoint=()=>false;
  const broker=new OperationBroker(host,()=>assert.fail('unexpected launch'));
  assert.throws(()=>broker.request(w,letter,turn,'inspect'),/持久化/);
  ledger.commit();const copy=structuredClone(s);checkLedger(copy);recover(copy);
  assert.equal(copy.operationLog[0].status,'unknown');
});
test('authorization and exact argv are pinned before dispatch',async()=>{
  const {s,w,host,turn}=await model();
  for(const change of [{command:'date'},{timeoutMs:0},{member:'other'},{sha256:'0'},{executable:'/usr/bin/false'}]){
    const copy=structuredClone(s);Object.assign(copy.operationGrants.commands[0],change);
    assert.throws(()=>validateGrants(copy));
  }
  const broker=new OperationBroker(host,()=>assert.fail('unexpected launch'));
  s.paused=true;assert.throws(()=>broker.request(w,null,turn,'inspect'),/暂停/);
  s.paused=false;s.operationGrants.commands[0].command='changed';
  assert.throws(()=>broker.request(w,null,turn,'inspect'));
});
test('exit, below minimum and cancellation are terminal, never retried',async()=>{
  for(const change of [{exitCode:2},{durationMs:4,durationNs:'4999999'},{cancel:true}]){
    const {w,host,turn,finish}=await model();
    let calls=0;
    const b=new OperationBroker(host,async()=>{calls++;if(change.cancel)w.status='stopped';return {...result,...change};});
    const request=()=>b.request(w,null,turn,'inspect');
    if(change.cancel)await assert.rejects(request());
    else {await request();await request();}
    assert.equal(finish().kind,'blocked');assert.equal(calls,1);
  }
});
