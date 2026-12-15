import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

const context=vm.createContext({});
for(const f of ['mentions.cjs','retry.js','review-state.js','hive.js'])
  vm.runInContext(readFileSync(new URL('../skills/codex-swarm/scripts/'+f,import.meta.url),'utf8'),context);
const member=(id,status='done',dependencies=[],extra={})=>({
  id,title:'任务 '+id,status,dependencies,events:[],instruction:'private instructions',
  result:status==='done'?'private result':'',model:'test',...extra
});
const snapshot=(tasks,extra={})=>({tasks,messages:[],connection:'ready',...extra});
const preview=(s,id='a')=>structuredClone(context.retryPreview?.(s,id));
const ids=rows=>rows.map(t=>t.id);
function freeze(x){
  if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}
  return x;
}
const graph=()=>[
  member('end','done',['b','c']),member('c','queued',['a']),member('b','failed',['a']),
  member('independent','done',[],{handoffFrom:['a']}),member('a'),member('extra','stopped',['end'])
];

test('a diamond resets once per member, separately counts existing queue and ignores handoff-only links',()=>{
  const s=snapshot(graph(),{paused:true,turnBudget:9,turnsUsed:2});
  const original=structuredClone(s);
  const p=preview(freeze(s));
  assert.equal(p?.kind,'tasks');
  assert.equal(p.target.id,'a');
  assert.deepEqual(ids(p.direct),['c','b']);
  assert.deepEqual(ids(p.indirect),['end','extra']);
  assert.deepEqual([p.target,...p.direct,...p.indirect].filter(t=>t.clearsResult).map(t=>t.id),['a','end']);
  assert.deepEqual([p.queued,p.extraTurns,p.unaffected],[1,4,1]);
  assert.equal(p.blockers.length,0);
  assert.match(p.cautions.join(' '),/暂停/);
  assert.match(p.cautions.join(' '),/估算|各.*一轮/);
  assert.doesNotMatch(JSON.stringify(p),/private/);
  assert.deepEqual(preview(s),p);
  assert.deepEqual(s,original);
});

test('unchanged queued steps do not add turns, even if also reachable through a longer path',()=>{
  const p=preview(snapshot([member('a','failed'),member('b','queued',['a']),member('c','queued',['b','a'])]));
  assert.deepEqual(ids(p.direct),['b','c']);
  assert.deepEqual(p.indirect,[]);
  assert.equal(p.extraTurns,1);
  assert.equal(p.queued,2);
  assert.equal(p.unaffected,0);
});

test('starting, running and stopping descendants block a retry, but other workers do not',()=>{
  for(const status of ['starting','running','stopping']){
    const p=preview(snapshot([member('a'),member('b','done',['a']),member('c',status,['b']),member('d',status)]));
    assert.match(p.blockers.join(' '),/任务 c/);
    assert.equal(p.extraTurns,null);
    assert.equal(p.unaffected,1);
    assert.doesNotMatch(p.blockers.join(' '),/任务 d/);
    assert.equal(preview(snapshot([member('a'),member('d',status)])).extraTurns,1);
  }
});

const letter=(id,from,to,status,chain=id)=>({id,from,to,chain,status,body:'private letter'});
test('in-flight chain replies block even between outsiders, already superseded chains and unrelated mail do not',()=>{
  const mail=[letter('one','b','x','handled'),letter('two','x','y','delivering','one')];
  const s=snapshot([member('a'),member('b','done',['a']),member('x'),member('y')],{messages:mail});
  assert.match(preview(s).blockers.join(' '),/留言/);
  assert.equal(preview(s).extraTurns,null);
  mail[0].status='superseded';
  assert.deepEqual(preview(s).blockers,[]);
  mail.push(letter('three','x','a','delivering'));
  assert.match(preview(s).blockers.join(' '),/留言/);
  assert.doesNotMatch(JSON.stringify(preview(s)),/private/);
});

test('no confident prediction on invalid snapshots, orphaned edges, cycles or a stale selection',()=>{
  for(const s of [null,{},snapshot([]),snapshot([member('b')]),snapshot([member('a'),member('a')]),
      snapshot([member('a','done',['gone'])]),snapshot([member('a','done',['b']),member('b','done',['a'])]),
      snapshot([member('a','mystery')]),snapshot([member('a','done',null)]),snapshot([member('a'),null])]){
    const p=preview(s);
    assert.equal(p.kind,'unknown');
    assert.ok(p.blockers.length);
    assert.equal(p.extraTurns,null);
    assert.equal(p.unaffected,null);
  }
  for(const s of [snapshot([member('a','queued')]),snapshot([member('a')],{viewOnly:true}),
      snapshot([member('a')],{planner:member('@plan','running',[],{streaming:true})})]){
    assert.ok(preview(s).blockers.length);
    assert.equal(preview(s).extraTurns,null);
  }
});

