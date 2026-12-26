import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {completeRoster,ownershipSchema} from '../skills/codex-swarm/scripts/planning-core.mjs';
import {fault,confirmSteps} from '../skills/codex-swarm/scripts/project-policy.mjs';

const items=['说明覆盖范围','核实库存','核实损耗','禁止写入'].map((quote,i)=>({
  id:'Q'+i,quote,kind:i===3?'condition':'question',...(i===3?{}:{proof:'semantic'})}));
const goal=items.map(x=>x.quote+'。').join('\n');
const tasks=['store','loss','audit'].map((id,i)=>({
  id,title:id,instruction:'核实 '+id,workspace:'read-only',assignment:i===2?'verifier':'worker',
  dependencies:i===2?['store','loss']:[],role:i===2?'verifier':'worker',model:'test',effort:'high'}));
const plan={title:'核查',common:null,tasks,review:{needed:true,reason:'required'},batches:[],handoffs:[]};
const raw=JSON.stringify({...plan,acceptance:{assignments:['audit','store','loss','audit'].map((member,i)=>({member,id:'Q'+i}))}});
function state(config={}){
  return {cwd:'.',mode:'read-only',version:0,tasks:[],messages:[],connection:'ready',turnBudget:4,
    models:[{id:'test',default:true,efforts:['high']}],taskContract:lockContract(goal,{items}),planRepairLimit:2,...config};
}
test('partial roster exposes only eligible choices and validates locked owners',()=>{
  const s=state({fixedPlan:plan});
  const p=ownershipSchema(s).properties;
  assert.deepEqual(p.Q0.enum,['store','loss']);
  assert.deepEqual(p.Q3.enum,['store','loss','audit']);
  const choices={Q0:'store',Q1:'store',Q2:'loss',Q3:'audit'};
  assert.throws(()=>completeRoster(s,{...choices,Q0:'audit'}),/Q0/);
  assert.equal(completeRoster(s,choices).acceptance.assignments.length,4);
  const fixed={...plan,acceptance:{assignments:[{id:'Q0',member:'audit'}]}};
  assert.throws(()=>ownershipSchema(state({fixedPlan:fixed})),/Q0/);
});
async function start(config={}){
  const s=state(config),api=new EventEmitter(),calls=[];
  api.call=async(method,p)=>{
    const n=calls.push({method,p});
    return {thread:{id:'th'+n},turn:{id:'tu'+n},model:p.model};
  };
  const swarm=new Swarm(api,s,()=>{});
  await swarm.begin(goal);
  const q=s.planner;
  async function finish(text){
    const send=(m,p)=>api.emit('notice',m,{threadId:q.thread,turnId:q.turn,...p});
    send('item/completed',{item:{type:'agentMessage',id:'answer',phase:'final_answer',text}});
    send('turn/completed',{turn:{id:q.turn,status:'completed'}});
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {s,q,swarm,finish,calls};
}
test('a bad question owner prompts only a bounded choice before any worker starts',async()=>{
  const {q,s,calls,finish}=await start();
  await finish(raw);
  assert.equal(q.status,'running',q.error);
  assert.equal(s.tasks.length,0);assert.equal(s.turnsUsed,1);
  assert.deepEqual(calls.at(-1).p.outputSchema.required,['Q0']);
  assert.deepEqual(calls.at(-1).p.outputSchema.properties.Q0.enum,['store','loss']);
  s.paused=true;
  await finish('{"Q0":"store"}');
  assert.equal(q.status,'done',q.error);
  assert.deepEqual(s.acceptance.questions.map(x=>x.member),['store','store','loss']);
  assert.deepEqual(s.tasks.map(t=>t.id),tasks.map(t=>t.id));
  assert.equal(q.corrections.length,1);
});
for(const reply of ['{}','{"Q0":"audit"}','{"Q0":"store","Q3":"loss"}','{"Q0":"loss","Q0":"store"}'])
  test('invalid correction cannot broaden the original plan '+reply,async()=>{
    const {q,s,finish}=await start();await finish(raw);assert.equal(q.status,'running',q.error);
    await finish(reply);assert.equal(q.status,'failed');assert.equal(s.tasks.length,0);assert.equal(s.turnsUsed,1);
  });
for(const mode of ['paused','disabled','locked','budget','strict'])
  test('owner repair fails closed when '+mode,async()=>{
    const config=mode==='locked'?{taskContract:lockContract(goal,{items:items.map((x,i)=>i?x:{...x,member:'audit'})})}:{};
    const {s,q,finish,swarm}=await start(config);
    if(mode==='paused')s.paused=true;
    if(mode==='disabled')s.planRepairLimit=0;
    if(mode==='budget')s.turnBudget=3;
    if(mode==='strict'){
      s.projectReview={workflow:{singlePass:true}};
      assert.equal(swarm.correctPlan(q,{repair:{issues:[]}}),false);return;
    }
    await finish(raw);assert.equal(q.status,'failed');assert.match(q.error,/Q0.*audit/);
    assert.equal(s.tasks.length,0);assert.equal(s.turnsUsed,0);
  });
function failed(){
  const s={projectReview:{workflow:{singlePass:true,traceCommands:true},controls:[{member:'v',checks:['check']}] }};
  const t={id:'v',turn:'current',assignment:'verifier',checkKind:'combined',status:'failed',
    verdict:{kind:'blocked',category:'测试脚本'},projectTrace:{turn:'current',end:3,commands:2,
    actions:[{kind:'required check',fingerprint:'a',id:'1'},{kind:'other command',fingerprint:'b',id:'2'}],
    outcomes:[{success:true,check:'check',local:true},{success:false,local:true,category:'断言失败',diagnostic:{exit:1}}],
    executed:['check'],steps:[{id:'1',exit:0},{id:'2',exit:1}]}};
  return {s,t};
}
test('a failed supplemental probe is isolated without accepting or blaming a writer',()=>{
  const {s,t}=failed();
  assert.equal(fault(s,t).kind,'review-probe');assert.equal(fault(s,t).action,'stop');
  assert.throws(()=>confirmSteps(s,t),/补充检查.*退出码 1/);
  t.verdict.kind='return';assert.equal(fault(s,t).action,'stop');
  t.projectTrace.outcomes[0]={success:false,check:'check',local:true,diagnostic:{exit:1}};
  t.projectTrace.steps[0].exit=1;
  assert.notEqual(fault(s,t).kind,'review-probe');
  assert.throws(()=>confirmSteps(s,t),/指定检查/);
});
test('missing evidence or a stale receipt cannot be classified as a reviewer probe',()=>{
  for(const edit of [x=>x.turn='old',x=>x.incomplete=true,x=>x.executed=[],x=>x.steps.pop(),x=>x.outcomes[1].local=false]){
    const {s,t}=failed();edit(t.projectTrace);
    assert.notEqual(fault(s,t).kind,'review-probe');
    assert.throws(()=>confirmSteps(s,t));
  }
});
test('corrected free plan starts each writer once, leaving the independent verifier queued',async()=>{
  const {s,q,finish,calls}=await start();
  await finish(raw);await finish('{"Q0":"loss"}');
  assert.equal(q.status,'done',q.error);
  assert.equal(s.turnsUsed,3);assert.deepEqual(s.tasks.map(t=>t.status),['running','running','queued']);
  assert.equal(calls.filter(c=>c.method==='turn/start').length,4);
  assert.equal(s.acceptance.questions[0].member,'loss');
  assert.deepEqual(q.corrections[0].replacements,[{id:'Q0',from:'audit',to:'loss'}]);
  assert.deepEqual(JSON.parse(q.result).tasks,tasks);
  assert.deepEqual(s.tasks[2].dependencies,['store','loss']);
});
test('an unseen material is not a reason to expand permissions',()=>{
  const s=state({fixedPlan:plan,materialContract:{store:{primary:['data']}}});
  assert.deepEqual(ownershipSchema(s).properties.Q0.enum,['loss']);
});
test('a missing or unverified worker is never a substitute',()=>{
  const [a,b,v]=tasks;
  const s=state({fixedPlan:{...plan,tasks:[a,b,{...v,dependencies:['store']}]}});
  assert.deepEqual(ownershipSchema(s).properties.Q0.enum,['store']);
});
