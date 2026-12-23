import {test} from 'node:test';
import assert from 'node:assert/strict';
import {policy,confirmSteps} from '../skills/codex-swarm/scripts/project-policy.mjs';
import {capabilities,transfer} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {align,ProjectReview,lockProject} from '../skills/codex-swarm/scripts/project-review.mjs';
import {sourceClauses} from '../skills/codex-swarm/scripts/task-contract.mjs';

function setup(){
  const tasks=['engine','east','quality'].map((id,i)=>({id,status:'queued',assignment:i===2?'verifier':'worker',
    dependencies:i===2?['east','engine']:[],workspace:'read-only'}));
  const actors=tasks.map(t=>({member:t.id,assignment:t.assignment,after:[...t.dependencies]}));
  const controls=tasks.map(t=>({member:t.id,read:t.id==='east'?['restricted']:[],write:[],checks:[]}));
  return {mode:'read-only',tasks,planner:{status:'done'},messages:[],projectReview:{controls,files:['restricted'],
    workflow:{actors,parallel:[['engine','east']],singlePass:true,noMail:true,traceCommands:true}}};
}

test('enumerations retain their subject without changing original contract addresses',()=>{
  const goal='禁止岗位转交、增员、派工。引擎也不得启动。';
  assert.equal(sourceClauses(goal).length,4);
  assert.deepEqual(sourceClauses(goal,{keepLists:true}).map(c=>c.text),['禁止岗位转交、增员、派工。','引擎也不得启动。']);
});
test('independent subject and runtime binding are both required, including a member named engine',()=>{
  const s=setup();
  const resolve=(subject,owners,runtime,status='covered')=>align(s,[{id:'x',type:'explicit',subject}],{},
    {rows:[{id:'x',owners,runtime,status,reason:'test'}],interfaces:'checked'});
  assert.equal(resolve('engine',[],['overlap']).issues.length,0);
  assert.equal(resolve('member',['engine'],[]).issues.length,0);
  assert.throws(()=>resolve('member',[],['roster']),/责任岗/);
  assert.throws(()=>resolve('both',[],['roster']),/责任岗/);
  assert.throws(()=>resolve('both',['engine'],[]),/引擎/);
  assert.throws(()=>resolve('engine',[],['missing']),/引擎/);
  assert.throws(()=>resolve('engine',[],['roster'],'conflict'),/冲突/);
  s.projectReview.workflow.noMail=false;
  assert.throws(()=>resolve('engine',[],['noMail']),/引擎/);
});
test('manifest and actual transfer distinguish reports, receipts and access to raw steps',()=>{
  const s=setup(),t=s.tasks[2];
  assert.deepEqual(transfer(s,t),{to:'quality',results:['east','engine'],receipts:['east','engine'],steps:['engine']});
  s.projectReview.controls[2].read.push('restricted');
  assert.deepEqual(capabilities(s).transfers[2].steps,['east','engine']);
  t.assignment='worker';
  assert.deepEqual(transfer(s,t).receipts,[]);
  assert.deepEqual(transfer(s,t).steps,[]);
});
test('infeasible overlaps and cyclic dependencies cannot consume a turn',()=>{
  const s=setup();policy(s,true);
  s.parallelLimit=1;assert.throws(()=>policy(s),/并发/);delete s.parallelLimit;
  s.projectReview.workflow.actors[1].after=['engine'];assert.throws(()=>policy(s),/并行/);
  s.projectReview.workflow.actors[0].after=['quality'];assert.throws(()=>policy(s),/循环/);
});
test('missing operations stop before dispatch without extra model turns',()=>{
  const s=setup(),t=s.tasks[0];
  Object.assign(t,{status:'done',turn:'old',projectTrace:{start:1,end:2,turn:'old',commands:0}});
  assert.throws(()=>confirmSteps(s,t),/操作/);
  s.cwd=process.cwd();s.projectReview.files=['package.json'];s.projectReview.controls[1].read=[];
  s.routing={needsReview:true};s.projectReview.model='test';s.projectStamp=lockProject(s);
  s.projectAudit={state:'working',history:[],environment:{}};
  const pr=new ProjectReview({s,changed(){},checkpoint(){return true;}});
  assert.equal(pr.advance(),false);
  assert.equal(s.projectAudit.state,'blocked');assert.match(s.projectAudit.error,/操作/);assert.equal(s.projectAudit.stopped.member,t.id);
});

import {projectContext,governingChecks} from '../skills/codex-swarm/scripts/project-review.mjs';
test('the authoritative text survives a broader generated interpretation without changing grants',()=>{
  const s=setup();
  s.projectReview.workflow.traceCommands=false;
  const original='只读指定的两份原件，允许核对两岗答复。';
  const expanded='禁止核对两岗答复';
  const row={id:'p',ref:'r1',type:'explicit',source:'r1',quote:original,need:expanded,test:'derived test',subject:'member',support:[]};
  const ambiguous={id:'p2',type:'ambiguity',need:'which day?'};
  const rows=[row,ambiguous];
  const [view,choice]=governingChecks(s,rows);
  assert.equal(view.quote,original);
  assert.equal(view.need,undefined);
  assert.equal(view.interpretation.need,expanded);
  assert.equal(choice.need,ambiguous.need);
  assert.equal(row.need,expanded);
  s.projectAudit={reading:{checks:[row]},answers:{},alignment:{rows:[{id:'p',owners:['east']}]}}
  const text=projectContext(s,s.tasks[1]);
  assert.match(text,/允许核对两岗答复/);
  assert.doesNotMatch(text,/禁止核对两岗答复|derived test/);
  assert.deepEqual(s.projectReview.controls[1].read,['restricted']);
  assert.throws(()=>align(s,[row],{},{rows:[{id:'p',owners:['quality'],runtime:[],status:'conflict',reason:'explicitly prohibited'}],interfaces:'x'}),/冲突/);
  delete s.projectReview.workflow;
  assert.deepEqual(governingChecks(s,rows),rows);
});

test('a later successful check cannot suppress or leak the first failed operation',()=>{
  const s=setup(),t=s.tasks[0];
  Object.assign(t,{status:'done',turn:'T',result:'all passed',projectTrace:{turn:'T',start:1,end:3,
    commands:3,actions:[],steps:[],outcomes:[{success:true,local:true},{success:false,local:true,diagnostic:{exit:1,tool:'private-name'},category:'断言失败'},{success:true,local:true}]}});
  s.cwd=process.cwd();s.projectReview.files=['package.json'];s.projectReview.controls[1].read=[];
  s.routing={needsReview:true};s.projectReview.model='test';s.projectStamp=lockProject(s);
  s.projectAudit={state:'working',history:[],environment:{}};
  const pr=new ProjectReview({s,changed(){},checkpoint(){return true;}});
  assert.equal(pr.advance(),false);
  assert.equal(s.projectAudit.state,'blocked');
  assert.match(s.projectAudit.error,/第 2 项.*退出码 1.*断言失败/);
  assert.doesNotMatch(s.projectAudit.error,/private-name|all passed/);
  assert.equal(t.result,'all passed');
});
