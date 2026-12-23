import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';

async function fixture(){
  const api=new EventEmitter(),calls=[];
  const tasks=['owner','check'].map((id,i)=>({id,assignment:i?'verifier':'worker',title:id,model:'mock',effort:'high',
    role:i?'verifier':'worker',instruction:id,workspace:'read-only',dependencies:i?['owner']:[]}));
  const goal='Report total?';
  const s={cwd:process.cwd(),mode:'read-only',tasks:[],messages:[],version:1,paused:true,connection:'ready',runtime:identity,
    models:[{id:'mock',default:true,efforts:['high']}],taskContract:lockContract(goal,{items:[{id:'a',kind:'question',member:'owner',quote:goal}]}),
    fixedPlan:{title:'example',review:{needed:true,reason:'required'},tasks}};
  const ledger=new Ledger(s);
  const store={write(){ledger.commit();this.last=structuredClone(s);return true;}};
  const host=new Swarm(api,s,()=>{},()=>store.write());
  api.call=async(method)=>{calls.push(method);return method==='thread/start'?{thread:{id:'worker'},model:'mock',cwd:s.cwd}:{turn:{id:'r1'}};};
  await host.begin(goal);
  s.paused=false;
  const [task]=s.tasks;
  assert.ok(task);return {s,task,calls,host,store};
}
for(const phase of ['reserved','prepared','submitted']){
  test('losing the '+phase+' checkpoint cannot send a model request that recovery would repeat',async()=>{
    for(const loss of [false,undefined,'throw']){
      const {s,task,calls,host,store}=await fixture();
      let failed=false;
      const write=store.write.bind(store);
      store.write=()=>{
        if(task.requestState!==phase)return write();
        failed=true;
        if(loss==='throw')throw Error('private log detail');
        return loss;
      };
      assert.ok(host.dispatch.reserve(task));
      await host.launch(task);
      assert.ok(failed);
      assert.equal(calls.includes('turn/start'),false);
      assert.equal(calls.length,phase==='reserved'?0:1);
      assert.equal(task.status,'failed');assert.ok(s.paused);
      assert.doesNotMatch(task.error,/private log detail/);
      checkLedger(store.last);
      recover(store.last);
      assert.notEqual(store.last.tasks[0].status,'running');
    }
  });
}
test('a successful submit persists its identity before the request and cannot be replayed',async()=>{
  const {task,host,store,calls}=await fixture();
  assert.ok(host.dispatch.reserve(task));
  await host.launch(task);
  assert.deepEqual(calls,['thread/start','turn/start']);
  checkLedger(store.last);assert.equal(store.last.tasks[0].requestState,'submitted');
  recover(store.last);assert.equal(store.last.tasks[0].status,'stopped');
});
for(const inline of [true,false])test('lost durable reservation blocks '+(inline?'inline':'separate')+' letter before delivery',async()=>{
  const {s,task,host,store,calls}=await fixture();
  Object.assign(task,{thread:'worker',turn:'first',status:inline?'running':'done',result:'reply'});
  host.mailroom.threads.add(task.thread);
  const m={id:'m1',from:'@user',to:'owner',chain:'m1',depth:1,body:'follow up',status:'queued',created:1};
  s.messages.push(m);store.write=()=>false;
  host.mailroom.dispatch();
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[]);
  assert.equal(s.paused,true);assert.equal(m.status,'failed');
  assert.equal(host.mailroom.injections.size,0);assert.equal(host.mailroom.jobs.size,0);
});
test('a loss stops the rest of this batch, including a delayed fresh thread',async()=>{
  const {s,task,host,store,calls}=await fixture();
  Object.assign(task,{thread:'old',turn:'first',status:'done',result:'reply'});
  let restore;
  host.startThread=async()=>new Promise(resolve=>{restore=resolve;});
  const m={id:'m1',from:'@user',to:'owner',chain:'m1',depth:1,body:'post',status:'queued',created:1};
  s.messages.push(m);
  host.mailroom.dispatch();
  assert.equal(m.status,'delivering');
  store.write=()=>false;
  restore({thread:{id:'new'},model:'mock'});
  await new Promise(done=>setImmediate(done));
  assert.equal(m.status,'failed');assert.equal(s.paused,true);
  assert.deepEqual(calls,[]);assert.equal(host.mailroom.jobs.size,0);
});
test('a failed first save does not dispatch a second ready recipient in the same tick',async()=>{
  const {s,host,store,calls}=await fixture();
  for(const t of s.tasks){
    Object.assign(t,{thread:t.id,turn:t.id+'-old',status:'done',result:'ready'});
    host.mailroom.threads.add(t.id);
    s.messages.push({id:t.id,from:'@user',to:t.id,chain:t.id,depth:1,body:'hi',status:'queued',created:1});
  }
  let attempt=0;
  store.write=()=>++attempt>1;
  host.mailroom.dispatch();
  await new Promise(done=>setImmediate(done));
  assert.equal(s.paused,true);
  assert.equal(s.messages[1].status,'queued');assert.equal(attempt,1);
  assert.deepEqual(calls,[]);
});

