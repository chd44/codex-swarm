import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {admit,lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {verifyRun} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function sample(n){
  const groups=[],tasks=[],items=[];
  for(let i=0;i<n;i++){
    const id='g'+i,workers=['a','b','c','sum'].map(k=>id+'-'+k);
    const members=[...workers,id+'-verify'];
    groups.push({id,members});
    for(const [j,member] of members.entries()){
      const assignment=j===4?'verifier':'worker';
      const dependencies=j===4?workers:j===3?workers.slice(0,3):[];
      const instruction='核对 '+member+' 数据';
      tasks.push({id:member,title:'同名',assignment,instruction,role:assignment,dependencies,model:'mock',effort:'high',workspace:'read-only'});
      if(j!==4)items.push({id:member,kind:'question',member,quote:instruction,proof:'semantic'});
    }
  }
  const goal=items.map(x=>x.quote).join('。');
  const s={cwd:process.cwd(),mode:'read-only',workspaceOnly:true,paused:true,connection:'ready',version:1,
    tasks:[],messages:[],turnBudget:tasks.length,parallelLimit:2,models:[{id:'mock',default:true,efforts:['high']}],
    taskContract:lockContract(goal,{items}),fixedPlan:{title:'review',review:{needed:true,reason:'check'},groups,tasks}};
  return {s,goal};
}
async function mock(n,change=()=>{}){
  const {s,goal}=sample(n);change(s);
  const api=new EventEmitter(),requests=[];
  api.call=async(method,p)=>{
    assert.equal(method,'turn/start');requests.push(p.threadId);
    return {turn:{id:'turn-'+p.threadId}};
  };
  const ledger=new Ledger(s);
  const h=new Swarm(api,s,()=>{},()=>{ledger.commit();return true;});
  h.startThread=async t=>({thread:{id:t.id},model:'mock'});
  await h.begin(goal);
  assert.equal(s.planner.status,'done',s.planner.error);
  return {s,h,requests,ledger};
}
for(const n of [1,2,4,10])test('bounded initial dispatch for '+(n*5)+' fixed read-only roles',async()=>{
  const {s,h,requests}=await mock(n);
  assert.equal(s.tasks.length,5*n);
  assert.equal(s.acceptance.questions.length,4*n);
  s.paused=false;h.tick();await tick();
  assert.deepEqual(requests,['g0-a',n===1?'g0-b':'g1-a']);
  assert.equal(s.turnsUsed,2);
  h.tick();await tick();assert.equal(requests.length,2);
});
test('after a stop and a reduced limit the next slot goes to another ready group',async()=>{
  const {s,h,requests,ledger}=await mock(4);
  s.paused=false;h.tick();await tick();
  await h.action({op:'limits',parallelLimit:1});
  s.tasks[0].status='stopped';h.tick();await tick();assert.equal(requests.length,2);
  s.tasks[5].status='stopped';h.tick();await tick();
  assert.deepEqual(requests,['g0-a','g1-a','g2-a']);
  assert.equal(s.tasks[3].status,'queued');assert.equal(s.tasks[4].status,'queued');
  ledger.commit();checkLedger(s);
  const copy=structuredClone(s);copy.lastDispatchGroup='g0';assert.throws(()=>checkLedger(copy));
  s.fixedPlan.groups.reverse();assert.throws(()=>verifyRun(s));
});
test('skip an entire group waiting on a cross-group prerequisite',async()=>{
  const {s,h,requests}=await mock(3,s=>{
    for(const t of s.fixedPlan.tasks.slice(0,3))t.dependencies=['g1-a'];
  });
  s.paused=false;h.tick();await tick();assert.deepEqual(requests,['g1-a','g2-a']);
});
for(const [why,change] of Object.entries({
  duplicate:s=>s.fixedPlan.groups[0].members.push('g1-b'),
  missing:s=>s.fixedPlan.groups[0].members.pop(),
  alias:s=>s.fixedPlan.groups[0].id='g1',
  unknown:s=>s.fixedPlan.groups[0].members[0]='surprise',
  extra:s=>s.fixedPlan.groups[0].grant='write',
  cycle:s=>s.fixedPlan.tasks[0].dependencies=['g0-sum'],
  empty:s=>s.fixedPlan.groups=[],
  write:s=>s.fixedPlan.tasks[0].workspace='worktree',
  over:s=>s.turnBudget=9,
  noLimit:s=>s.parallelLimit=null,
  unsafe:s=>delete s.workspaceOnly,
  unfixed:s=>s.taskContract=lockContract(s.taskContract.items.map(x=>x.quote).join('。'),{items:s.taskContract.items.map(({id,quote})=>({id,quote,kind:'question'}))})
}))test('reject invalid grouping before launch: '+why,()=>{
  const {s,goal}=sample(2);change(s);assert.throws(()=>admit(s,goal),/分组/);
});
test('large roster requires opt-in, and a grouped roster stops at fifty',async()=>{
  const {s,goal}=sample(11);assert.throws(()=>admit(s,goal),/分组/);
  await assert.rejects(mock(5,x=>delete x.fixedPlan.groups),/20/);
});
for(const n of [1,2,4,10])test('each of '+5*n+' simulated roles runs once and is verified',async()=>{
  const {s,h,requests,ledger}=await mock(n);
  s.paused=false;
  const pass={kind:'pass',reason:'verified the supplied synthetic count'};
  let peak=0;
  while(s.tasks.some(t=>t.status==='queued'||t.status==='running')){
    h.tick();await tick();
    const running=s.tasks.filter(t=>t.status==='running');
    assert.ok(running.length&&running.length<=s.parallelLimit,'no progress or exceeded limit');
    peak=Math.max(peak,running.length);
    for(const t of running){
      assert.ok(t.dependencies.every(id=>s.tasks.find(x=>x.id===id).status==='done'));
      if(t.assignment==='worker'){
        t.result='42';t.status='done';
      }else{
        const qs=s.acceptance.questions.filter(q=>t.dependencies.includes(q.member));
        h.reviews.lockQuestions(t,qs.map(q=>({member:q.member,ref:q.refs[0],quote:t.checkEvidence.coverage.find(row=>row.id===q.refs[0]).text})));
        const items=t.checkEvidence.items.map(({key,number})=>({key,requirement:qs.findIndex(q=>q.number===number)+1,missingPremise:null,...pass,evidence:'42'}));
        const coverage=Object.fromEntries(t.checkEvidence.coverage.map(({id})=>[id,pass]));
        t.result=JSON.stringify({report:'verified each total',decision:pass,coverage,items});
        t.status='done';h.reviews.finish(t,true,false);
        assert.equal(t.verdict.kind,'pass',t.verdict.reason);
      }
    }
    ledger.commit();
  }
  verifyRun(s);checkLedger(s);
  assert.equal(s.ledger.summary.state,'passed');
  assert.equal(requests.length,n*5);assert.equal(new Set(requests).size,requests.length);
  assert.equal(s.turnsUsed,requests.length);assert.equal(peak,2);
});

import {manualTargets,planDelivery} from '../skills/codex-swarm/scripts/outbox.mjs';
test('only explicitly listed mail routes can cross grouped roles',()=>{
  const {s}=sample(2),tasks=s.fixedPlan.tasks,from=tasks[0];
  const send=to=>planDelivery(s,tasks,from,'t',[{to,body:'copy'}],null,1);
  assert.equal(send('g1-a').envelopes.length,0);
  assert.equal(manualTargets(s,from).size,0);
  s.mailContract={'g0-a':{'g1-a':1}};
  assert.deepEqual([...manualTargets(s,from)],['g1-a']);
  const first=send('g1-a');assert.equal(first.envelopes.length,1);
  s.messages.push(...first.envelopes);
  assert.equal(send('g1-a').envelopes.length,0);
  assert.equal(send('g1-b').envelopes.length,0);
});
test('a required independent mail turn cannot displace a primary turn',()=>{
  const {s,goal}=sample(2);s.mailContract={'g0-a':{'g1-a':1}};
  assert.throws(()=>admit(s,goal),/轮次/);
  s.turnBudget++;
  assert.doesNotThrow(()=>admit(s,goal));
});
test('saved rotation resumes from the next group at one slot',async()=>{
  const {s,h,requests,ledger}=await mock(3,s=>s.parallelLimit=1);
  s.paused=false;h.tick();await tick();
  assert.deepEqual(requests,['g0-a']);
  s.tasks[0].status='stopped';ledger.commit();
  const copy=structuredClone(s);checkLedger(copy);verifyRun(copy);
  const next=new Swarm(new EventEmitter(),copy,()=>{});
  assert.equal([...next.dispatch.launchOrder()][0].id,'g1-a');
  await assert.rejects(next.action({op:'limits',parallelLimit:null}),/分组/);
  assert.equal(copy.parallelLimit,1);
});

test('fixed rosters of every size from two through fifty bind to the same version and permissions',async()=>{
  const {s,goal}=sample(1);
  s.fixedPlan.tasks=s.fixedPlan.tasks.slice(0,1);
  s.fixedPlan.groups[0].members=['g0-a'];
  assert.throws(()=>admit(s,goal));
  for(let size=2;size<=50;size++){
    const ids=Array.from({length:size-1},(_,j)=>'unit'+j);
    const tasks=ids.map(id=>({...s.fixedPlan.tasks[0],id,title:'shared title',instruction:'核算 '+id}));
    tasks.push({...tasks[0],id:'check',role:'verifier',assignment:'verifier',dependencies:ids});
    const items=ids.map(id=>({id,member:id,kind:'question',quote:'核算 '+id+'。'}));
    const g=items.map(x=>x.quote).join('\n');
    const state={...s,turnBudget:size,taskContract:lockContract(g,{items}),fixedPlan:{
      ...s.fixedPlan,tasks,groups:[{id:'allroles',members:[...ids,'check']}]}};
    const h=new Swarm(new EventEmitter(),state,()=>{},()=>true);
    await h.begin(g);
    assert.equal(state.planner.status,'done',state.planner.error);
    assert.equal(state.tasks.length,size);verifyRun(state);
    const copy=structuredClone(state);copy.fixedPlan.groups[0].members.pop();
    assert.throws(()=>verifyRun(copy));
  }
});

test('a lone author cannot satisfy independent review at admission',()=>{
  const {s}=sample(1);const goal='核对总额';
  s.taskContract=lockContract(goal,{items:[{id:'q',kind:'question',member:'g0-a',quote:goal}]});
  s.fixedPlan.tasks.splice(1);s.fixedPlan.groups[0].members=['g0-a'];
  assert.throws(()=>admit(s,goal),/复核/);
});

import {hive} from './fixtures/panel-scripts.mjs';
import {retryImpact} from '../skills/codex-swarm/scripts/retry.js';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';
import {transfer} from '../skills/codex-swarm/scripts/project-proof.mjs';

test('a cross-group report goes only to its declared reader and is invalidated transitively',async()=>{
 const {s,h,requests}=await mock(3,state=>{
   state.fixedPlan.tasks[5].dependencies=['g0-a'];
   state.fixedPlan.tasks[10].dependencies=['g1-a'];
 });
 const [source,receiver,other]=[s.tasks[0],s.tasks[5],s.tasks[6]];
 assert.deepEqual(transfer(s,receiver),{to:'g1-a',results:['g0-a'],receipts:[],steps:[]});
 Object.assign(source,{status:'done',result:'private group zero output',turn:'t0',thread:'source'});
 assert.match(h.prompt(receiver),/private group zero output/);
 assert.doesNotMatch(h.prompt(other),/private group zero output/);
 for(const t of s.tasks)Object.assign(t,{status:'done',result:t.result||'old',turn:'t-'+t.id,thread:t.id});
 await h.action({op:'retry',id:source.id});
 for(const id of ['g0-a','g1-a','g2-a','g2-sum','g0-verify','g1-verify','g2-verify']){
   const t=s.tasks.find(x=>x.id===id);assert.equal(t.status,'queued');assert.ok(!t.result);
 }
 assert.equal(other.result,'old');assert.deepEqual(requests,[]);
});

test('grouped mail consumed in the main turn participates in retry preview and execution',async()=>{
 const {s,h}=await mock(3,state=>{
   state.mailContract={'g0-a':{'g1-a':1}};
   state.fixedPlan.tasks[10].dependencies=['g1-sum'];
   state.turnBudget+=10;
 });
 const source=s.tasks[0],reader=s.tasks[5];
 for(const t of s.tasks)Object.assign(t,{status:'done',turn:'t-'+t.id,thread:t.id,result:'old'});
 reader.status='running';
 const letter=planDelivery(s,s.tasks,source,source.turn,[{to:reader.id,body:'scoped handoff',immediate:true}],null,1).envelopes[0];
 assert.ok(letter);
 const m={...letter,id:'cross',chain:'cross',status:'queued'};s.messages.push(m);
 const rpc=[];
 h.api.call=async(method,params)=>{rpc.push([method,params.threadId]);return {};};
 h.mailroom.inject(m,reader,reader);
 await tick();
 assert.deepEqual(rpc,[['turn/steer',reader.id]]);
 assert.equal(m.accepted,true);
 await assert.rejects(h.action({op:'retry',id:source.id}),/下游|留言/);
 reader.status='done';h.mailroom.endTurn(reader,reader.turn,'completed');
 assert.equal(m.status,'delivered');
 const preview=hive({state:s}).retryPreview(s,source.id);
 assert.ok(preview.indirect.some(x=>x.id===reader.id));
 await h.action({op:'retry',id:source.id});
 for(const i of [0,3,4,5,8,9,10,13,14])assert.equal(s.tasks[i].status,'queued',s.tasks[i].id);
 for(const i of [1,2,6,7,11,12])assert.equal(s.tasks[i].result,'old');
 assert.equal(m.status,'superseded');assert.equal(rpc.length,1);
});

test('queued or obsolete mail cannot invalidate an unrelated group and inline cycles terminate',()=>{
 const {s}=sample(2),tasks=s.fixedPlan.tasks;
 for(const t of tasks)t.turn='turn-'+t.id;
 const m={id:'x',from:'g0-a',to:'g1-a',inline:true,turn:'turn-g1-a',status:'handled'};
 const impact=mail=>retryImpact(tasks,tasks[0],mail,s.fixedPlan.groups).affected;
 for(const change of [{status:'queued'},{status:'superseded'},{turn:'obsolete'},{inline:false}]){
   assert.equal(impact([{...m,...change}]).has(m.to),false);
 }
 const back={...m,id:'y',to:m.from,from:m.to,turn:'turn-g0-a'};
 assert.equal(impact([back,m]).size,6);
 assert.equal(retryImpact(tasks,tasks[0],[m]).affected.size,3);
});

test('a submitted upstream stops on restart, leaving dependent groups blocked and unrelated slots free',async()=>{
 const {s,h,ledger}=await mock(3,state=>{
   state.parallelLimit=1;
   for(const t of state.fixedPlan.tasks.slice(5,8))t.dependencies=['g0-a'];
 });
 s.paused=false;h.tick();await tick();
 assert.equal(s.tasks[0].requestState,'submitted');
 s.paused=true;ledger.commit();
 const copy=structuredClone(s);verifyRun(copy);checkLedger(copy);
 const resumed=new Ledger(copy);
 assert.equal(recover(copy).length,1);assert.equal(copy.tasks[0].status,'stopped');
 resumed.commit();checkLedger(copy);
 const calls=[],api=new EventEmitter();
 api.call=async(method,p)=>{calls.push(p.threadId);return {turn:{id:'next'}};};
 const host=new Swarm(api,copy,()=>{},()=>{resumed.commit();return true;});
 host.startThread=async t=>({thread:{id:t.id},model:'mock'});
 host.tick();await tick();assert.deepEqual(calls,[]);
 await host.action({op:'pause',value:false});await tick();
 assert.deepEqual(calls,['g2-a']);
 assert.equal(copy.tasks[5].status,'queued');assert.equal(copy.turnsUsed,2);
});

for(const [name,route] of Object.entries({
  'missing destination':{'g0-a':{unknown:1}},
  'self handoff':{'g0-a':{'g0-a':1}},
  'missing sender':{unknown:{'g1-b':1}}
}))test('reject grouped mail before dispatch: '+name,()=>{
 const {s,goal}=sample(2);s.turnBudget++;s.mailContract=route;
 assert.throws(()=>admit(s,goal),/通信/);
});

test('pause while cross-group work is in flight preserves capacity on restart',async()=>{
 const {s,h,requests}=await mock(3,state=>{
   state.fixedPlan.tasks[5].dependencies=['g0-a'];
 });
 s.paused=false;h.tick();await tick();
 assert.deepEqual(requests,['g0-a','g1-b']);
 await h.action({op:'pause',value:true});
 s.tasks[0].status='done';s.tasks[0].result='ready';
 await h.action({op:'limits',parallelLimit:1});
 h.tick();await tick();assert.equal(requests.length,2);
 await h.action({op:'pause',value:false});await tick();assert.equal(requests.length,2);
 s.tasks[6].status='done';s.tasks[6].result='ready';
 h.tick();await tick();assert.equal(requests[2],'g2-a');
 assert.equal(s.tasks[5].status,'queued');
 await h.action({op:'limits',parallelLimit:3});await tick();
 assert.deepEqual(requests.slice(3),['g0-b','g1-a']);
 assert.equal(new Set(requests).size,requests.length);
});

test('a reserved independent review returns to the same queue on listener loss before turn/start',async()=>{
 const {s,h,requests,ledger}=await mock(1);
 for(const t of s.tasks.slice(0,4))Object.assign(t,{status:'done',turn:'old-'+t.id,thread:'thread-'+t.id,result:'42'});
 s.turnsUsed=4;
 let release;
 h.startThread=async t=>new Promise(resolve=>{release=()=>resolve({thread:{id:'empty-only'},model:'mock'});});
 const reviewer=s.tasks.at(-1);
 s.paused=false;h.tick();await tick();
 assert.equal(reviewer.requestState,'reserved');assert.equal(s.turnsUsed,5);
 assert.equal(reviewer.checkKind,'independent');assert.ok(reviewer.checkEvidence);
 s.connection='draining';s.drain={count:1,members:[reviewer.id]};
 release();await tick();
 assert.deepEqual(requests,[]);assert.equal(s.turnsUsed,4);
 assert.equal(reviewer.status,'queued');assert.ok(!reviewer.requestState);
 assert.ok(!reviewer.checkEvidence);
 assert.equal(s.usage?.missing||0,0);ledger.commit();checkLedger(s);
 const copy=structuredClone(s);assert.equal(recover(copy).length,0);
 const api=new EventEmitter();
 api.call=async(method,p)=>{requests.push([method,p.threadId]);return {turn:{id:'only-turn'}};};
 const nextLedger=new Ledger(copy);
 const next=new Swarm(api,copy,()=>{},()=>{nextLedger.commit();return true;});
 next.startThread=async t=>({thread:{id:'fresh'},model:'mock'});
 copy.connection='ready';next.tick();await tick();next.tick();await tick();
 assert.deepEqual(requests,[['turn/start','fresh']]);
 assert.equal(copy.turnsUsed,5);assert.equal(copy.tasks.at(-1).turn,'only-turn');
 assert.equal(copy.tasks.at(-1).checkEvidence.sources.length,4);
 assert.ok(copy.tasks.slice(0,4).every(t=>t.result==='42'));
});

test('structured grouped handoff shows the direct owners and recipients, not unrelated peers',async()=>{
  const {s,h}=await mock(3,u=>{u.mailProtocol=2;});
  const t=s.tasks.find(x=>x.id==='g0-sum');
  const brief=h.mailroom.roster(t);
  for(const id of ['g0-a','g0-b','g0-c','g0-verify'])assert.ok(brief.includes('@'+id),brief);
  assert.doesNotMatch(brief,/@g2-/);
  assert.match(brief,/自动交接/);
  assert.doesNotMatch(brief,/swarm_send/);
  assert.doesNotMatch(h.prompt(t),/上游成员通信记录\s*$/);
});
test('an allowed destination stays visible without leaking unrelated reports or losing identities',async()=>{
  const {s,h}=await mock(3,u=>{u.mailProtocol=2;});
  const t=s.tasks.find(x=>x.id==='g0-sum');
  s.mailContract={[t.id]:{'g1-a':1}};
  s.tasks.find(x=>x.id==='g2-a').result='other group secret';
  t.dependencies.forEach((id,i)=>Object.assign(s.tasks.find(x=>x.id===id),{result:'report'+i,status:'done'}));
  const msg=h.prompt(t);
  assert.match(msg,/@g1-a/);assert.doesNotMatch(msg,/other group secret/);
  for(const [i,id] of t.dependencies.entries()){
    assert.ok(msg.includes('(id='+id+')'),msg);
    assert.equal(msg.split('report'+i).length,2);
  }
});

import {assignedBrief} from '../skills/codex-swarm/scripts/acceptance.mjs';
test('only verbatim, unambiguous role-specific goal lines may replace duplicate text',()=>{
  const t={id:'audit-a',assignment:'worker'},quote='audit-a calculate 10';
  const q={question:quote,quote,number:3,member:t.id,proof:'semantic'};
  const s={goal:'keep units\n'+quote+'。',mode:'read-only',fixedPlan:{groups:[{}]},acceptance:{questions:[q]}};
  const {brief}=assignedBrief(s,t,quote+' with units');
  assert.match(brief,/第 2 行/);assert.match(brief,/必答项 3/);assert.match(brief,/ with units$/);
  assert.equal(assignedBrief(s,t,quote+'0'),undefined);
  for(const patch of [{goal:s.goal+'\n'+quote},{goal:'unrelated'},{goal:s.goal+' extra'},
      {materialContract:{}},{projectReview:{}},{fixedPlan:null},{mode:'workspace-write'},
      {acceptance:{questions:[q,q]}},{acceptance:{questions:[{...q,proof:'field'}]}}])
    assert.equal(assignedBrief({...s,...patch},t,quote),undefined);
});
test('a cross-group dependency delivers one labeled report without granting mail',async()=>{
  const {s,h}=await mock(2,u=>{u.mailProtocol=2;u.fixedPlan.tasks[5].dependencies=['g0-a'];});
  const from=s.tasks.find(t=>t.id==='g0-a'),to=s.tasks.find(t=>t.id==='g1-a');
  Object.assign(from,{status:'done',turn:'source-turn',thread:'source-thread',result:'one upstream answer'});
  const reports=[];const msg=h.prompt(to,reports);
  assert.deepEqual(reports.map(r=>r.member),[from.id]);
  assert.equal(msg.split(from.result).length,2);
  assert.match(msg,/同名 \(id=g0-a\)/);assert.match(h.mailroom.roster(from),/@g1-a/);
  assert.doesNotMatch(h.mailroom.roster(from),/swarm_send/);
});

function repeatedBatch(groups=3,make){
  const {s}=sample(groups);
  s.tasks=s.fixedPlan.tasks;
  const workers=s.tasks.filter(x=>x.assignment==='worker');
  const questions=workers.map((t,i)=>{
    const quote=make?make(t.id,i):t.id+' 核算第'+(i+1)+'批，原值为 007,03,'+i+'，保留大小写和负号及前导零，单价 -8.50 元，每笔都要说明是否合格，首行写总价，末行写明复查依据';
    t.instruction=quote+' 禁止写入。';
    return {member:t.id,number:i+1,quote,question:quote,proof:'semantic',refs:['r'+(i+1)]};
  });
  s.goal=questions.map(q=>q.quote+'。').join('\n');
  s.taskContract=lockContract(s.goal,{items:questions.map(({member,quote})=>({id:member,kind:'question',member,quote,proof:'semantic'}))});
  s.acceptance={questions,requirements:questions.map((q,i)=>({id:q.refs[0],text:q.quote+'。',links:[{kind:'questions',member:q.member,index:i+1}]})),sends:[]};
  s.mailProtocol=2;
  return {s,t:workers[4],h:new Swarm(new EventEmitter(),s,()=>{})};
}

test('worker input round trips every original line including repeated values and literal punctuation',()=>{
  const {s,t,h}=repeatedBatch(),before=structuredClone(s);
  const msg=h.prompt(t);
  const templates=new Map([...msg.matchAll(/^〔(\d+)〕 (.+)$/gm)].map(m=>[m[1],m[2]]));
  assert.ok(templates.size);
  const lines=msg.split('总目标\n')[1].split('\n\n')[0].split('\n');
  assert.match(lines[4],/〔1〕/);
  assert.ok(msg.split('本项职责\n')[1].includes(s.goal.split('\n')[4]));
  assert.match(msg,/必答项 5 .*第 5 行原文 .*\n 禁止写入。/);
  const original=lines.map(line=>{
    const [id,code,...data]=line.split(' ');
    if(!/^〔\d+〕$/.test(code))return line;
    const text=templates.get(code.slice(1,-1)).replaceAll('◇',()=>data.shift());
    assert.deepEqual(data,[]);
    return id+' '+text;
  });
  assert.equal(original.join('\n'),s.goal);
  assert.deepEqual(s,before);
});

test('common instructions, ambiguous ownership, dependent work and review never lose original context',()=>{
  for(const change of [
    s=>s.goal+='\n所有岗位须同时对照上月结果',
    s=>s.acceptance.questions[0].member='unknown',
    s=>s.acceptance.requirements[0].links.push({kind:'conditions',index:1}),
    s=>s.goal=s.goal.replace('007','◇'),
    s=>s.goal=s.goal.replaceAll('\n','\r\n'),
    s=>s.taskContract.items[0].member='other',
    s=>s.materialContract={},s=>s.projectReview={},s=>s.mode='workspace-write',
    (s,t)=>t.dependencies=['g0-a'],(s,t)=>t.assignment='verifier',
    (s,t)=>t.localRepair=true,(s,t)=>t.continuation={}
  ]){
    const {s,t,h}=repeatedBatch();change(s,t);
    assert.ok(h.prompt(t).includes(s.goal),String(change));
  }
});

test('grouped handoff lists each address once when no outbound mail is granted',async()=>{
  const {s,h}=await mock(2,u=>{u.mailProtocol=2;});
  const t=s.tasks.find(x=>x.id==='g0-sum'),text=h.mailroom.roster(t);
  for(const id of [t.id,...t.dependencies,'g0-verify'])assert.equal(text.split('@'+id).length,2,text);
  assert.match(text,/自动交接给 @g0-verify（同名）/);
  assert.match(text,/无主动寄信权限/);
  assert.doesNotMatch(text,/swarm_send|@g1/);
});

import {acceptanceGuide} from '../skills/codex-swarm/scripts/acceptance.mjs';
test('review table preserves configuration, scoped runtime fields and unknown models',()=>{
  const {s}=repeatedBatch(),t=s.tasks.find(x=>x.assignment==='verifier');
  t.checkEvidence={coverage:[],discovery:{questions:[{}]}};
  s.tasks[0].turn='first';
  Object.assign(s.tasks[1],{turn:'second',effectiveModel:'actual'});
  Object.assign(s.tasks.at(-1),{turn:'third',effectiveModel:'out-of-scope'});
  const guide=acceptanceGuide(s,t);
  assert.doesNotMatch(guide,/out-of-scope/);
  const {columns,rows}=JSON.parse(guide.split('\n').find(x=>x.includes('系统派工配置')).split('核对。').at(-1));
  assert.deepEqual(rows.map(row=>Object.fromEntries(row.map((v,i)=>[columns[i],v]))),
    s.tasks.map(({id,assignment,model,effort,dependencies,turn,effectiveModel})=>({
      id,assignment,model,effort,dependencies,
      ...([t.id,...t.dependencies].includes(id)?{started:!!turn,reportedModel:effectiveModel??null}:{})
    })));
  delete s.tasks[0].effort;
  assert.doesNotMatch(acceptanceGuide(s,t),/"columns"/);
});

test('keep original when a short batch cannot amortize the full template legend',()=>{
  const {s,h}=repeatedBatch(1,(id,i)=>id+' Verify batch '+i+' using its own source, include all exceptions in the original order and preserve exact units and precision in the report');
  assert.ok(h.prompt(s.tasks[0]).includes(s.goal));
});

test('grouped workers share task context before their addresses without sharing the duty',()=>{
  const {s,h}=repeatedBatch();
  const workers=s.tasks.filter(t=>t.assignment==='worker');
  for(const t of workers){
    const msg=h.prompt(t);
    assert.ok(msg.indexOf('总目标\n')<msg.indexOf('你是 @'+t.id));
    assert.ok(msg.indexOf('你是 @'+t.id)<msg.indexOf('本项职责\n'));
    assert.ok(msg.includes(s.acceptance.questions.find(q=>q.member===t.id).quote));
  }
  const prefixes=workers.filter(t=>!t.dependencies.length).map(t=>h.prompt(t).split('你是 @')[0]);
  assert.equal(new Set(prefixes).size,1);
});

test('initial review shares the complete numbered original before the scope, not any report',()=>{
  const {s,h}=repeatedBatch();
  const reviews=s.tasks.filter(t=>t.assignment==='verifier');
  s.tasks.filter(t=>t.assignment==='worker').forEach(t=>t.result='do not disclose');
  const prefixes=reviews.map(t=>{
    t.checkEvidence={discovery:{},coverage:s.acceptance.requirements.filter(r=>t.dependencies.includes(r.links[0].member))};
    const msg=h.turnInput(t,s.cwd).map(x=>x.text).join('');
    assert.ok(msg.indexOf('完整原文 ')<msg.indexOf('本次负责 '));
    assert.ok(msg.includes(JSON.stringify(t.checkEvidence.coverage.map(r=>r.id))));
    assert.doesNotMatch(msg,/do not disclose|系统派工配置/);
    return msg.split('本次负责 ')[0];
  });
  assert.equal(new Set(prefixes).size,1);
});

test('common checks precede personal addresses but mail and individual instructions stay local',()=>{
  const {s,h,t}=repeatedBatch();
  const guide='按原文核对所求量和单位，区分计数与求和，保持输出格式。';
  const msg=h.prompt(t);
  assert.ok(msg.indexOf(guide)>=0&&msg.indexOf(guide)<msg.indexOf('你是 @'));
  assert.equal(msg.split(guide).length,2);
  assert.ok(msg.indexOf('无主动寄信权限')<msg.indexOf('你是 @'));
  s.acceptance.sends.push({member:t.id,to:'g0-a',body:'only for the sender'});
  const sender=h.prompt(t);
  assert.ok(sender.indexOf('only for the sender')>sender.indexOf('本项职责'));
  assert.doesNotMatch(h.prompt(s.tasks.find(n=>n!==t&&n.assignment==='worker')),/only for the sender/);
});
