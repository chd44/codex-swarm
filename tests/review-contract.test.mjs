import {hive} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import vm from 'node:vm';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {diagnose,storageBlocker} from '../skills/codex-swarm/scripts/run-state.mjs';

// Keep the actual reducer, scheduler and review checks. Intercept only the
// boundary that would launch a new agent. Round-trip saved data through JSON.
const saved=value=>JSON.parse(JSON.stringify(value));
function open(s){
  const engine=new Swarm(new EventEmitter(),s,()=>{});
  const launches=[];
  engine.launch=t=>launches.push(t.id);
  return {s,engine,launches};
}
function review(){
  const h=open({connection:'ready',mode:'workspace-write',models:[{id:'test'}],
    cwd:'.',tasks:[],timeline:[],goal:'test',version:0});
  const {s,engine}=h;
  const member=(id,dependencies,extra={})=>engine.task({id,title:id,instruction:id,
    model:'test',workspace:'read-only',dependencies,...extra});
  s.planner=member('@plan',[]);
  s.planner.status='done';
  const writer=member('writer',[],{workspace:'inherit'});
  const check=member('check',['writer'],{assignment:'verifier',role:'verifier'});
  writer.status='done';
  s.tasks.push(writer,check,member('next',['check']));
  engine.reviews.bind(s.tasks);
  assert.equal(check.checkKind,'workspace');
  return h;
}
function finish({s,engine},id,status,answer,exitCode){
  const t=s.tasks[1];
  Object.assign(t,{thread:'thread-'+id,turn:id,status:'running'});
  engine.reviews.prepare(t);
  const notice=(method,data)=>engine.notice(method,{threadId:t.thread,turnId:id,...data});
  const item=value=>notice('item/completed',{item:value});
  if(exitCode!=null)item({type:'commandExecution',id:'cmd-'+id,status:'completed',exitCode});
  if(answer)item({type:'agentMessage',id:'final-'+id,phase:'final_answer',text:'复核 '+answer+' 样例'});
  notice('turn/completed',{turn:{id,status}});
}
const view=state=>hive({state});
const outcomes=[
  ['return','completed','退回',1,'return'],
  ['failed check','completed','通过',1,'blocked'],
  ['missing evidence','completed','通过',null,'blocked'],
  ['crash','failed',null,null,'blocked'],
  ['stop','interrupted',null,null,'blocked'],
  ['pass','completed','通过',0,'pass']
];
for(const [name,status,answer,code,kind] of outcomes){
  test('workspace review and restored dependency: '+name,()=>{
    const h=review();
    finish(h,'one',status,answer,code);
    const expected=kind==='pass'?['next']:[];
    const t=h.s.tasks[1];
    assert.equal(t.verdict.kind,kind);
    assert.equal(t.verdict.execution,({completed:'done',interrupted:'stopped'})[status]||'failed');
    const stage=status==='failed'?'failed':status==='interrupted'?'stopped':kind==='pass'?'passed':kind==='return'?'returned':'blocked';
    assert.equal(view(h.s).reviewStage(t),stage);
    if(stage!=='passed')assert.equal(diagnose(h.s,{shared:false,panelCount:1}).reviews[0].stage,stage);
    assert.deepEqual(h.launches,expected);
    // Simulate a checkpoint before the intercepted launch starts.
    const restored=open(saved(h.s));
    restored.engine.tick();
    assert.deepEqual(restored.launches,expected);
    if(kind!=='pass'){
      const settled=saved(h.s);
      settled.tasks.pop();
      assert.ok(storageBlocker(settled));
    }
  });
}

test('retry replaces evidence, ignores stale events and retains the initial return',async()=>{
  const h=review();
  finish(h,'first','completed','退回',1);
  h.s.paused=true;
  await h.engine.action({op:'retry',id:'check'});
  assert.equal(h.s.tasks[1].verdict,undefined);
  h.engine.notice('turn/completed',{threadId:'thread-first',turn:{id:'first',status:'completed'}});
  assert.deepEqual(h.launches,[]);
  assert.equal(h.s.tasks[1].verdict,undefined);
  h.s.paused=false;
  finish(h,'second','completed','通过',0);
  const t=h.s.tasks[1];
  assert.equal(t.verdict.turn,'second');
  assert.equal(t.verdict.recheck,true);
  assert.equal(view(h.s).memberStatus(t),'rechecked');
  assert.deepEqual(t.checkEvidence.commands.map(c=>c.id),['cmd-second']);
  assert.deepEqual(h.launches,['next']);
  const frames=h.s.timeline.filter(e=>['reviewReturned','reviewPassed'].includes(e.kind));
  assert.deepEqual(frames.map(e=>e.kind),['reviewReturned','reviewPassed']);
  const ui=view(saved(h.s));
  for(const [i,kind] of ['return','pass'].entries()){
    vm.runInContext('cursor='+h.s.timeline.indexOf(frames[i]),ui);
    const frame=ui.team().find(x=>x.id==='check');
    assert.equal(frame.verdictKind,kind);
    assert.equal(ui.memberStatus(frame),i?'rechecked':'returned');
  }
});