for(const why of ['pause','budget','cooldown','parallel']){
  test('a '+why+' during a primary thread handshake cannot send the reserved request',async()=>{
    const {host,task,s,calls}=await fixture();
    s.turnsUsed=1;
    if(why==='parallel')s.parallelLimit=2;
    const open=host.startThread.bind(host);
    host.startThread=async(...args)=>{
      const r=await open(...args);
      if(why==='pause')s.paused=true;
      if(why==='budget')s.turnBudget=1;
      if(why==='cooldown')s.cooldownUntil=Date.now()+60000;
      if(why==='parallel'){s.parallelLimit=1;host.mailroom.jobs.set('inflight',{turn:'other',m:{status:'delivering'}});}
      return r;
    };
    assert.ok(host.dispatch.reserve(task));
    await host.launch(task);
    assert.deepEqual(calls,['thread/start']);
    assert.ok(!task.turn&&task.requestState!=='submitted');
    assert.ok(['queued','failed'].includes(task.status));
  });
}
test('a restored reply thread cannot submit a letter while paused',async()=>{
  const {host,task,s,calls}=await fixture();
  Object.assign(task,{thread:'previous',turn:'t1',status:'done',result:'retained'});
  host.startThread=async()=>{s.paused=true;return {thread:{id:'restored'},model:'mock'};};
  const m={id:'resume',from:'@user',to:'owner',chain:'resume',depth:1,body:'once',status:'queued',created:1};
  s.messages.push(m);host.mailroom.dispatch();
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[]);
  assert.ok(!m.turn&&!m.deliveredAt);
  assert.equal(host.mailroom.jobs.size,0);
  assert.equal(task.result,'retained');
});
test('a pending worker gives back one slot on pause and only the resumed launch is submitted',async()=>{
  const {host,s,calls,task,store}=await fixture();
  const open=host.startThread.bind(host);
  host.startThread=async(...args)=>{const r=await open(...args);s.paused=true;return r;};
  assert.ok(host.dispatch.reserve(task));await host.launch(task);
  assert.equal(task.status,'queued');assert.equal(s.turnsUsed,0);checkLedger(store.last);
  host.startThread=open;
  await host.action({op:'pause',value:false});await new Promise(done=>setImmediate(done));
  assert.equal(task.status,'running');assert.equal(s.turnsUsed,1);
  assert.deepEqual(calls,['thread/start','thread/start','turn/start']);checkLedger(store.last);
});
test('the late response for an abandoned start cannot claim its replacement',async()=>{
  const {host,s,calls,task}=await fixture();
  const wait=[];
  host.startThread=()=>new Promise(resolve=>wait.push(resolve));
  assert.ok(host.dispatch.reserve(task));const previous=host.launch(task);
  task.status='queued';assert.ok(host.dispatch.reserve(task));const next=host.launch(task);
  wait[0]({thread:{id:'old'},model:'mock'});await previous;
  assert.deepEqual(calls,[]);assert.equal(task.status,'starting');
  wait[1]({thread:{id:'new'},model:'mock'});await next;
  assert.deepEqual(calls,['turn/start']);assert.equal(s.tasks[0].thread,'new');
});
test('a restored letter waits on the original queue without consuming a turn, then only sends once',async()=>{
  const {host,s,calls,task,store}=await fixture();
  Object.assign(task,{thread:'old',turn:'done',status:'done',result:'original'});
  let count=0;
  host.startThread=async()=>{s.paused=++count===1;return {thread:{id:'restored'+count},model:'mock'};};
  const m={id:'original',from:'@user',to:'owner',chain:'original',depth:1,body:'question',status:'queued',created:1};
  s.messages.push(m);host.mailroom.dispatch();
  await new Promise(done=>setImmediate(done));
  assert.equal(s.turnsUsed,0);assert.equal(m.status,'queued');checkLedger(store.last);
  s.paused=false;host.mailroom.dispatch();await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,['turn/start']);assert.equal(s.turnsUsed,1);
  assert.equal(m.thread,'restored2');assert.equal(task.result,'original');checkLedger(store.last);
});
test('an already paused explicit start still observes a fresh user pause during setup',async()=>{
  const {host,s,calls,task}=await fixture();
  s.paused=true;
  host.startThread=async()=>{
    await host.action({op:'pause',value:true});
    return {thread:{id:'manual'},model:'mock'};
  };
  await host.launch(task);
  assert.equal(task.status,'failed');assert.equal(task.turn,null);
  assert.match(task.error,/暂停/);assert.deepEqual(calls,[]);
});
test('a smaller budget protects other reserved work and does not replay a submitted turn',async()=>{
  const {host,s,calls,task,store}=await fixture();
  const initial=host.startThread.bind(host);
  s.turnsUsed=1;s.turnBudget=2;
  host.startThread=async(...args)=>{const r=await initial(...args);s.turnBudget=1;return r;};
  assert.ok(host.dispatch.reserve(task));await host.launch(task);
  assert.equal(s.turnsUsed,1);assert.equal(task.status,'queued');checkLedger(store.last);
  host.tick();await new Promise(done=>setImmediate(done));assert.deepEqual(calls,['thread/start']);
  host.startThread=initial;
  await host.action({op:'limits',turnBudget:2});await new Promise(done=>setImmediate(done));
  assert.equal(s.turnsUsed,2);assert.equal(task.requestState,'submitted');
  for(const value of [true,false])await host.action({op:'pause',value});
  assert.equal(calls.filter(x=>x==='turn/start').length,1);
});