test('replanning is not an ordinary worker retry and never predicts the future roster',()=>{
  const planner=member('@plan','failed',[],{streaming:true});
  const s=snapshot([member('a'),member('b','running')],{planner});
  let p=preview(s,'@plan');
  assert.equal(p.kind,'plan');
  assert.equal(p.extraTurns,null);
  assert.deepEqual(ids(p.retired),['a','b']);
  assert.match(p.blockers.join(' '),/任务 b/);
  s.tasks[1].status='stopped';
  assert.deepEqual(preview(s,'@plan').blockers,[]);
  planner.streaming=false;
  assert.match(preview(s,'@plan').blockers.join(' '),/已有执行计划/);
  assert.equal(preview(snapshot([],{planner}),'@plan').extraTurns,null);
});

test('states outside the panel are not certified, budget and review side effects are visible',()=>{
  const s=snapshot([member('a','done',[],{worktree:{pendingFiles:0}}),member('v','done',['a'],{reviewOf:'a'})],
      {turnBudget:1,turnsUsed:1,paused:true,connection:'offline'});
  const p=preview(s);
  assert.match(p.cautions.join(' '),/工作树/);
  assert.match(p.cautions.join(' '),/预算|轮次上限/);
  assert.match(p.cautions.join(' '),/连接/);
  assert.equal(p.extraTurns,null);
  assert.match(preview(s,'v').cautions.join(' '),/验收/);
  s.tasks[0].worktreeDiscarded=true;
  assert.ok(preview(s,'v').blockers.length);
  const unverified=preview({tasks:[member('a')]});
  assert.match(unverified.cautions.join(' '),/留言/);
  assert.equal(unverified.extraTurns,null);
});

function paused(tasks){
  const api=new EventEmitter(),calls=[];
  api.call=async name=>{calls.push(name);throw Error('unexpected dispatch')};
  const s=snapshot(tasks,{goal:'核对',title:'试用',cwd:'.',models:[{id:'test'}],paused:true,
    mode:'read-only',timeline:[],version:1,turnsUsed:3,turnBudget:15});
  const engine=new Swarm(api,s,()=>{});
  return {engine,s,calls};
}

test('read-only forecast matches a real paused retry including message invalidation and retained inbound mail',async()=>{
  const {engine,s,calls}=paused(graph());
  s.messages.push(letter('one','b','independent','handled'),letter('two','independent','a','queued'),
    letter('three','independent','a','failed'),letter('four','independent','a','queued','one'));
  const before=structuredClone(s);
  const p=preview(s);
  assert.deepEqual(s,before);
  assert.deepEqual(p.messages,{superseded:3,retained:1});
  await engine.action({op:'retry',id:'a'});
  const reset=s.timeline.filter(e=>e.kind==='retry').map(e=>e.agent.id).sort();
  assert.deepEqual(ids([p.target,...p.direct,...p.indirect]).sort(),reset);
  assert.deepEqual(s.messages.map(m=>m.status),['superseded','queued','superseded','superseded']);
  assert.equal(s.tasks.find(t=>t.id==='independent').result,'private result');
  assert.ok(s.tasks.filter(t=>reset.includes(t.id)).every(t=>t.status==='queued'&&!t.result));
  assert.deepEqual([s.paused,s.turnsUsed,s.turnBudget,calls],[true,3,15,[]]);
});

test('reported dependency and chain blockers agree with the executing engine',async()=>{
  for(const busy of [true,false]){
    const {engine,s,calls}=paused([member('a'),member('b',busy?'running':'done',['a']),member('x'),member('y')]);
    if(!busy)s.messages.push(letter('one','b','x','handled'),letter('two','x','y','delivering','one'));
    const p=preview(s);
    assert.ok(p.blockers.length);
    await assert.rejects(engine.action({op:'retry',id:'a'}),busy?/下游任务/:/留言/);
    assert.deepEqual(calls,[]);
  }
});