// Reduced 1.8.4 sequence. Only order, aliases, event classes and verdicts
// survive. In particular the later replies are on the coordinator's thread.
function history(){
  const sequence=[
    ['a','start','running'],['a','reviewReturned','failed','return'],
    ['a','failed','failed','return'],['a','mailReply','failed','return'],
    ['b','start','running'],['c','start','running'],['@plan','mailReply','done'],
    ['b','reviewPassed','done','pass'],['b','done','done','pass'],
    ['c','reviewReturned','failed','return'],['c','failed','failed','return'],
    ['@plan','mailReply','done']
  ];
  return sequence.map(([id,kind,status,verdictKind],at)=>({kind,at,
    message:kind==='mailReply'&&id==='@plan'?'复核 通过 样例':'',
    agent:{id,title:id,role:id==='@plan'?'queen':'verifier',dependencies:[],status,verdictKind,
      checkKind:id==='@plan'?undefined:'workspace'}}));
}
test('old replay never promotes a coordinator reply or reads a future frame',()=>{
  const state=saved({timeline:history(),tasks:[]});
  const before=saved(state),ui=view(state);
  for(const [index,expected] of [[11,['return','pass','return']],[6,['return',null,null]],[1,['return']]]){
    vm.runInContext('cursor='+index,ui);
    const members=ui.team().filter(t=>t.id!=='@plan');
    assert.deepEqual(Array.from(members,x=>x.verdictKind??null),expected);
  }
  assert.deepEqual(state,before);
});


test('a completed check with a return must still block dependents after reload',()=>{
  const h=review();
  finish(h,'one','completed','退回',1);
  const mixed=saved(h.s);
  mixed.tasks[1].status='done';
  const restored=open(mixed);
  restored.engine.tick();
  assert.deepEqual(restored.launches,[]);
});
for(const [name,status,answer,code,kind] of outcomes.slice(0,2)){
  test('diagnostics separate '+name+' from an execution failure',()=>{
    const h=review();
    finish(h,'one',status,answer,code);
    const d=diagnose(h.s,{shared:false,panelCount:1});
    const reason=[...d.tasks,...d.reviews].filter(x=>x.id==='check').map(x=>x.reason).join(' ');
    assert.doesNotMatch(reason,/执行失败/);
    assert.match(reason,kind==='return'?/退回/:/受阻|无法验证/);
  });
}
test('live overview identifies a return without reporting a worker failure',()=>{
  const h=review();
  finish(h,'one','completed','退回',1);
  const steps=view(h.s).nextSteps({workers:h.s.tasks,planner:h.s.planner});
  const label=steps.filter(x=>x.id==='check').map(x=>x.text).join(' ');
  assert.match(label,/退回/);
  assert.doesNotMatch(label,/任务失败|执行失败/);
});
test('replay distinguishes a formal return from a failed worker',()=>{
  const ui=view({timeline:history()});
  vm.runInContext('cursor=11',ui);
  const team=ui.team(),rows=ui.stations(team,team.map(t=>t.id),new Set(),false);
  for(const id of ['a','c'])assert.match(rows.find(row=>row.id===id).label,/退回/);
});

test('outdated or missing verdict cannot release a restored check',()=>{
  const h=review();
  finish(h,'one','completed','通过',0);
  for(const verdict of [undefined,{kind:'pass',turn:'old'},{kind:'pass',turn:'one',execution:'failed'}]){
    const state=saved(h.s);
    state.tasks[1].verdict=verdict;
    const restored=open(state);
    restored.engine.changed();
    restored.engine.tick();
    assert.deepEqual(restored.launches,[]);
    assert.equal(state.tasks[2].waiting.kind,'blocked');
  }
});

test('a reply about a fix is visible but cannot replace the returned check',()=>{
  const h=review();
  finish(h,'first','completed','退回',1);
  const check=h.s.tasks[1], original=saved(check.verdict);
  h.engine.mailroom.recordAnswer({id:'reply'},h.s.planner,'复核 通过 修复说明');
  const restored=open(saved(h.s));
  restored.engine.tick();
  assert.equal(restored.s.timeline.at(-1).kind,'mailReply');
  assert.deepEqual(restored.s.tasks[1].verdict,original);
  assert.deepEqual(restored.launches,[]);
  assert.equal(view(restored.s).memberStatus(restored.s.tasks[1]),'returned');
});

test('old blocked verdict does not claim to know whether the process crashed',()=>{
  const h=review();
  finish(h,'first','completed','通过',1);
  delete h.s.tasks[1].verdict.execution;
  const d=diagnose(h.s,{shared:false,panelCount:1});
  assert.equal(d.tasks.find(x=>x.id==='check').status,'unknown');
  assert.match(d.reviews[0].reason,/无法确认/);
});

