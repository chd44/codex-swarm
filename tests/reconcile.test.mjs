import test,{after} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'recovery-')));
const runDir=path.join(cwd,'work','codex-swarm','demo');
fs.mkdirSync(runDir,{recursive:true});
after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';
import {reconcile,receipt} from '../skills/codex-swarm/scripts/reconcile.mjs';

import {Codex} from '../skills/codex-swarm/scripts/transport.mjs';
async function sample(stage='active'){
  const goal='Report total?';
  const tasks=['owner','check'].map((id,i)=>({id,assignment:i?'verifier':'worker',title:id,model:'mock',effort:'high',
    role:i?'verifier':'worker',instruction:id,workspace:'read-only',dependencies:i?['owner']:[]}));
  const s={runDir,cwd,mode:'read-only',tasks:[],messages:[],version:1,paused:true,connection:'ready',runtime:identity,
    workspaceOnly:true,models:[{id:'mock',default:true,efforts:['high']}],
    taskContract:lockContract(goal,{items:[{id:'a',kind:'question',member:'owner',quote:goal}]}),
    fixedPlan:{title:'example',review:{needed:true,reason:'required'},tasks}};
  const api=new EventEmitter(),l=new Ledger(s);
  let disk,submitted,client,mid;
  const h=new Swarm(api,s,()=>{},()=>{l.commit();disk=structuredClone(s);if(s.usage?.cursors[0]?.request?.completion)mid=disk;return true;});
  api.call=async(m,p)=>{
    if(m==='thread/start'){
      assert.equal(p.ephemeral,true);
      return {thread:{id:'orig'},model:'mock',cwd:p.cwd,approvalPolicy:'never',
        activePermissionProfile:{id:p.config.default_permissions},sandbox:{type:'readOnly',networkAccess:false}};
    }
    assert.equal(m,'turn/start');client=p.clientUserMessageId;
    assert.ok(client);submitted=disk;
    assert.equal(receipt(disk,disk.tasks[0]).request.id,client);
    return {turn:{id:'one'}};
  };
  await h.begin(goal);s.paused=false;
  assert.ok(h.dispatch.reserve(s.tasks[0]));await h.launch(s.tasks[0]);
  assert.ok(client,s.tasks[0].error);
  const item={type:'agentMessage',id:'result',phase:'final_answer',text:'47'};
  const p={threadId:'orig',turnId:'one',item};
  if(stage==='output'){
    h.notice('item/started',p);
    h.notice('item/agentMessage/delta',{threadId:'orig',turnId:'one',itemId:'result',delta:'首段'});
  }
  if(stage==='sealed'||stage==='fragment'){
    s.connection='正在连接';
    h.notice('item/started',p);h.notice('item/completed',p);
    if(stage==='sealed')h.notice('turn/completed',{threadId:'orig',turn:{id:'one',status:'completed',items:[item]}});
    else h.checkpoint();
  }
  const copy=structuredClone(stage==='submitted'?submitted:stage==='sealed'?mid:disk);
  const ledger=new Ledger(copy);recover(copy);copy.connection='正在连接';
  const t=copy.tasks[0],c=receipt(copy,t);
  assert.equal(c.request.state,'unknown');assert.equal(t.status,'stopped');
  const backend=new EventEmitter(),calls=[];
  backend.call=async(m,p)=>{calls.push(m);throw Error('no network');};
  const host=new Swarm(backend,copy,()=>{},()=>{ledger.commit();return true;});
  return {host,t,c,ledger,calls};
}
test('local final receipt survives the delivery gap with no sidebar, history query or second charge',async()=>{
  const {t,c,host,calls,ledger}=await sample('sealed');
  reconcile(host,()=>true);
  assert.equal(t.status,'done',t.error);assert.equal(t.result,'47');assert.equal(t.turn,'one');
  assert.equal(c.request.state,'completed');assert.equal(c.request.recovered,true);
  assert.equal(c.waiting,true);ledger.commit();checkLedger(host.s);
  reconcile(host,()=>true);assert.deepEqual(calls,[]);
});
for(const stage of ['submitted','active','fragment'])test('unknown request stays unresolved at '+stage,async()=>{
  const f=await sample(stage);
  reconcile(f.host,()=>true);assert.deepEqual(f.calls,[]);assert.equal(f.t.status,'stopped');
  assert.deepEqual(retryRisk(f.host.s,[f.t]),['owner']);
});
for(const [name,mutate]of Object.entries({
  output:({t})=>t.result='changed',thread:({t})=>t.thread='other',turn:({t})=>t.turn='other',
  identity:({c})=>c.request.id='other',tool:({c})=>c.request.usedTool=true,
  partial:({c})=>delete c.request.completion,scope:({t})=>t.instruction='changed',
  write:({host})=>host.s.mode='workspace-write',review:({t})=>t.assignment='verifier',
  letter:({host})=>host.s.messages.push({from:'owner'}),secondCrash:()=>{}
}))test('reject mismatched local recovery '+name,async()=>{
  const f=await sample('sealed');mutate(f);
  reconcile(f.host,()=>name!=='secondCrash');
  assert.equal(f.t.status,'stopped');assert.deepEqual(f.calls,[]);assert.equal(f.host.s.turnsUsed,1);
});
test('provider transport rejects any persistent thread before writing',async()=>{
  let sent;
  const fake={sequence:0,pending:new Map(),write(packet){sent=packet;}};
  const job=Codex.prototype.call.call(fake,'thread/start',{});
  assert.equal(sent.params.ephemeral,true);
  const wait=fake.pending.get(sent.id);clearTimeout(wait.timer);wait.resolve({});await job;
  for(const params of [{ephemeral:false},{ephemeral:null}])
    await assert.rejects(Codex.prototype.call.call({},'thread/start',params),/临时会话/);
});
test('journal checks the recorded request id',async()=>{
  const {host,ledger,c}=await sample();ledger.commit();checkLedger(host.s);
  c.request.id='changed';assert.throws(()=>checkLedger(host.s));
});
test('unconfirmed request never permits silent retry or reuse, duplicate partial usage is counted once',async()=>{
  const {host,c,t}=await sample();
  const p={threadId:'orig',turnId:'one',tokenUsage:{total:{inputTokens:21,cachedInputTokens:0,
    outputTokens:2,reasoningOutputTokens:0,totalTokens:23}}};
  for(const row of [{...p,turnId:null},{...p,turnId:'other'},p,p])host.notice('thread/tokenUsage/updated',row);
  assert.equal(host.s.usage.total.totalTokens,23);assert.equal(c.waiting,false);assert.equal(c.request.state,'unknown');
  assert.throws(()=>host.usage.start('orig',t.id,'mock','reply'),/尚未核对/);
  host.s.connection='ready';
  await assert.rejects(host.action({op:'retry',id:t.id}),/再次扣费/);
});