test('all 64 ordered four-member dependency graphs and four targets match paused engine resets',async()=>{
  const names=['w','x','y','z'];
  let compared=0;
  for(let mask=0;mask<64;mask++)for(const key of names){
    let bit=0;
    const tasks=names.map((id,i)=>member(id,'done',names.slice(0,i).filter(()=>(mask&(1<<bit++))!==0)));
    const {engine,s,calls}=paused(tasks.reverse());
    const p=preview(s,key);
    await engine.action({op:'retry',id:key});
    const actual=s.timeline.filter(e=>e.kind==='retry').map(e=>e.agent.id).sort();
    // Independent oracle: follow each member's inputs back to the chosen root.
    const uses=t=>t.id===key||t.dependencies.some(d=>uses(tasks.find(x=>x.id===d)));
    const expected=ids(tasks.filter(uses)).sort();
    assert.deepEqual(actual,expected);
    assert.deepEqual(ids([p.target,...p.direct,...p.indirect]).sort(),expected);
    assert.equal(p.extraTurns,actual.length);
    assert.equal(p.unaffected,4-actual.length);
    assert.deepEqual(calls,[]);
    compared++;
  }
  assert.equal(compared,256);
});

test('remaining budget accounts for unrelated review reservations and rechecks that lose their reservation',()=>{
  const s=snapshot([member('a'),member('v','queued',[],{recheckReserved:true})],{turnBudget:4,turnsUsed:3});
  assert.equal(preview(s).extraTurns,null);
  assert.match(preview(s).cautions.join(' '),/预算/);
  s.turnBudget=5;
  assert.equal(preview(s).extraTurns,1);
  s.tasks[1].dependencies=['a'];
  assert.equal(preview(s).extraTurns,1);
  assert.match(preview(s).cautions.join(' '),/预留/);
});

test('outside prerequisites and discarded reviews should not imply a clean restart or automatic redelivery',()=>{
  const s=snapshot([member('a','failed',['z'],{verdict:{kind:'fail'}}),member('z','stopped')],{
    messages:[letter('one','a','z','failed'),letter('two','z','a','delivered')]
  });
  const p=preview(s);
  assert.equal(p.target.clearsReview,true);
  assert.match(p.cautions.join(' '),/任务 z/);
  assert.match(p.cautions.join(' '),/未确认|回执/);
  assert.equal(p.extraTurns,null);
  assert.equal(p.unaffected,1);
});

test('snapshot age may prevent checks; never pass through unknown data or promise dispatch',()=>{
  const closed=snapshot([member('a')],{paused:true,pausedBeforeClose:false});
  assert.match(preview(closed).cautions.join(' '),/恢复/);
  const dirty=snapshot([member('a','done',[],{worktree:{pendingFiles:2}})]);
  assert.equal(preview(dirty).extraTurns,null);
  assert.match(preview(dirty).cautions.join(' '),/任务 a/);
  const incomplete=snapshot([member('a')],{messages:[{status:'delivering',body:'private'}]});
  assert.equal(preview(incomplete).messages,null);
  const malformed=snapshot([member('a')],{turnBudget:'unknown',turnsUsed:1});
  assert.equal(preview(malformed).extraTurns,null);
});

test('a blocker names the affected ID when two tasks share a title',()=>{
  const s=snapshot([member('a'),member('b','running',['a'],{title:'同名'}),
    member('c','done',['a'],{title:'同名'})]);
  assert.match(preview(s).blockers.join(' '),/@b\b/);
  assert.doesNotMatch(preview(s).blockers.join(' '),/@c\b/);
  const plan=member('@plan','failed',[],{streaming:true});
  assert.match(preview({...s,planner:plan},'@plan').blockers.join(' '),/@b\b/);
});

test('a sleeping backend and incomplete progress cannot promise an exact turn count',()=>{
  const s=snapshot([member('a'),member('b','queued',['a'])],{connection:'idle'});
  assert.equal(preview(s).extraTurns,null);
  assert.match(preview(s).cautions.join(' '),/休眠/);
  assert.deepEqual(ids(preview(s).direct),['b']);
  s.connection='ready';
  assert.equal(preview(s).extraTurns,1);
  s.messages=[{id:'one',from:'a',to:'b'}];
  assert.equal(preview(s).extraTurns,null);
  assert.equal(preview(s).messages,null);
});

test('a newly active hop after preview blocks retry without consuming a reservation',async()=>{
  const {engine,s,calls}=paused([member('a'),member('b','queued',['a'],{recheckReserved:true}),
    member('x'),member('y'),member('v','queued',[],{recheckReserved:true})]);
  s.turnBudget=6;
  s.messages.push(letter('old','a','x','handled'),letter('fresh','y','a','queued'));
  const p=preview(s);
  assert.deepEqual(p.blockers,[]);
  assert.deepEqual(ids(p.direct),['b']);
  assert.equal(p.extraTurns,1);
  assert.deepEqual(p.messages,{superseded:1,retained:1});
  s.messages.push(letter('hop','x','y','delivering','old'));
  const before=structuredClone(s);
  await assert.rejects(engine.action({op:'retry',id:'a'}),/留言/);
  assert.deepEqual(s,before);
  s.messages[2].status='handled';
  await engine.action({op:'retry',id:'a'});
  assert.deepEqual(s.timeline.filter(e=>e.kind==='retry').map(e=>e.agent.id).sort(),['a','b']);
  assert.deepEqual(s.messages.map(m=>m.status),['superseded','queued','superseded']);
  assert.deepEqual(ids(s.tasks.filter(t=>t.recheckReserved)),['v']);
  assert.deepEqual([engine.dispatch.available(),s.turnsUsed,calls],[2,3,[]]);
});

