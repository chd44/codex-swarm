import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as runtime from '../skills/codex-swarm/scripts/run-state.mjs';

test('retention starts only after actual work settles and a later follow-up resets it',()=>{
  const s={goal:'example',planner:{id:'@plan',status:'done'},tasks:[{id:'w',status:'done'}],messages:[]};
  const tick=runtime.completionClock(s);
  tick(50);
  assert.equal(s.completedAt,undefined,'opening legacy history must not invent a completion date');
  s.tasks[0].status='running';tick(100);
  s.tasks[0].status='done';s.messages=[{status:'delivering'}];tick(120);
  assert.equal(s.completedAt,undefined);
  s.messages[0].status='handled';tick(140);
  assert.equal(s.completedAt,140);
  tick(180);assert.equal(s.completedAt,140);
  s.messages.push({status:'queued'});tick(200);
  assert.equal(s.completedAt,undefined);
  s.messages[1].status='handled';tick(250);
  assert.equal(s.completedAt,250);
  const reopened=runtime.completionClock(s);
  reopened(300);assert.equal(s.completedAt,250);
  s.tasks[0].worktree={pendingFiles:null};reopened(400);
  assert.equal(s.completedAt,undefined);
  s.tasks[0].worktree.pendingFiles=2;reopened(500);
  assert.equal(s.completedAt,undefined);
  s.tasks[0].worktree.pendingFiles=0;reopened(600);
  assert.equal(s.completedAt,600);
});
test('failed and paused tasks never start a retention countdown',()=>{
  const s={goal:'task',planner:{id:'@plan',status:'done'},tasks:[{id:'w',status:'running'}]};
  const tick=runtime.completionClock(s);
  s.tasks[0].status='failed';tick(300);
  assert.equal(s.completedAt,undefined);
  s.tasks[0].status='done';s.paused=true;tick(400);
  assert.equal(s.completedAt,undefined);
  s.paused=false;tick(500);
  assert.equal(s.completedAt,500);
});

test('diagnostics explain waits, stalled tasks, blocked review and in-flight mail without exposing payloads',()=>{
  const s={panelVersion:'1.7.0',connection:'ready',turnsUsed:4,paused:false,tasks:[
    {id:'a',status:'running',stalled:true,instruction:'secret'},
    {id:'b',status:'queued',waiting:{kind:'dependency',targets:['a']}},
    {id:'c',status:'done',acceptance:{stage:'blocked',waitingForLimits:true,reason:'secret'}},
    {id:'d',status:'failed',error:'secret'}],
    messages:[{from:'a',to:'b',status:'queued',body:'secret'},{from:'b',to:'a',status:'delivering',accepted:true},
      {from:'a',to:'c',status:'handled',reply:'secret'}],pendingProgress:[{from:'a',to:'c',body:'secret'}]};
  const before=JSON.stringify(s);
  const d=runtime.diagnose(s,{shared:true,panelCount:1});
  assert.ok(d?.executionPending,'a review and pending messages still need execution');
  assert.equal(d.panelHeld,true);
  assert.equal(d.backend,'ready');
  assert.deepEqual(d.tasks.map(t=>t.id),['a','b','d']);
  assert.match(d.tasks[0].reason,/停滞/);
  assert.match(d.tasks[1].reason,/@a/);
  assert.match(d.tasks[2].reason,/失败/);
  assert.match(d.reviews[0].reason,/轮|预算|上限/);
  assert.deepEqual(d.mail.map(m=>m.status),['queued','delivering','pending']);
  assert.match(d.mail[1].reason,/回执|答复/);
  assert.equal(JSON.stringify(s),before);
  assert.ok(!JSON.stringify(d).includes('secret'));
});

test('diagnostics report paused queues, disconnected execution and idle policy separately',()=>{
  const s={connection:'ready',paused:true,tasks:[{id:'a',status:'queued'}]};
  const summarize=()=>runtime.diagnose(s,{shared:true,panelCount:1});
  assert.match(summarize()?.reason||'',/暂停/);
  s.connection='private error text';
  const d=summarize();
  assert.equal(d.backend,'disconnected');
  assert.ok(!JSON.stringify(d).includes('private error'));
  s.connection='idle';s.tasks=[];s.idleSeconds=0;
  assert.equal(summarize().panelHeld,false);
  assert.match(summarize().reason,/自动关闭/);
  s.idleSeconds=30;
  assert.match(summarize().reason,/30/);
});

test('uncertain worktree status does not claim zero changes or fabricate an exit blocker',()=>{
  const s={connection:'idle',tasks:[{id:'builder',status:'done',worktree:{pendingFiles:null}}]};
  const d=runtime.diagnose(s,{shared:true,panelCount:1});
  assert.equal(d.panelHeld,false);
  assert.deepEqual(d.files.map(f=>f.id),['builder']);
  assert.match(d.files[0].reason,/待核对|未知/);
  assert.doesNotMatch(d.reason,/0 个文件|没有待办/);
  assert.match(d.next,/核对/);
});

test('a pending reply with an exhausted budget names the recipient and a concrete next action',()=>{
  const s={connection:'ready',tasks:[{id:'b',status:'done'}],messages:[{from:'a',to:'b',status:'queued'}],
    mailBudget:{recipients:['b'],needed:2}};
  const d=runtime.diagnose(s,{shared:true,panelCount:1});
  assert.equal(d.mail[0].to,'b');assert.match(d.mail[0].reason,/2 轮/);assert.match(d.next,/用量保护/);
});

test('a failed task or a blocked review remains visible even when it no longer prevents idle exit',()=>{
  const s={connection:'idle',tasks:[{id:'build',status:'failed'},
    {id:'review',status:'done',acceptance:{stage:'blocked'}}]};
  const d=runtime.diagnose(s,{shared:true,panelCount:1});
  assert.equal(d.executionPending,false);assert.equal(d.panelHeld,false);
  assert.match(d.reason,/异常|失败|受阻/);
  assert.match(d.reason,/自动关闭/);
  assert.match(d.next,/查看/);
});
