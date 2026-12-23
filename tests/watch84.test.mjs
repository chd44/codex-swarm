import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewWatch} from '../skills/codex-swarm/scripts/project-review.mjs';

const live={thread:'t',turn:'u'};
const event={threadId:'t',turnId:'u',delta:'confidential output'};
const delta='item/agentMessage/delta';
function fixture(ctx,scheduler){
  let now=0;
  const errors=[];
  const watch=reviewWatch(live,180,e=>errors.push(e.message),{now:()=>now},scheduler);
  ctx.after(()=>watch.close());
  return {errors,watch,at(ms,method=delta,p=event){now=ms;return watch.accept(method,p);}};
}
test('a long review with verified activity survives idle checks and stores counters only',ctx=>{
  const {at,watch,errors}=fixture(ctx);
  assert.ok(at(160000));
  assert.ok(at(310000,'item/reasoning/summaryTextDelta'));
  assert.ok(at(330000,'turn/completed'));
  assert.deepEqual(watch.close(),{signals:2,elapsedMs:330000,lastSignalMs:310000});
  assert.equal(at(400000),false);
  assert.deepEqual(errors,[]);
});
test('another turn, reconnect, budget event and empty output cannot keep a stalled review alive',ctx=>{
  const {at,watch,errors}=fixture(ctx);
  assert.equal(at(110000,delta,{...event,turnId:'other'}),false);
  assert.equal(at(112000,delta,{...event,threadId:'other'}),false);
  at(120000,'error');at(155000,'thread/tokenUsage/updated');at(179999,delta,{...event,delta:''});
  assert.equal(at(180000,'turn/completed'),false);
  assert.equal(at(180001),false);
  assert.equal(errors.length,1);assert.match(errors[0],/无活动/);
  assert.equal(watch.close().signals,0);
});
test('continuous traffic still reaches the hard limit',ctx=>{
  const {at,errors}=fixture(ctx);
  for(let i=1;i<540;i+=20)assert.ok(at(i*1000));
  assert.equal(at(540000),false);assert.match(errors[0],/总时限/);
});
test('timer wakes without an event and checks the actual last signal',ctx=>{
  let callback,delay;
  const {at,errors}=fixture(ctx,{setTimeout(fn,ms){callback=fn;delay=ms;},clearTimeout(){callback=null;}});
  assert.equal(delay,180000);
  at(120000);
  at(180000,'error');callback();
  assert.equal(errors.length,0);assert.equal(delay,120000);
  at(300000,'error',{threadId:'other'});callback();
  assert.equal(callback,null);
  assert.equal(errors.length,1);assert.match(errors[0],/无活动/);
});

import {registerChecks,projectContext} from '../skills/codex-swarm/scripts/project-review.mjs';
test('primary and contextual clauses cannot replace one another, secondary files obey scope',()=>{
  const goal=[{id:'r1',text:'select a policy'},{id:'r2',text:'audit under policy'}];
  const files=[{file:'private.txt',text:'limited\nprivileged note'}];
  const first={ref:'r1',type:'explicit',need:'choose',test:'confirm',subject:'member',support:{clauses:[],excerpts:[]}};
  const second={...first,ref:'r2',need:'compare',support:{clauses:['r1'],excerpts:['e1']}};
  const read=checks=>registerChecks(goal,files,{checks,decisions:[],impact:'audit'});
  const reading=read([first,second]);
  assert.equal(reading.checks[1].quote,'audit under policy');
  assert.equal(reading.checks[1].support[0].quote,'select a policy');
  assert.equal(reading.checks[1].support[1].quote,'limited\nprivileged note');
  const file={source:'f1',first:2,last:2};
  const bad=[{clauses:[],excerpts:['e1','e1']},{clauses:[],excerpts:['e2']},['r1','f1:2-2'],null,{clauses:['r2'],excerpts:[]},{clauses:['r8'],excerpts:[]},
    {clauses:['r1','r1'],excerpts:[]},{clauses:[],excerpts:[file,file]}];
  for(const override of [{first:0},{last:4},{source:'r2'},{source:'f3'},{source:'private.txt'},
    {first:'1'},{last:1},{quote:'fake'}])bad.push({clauses:[],excerpts:[{...file,...override}]});
  for(const support of bad)assert.throws(()=>read([first,{...second,support}]));
  assert.throws(()=>read([second]));
  assert.throws(()=>read([first,{...second,quote:'forged'}]));
  const ctl={member:'team',read:[]};
  const s={projectReview:{controls:[ctl]},projectAudit:{reading,answers:{},alignment:{rows:[{id:'p2',owners:['team']}]}}};
  const t={id:'team',dependencies:[]};
  assert.doesNotMatch(projectContext(s,t),/privileged note|private\.txt/);
  ctl.read.push('private.txt');
  assert.match(projectContext(s,t),/privileged note/);
});