test('retry clears obsolete stalls, command evidence and thread ownership only for reset members',async()=>{
  const prior={stalled:true,lastActivityAt:10,thread:'worker',mailThread:'reply',checkEvidence:{commands:[]},
    verdict:{kind:'blocked'},mailModel:'old',recheckReserved:true};
  const {engine,s}=paused([member('a','failed',[],prior),member('b','queued',['a'],{stalled:true}),
    member('x','queued',[],{recheckReserved:true})]);
  for(const id of ['worker','reply','other'])engine.mailroom.threads.add(id);
  await engine.action({op:'retry',id:'a'});
  const [a,b,x]=s.tasks;
  assert.ok(!a.stalled&&!b.stalled);
  assert.equal(a.lastActivityAt,undefined);
  assert.ok(!a.verdict&&!a.checkEvidence&&!a.mailModel&&!a.recheckReserved);
  assert.deepEqual([...engine.mailroom.threads],['other']);
  assert.ok(x.recheckReserved);
});

test('preview does not promise a turn when an outside check finished but returned its input',()=>{
  const p=preview(snapshot([member('a','stopped',['v']),
    member('v','done',[],{checkKind:'workspace',verdict:{kind:'return'}})]));
  assert.equal(p.extraTurns,null);
  assert.match(p.cautions.join(' '),/@v/);
});

test('retry rejects a dependency cycle introduced after preview before touching mail or threads',async()=>{
  const {engine,s,calls}=paused([member('a'),member('b','done',['a'])]);
  s.messages.push(letter('one','a','b','handled'));
  assert.equal(preview(s).extraTurns,2);
  s.tasks[0].dependencies=['b'];
  const before=structuredClone(s);
  await assert.rejects(engine.action({op:'retry',id:'a'}),/依赖/);
  assert.deepEqual(s,before);
  assert.deepEqual(calls,[]);
});

test('legacy chain IDs and queued external mail keep their original direction on retry',async()=>{
  const {engine,s}=paused([member('a'),member('x'),member('y')]);
  const start=letter('first','a','x','delivered');
  delete start.chain;
  s.messages.push(start,letter('forward','x','y','queued','first'),letter('keep','x','a','queued'),
    letter('already','x','a','superseded'),letter('outside','y','x','handled','keep'));
  assert.deepEqual(preview(s).messages,{superseded:2,retained:1});
  await engine.action({op:'retry',id:'a'});
  assert.deepEqual(s.messages.map(m=>m.status),['superseded','superseded','queued','superseded','handled']);
});

test('an outside consumer of a sibling review prevents reusing the old group',async()=>{
  const {engine,s}=paused([member('writer'),member('a','done',['writer'],{reviewOf:'writer'}),
    member('peer','done',['writer'],{reviewOf:'writer'}),member('later','done',['peer'])]);
  assert.ok(preview(s).blockers.length);
  const before=structuredClone(s);
  await assert.rejects(engine.action({op:'retry',id:'a'}),/下游/);
  assert.deepEqual(s,before);
});

test('replanning keeps the partial roster while a worker-to-worker letter is in flight',async()=>{
  const {engine,s,calls}=paused([member('x'),member('y')]);
  s.planner=member('@plan','failed',[],{streaming:true});
  s.messages.push(letter('hop','x','y','delivering'));
  assert.match(preview(s,'@plan').blockers.join(' '),/留言/);
  const before=structuredClone(s);
  await assert.rejects(engine.action({op:'retry',id:'@plan'}),/留言/);
  assert.deepEqual(s,before);
  assert.deepEqual(calls,[]);
});

test('an orphaned reviewer cannot be retried without the original writer',async()=>{
  const {engine,s}=paused([member('a','failed',[],{reviewOf:'missing'})]);
  assert.equal(preview(s).kind,'unknown');
  const before=structuredClone(s);
  await assert.rejects(engine.action({op:'retry',id:'a'}),/验收/);
  assert.deepEqual(s,before);
});