test('a saved current-turn pass still requires the corresponding command evidence',()=>{
  const h=review();
  finish(h,'one','completed','通过',0);
  for(const evidence of [undefined,{commands:[]},{commands:[{status:'completed',exitCode:1}]}]){
    const state=saved(h.s);
    state.tasks[1].checkEvidence=evidence;
    const restored=open(state);
    restored.engine.tick();
    assert.deepEqual(restored.launches,[]);
  }
});

test('legacy checks without turn IDs cannot ignore contradictory evidence',()=>{
  for(const record of [{commands:[{status:'completed',exitCode:1}]},{invalidCheck:true,commands:[]},
    {commands:[],pendingChecks:['x']}]){
    const h=review(),check=h.s.tasks[1];
    Object.assign(check,{status:'done',verdict:{kind:'pass'},checkEvidence:record});
    h.engine.tick();
    assert.deepEqual(h.launches,[]);
    assert.equal(view(h.s).memberStatus(check),'reviewBlocked');
  }
});

test('a blocked chain and a busy source have the same explanation in the panel and diagnostics',()=>{
  const {engine,s}=review(),[writer,check,next]=s.tasks;
  writer.status='failed';engine.changed();
  assert.equal(next.waiting.kind,'blocked');
  assert.match(diagnose(s,{}).tasks.find(x=>x.id===next.id).reason,/上游/);
  writer.status='done';
  engine.mailroom.jobs.set(writer.id,{t:writer,m:{status:'delivering'}});
  engine.changed();
  assert.equal(check.waiting.kind,'busy');
  const ui=view(s);
  assert.match(ui.waitInfo(check,ui.memberView(s.tasks),false).text,/回信|通信/);
  assert.match(diagnose(s,{}).tasks.find(x=>x.id===check.id).reason,/回信|通信/);
  engine.mailroom.jobs.clear();engine.changed();
  assert.equal(check.waiting.kind,'slot');
});

test('a compact pass clears the recorded wait without granting an execution permission',()=>{
  const h=review(),{s,engine}=h;
  engine.record(s.tasks[0],'done','done');
  engine.record(s.tasks[2],'assign','waiting');
  finish(h,'one','completed','通过',0);
  const ui=view(s);
  vm.runInContext('cursor=entries().length-1',ui);
  const team=ui.team(),check=team.find(t=>t.id==='check');
  assert.equal(ui.deliveryReady(check),false);
  const stations=ui.stations(team,team.map(x=>x.id),new Set(),false);
  assert.equal(stations.find(x=>x.id==='next').label,'待启动');
});

test('diagnosis reads a rejected command list once for both task and review',()=>{
  const {s}=review(),commands=[{status:'completed',exitCode:1}];
  let reads=0;
  commands.some=function(...args){reads++;return Array.prototype.some.apply(this,args);};
  Object.assign(s.tasks[1],{status:'done',turn:'t',verdict:{kind:'pass',turn:'t'},checkEvidence:{commands}});
  const d=diagnose(s,{});
  assert.equal(d.tasks.find(t=>t.id==='check').reason,d.reviews[0].reason);
  assert.equal(reads,1);
});

test('a missing revision cannot match a specific approved copy after cleanup',()=>{
  const h=review(),check=h.s.tasks[1];
  Object.assign(check,{status:'done',verdict:{kind:'pass',revision:'r'},
    checkEvidence:{revision:null,commands:[{status:'completed',exitCode:0}]}});
  h.engine.tick();
  assert.deepEqual(h.launches,[]);
  assert.equal(view(h.s).memberStatus(check),'reviewBlocked');
});

test('one group lookup per dependency when no reviewer is assigned',()=>{
  const {s,engine}=review();
  s.tasks=Array.from({length:14},(_,i)=>engine.task({id:String(i),dependencies:Array.from({length:i},(_,j)=>String(j))}));
  const find=engine.reviews.group.bind(engine.reviews);
  let calls=0;
  engine.reviews.group=w=>{calls++;return find(w);};
  engine.changed();
  assert.ok(calls<=91,String(calls));
});

for(const connection of ['ready','idle'])test('live wait priority agrees with diagnostics when paused: '+connection,()=>{
  const {s,engine}=review(),[writer,check]=s.tasks;
  s.connection=connection;s.paused=true;writer.status='failed';
  engine.changed();
  const ui=view(s),wait=ui.waitInfo(check,ui.memberView(s.tasks),s.paused);
  const expected=connection==='ready'?/暂停/:/重连|重新连接/;
  assert.match(wait.reasons[0].text,expected);
  assert.match(diagnose(s,{}).tasks.find(t=>t.id===check.id).reason,expected);
  if(connection==='ready')assert.ok(wait.reasons.some(r=>r.kind==='blocked'));
});

test('diagnostics and the panel both call for a missing required verifier',()=>{
  const {s,engine}=review(),[writer,check]=s.tasks;
  writer.reviewRequired=true;
  engine.changed();
  const ui=view(s),wait=ui.waitInfo(check,ui.memberView(s.tasks),false);
  assert.match(wait.text,/添加只读验收/);
  assert.equal(diagnose(s,{}).tasks.find(t=>t.id===check.id).reason,wait.text);
});
