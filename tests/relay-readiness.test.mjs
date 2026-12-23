import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Mailroom} from '../skills/codex-swarm/scripts/messages.mjs';
import {WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';

function setup(){
  const tasks=['sender','relay','dest','other','review'].map(id=>({id,status:'done',dependencies:[]}));
  const [sender,relay,dest,other,t]=tasks;
  Object.assign(t,{assignment:'verifier',status:'queued',dependencies:['dest'],checkEvidence:{discovery:{}}});
  const s={tasks,mailContract:{sender:{relay:1},relay:{dest:1},other:{dest:0}},forwardContract:{relay:{dest:'sender'}}};
  const mail=new Mailroom({s,all:()=>tasks});
  function blockers(){
    const b=new Set();
    mail.pendingFor(t,new Map(tasks.map(x=>[x.id,new Set(x.dependencies)])),b);
    return [...b];
  }
  return {s,sender,relay,dest,other,t,mail,blockers};
}
test('remote review waits for upstream work and the future relay without exposing unrelated mail',()=>{
  const {s,sender,other,mail,blockers}=setup();
  sender.status=other.status='running';
  assert.deepEqual(blockers(),['sender']);
  sender.status='done';
  const m={chain:'c',from:'sender',to:'relay',status:'delivering'};
  s.messages.push(m);
  assert.deepEqual(blockers(),['relay']);
  assert.deepEqual(mail.reviewLetters(['dest']),[]);
  m.status='handled';
  s.messages.push({chain:'c',from:'relay',to:'dest',status:'queued'});
  assert.deepEqual(blockers(),['dest']);
  s.messages[1].status='handled';
  assert.deepEqual(blockers(),[]);
  assert.equal(mail.reviewLetters(['dest']).length,2);
});
test('contract waits do not create cycles or hold ordinary tasks',()=>{
  const {s,sender,relay,t,blockers}=setup();
  sender.status='queued';sender.dependencies=['review'];
  assert.deepEqual(blockers(),[]);
  sender.status='failed';
  assert.deepEqual(blockers(),[]);
  relay.status='running';t.assignment='worker';
  assert.deepEqual(blockers(),[]);
});

import {classificationRefs} from '../skills/codex-swarm/scripts/worker-tools.mjs';
test('communication classification keeps the full context for independent validation',()=>{
  const {s,t,mail}=setup();
  const tools=new WorkerTools({s,mailroom:mail});
  assert.deepEqual(classificationRefs(t,{contextRefs:['a']}),['a']);
  t.dependencies.push('other');
  const schema=tools.available(t).find(x=>x.name==='swarm_requirements').inputSchema;
  assert.ok(schema.required.includes('communicationRefs'));
  assert.throws(()=>classificationRefs(t,{contextRefs:[]}));
  assert.deepEqual(classificationRefs(t,{contextRefs:['a'],communicationRefs:['b','a']}),['a','b','a']);
});

import {materialGuide} from '../skills/codex-swarm/scripts/material-review.mjs';
test('only legacy text routing asks workers to append an outgoing letter to their answer',()=>{
  const s={materialContract:{a:{primary:['p'],files:{p:{path:'p.txt'}}}}};
  assert.match(materialGuide(s,'a'),/寄信原文另起一行/);
  s.mailProtocol=2;
  assert.doesNotMatch(materialGuide(s,'a'),/寄信原文另起一行/);
  assert.match(materialGuide(s,'a'),/仅用 swarm_send/);
});

import {replyContext} from '../skills/codex-swarm/scripts/messages.mjs';
test('only authenticated copies and matching fixed letters restore recipient instructions',()=>{
  const {s}=setup();
  s.taskContract={items:[{group:'letters',member:'sender',sendTo:'relay',exact:'ask'},
    {group:'conditions',member:'relay',quote:'first only'},{group:'conditions',member:'dest',quote:'second only'}]};
  s.acceptance={copies:[{member:'relay',to:'dest'}]};
  const parent={from:'sender',to:'relay',id:'p',body:'ask',turn:'t',status:'handled',reply:'answer',chain:'C',depth:1,deliveredAt:3};
  s.messages.push(parent);
  const m={from:'relay',to:'dest',body:'answer',parentId:'p',chain:'C',depth:2,issuedTurn:'t',requestedAt:5};
  assert.match(replyContext(s,'relay',parent),/first only/);
  assert.equal(replyContext(s,'relay',{...parent,body:'other'}),'');
  assert.match(replyContext(s,'dest',m),/second only/);
  assert.doesNotMatch(replyContext(s,'dest',m),/first only/);
  for(const diff of [{body:'other'},{issuedTurn:'wrong'},{parentId:'unknown'},{chain:'wrong'},{requestedAt:1}])
    assert.equal(replyContext(s,'dest',{...m,...diff}),'');
});

test('dispatch identity alone cannot establish an automated copy',()=>{
  const {s,mail}=setup();
  s.acceptance={copies:[{member:'relay',to:'dest'}]};
  s.messages.push({from:'sender',to:'relay',id:'p',turn:'t',status:'handled',reply:'answer',chain:'C',depth:1,deliveredAt:3});
  const m={from:'relay',to:'dest',body:'answer',parentId:'p',chain:'C',depth:2,issuedTurn:'t',requestedAt:5,dispatchId:'dispatch'};
  for(const computed of [true,false]){
    assert.equal(mail.reviewTiming(m,computed).投递来源,undefined);
    assert.equal(mail.reviewTiming({...m,automaticCopy:true},computed).投递来源,'系统自动逐字转交');
    assert.equal(mail.reviewTiming({...m,automaticCopy:true,body:'changed'},computed).投递来源,undefined);
  }
});

import {checkReceipt} from '../skills/codex-swarm/scripts/worker-tools.mjs';
function receiptFixture(){
  const {s,t,mail}=setup();
  Object.assign(t,{turn:'turn',thread:'thread',status:'running'});
  t.checkEvidence.discovery.questions=[{}];
  s.acceptance={sends:[{member:t.id,to:'dest',body:'query'}]};
  const m={id:'msg',from:t.id,to:'dest',dispatchId:'op',issuedTurn:t.turn,body:'query',status:'delivering',
    turn:'reply',deliveredAt:1,reply:'sensitive'};
  s.messages.push(m);
  const out=[];
  const ask=(limit)=>checkReceipt({s,mailroom:mail},t,{turnId:'turn',threadId:'thread'},
    {body:'query',to:['dest'],delivery:'after_task'},(...a)=>out.push(a),limit);
  return {s,t,m,out,ask,mail};
}
test('only confirmed receipts are shown, never an interim, queued or previous answer',()=>{
  for(const status of ['delivering','queued','failed','delivered','handled']){
    const {m,out,ask}=receiptFixture();m.status=status;
    assert.ok(ask(0));
    assert.equal(out[0][1].includes('sensitive'),status==='handled');
  }
  const {m,ask}=receiptFixture();m.issuedTurn='other';assert.equal(ask(),false);
});
test('pending check receives final evidence once and fails closed on turn change',async()=>{
  const a=receiptFixture(),b=receiptFixture();
  a.ask(1000);b.ask(1000);assert.equal(a.out.length,0);
  a.m.status=b.m.status='handled';b.t.turn='other';
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(a.out.length,1);assert.match(a.out[0][1],/sensitive/);
  assert.equal(b.out[0][0],false);assert.doesNotMatch(b.out[0][1],/sensitive/);
});

test('independent reply checks do not import primary headings or expose other files',()=>{
  const {s,mail}=setup();
  s.materialContract={dest:{files:{A:{},B:{}}},other:{files:{secret:{}}}};
  s.taskContract={items:[{group:'conditions',member:'dest',quote:'explain'},{group:'sends',member:'review',to:'dest',body:'ask'}]};
  s.acceptance={questions:[{member:'dest',source:'A',number:12}]};
  const parent={from:'review',to:'dest',body:'ask'};
  const context=replyContext(s,'dest',parent);
  assert.match(context,/主任务题号/);assert.doesNotMatch(context,/secret/);
  mail.parseReceipts=(t,thread,turn,body)=>({body,answers:new Map()});
  mail.preview=()=>({issues:[],envelopes:[]});
  const tools=new WorkerTools({s,mailroom:mail});
  const check=body=>tools.inspect({id:'dest'},'thread','turn',parent,body).some(x=>x.kind==='provenance');
  assert.equal(check('A#12：observation'),true);
  assert.equal(check('A#123：other'),false);
  assert.equal(check('plain response'),false);
  s.textContract=[{member:'dest',replyTo:'review',exact:'A#12：observation'}];
  assert.equal(check('A#12：observation'),false);
});

test('receipt follows live delivery past 12s, bounded by configured stall window',async()=>{
  const slow=receiptFixture(),expired=receiptFixture(),cancel=receiptFixture(),replaced=receiptFixture();
  const now=Date.now;
  try{
    for(const f of [slow,expired,cancel,replaced]){
      f.s.stallSeconds=f===expired?10:60;
      f.ask(undefined);
    }
    Date.now=()=>now()+30000;
    cancel.m.stalled=true;
    replaced.m.dispatchId='replacement';
    await new Promise(resolve=>setTimeout(resolve,230));
    assert.equal(slow.out.length,0);
    for(const f of [expired,cancel,replaced]){
      assert.equal(f.out.length,1);
      assert.doesNotMatch(f.out[0][1],/sensitive/);
    }
    slow.m.status='handled';
    await new Promise(resolve=>setTimeout(resolve,230));
    assert.equal(slow.out.length,1);
    assert.match(slow.out[0][1],/sensitive/);
  }finally{Date.now=now;slow.m.status='failed';cancel.m.status='failed';}
});

test('live receipt wakes once, removes its subscription and rejects a changed reply turn',()=>{
  for(const change of [false,true]){
    const {mail,m,ask,out}=receiptFixture();
    const job={m};
    mail.jobs.set(m.to,job);
    ask();
    assert.equal(job.listeners.size,1);
    const [wake]=job.listeners;
    m.status='handled';
    if(change)m.turn='other';
    wake();wake();
    assert.equal(job.listeners.size,0);
    assert.equal(out.length,1);
    assert.equal(out[0][1].includes('sensitive'),!change);
  }
});

test('confirmed receipt binds only recipient source IDs and conditions, never file paths or unrelated evidence',()=>{
  for(const status of ['handled','delivering']){
    const {s,m,out,ask}=receiptFixture();
    s.materialContract={dest:{files:{A:{path:'private-path'}}},other:{files:{unrelated:{}}}};
    s.taskContract={items:[{group:'conditions',member:'dest',quote:'check status'},
      {group:'conditions',member:'other',quote:'hidden'}]};
    m.status=status;
    ask(0);
    const text=out[0][1];
    assert.doesNotMatch(text,/unrelated|hidden|private-path/);
    assert.equal(text.includes('check status'),status==='handled');
    assert.equal(text.includes('"sources":["A"]'),status==='handled');
  }
});

test('copy-only relay has no manual send tool, mixed and manual routes retain it',()=>{
  const {s,relay,mail}=setup();
  s.mailProtocol=2;s.mode='read-only';
  s.acceptance={copies:[{member:relay.id,to:'dest'}]};
  const tools=new WorkerTools({s,mailroom:mail});
  const names=()=>tools.available(relay).map(x=>x.name);
  assert.ok(!names().includes('swarm_send'));
  assert.ok(names().includes('swarm_reply'));
  assert.doesNotMatch(mail.roster(relay),/swarm_send/);
  assert.match(mail.roster(relay),/自动/);
  s.mailContract.relay.other=1;
  assert.ok(names().includes('swarm_send'));
  delete s.mailContract.relay.other;
  s.acceptance.copies=[];
  assert.ok(names().includes('swarm_send'));
});

import {replyOperations} from '../skills/codex-swarm/scripts/messages.mjs';
test('only declared commands on this independent dispatch produce bounded reply evidence',()=>{
  const {s,mail,dest}=setup();
  mail.host.changed=()=>{};
  s.materialContract={dest:{files:{A:{}}}};
  s.taskContract={items:[{group:'conditions',member:'dest',quote:'执行 pwd 后提交'}]};
  const m={turn:'current',id:'mail',to:'dest',dispatchId:'op',started:Date.now(),status:'delivering'};
  const job={t:dest,m};
  function emit(id,command,turnId='current'){
    const item={id,command,type:'commandExecution',aggregatedOutput:'private'};
    mail.applyNotice(job,'item/started',{turnId,item});
    mail.applyNotice(job,'item/completed',{turnId,item:{...item,exitCode:0}});
  }
  emit('a','pwd','wrong');emit('b','pwd && echo private');emit('c','pwd -P');
  assert.equal(m.replyOperations,undefined);
  emit('d',"/bin/zsh -lc 'pwd'");
  assert.equal(replyOperations(m),undefined);
  m.status='handled';m.ended=Date.now();
  assert.equal(replyOperations(m).length,1);
  assert.equal(replyOperations(m)[0].command,'pwd');
  assert.doesNotMatch(JSON.stringify(m),/private/);
  for(const patch of [{dispatchId:'old'},{id:'different'},{turn:'other'},{inline:true},{status:'failed'}])
    assert.equal(replyOperations({...m,...patch}),undefined);
});

import {draftCoverage} from '../skills/codex-swarm/scripts/messages.mjs';
test('draft feedback separates sentence estimates and private operation coverage from final receipts',()=>{
  const {s}=setup();
  s.materialContract={dest:{files:{A:{}}}};
  s.taskContract={items:[{group:'conditions',member:'dest',quote:'own rule'},
    {group:'conditions',member:'other',quote:'other rule'}]};
  const m={id:'id',to:'dest',turn:'current',dispatchId:'dispatch',started:1,status:'delivering'};
  const read=()=>draftCoverage(s,m,'dest','current','第一句。第二句。');
  assert.match(read(),/"sentences":2/);
  assert.match(read(),/"operations":\[\]/);
  m.replyOperations=['current','stale'].map(turn=>({turn,dispatchId:m.dispatchId,mailId:m.id,
    start:2,end:3,command:turn,exitCode:0}));
  assert.match(read(),/current/);
  assert.doesNotMatch(read(),/stale|other rule/);
  assert.equal(replyOperations(m),undefined);
  for(const patch of [{turn:'other'},{to:'other'},{status:'handled'},{stopRequested:true},{inline:true}])
    assert.equal(draftCoverage(s,{...m,...patch},'dest','current','draft'),'');
});
