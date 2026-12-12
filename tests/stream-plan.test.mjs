import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../scripts/engine.mjs';

const wait=()=>new Promise(resolve=>setImmediate(resolve));
const task=(id,overrides={})=>({id,title:'查 '+id,role:'scout',assignment:'worker',
  instruction:'核对 '+id+' 的 "标题" 和 }], "tasks": [ 这些字符。',model:'test',effort:'low',workspace:'read-only',dependencies:[],...overrides});
const group={title:'校验',instruction:'只对本项的编号求和',role:'worker',model:'test',effort:'low',ids:['a','b','c']};
const plan=(tasks,batches=[])=>JSON.stringify({title:'只读实验',batches,tasks});
async function start(fields={}){
  const api=new EventEmitter(),calls=[];
  api.call=async(method,p)=>{
    const n=calls.push({method,p});
    return {thread:{id:'th'+n},turn:{id:'tu'+n},model:p.model};
  };
  const s={cwd:'.',mode:'read-only',version:0,tasks:[],connection:'ready',models:[{id:'test',efforts:['low']}],...fields};
  const h=new Swarm(api,s,()=>{});
  await h.begin('a、b、c 各自求和');
  const q=s.planner;
  const send=(t,method,body)=>api.emit('notice',method,{threadId:t.thread,turnId:t.turn,...body});
  const begin=(phase='final_answer')=>send(q,'item/started',{item:{type:'agentMessage',phase,id:'answer'}});
  const delta=text=>send(q,'item/agentMessage/delta',{itemId:'answer',delta:text});
  function finish(t,text,status='completed'){
    if(text!=null)send(t,'item/completed',{item:{type:'agentMessage',id:'answer',text}});
    send(t,'turn/completed',{turn:{id:t.turn,status}});
  }
  begin();
  return {s,h,q,api,calls,begin,delta,finish};
}
test('a sealed read-only root starts before plan completion, survives reconciliation and feeds downstream once',async()=>{
  const {s,q,calls,delta,finish}=await start({mode:'workspace-write'});
  const a=task('a'),write=task('write',{workspace:'inherit'}),tree=task('tree',{workspace:'worktree'}),b=task('b',{dependencies:['a']});
  const first='{"title":"计划","batches":[],"tasks":['+JSON.stringify(a);
  for(const c of first.slice(0,-1))delta(c);
  assert.equal(s.tasks.length,0);
  delta('}');await wait();
  assert.equal(s.tasks[0]?.status,'running');assert.equal(q.status,'running');
  assert.equal(calls.at(-2).p.sandbox,'read-only');
  const early=s.tasks[0];
  finish(early,'上游已完成');
  const tail=','+[write,tree,b].map(t=>JSON.stringify(t)).join(',')+']}';
  delta(tail);await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['a']);
  finish(q,first+tail);await wait();
  assert.equal(s.tasks[0],early);assert.equal(early.status,'done');
  assert.equal(s.timeline.filter(e=>e.kind==='assign'&&e.agent.id==='a').length,1);
  assert.ok(calls.some(c=>c.p.input?.[0].text.includes('上游已完成')));
});
test('one shared template streams whole input identifiers, supports split/escaped strings and late full fallback',async()=>{
  const {s,q,calls,delta,finish}=await start();
  assert.ok(calls[1].p.outputSchema.properties.batches);
  const text=plan([], [group]).replace('"a"','"\\u0061"');
  const i=text.indexOf('"b"');
  for(const c of text.slice(0,i))delta(c);
  await wait();assert.deepEqual(s.tasks.map(t=>t.id),['a']);
  assert.equal(s.tasks[0].status,'running');
  assert.match(s.tasks[0].instruction,/a/);
  delta(text.slice(i));await wait();
  assert.equal(s.tasks.length,3);assert.equal(s.turnsUsed,3);
  finish(q,text);await wait();
  assert.equal(q.status,'done');assert.equal(s.turnsUsed,3);
  const later=await start();later.finish(later.q,text);await wait();
  assert.equal(later.s.tasks.length,3);
});
test('pause, budget, concurrency and rate gates also apply to early workers',async()=>{
  const {s,h,q,delta,finish}=await start({parallelLimit:1,turnBudget:2});
  await h.action({op:'pause',value:true});
  const text=plan([task('a'),task('b'),task('c')]);
  delta(text);await wait();assert.equal(s.turnsUsed,0);
  await h.action({op:'pause',value:false});await wait();assert.equal(s.turnsUsed,1);
  h.dispatch.throttle({status:429});
  finish(s.tasks[0],'ok');assert.equal(s.turnsUsed,1);
  s.cooldownUntil=Date.now()-1;h.tick();await wait();assert.equal(s.turnsUsed,2);
  finish(s.tasks[1],'ok');finish(q,text);await wait();
  assert.equal(s.tasks[2].waiting.kind,'budget');assert.equal(s.turnsUsed,2);
});
test('no early work on commentary, incomplete or unauthorized batches; old plans still parse',async()=>{
  for(const bad of [{...group,workspace:'inherit'},{...group,dependencies:['x']},{...group,model:'invalid'},{...group,role:'queen'}]){
    const {s,q,delta,finish}=await start();
    const text=plan([task('later')],[bad]);delta(text);await wait();
    assert.equal(s.turnsUsed,0);
    finish(q,text);assert.equal(q.status,'failed');
  }
  const {q,s,begin,delta,finish}=await start();
  begin('commentary');delta(plan([task('bogus')]));assert.equal(s.turnsUsed,0);
  begin();delta('{"title":"only');assert.equal(s.turnsUsed,0);
  finish(q,JSON.stringify({title:'old',tasks:[task('real')]}));await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['real']);
});
test('invalid tail or changed assignment never releases writes or repeats an early launch',async()=>{
  for(const end of ['{',plan([task('a'),task('a')]),plan([task('a',{instruction:'变更'}),task('w',{workspace:'inherit'})]),plan([task('b',{dependencies:['missing']})])]){
    const {s,q,h,delta,finish}=await start({mode:'workspace-write'});
    delta(plan([task('a')]).slice(0,-2));await wait();
    assert.equal(s.turnsUsed,1);
    await assert.rejects(h.action({op:'remove',id:'a'}));
    finish(q,end);assert.equal(q.status,'failed');h.tick();await wait();
    assert.equal(s.turnsUsed,1);assert.deepEqual(s.tasks.map(t=>t.id),['a']);
    finish(s.tasks[0],'done');await wait();assert.equal(s.turnsUsed,1);
  }
});
test('interruption stops queued work and permits explicit replanning only after active reads settle',async()=>{
  const {s,h,q,delta,finish}=await start({parallelLimit:1});
  delta(plan([task('a'),task('b')]));await wait();assert.equal(s.turnsUsed,1);
  finish(q,null,'interrupted');
  await assert.rejects(h.action({op:'retry',id:'@plan'}));
  finish(s.tasks[0],'ok');await wait();
  assert.equal(s.turnsUsed,1);assert.equal(s.tasks[1].status,'stopped');
  await h.action({op:'retry',id:'@plan'});await wait();
  assert.equal(s.tasks.length,0);
  finish(q,plan([task('new')]));await wait();
  assert.equal(s.tasks[0].id,'new');assert.equal(s.turnsUsed,2);
});
test('worker finishing before the roster is complete can send to a future member once',async()=>{
  const {s,q,delta,finish}=await start();
  const all=plan([task('a'),task('b')]);
  delta(all.slice(0,all.indexOf('},{"id"')+1));await wait();
  assert.equal(s.tasks.length,1);
  finish(s.tasks[0],'@b 请核对');
  assert.equal(s.messages.length,0);
  finish(q,all);await wait();
  assert.deepEqual(s.messages.map(m=>m.to),['b']);
});
test('a completed task cannot flash a provisional result into the roster after a failed final plan',async()=>{
  const {s,q,h,delta,finish}=await start({parallelLimit:1});
  delta(plan([task('a'),task('b')]));await wait();
  finish(q,'{','failed');finish(s.tasks[0],'@b 待核查');
  assert.equal(s.messages.length,0);
  assert.equal(s.tasks[1].status,'stopped');
  const saved=JSON.parse(JSON.stringify(s));
  const restored=new Swarm(new EventEmitter(),saved,()=>{});
  restored.tick();assert.equal(saved.turnsUsed,1);
  await assert.rejects(h.action({op:'retry',id:'a'}));
});
test('late fragments from a different item cannot start a worker',async()=>{
  const {s,q,api,delta,finish}=await start();
  api.emit('notice','item/agentMessage/delta',{threadId:q.thread,turnId:q.turn,itemId:'old',delta:plan([task('old')]).slice(0,-2)});
  delta(',');await wait();assert.equal(s.turnsUsed,0);
  finish(q,plan([task('a')]));await wait();
  assert.equal(s.tasks[0].id,'a');
});
test('group expansion and individual tasks share a single membership ceiling',async()=>{
  const {s,q,delta,finish}=await start();
  const text=plan([task('extra')],[{...group,ids:Array.from({length:20},(_,i)=>'r'+i)}]);
  delta(text);finish(q,text);await wait();
  assert.equal(q.status,'failed');assert.equal(s.turnsUsed,0);
});
test('a later invalid plan prefix cannot unpause pending provisional work',async()=>{
  const {s,q,h,delta,finish}=await start({parallelLimit:1});
  const a=JSON.stringify(task('a')),b=JSON.stringify(task('b'));
  delta('{"title":"draft","batches":[],"tasks":['+a+','+b);
  await wait();assert.equal(s.turnsUsed,1);
  delta(','+a);
  finish(s.tasks[0],'done');await wait();
  assert.equal(s.turnsUsed,1);
  finish(q,null,'failed');h.tick();assert.equal(s.turnsUsed,1);
});