import {observeProvider} from '../skills/codex-swarm/scripts/usage.mjs';
import {pendingCompletion} from '../skills/codex-swarm/scripts/reconcile.mjs';
import {retryRisk} from '../skills/codex-swarm/scripts/retry.js';
for(const stage of ['submitted','active','fragment','sealed'])test('no remote query on local reopen '+stage,async()=>{
  const {host,calls}=await sample(stage);
  assert.equal(pendingCompletion(host.s),stage==='sealed');
  reconcile(host,()=>true);
  assert.deepEqual(calls,[]);
  assert.ok(!pendingCompletion(host.s));
});
test('conflicting upstream response IDs are reported but never added to cumulative usage',async()=>{
  const {host,c}=await sample();
  const observe=p=>observeProvider(host.usage,'rawResponse/completed',{threadId:'orig',turnId:'one',responseId:'abc',usage:{totalTokens:30},...p});
  assert.ok(!observe({turnId:'other'}));assert.ok(observe({}));assert.ok(!observe({}));
  assert.ok(observe({usage:{totalTokens:36}}));assert.ok(c.request.conflict);
  assert.equal(c.request.responses.length,1);assert.equal(host.s.usage.total.totalTokens,0);
});

test('first visible text and first-output marker survive in the same crash snapshot',async()=>{
  const {host,c,t,calls}=await sample('output');
  assert.ok(c.request.firstOutput);
  assert.equal(t.result,'首段');
  reconcile(host,()=>true);
  assert.equal(t.status,'stopped');
  assert.equal(c.request.state,'unknown');
  assert.deepEqual(calls,[]);
});