async function withEmptyThread(){
  const f=await fixture(),{store,task,host}=f;
  const write=store.write.bind(store);
  store.write=()=>{
    const saved=write();
    if(task.requestState==='prepared')store.empty=structuredClone(store.last);
    return saved;
  };
  assert.ok(host.dispatch.reserve(task));
  await host.launch(task);
  assert.ok(store.empty,'missing confirmation of the empty thread');
  return {...f,snapshot:store.empty};
}
test('restart after thread allocation and before submission safely restores the slot once',async()=>{
  const {snapshot,store}=await withEmptyThread(),s=snapshot;
  const ledger=new Ledger(s),w=s.tasks[0];assert.equal(w.thread,'worker');
  assert.ok(!w.turn&&!s.usage?.missing);assert.equal(s.turnsUsed,1);
  s.paused=true;ledger.commit();
  assert.equal(recover(s).length,1);
  assert.equal(w.status,'queued');assert.equal(s.turnsUsed,0);assert.equal(s.paused,true);
  assert.ok(!w.thread&&!w.turn&&!w.requestState&&!w.prepared);
  assert.equal(w.restorations[0].reason,'empty-thread');
  assert.equal(JSON.stringify(w.restorations).includes('Report total'),false);
  ledger.commit();checkLedger(s);assert.equal(recover(s).length,0);
  const sent=store.last;assert.equal(sent.tasks[0].requestState,'submitted');
  assert.equal(sent.tasks[0].prepared,undefined);
  recover(sent);assert.equal(sent.tasks[0].status,'stopped');assert.equal(sent.turnsUsed,1);
});
test('recovery never invents an empty-thread receipt or overrides changed inputs and authority',async()=>{
  const {snapshot}=await withEmptyThread();
  for(const mutate of [
    (s,t)=>delete t.prepared,(s,t)=>t.thread='unowned',(s,t)=>t.turn='active',(s,t)=>t.instruction='different',
    (s,t)=>t.stopRequested=true,(s,t)=>s.maxReworks=0,(s,t)=>s.turnsUsed=0,
    (s,t)=>s.operationLog=[{id:'a',member:t.id,status:'submitted'}],
    (s,t)=>s.messages=[{id:'a',from:t.id,status:'delivered'}],
    (s,t)=>t.primaryOperations=[{id:'something'}],(s,t)=>t.continuation={},
    (s,t)=>t.restorations=[{reason:'a'},{reason:'b'}],
    (s,t)=>s.projectReview={workflow:{singlePass:true}},
  ]){
    const c=structuredClone(snapshot);const l=new Ledger(c);mutate(c,c.tasks[0]);l.commit();
    const before=c.turnsUsed;
    recover(c);assert.equal(c.tasks[0].status,'stopped',String(mutate));assert.equal(c.turnsUsed,before);
  }
  const forged=structuredClone(snapshot);forged.tasks[0].prepared.stamp='forged';
  assert.throws(()=>recover(forged));
});
test('transient thread setup failure can be replaced before request, without charging an extra model turn',async()=>{
  const {s,host,task,calls}=await fixture();s.turnBudget=1;
  let tries=0;
  host.api.call=async(method)=>{
    calls.push(method);
    if(method==='turn/start')return {turn:{id:'actual'}};
    if(!tries++)throw Object.assign(Error('private detail'),{code:'ECONNRESET'});
    return {thread:{id:'second'},model:'mock',cwd:s.cwd};
  };
  assert.ok(host.dispatch.reserve(task));await host.launch(task);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['thread/start','thread/start','turn/start']);
  assert.equal(s.turnsUsed,1);assert.equal(task.turn,'actual');
  assert.equal(task.restorations[0].reason,'setup-failed');
  assert.doesNotMatch(JSON.stringify(task.restorations),/private detail/);
});
test('transport replacement cannot loop or retry a submitted request or a denied grant',async()=>{
  for(const [phase,code,count]of [['thread/start','ECONNRESET',3],['turn/start','ECONNRESET',1],['thread/start','EACCES',1]]){
    const {s,host,task,calls}=await fixture();s.maxReworks=2;
    host.api.call=async(method)=>{
      calls.push(method);
      if(method===phase)throw Object.assign(Error('refused'),{code});
      return {thread:{id:'first'},model:'mock',cwd:s.cwd};
    };
    assert.ok(host.dispatch.reserve(task));await host.launch(task);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.filter(x=>x===phase).length,count);
    assert.equal(task.status,'failed');assert.equal(s.turnsUsed,1);
    assert.equal((task.restorations||[]).length,count-1);
  }
});
test('ledger replay preserves recovery and distinguishes repaired completion from first pass',async()=>{
 const {s,host,task,store}=await fixture();
 task.status='done';task.turn='first';task.thread='worker';
 const v=s.tasks[1];Object.assign(v,{status:'done',turn:'check',thread:'review',checkEvidence:{commands:[]},verdict:{turn:'check',kind:'pass',evidence:[{kind:'pass'}]}});
 store.write();assert.equal(s.ledger.summary.state,'passed');assert.equal(s.ledger.summary.outcome,'first-pass');
 task.restorations=[{reason:'empty-thread',at:20}];
 store.write();assert.equal(s.ledger.summary.outcome,'recovered');assert.equal(s.ledger.summary.recovery.restored,1);
 s.projectAudit={state:'passed',corrections:[{owner:task.id}],history:[{conflict:'evidence'}]};
 task.reworkCount=1;store.write();
 assert.equal(s.ledger.summary.outcome,'recovered');assert.equal(s.ledger.summary.recovery.reworks,1);
 assert.equal(s.ledger.summary.recovery.disputes,1);checkLedger(s);
 const replay=structuredClone(s);replay.ledger.summary.outcome='first-pass';
 assert.throws(()=>checkLedger(replay));
 v.status='failed';store.write();assert.equal(s.ledger.summary.outcome,'needs-attention');
});
test('transport identifies a thread allocation timeout without treating it as a model reply',async()=>{
 const {Codex}=await import('../skills/codex-swarm/scripts/transport.mjs');
 const transport={sequence:0,pending:new Map(),write(){}};
 const timer=globalThis.setTimeout;let fire,request;
 try{
  globalThis.setTimeout=fn=>{fire=fn;return 1;};
  request=Codex.prototype.call.call(transport,'thread/start',{});
 }finally{globalThis.setTimeout=timer;}
 fire();await assert.rejects(request,{code:'ETIMEDOUT',method:'thread/start'});
 assert.equal(transport.pending.size,0);
});
