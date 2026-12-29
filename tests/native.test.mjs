import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
const role=(id,deps=[],assignment='worker')=>({id,title:id,instruction:'Compute '+id,assignment,dependencies:deps,workspace:'read-only'});
const parent={thread:'owner'},member=(id,turn='t1')=>({thread:'th-'+id,path:'/root/'+id,turn,parent:'owner'});
const make=(options={})=>new Swarm(null,Swarm.create({cwd:process.cwd(),runDir:process.cwd(),owner:'owner',
  goal:'trial',tasks:[role('a'),role('b'),role('judge',['a','b'],'verifier')],...options}));
const act=(h,op,id,extra={},actor=parent)=>h.run({op,id,...extra},actor);
function launch(h,id){
  const a=act(h,'assign',id);
  assert.equal(a.tool,'spawn_agent');
  assert.equal(a.args.fork_turns,'none');
  act(h,'join',id,{nonce:a.nonce},member(id));
}
function done(h,id){
  act(h,'deliver',id,{text:'answer-'+id},member(id));
  h.observe(id,{kind:'end',turn:'t1',thread:'th-'+id,key:'end',at:123});
}
test('native dispatch is explicit, gated by dependencies and reserved before join',()=>{
  const h=make({parallelLimit:1});
  assert.throws(()=>act(h,'assign','judge'));
  const lease=act(h,'assign','a');
  assert.throws(()=>act(h,'assign','a'));
  assert.throws(()=>act(h,'assign','b'));
  assert.throws(()=>act(h,'join','a',{nonce:'bad'},member('a')));
  assert.throws(()=>act(h,'join','a',{nonce:lease.nonce},{...member('a'),parent:'other'}));
  act(h,'join','a',{nonce:lease.nonce},member('a'));
  done(h,'a');launch(h,'b');done(h,'b');
  launch(h,'judge');
});
test('reject invalid roster, dependency cycles and unapproved writes',()=>{
  for(const tasks of [[role('a',['x'])],[role('a'),role('a')],[role('a',['b']),role('b',['a'])],[role('all')],
    [{...role('a'),workspace:'worktree'}],[role('judge',[],'verifier')]])assert.throws(()=>make({tasks}));
});
test('native interaction does not prove delivery, wrong thread, replay or body refused',()=>{
  const h=make();launch(h,'a');launch(h,'b');
  const note=act(h,'send','b',{text:'ping'},member('a'));
  assert.equal(note.tool,'send_message');
  const letter=h.s.messages[0];
  assert.notEqual(letter.status,'handled');
  const receipt={mailId:letter.id,body:'ping',text:'pong'};
  assert.throws(()=>act(h,'ack','b',receipt,member('a')));
  assert.throws(()=>act(h,'ack','b',{...receipt,body:'altered'},member('b')));
  act(h,'ack','b',receipt,member('b'));
  assert.equal(letter.status,'handled');
  assert.throws(()=>act(h,'ack','b',receipt,member('b')));
});
test('events and replay deduplication, stale completion cannot close a new turn',()=>{
  const h=make();launch(h,'a');
  const e={kind:'command',turn:'t1',thread:'th-a',key:'1',at:100,exit:0};
  h.observe('a',e);const n=h.s.timeline.length;
  h.observe('a',e);assert.equal(h.s.timeline.length,n);
  assert.throws(()=>h.observe('a',{...e,thread:'wrong',key:'2'}));
  h.observe('a',{...e,key:'3',kind:'end',turn:'old'});
  assert.equal(h.s.tasks[0].status,'running');
  assert.equal(h.view().viewOnly,true);
  assert.ok(!JSON.stringify(h.view()).includes('th-a'));
});
test('regression gate requires a fresh review and blocks stale approvals',()=>{
  const h=make();for(const k of ['a','b']){launch(h,k);done(h,k);}
  launch(h,'judge');
  act(h,'deliver','judge',{text:'failed on case 2',verdict:'return',target:'a'},member('judge'));
  h.observe('judge',{kind:'end',turn:'t1',thread:'th-judge',key:'z',at:222});
  assert.throws(()=>act(h,'accept','a'));
  const repair=act(h,'rework','a',{text:'fix case 2'});
  assert.equal(repair.tool,'followup_task');
  assert.equal(h.s.tasks[1].status,'done');
  assert.throws(()=>act(h,'assign','judge'));
});
test('stop does not imply that a shell stopped, rejoin needs progress confirmation',()=>{
  const h=make();launch(h,'a');
  assert.equal(act(h,'stop','a').tool,'interrupt_agent');
  assert.notEqual(h.s.tasks[0].status,'stopped');
  h.observe('a',{kind:'abort',turn:'t1',thread:'th-a',key:'stop',at:123});
  assert.equal(h.s.tasks[0].status,'stopped');
  assert.throws(()=>act(h,'continue','a',{text:'go'}));
  const req=act(h,'continue','a',{text:'go',confirmed:true});
  assert.equal(req.tool,'followup_task');
  assert.throws(()=>act(h,'join','a',{nonce:req.nonce},member('a')));
  act(h,'join','a',{nonce:req.nonce},member('a','t2'));
  assert.equal(h.s.tasks[0].status,'running');
});
test('budget, pause, completion without delivery and missing owner fail closed',()=>{
  const h=make({turnBudget:1});
  act(h,'pause',null,{value:true});
  assert.throws(()=>act(h,'assign','a'));
  act(h,'pause',null,{value:false});
  launch(h,'a');
  h.observe('a',{kind:'end',turn:'t1',thread:'th-a',key:'1',at:12});
  assert.notEqual(h.s.tasks[0].status,'done');
  assert.throws(()=>act(h,'assign','b'));
  assert.throws(()=>act(h,'pause',null,{value:true},{thread:'foreign'}));
});
test('the second turn must not overwrite the first usage snapshot',()=>{
  const h=make();launch(h,'a');
  const ev=(turn,k,n)=>h.observe('a',{thread:'th-a',turn,key:k,at:3,kind:'usage',usage:{total_tokens:n}});
  ev('t1','s1',5);ev('t1','s1',5);ev('t1','s2',8);
  done(h,'a');const f=act(h,'followup','a',{text:'next'});
  act(h,'join','a',{nonce:f.nonce},member('a','t2'));ev('t2','s3',2);
  assert.equal(h.view().usage.total.totalTokens,10);
});
test('a later turn cannot erase a terminal answer without an explicit action',()=>{
  const h=make();launch(h,'a');done(h,'a');
  const old=JSON.stringify(h.s.tasks[0].result);
  h.observe('a',{thread:'th-a',turn:'late',kind:'end',at:10,key:'e'});
  assert.equal(JSON.stringify(h.s.tasks[0].result),old);
});
test('reject unsupported permissions and malformed mail constraints rather than ignoring them',()=>{
  assert.throws(()=>make({tasks:[{...role('a'),operationGrants:['extra']}]}));
  assert.throws(()=>make({mailContract:{a:{b:-1}}}));
  assert.throws(()=>make({textContract:[{member:'a',unhandled:true}]}));
});
test('a stale writer decision cannot be reused for another revision',()=>{
  const h=make();for(const k of ['a','b']){launch(h,k);done(h,k)}
  launch(h,'judge');act(h,'deliver','judge',{text:'ok',verdict:'pass'},member('judge'));
  h.observe('judge',{kind:'end',turn:'t1',thread:'th-judge',key:'z',at:222});
  assert.equal(act(h,'accept','a').stage,'passed');
  h.s.tasks[1].result='new';
  assert.throws(()=>act(h,'accept','a'));
});
test('new messages need an active recipient and pending receipts cannot silently survive an abort',()=>{
  const h=make();
  assert.throws(()=>act(h,'send','a',{text:'draft'}));
  launch(h,'a');act(h,'send','a',{text:'draft'});
  h.observe('a',{kind:'abort',thread:'th-a',turn:'t1',key:'late',at:12});
  assert.equal(h.s.messages[0].status,'failed');
});
test('owner can limit rework and may not accept a report without a reviewer',()=>{
  const h=make({maxReworks:0,tasks:[role('a')]});
  launch(h,'a');done(h,'a');
  assert.throws(()=>act(h,'accept','a'));
  assert.throws(()=>act(h,'rework','a',{text:'try again'}));
});
