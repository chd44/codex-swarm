import {archivedTurn} from './fixtures/archived-turn.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

const wait=()=>new Promise(resolve=>setImmediate(resolve));
const task=(id,overrides={})=>({id,title:'查 '+id,role:'scout',assignment:'worker',
  instruction:'核对 '+id+' 的 "标题" 和 }], "tasks": [ 这些字符。',model:'test',effort:'low',workspace:'read-only',dependencies:[],...overrides});
const group={title:'校验',instruction:'只对本项的编号求和',role:'worker',model:'test',effort:'low',ids:['a','b','c']};
const plan=(tasks,batches=[])=>JSON.stringify({title:'只读实验',batches,tasks});
async function start(fields={},goal='a、b、c 各自求和'){
  const api=new EventEmitter(),calls=[];
  api.call=async(method,p)=>{
    const n=calls.push({method,p});
    return {thread:{id:'th'+n},turn:{id:'tu'+n},model:p.model};
  };
  const s={cwd:'.',mode:'read-only',version:0,tasks:[],connection:'ready',models:[{id:'test',efforts:['low']}],...fields};
  const h=new Swarm(api,s,()=>{});
  if(fields.taskContract||fields.routing||fields.planRepairLimit)await h.begin(goal);
  else await archivedTurn(h,goal);
  const q=s.planner;
  const send=(t,method,body)=>api.emit('notice',method,{threadId:t.thread,turnId:t.turn,...body});
  const begin=(phase='final_answer')=>send(q,'item/started',{item:{type:'agentMessage',phase,id:'answer'}});
  const delta=text=>send(q,'item/agentMessage/delta',{itemId:'answer',delta:text});
  function finish(t,text,status='completed'){
    if(text!=null)send(t,'item/completed',{item:{type:'agentMessage',id:'answer',phase:'final_answer',text}});
    send(t,'turn/completed',{turn:{id:t.turn,status}});
  }
  begin();
  function progress(t,text,id='progress'){
    const item={type:'agentMessage',phase:'commentary',id,text};
    send(t,'item/started',{item});send(t,'item/completed',{item});
  }
  return {s,h,q,api,calls,begin,delta,finish,progress};
}
test('a sealed read-only root starts before plan completion, survives reconciliation and feeds downstream once',async ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'swarm-stream-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',cwd,'-c','core.hooksPath=/dev/null',...args]);
  git('init','-q');
  git('-c','user.name=Swarm Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  const {s,q,calls,delta,finish}=await start({mode:'workspace-write',cwd,runDir:cwd});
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
  assert.deepEqual(s.tasks.slice(1).map(t=>[t.id,t.status]),[['write','running'],['tree','running'],['b','running']]);
  assert.ok(s.tasks[2].worktree?.path);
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
test('tasks before batches still release each complete ID without waiting for the next ID',async()=>{
  const {s,q,delta,finish}=await start();
  const tasks=[task('root'),task('child',{dependencies:['a']})];
  const text=JSON.stringify({title:'检查',tasks,batches:[group]}).replace('"ids":["a"','"ids":["\\u0061"');
  const at=text.indexOf(',"b"');
  for(const c of text.slice(0,at))delta(c);
  await wait();assert.deepEqual(s.tasks.map(t=>t.id),['root']);
  delta(',');await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['root','a']);
  const a=s.tasks[1];assert.equal(a.status,'running');
  delta(text.slice(at+1));await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['root','a','b','c']);
  finish(q,text);await wait();
  assert.equal(s.tasks[0],a);assert.equal(s.turnsUsed,4);
  assert.equal(s.tasks.find(t=>t.id==='child').waiting.kind,'dependency');
  finish(a,'完成');await wait();
  assert.equal(s.tasks.find(t=>t.id==='child').status,'running');
  assert.equal(s.turnsUsed,5);
});
test('IDs before batch metadata wait for the sealed template without disabling later early reads',async()=>{
  const {s,q,delta,finish}=await start();
  const text=plan([task('after')],[{ids:group.ids,...group}]);
  const split=text.indexOf(',"title"',text.indexOf('"ids"'));
  delta(text.slice(0,split));await wait();assert.equal(s.turnsUsed,0);
  delta(text.slice(split));await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),[...group.ids,'after']);
  finish(q,text);await wait();assert.equal(s.turnsUsed,4);
});
test('a prior batch never turns a task dependency delimiter into an early launch',async()=>{
  const {s,q,delta,finish}=await start();
  const text=plan([task('root')],[group]);
  delta(text.slice(0,-3));await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),group.ids);
  delta('}');await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),[...group.ids,'root']);
  finish(q,text);await wait();assert.equal(s.turnsUsed,4);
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
  assert.equal(s.turnsUsed,0);
  delta(plan([task('a'),task('b')]));await wait();assert.equal(s.turnsUsed,1);
  finish(q,null,'interrupted');
  await assert.rejects(h.action({op:'retry',id:'@plan'}));
  finish(s.tasks[0],'ok');await wait();
  assert.equal(s.turnsUsed,1);assert.equal(s.tasks[1].status,'stopped');
  await h.action({op:'retry',id:'@plan'});await wait();
  assert.equal(s.tasks.length,0);assert.equal(s.turnsUsed,1);assert.equal(q.status,'running');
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
for(const done of [false,true])test('early progress survives roster validation with sender '+(done?'finished':'still running'),async()=>{
  const {s,q,calls,delta,progress,finish}=await start({turnBudget:2});
  const full=plan([task('a'),task('b')]);
  delta(full);await wait();
  const [a,b]=s.tasks;
  progress(a,'@b 普通提及\n> 发送 @b 引用\n~~~\n发送 @b 示例\n~~~\n发送 @b 请核对');
  progress(a,'继续检查','more');
  if(done)finish(a,'检查结束');
  const steers=()=>calls.filter(c=>c.method==='turn/steer');
  assert.equal(q.status,'running');
  assert.deepEqual(steers().map(c=>c.p.expectedTurnId),[b.turn]);
  assert.deepEqual(s.messages.map(m=>m.body),['@b 请核对']);
  finish(q,full);await wait();
  assert.deepEqual(steers().map(c=>c.p.expectedTurnId),[b.turn]);
  assert.equal(s.messages[0].sourceTurn,a.turn);
  if(!done)finish(a,'发送 @b 请核对');
  finish(b,'回执 '+s.messages[0].id+' 核对完成');await wait();
  assert.deepEqual(s.messages.map(m=>[m.from,m.to,m.body,m.status,m.reply]),
    [['a','b','@b 请核对','handled','核对完成']]);
  assert.equal(s.turnsUsed,2);assert.equal(steers().length,1);
});
test('paused early sends resolve future recipients in order and deduplicate the final answer',async()=>{
  const {s,h,q,calls,delta,progress,finish}=await start();
  const full=plan([task('a'),task('b')]);
  delta(full.slice(0,full.indexOf('},{"id"')+1));await wait();
  const [a]=s.tasks;
  assert.equal(s.tasks.length,1);
  progress(a,'发送 @b 第一步\n发送 @unknown 不存在');
  progress(a,'发送 @b 第二步','more');
  finish(a,'发送 @b 第二步');
  await h.action({op:'pause',value:true});
  finish(q,full);await wait();
  assert.deepEqual(s.messages.map(m=>[m.body,m.status]),[['@b 第一步','queued'],['@b 第二步','queued']]);
  assert.equal(s.turnsUsed,1);
  await h.action({op:'pause',value:false});await wait();
  assert.deepEqual(calls.filter(c=>c.method==='turn/steer').map(c=>c.p.expectedTurnId),[s.tasks[1].turn,s.tasks[1].turn]);
  finish(s.tasks[1],s.messages.map(m=>'回执 '+m.id+' 收到').join('\n'));await wait();
  assert.deepEqual(s.messages.map(m=>m.status),['handled','handled']);
  assert.equal(s.turnsUsed,2);
});
test('unresolved sends never escape a changed, malformed or interrupted plan even if a retry reuses IDs',async()=>{
  for(const end of [plan([task('a',{instruction:'变更'}),task('b')]),'{',null]){
    const {s,h,q,calls,delta,progress,finish}=await start();
    const full=plan([task('a'),task('b')]);
    delta(full.slice(0,full.indexOf('},{"id"')+1));await wait();
    progress(s.tasks[0],'发送 @b 旧计划');
    finish(q,end,end?'completed':'interrupted');
    assert.equal(q.status,end?'failed':'stopped');
    progress(s.tasks[0],'发送 @b 旧任务还在运行','late');
    for(const t of s.tasks)finish(t,'结束');
    await h.action({op:'retry',id:'@plan'});await wait();
    finish(q,full);await wait();
    assert.equal(q.status,'done');assert.equal(s.messages.length,0);
    assert.equal(calls.filter(c=>c.method==='turn/steer').length,0);
  }
});
test('an early send to a finished worker waits for reply budget and blocks downstream until answered',async()=>{
  const {s,h,q,delta,progress,finish,calls}=await start({turnBudget:3});
  const full=plan([task('a'),task('b'),task('summary',{dependencies:['a']})]);
  delta(full);await wait();
  const [a,b]=s.tasks;
  finish(b,'初步结果');
  progress(a,'发送 @b 交叉检查');
  finish(a,'检查结束');
  assert.equal(s.turnsUsed,2);assert.equal(s.pendingProgress.length,1);
  await h.action({op:'limits',turnBudget:2});
  finish(q,full);await wait();
  const m=s.messages[0],summary=s.tasks[2];
  assert.equal(m.status,'queued');assert.equal(s.turnsUsed,2);
  await h.action({op:'limits',turnBudget:4});await wait();
  assert.equal(m.status,'delivering');assert.equal(s.turnsUsed,3);
  assert.equal(summary.waiting.kind,'mail');
  assert.equal(calls.some(c=>c.method==='turn/steer'),false);
  finish(m,'已复核');await wait();
  assert.equal(m.status,'handled');assert.equal(summary.status,'running');
  assert.equal(s.turnsUsed,4);assert.match(calls.at(-1).p.input[0].text,/已复核/);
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
test('a finished sender reaches a newly confirmed batch recipient before the rest of the plan exists',async()=>{
  const {s,q,delta,progress,finish,calls}=await start({turnBudget:2});
  const text=plan([],[group]),i=text.indexOf('"b"'),j=text.indexOf('"c"');
  delta(text.slice(0,i));await wait();
  const [a]=s.tasks;
  progress(a,'发送 @b 请复查');
  finish(a,'@b 请复查');
  assert.deepEqual(s.pendingProgress.map(m=>m.to),['b']);
  delta(text.slice(i,j));await wait();
  const b=s.tasks[1],m=s.messages[0];
  assert.equal(s.messages.length,1);assert.equal(m.turn,b.turn);
  assert.equal(m.accepted,true);assert.equal(m.acceptedDuringPlanning,true);
  assert.equal(s.pendingProgress.length,0);
  finish(b,'答复\n回执 '+m.id+' 已复查');await wait();
  assert.equal(q.status,'running');assert.equal(m.receipt,true);assert.equal(m.reply,'已复查');
  delta(text.slice(j));finish(q,text);await wait();
  assert.equal(s.turnsUsed,2);assert.equal(s.messages.length,1);
  assert.equal(calls.filter(c=>c.method==='turn/steer').length,1);
  assert.equal(b.result,'答复');
});
test('only a live, independent read-only peer gets the explicit send before commit',async()=>{
  const {s,q,delta,progress,finish,calls}=await start({mode:'workspace-write',turnBudget:2});
  const text=plan([task('a'),task('b'),task('w',{workspace:'inherit'}),task('d',{dependencies:['a']})]);
  delta(text);await wait();
  const [a,b]=s.tasks;
  progress(a,'发送 @w 修改\n发送 @d 等待\n发送 @coordinator 提醒\n发送 @b 快查\n发送 @later 未来');
  finish(a,'@b 另一个问题');await wait();
  assert.equal(q.status,'running');
  assert.deepEqual(s.messages.map(m=>[m.to,m.body,m.accepted]),[['b','@b 快查',true]]);
  assert.deepEqual(s.pendingProgress.map(m=>m.to),['w','d','@plan','later']);
  assert.equal(s.unsent.length,0);
  assert.equal(calls.filter(c=>c.method==='turn/steer').length,1);
  finish(q,text);await wait();
  assert.equal(s.messages.length,5);
  assert.deepEqual(s.unsent.map(x=>x.to),['later']);
  assert.equal(s.turnsUsed,2);
  assert.equal(s.messages.filter(m=>m.acceptedDuringPlanning).length,1);
});
test('mutual sends keep their chain and individual acknowledgements, including after commit',async()=>{
  const {s,q,delta,progress,finish}=await start();
  const text=plan([task('a'),task('b'),task('summary',{dependencies:['a','b']})]);
  delta(text);await wait();
  const [a,b]=s.tasks;
  progress(a,'发送 @b 甲');await wait();
  progress(b,'发送 @a 乙');await wait();
  assert.equal(s.messages.length,2);
  const [ab,ba]=s.messages;
  assert.ok(ab.chain);assert.equal(ba.chain,ab.chain);assert.equal(ba.depth,2);
  finish(a,'甲正文\n回执 '+ba.id+' 回乙');
  finish(b,'乙正文\n回执 '+ab.id+' 回甲');
  assert.deepEqual(s.messages.map(m=>m.reply),['回甲','回乙']);
  assert.equal(s.turnsUsed,2);
  finish(q,text);await wait();
  assert.equal(s.tasks[2].status,'running');
  assert.equal(s.turnsUsed,3);assert.equal(s.messages.length,2);
});
test('pause and invalid prefixes freeze early mail, even with both workers running',async()=>{
  for(const invalid of [false,true]){
    const {s,h,q,delta,progress,finish}=await start();
    const text=plan([task('a'),task('b')]);
    delta(text.slice(0,-2));await wait();
    await h.action({op:'pause',value:true});
    progress(s.tasks[0],'发送 @b 核对');
    assert.equal(s.messages.length,0);
    if(invalid)delta(','+JSON.stringify(task('a')));
    await h.action({op:'pause',value:false});await wait();
    assert.equal(s.messages.length,invalid?0:1);
    finish(q,invalid?null:text,invalid?'failed':'completed');
    assert.equal(s.unsent.length,invalid?1:0);
  }
});
test('an early letter survives a failed plan only as history and never reaches a reused ID',async()=>{
  const {s,h,q,delta,progress,finish,calls}=await start();
  const text=plan([task('a'),task('b')]);
  delta(text);await wait();
  const [a,b]=s.tasks;
  progress(a,'发送 @b 核对\n发送 @future 以后');await wait();
  assert.equal(s.messages.length,1);
  const m=s.messages[0];
  finish(q,plan([task('a'),task('b',{instruction:'另一个人'})]));
  assert.equal(q.status,'failed');
  progress(a,'发送 @b 迟到');
  finish(a,'结束');finish(b,'回执 '+m.id+' 原计划');await wait();
  assert.deepEqual(s.unsent.map(x=>x.body),['@future 以后','@b 迟到']);
  assert.equal(m.reply,'原计划');
  await h.action({op:'retry',id:'@plan'});
  finish(q,text);await wait();
  assert.equal(m.status,'superseded');assert.equal(s.messages.length,1);
  assert.equal(calls.filter(c=>c.method==='turn/steer').length,1);
  assert.equal(s.timeline.filter(x=>x.kind==='mailReply'&&x.mailId===m.id).length,1);
});

test('a replacement planner item or conflicting final text closes the early send window immediately',async()=>{
  for(const replace of ['item','text']){
    const {s,q,api,delta,progress,finish}=await start();
    const text=plan([task('a'),task('b')]);
    delta(text);await wait();
    const replacement=plan([task('a'),task('b',{instruction:'分工已变'})]);
    const item=replace==='item'?{type:'agentMessage',id:'new',phase:'final_answer'}:
      {type:'agentMessage',id:'answer',phase:'final_answer',text:replacement};
    api.emit('notice',replace==='item'?'item/started':'item/completed',{threadId:q.thread,turnId:q.turn,item});
    progress(s.tasks[0],'发送 @b 旧计划');await wait();
    assert.equal(s.messages.length,0);
    finish(q,null,'failed');assert.deepEqual(s.unsent.map(x=>x.body),['@b 旧计划']);
  }
});
test('15 early workers: ten sends reach five peers as they start, with one receipt per ID and no reply turns',async()=>{
  const {s,q,calls,delta,progress,finish}=await start({turnBudget:15});
  const ids=['s1','s2','s3','s4','s5','s6','s7','s8','s9','s10'];
  const targets=['r1','r2','r3','r4','r5'];
  const text=plan(targets.map(id=>task(id)),[{...group,ids}]);
  let offset=text.indexOf('{"id":"r1"');
  delta(text.slice(0,offset));await wait();
  assert.equal(s.tasks.length,10);
  for(const [i,t] of s.tasks.entries()){
    const line='发送 @'+targets[i%5]+' 校验 '+t.id;
    progress(t,line);finish(t,line);
  }
  assert.equal(s.pendingProgress.length,10);
  for(const [i,id] of targets.entries()){
    const next=i===4?text.length-2:text.indexOf('{"id":"'+targets[i+1]+'"');
    delta(text.slice(offset,next));offset=next;await wait();
    const recipient=s.tasks.find(t=>t.id===id);
    const inbox=s.messages.filter(m=>m.to===id);
    assert.deepEqual(inbox.map(m=>m.from),[ids[i],ids[i+5]]);
    assert.ok(inbox.every(m=>m.acceptedDuringPlanning&&m.turn===recipient.turn));
    finish(recipient,inbox.map(m=>'回执 '+m.id+' 收到 '+m.from).join('\n'));
    assert.equal(s.pendingProgress.length,8-i*2);
  }
  assert.equal(q.status,'running');assert.equal(s.turnsUsed,15);
  assert.equal(s.messages.filter(m=>m.receipt&&m.reply==='收到 '+m.from).length,10);
  delta(text.slice(offset));finish(q,text);await wait();
  assert.equal(q.status,'done');assert.equal(s.turnsUsed,15);
  assert.equal(calls.filter(c=>c.method==='turn/steer').length,10);
  assert.equal(s.messages.length,10);assert.equal(s.unsent.length,0);
});

const sender={title:'采样',role:'scout',assignment:'worker',instruction:'先寄出样本',model:'test',effort:'low'};
const receiver={title:'验收',role:'verifier',assignment:'verifier',instruction:'逐条核验',model:'test',effort:'low'};
const pair={sender,receiver,links:[{from:['a','b'],to:'c'}]};
const compact=(overrides={})=>JSON.stringify({title:'复核',common:'只交付相对路径',handoffs:[pair],batches:[],tasks:[],...overrides});

test('first complete handoff launches both sides while later addresses are still unknown',async()=>{
  const {s,q,delta,finish,progress,calls}=await start({mode:'workspace-write'});
  const text=compact({handoffs:[{...pair,links:[...pair.links,{from:['d'],to:'e'}]}]});
  const edge=text.indexOf('},{"from"')+1;
  delta(text.slice(0,edge-1));await wait();
  assert.equal(s.turnsUsed,0);
  delta('}');await wait();
  assert.equal(q.status,'running');
  assert.deepEqual(s.tasks.map(t=>t.id),['a','c','b']);
  const [a,c,b]=s.tasks;
  assert.equal(c.assignment,'verifier');assert.equal(c.role,'verifier');
  assert.equal(c.effort,'low');assert.equal(a.assignment,'worker');
  assert.equal(c.workspace,'read-only');
  assert.equal(s.messages.length,0);
  for(const t of [a,c,b]){
    const input=calls.find(x=>x.method==='turn/start'&&x.p.threadId===t.thread).p.input[0].text;
    assert.equal(input.split('只交付相对路径').length,2);
    assert.ok(input.includes(t===c?'逐条核验':'先寄出样本'));
    assert.ok(t.instruction.includes(t.id));
    assert.ok(t.instruction.includes(t===c?'@a':'@c'));
    assert.equal(t.instruction.includes('@b'),t===c);
  }
  assert.ok(calls.filter(x=>x.method==='thread/start').every(x=>x.p.sandbox==='read-only'));
  progress(a,'发送 @c 甲');progress(b,'发送 @c 乙');await wait();
  assert.deepEqual(s.messages.map(m=>[m.from,m.to,m.turn,m.acceptedDuringPlanning]),
    [['a','c',c.turn,true],['b','c',c.turn,true]]);
  finish(c,'报告\n'+s.messages.map(m=>'回执 '+m.id+' 核对 '+m.from).join('\n'));
  for(const ch of text.slice(edge))delta(ch);
  finish(q,text);await wait();
  assert.equal(q.status,'done');assert.equal(s.tasks[1],c);
  assert.deepEqual(s.tasks.map(t=>t.id),['a','c','b','d','e']);
  assert.deepEqual(s.messages.map(m=>m.reply),['核对 a','核对 b']);
  assert.equal(s.turnsUsed,5);assert.equal(c.result,'报告');
});

test('a two-slot run dispatches a real sender/receiver pair before more senders, respecting pause and budget',async()=>{
  const {s,q,delta,progress,finish,h}=await start({parallelLimit:2,turnBudget:2});
  await h.action({op:'pause',value:true});
  const text=compact();delta(text);await wait();
  assert.equal(s.turnsUsed,0);
  await h.action({op:'pause',value:false});await wait();
  assert.deepEqual(s.tasks.filter(t=>t.status==='running').map(t=>t.id),['a','c']);
  const [a,c,b]=s.tasks;
  progress(a,'发送 @c 核对');await wait();
  assert.equal(s.messages[0].turn,c.turn);assert.ok(s.messages[0].accepted);
  finish(a,'交付');finish(q,text);await wait();
  assert.equal(s.turnsUsed,2);assert.equal(b.waiting.kind,'budget');
  await h.action({op:'limits',turnBudget:3});await wait();assert.equal(b.status,'running');
});

test('one shared rule reaches handoffs, batches and full assignments without dropping dependencies or starting writes',async()=>{
  const {q,s,calls,finish,delta}=await start({mode:'workspace-write'});
  const text=compact({batches:[{...group,ids:['d']}],tasks:[task('write',{workspace:'inherit',dependencies:['c','d']})]});
  delta(text);await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['a','c','b','d']);
  finish(q,text);await wait();
  const write=s.tasks.at(-1);
  assert.equal(write.id,'write');assert.equal(write.status,'queued');
  assert.deepEqual(write.dependencies,['c','d']);
  finish(s.tasks[1],'答复');finish(s.tasks[3],'采样');await wait();
  assert.equal(write.status,'running');
  for(const t of s.tasks){
    assert.equal(t.instruction.split('只交付相对路径').length,2);
    assert.ok(calls.find(x=>x.method==='turn/start'&&x.p.threadId===t.thread).p.input[0].text.includes(t.instruction));
  }
});
test('explicit goal references preserve the original duties, identity, and worker model with no duplicated brief',async()=>{
  const goal='x1 查第一个用例，y 审查图形，z 单独核对日期，only 负责验证文档。';
  const {s,q,finish,calls}=await start({},goal);
  const team={sender:{...sender,instruction:null},receiver:{...receiver,instruction:null},links:[{from:['x1'],to:'y'}]};
  const text=compact({common:null,handoffs:[team],batches:[{...group,ids:['z'],instruction:null}],tasks:[task('only',{instruction:null})]});
  finish(q,text);await wait();
  assert.equal(q.status,'done');
  assert.deepEqual(s.tasks.map(t=>t.id),['x1','y','z','only']);
  for(const t of s.tasks){
    const call=calls.find(c=>c.method==='turn/start'&&c.p.threadId===t.thread);
    const prompt=call.p.input[0].text;
    assert.equal(prompt.split(goal).length,2);assert.ok(prompt.includes(t.instruction));
    assert.ok(t.instruction.includes(t.id));assert.doesNotMatch(t.instruction,/null|undefined/);
    assert.equal(t.model,'test');
  }
});
test('a compact reference must name a complete original ID and independent read-only assignment',async()=>{
  for(const entry of [task('a',{instruction:null}),task('x',{instruction:null,workspace:'inherit'}),
    task('x',{instruction:null,dependencies:['b']}),task('x',{instruction:null,workspace:'worktree'})]){
    const {s,q,finish,delta}=await start({mode:'workspace-write'},'a1 与 prod-a 仅是别名。x 做交付，b 查日期。');
    const text=compact({handoffs:[],tasks:[entry,task('b')]});
    delta(text);finish(q,text);await wait();
    assert.equal(q.status,'failed');assert.equal(s.turnsUsed,0);
  }
});
test('shared rules cannot repair missing instructions or untrusted shape, duplicate links or write overrides',async()=>{
  for(const bad of [
    {common:[]},{common:' '},{handoffs:{}},{handoffs:[{...pair,links:[]}]},
    {handoffs:[{...pair,sender:{...sender,workspace:'inherit'}}]},
    {handoffs:[{...pair,receiver:{...receiver,dependencies:['a']}}]},
    {handoffs:[{...pair,sender:{...sender,assignment:'unknown'}}]},
    {handoffs:[{...pair,receiver:{...receiver,model:'unlisted'}}]},
    {handoffs:[{...pair,links:[{from:['a'],to:'a'}]}]},
    {handoffs:[{...pair,links:[{from:[],to:'a'}]}]},
    {handoffs:[{...pair,links:[{from:['coordinator'],to:'a'}]}]},
    {handoffs:[{...pair,links:[{from:['b'],to:'c',extra:true}]}]},
    {handoffs:[{...pair,links:[{from:['a'],to:'c'},{from:['b'],to:'c'}]}]},
    {handoffs:[{...pair,links:[{from:[1],to:'c'}]}]},
    {handoffs:[{...pair,links:[{from:Array.from({length:20},(_,i)=>'z'+i),to:'c'}]}]},
    {tasks:[task('a')]},{batches:[group]},
    {handoffs:[],tasks:[task('oops',{instruction:undefined})]}
  ]){
    const {s,q,finish,delta}=await start({mode:'workspace-write'});
    const text=compact(bad);delta(text);finish(q,text);await wait();
    assert.equal(q.status,'failed',text);assert.equal(s.turnsUsed,0,text);
  }
});

test('late handoff templates and split IDs wait for the real relationship, even around other arrays',async()=>{
  const {s,q,delta,finish}=await start();
  const text=compact({handoffs:[{links:pair.links,receiver,sender}],batches:[{...group,ids:['d']}]});
  const split=text.indexOf(',"sender"');
  for(const c of text.slice(0,split))delta(c);
  await wait();assert.equal(s.turnsUsed,0);
  for(const c of text.slice(split))delta(c);
  await wait();assert.deepEqual(s.tasks.map(t=>t.id),['a','c','b','d']);
  finish(q,text);await wait();assert.equal(q.status,'done');assert.equal(s.turnsUsed,4);
});

test('a change to common rules or to a peer after early dispatch rejects the tail including all writes',async()=>{
  for(const change of [{common:'撤销'},{handoffs:[{...pair,links:[{from:['a'],to:'c'}]}]}]){
    const {s,q,delta,finish}=await start({mode:'workspace-write'});
    delta(compact().slice(0,-2));await wait();assert.equal(s.turnsUsed,3);
    finish(q,compact({...change,tasks:[task('writer',{workspace:'inherit'})]}));await wait();
    assert.equal(q.status,'failed');assert.equal(s.turnsUsed,3);
    assert.equal(s.tasks.some(x=>x.id==='writer'),false);
  }
});

test('incomplete common metadata never starts a compact handoff, then the complete plan can still run',async()=>{
  const {s,q,delta,finish}=await start();
  const text=JSON.stringify({title:'问题',handoffs:[pair],common:'必须由两人复查',batches:[],tasks:[]});
  delta(text.slice(0,text.indexOf(',"common"')));await wait();
  assert.equal(s.turnsUsed,0);
  finish(q,text);await wait();assert.equal(q.status,'done');
  assert.equal(s.tasks.length,3);
  assert.ok(s.tasks.every(t=>t.instruction.includes('必须由两人复查')));
});

test('a one-slot group saves the first message for its receiver without inventing a reply or a wait cycle',async()=>{
  const {q,s,delta,progress,finish}=await start({parallelLimit:1});
  const text=compact({handoffs:[{...pair,links:[{from:['writer'],to:'review'}]}]});
  delta(text);await wait();
  const [a,b]=s.tasks;
  progress(a,'发送 @review 请查');assert.equal(s.pendingProgress.length,1);
  finish(a,'已查');await wait();
  assert.equal(b.status,'running');assert.equal(s.messages[0].turn,b.turn);
  finish(b,'简报');finish(q,text);await wait();
  assert.equal(s.messages[0].status,'delivered');assert.equal(s.messages[0].receipt,undefined);
  assert.equal(s.turnsUsed,2);
});

test('15 independent roles keep all ten numbered handoffs with shared templates and full goal references',async()=>{
  const links=[
    {from:['s1','s6'],to:'r1'},{from:['s2','s7'],to:'r2'},{from:['s3','s8'],to:'r3'},
    {from:['s4','s9'],to:'r4'},{from:['s5','s10'],to:'r5'}
  ];
  const goal='发件 s1 s2 s3 s4 s5 s6 s7 s8 s9 s10。验收 r1 r2 r3 r4 r5。查各自原始分工。';
  const {s,q,calls,delta,progress,finish}=await start({turnBudget:15},goal);
  const text=compact({handoffs:[{sender:{...sender,instruction:null},receiver:{...receiver,instruction:null},links}]});
  let offset=0;
  for(const [i,{from,to}] of links.entries()){
    const close=text.indexOf('"'+to+'"}')+to.length+3;
    for(const ch of text.slice(offset,close))delta(ch);
    offset=close;await wait();
    assert.equal(q.status,'running');assert.equal(s.turnsUsed,(i+1)*3);
    const recipient=s.tasks.find(x=>x.id===to);
    for(const id of from){
      const t=s.tasks.find(x=>x.id===id);
      assert.equal(t.status,'running');assert.equal(recipient.status,'running');
      progress(t,'发送 @'+to+' 校验 '+id);finish(t,'已发送');
    }
    await wait();
    const inbox=s.messages.filter(m=>m.to===to);
    assert.deepEqual(inbox.map(m=>m.from),from);
    assert.ok(inbox.every(m=>m.acceptedDuringPlanning&&m.turn===recipient.turn));
    finish(recipient,inbox.map(m=>'回执 '+m.id+' 收到 '+m.from).join('\n'));
  }
  delta(text.slice(offset));finish(q,text);await wait();
  assert.equal(q.status,'done');assert.equal(s.turnsUsed,15);
  assert.equal(s.messages.filter(m=>m.receipt&&m.reply==='收到 '+m.from).length,10);
  assert.equal(calls.filter(c=>c.method==='turn/steer').length,10);
  assert.deepEqual([s.pendingProgress.length,s.unsent.length],[0,0]);
});

test('lowering concurrency to one collects both sends before the receiving turn without any extra budget',async()=>{
  const {s,h,delta,finish,progress,q}=await start({turnBudget:3});
  await h.action({op:'pause',value:true});
  const text=compact();delta(text);await wait();
  await h.action({op:'limits',parallelLimit:1});
  await h.action({op:'pause',value:false});await wait();
  const [a,c,b]=s.tasks;
  progress(a,'发送 @c 一');finish(a,'甲');await wait();
  assert.equal(b.status,'running');assert.equal(c.status,'queued');
  progress(b,'发送 @c 二');finish(b,'乙');await wait();
  assert.equal(c.status,'running');
  assert.deepEqual(s.messages.map(m=>[m.from,m.turn,m.acceptedDuringPlanning]),[['a',c.turn,true],['b',c.turn,true]]);
  finish(c,s.messages.map(m=>'回执 '+m.id+' 收到').join('\n'));finish(q,text);await wait();
  assert.equal(s.turnsUsed,3);assert.ok(s.messages.every(m=>m.receipt));
});
test('a stopped sender cannot turn a scheduling preference into a hard dependency',async()=>{
  const {s,h,delta,finish,progress,q}=await start({parallelLimit:1});
  const text=compact();delta(text);await wait();
  const [a,c,b]=s.tasks;
  await h.action({op:'stop',id:b.id});
  progress(a,'发送 @c 一');finish(a,'甲');await wait();
  assert.equal(c.status,'running');assert.equal(s.messages[0].accepted,true);
  finish(q,text);await wait();
  assert.equal(b.status,'stopped');assert.equal(s.turnsUsed,2);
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

const repl=(tasks,needed=false)=>JSON.stringify({title:'repair',common:null,review:{needed,reason:'scope'},tasks});
test('planner repairs all bad links in one round without repeating an early audit',async()=>{
  const f=await start({planRepairLimit:2}),{q,s,finish,delta,calls}=f;
  const a=task('audit'),b=task('b',{dependencies:['missing','absent']});
  const old=repl([a,b]);delta(old.slice(0,old.indexOf('},{')+1));await wait();
  const audit=s.tasks[0];finish(audit,'completed audit');await wait();
  finish(q,old);await wait();
  assert.equal(q.status,'running');assert.equal(q.corrections.length,1);
  assert.match(calls.at(-1).p.input[0].text,/missing.*absent/);
  f.begin();delta(repl([a,task('b')]).slice(0,-2));await wait();
  assert.equal(s.tasks.length,1);
  finish(q,repl([a,task('b',{dependencies:['audit']})]));await wait();
  assert.equal(q.status,'done',q.error);assert.equal(s.tasks[0],audit);
  assert.equal(s.tasks[1].status,'running');
  assert.equal(s.turnsUsed,3);assert.equal(calls.filter(c=>c.method==='thread/start').length,4);
});
test('planner repair cap, repeated mistakes, pause, stopped and unfunded runs',async()=>{
  for(const mode of ['same','cap','pause','budget','off','stop','contract']){
    const {s,q,finish}=await start({planRepairLimit:mode==='off'?0:2});
    if(mode==='pause')s.paused=true;
    if(mode==='budget'){s.turnBudget=1;s.turnsUsed=1;}
    const invalid=id=>repl([task('item',{dependencies:[id]})]);
    finish(q,invalid('x'),mode==='stop'?'interrupted':'completed');await wait();
    if(['same','cap','contract'].includes(mode)){
      finish(q,mode==='contract'?repl([task('item',{instruction:'changed'})]):invalid(mode==='same'?'x':'y'));await wait();
      if(mode==='cap'){finish(q,invalid('z'));await wait();}
    }
    assert.equal(q.status,mode==='stop'?'stopped':'failed',mode);
    assert.equal(q.corrections?.length||0,mode==='cap'?2:['same','contract'].includes(mode)?1:0);
    assert.equal(s.tasks.length,0);
  }
});
test('corrector can supply a missing verifier but cannot downgrade a required review',async()=>{
  for(const keep of [false,true]){
    const {q,finish}=await start({planRepairLimit:2});
    finish(q,repl([task('a')],true));await wait();
    finish(q,repl([task('a'),task('check',{assignment:'verifier',dependencies:['a']})],keep));await wait();
    assert.equal(q.status,keep?'done':'failed',q.error);
  }
});

test('repair preserves valid sources, can break a cycle, and respects a one-turn limit',async()=>{
  for(const mode of ['drop','cycle','one','stopping']){
    const {q,finish,s}=await start({planRepairLimit:1});
    const a=task('a'),b=task('b',{dependencies:['a','missing']});
    if(mode==='stopping')q.status='stopping';
    finish(q,repl(mode==='cycle'?[{...a,dependencies:['b']},{...b,dependencies:['a']}]:[a,b]));
    await wait();
    if(mode==='stopping'){assert.equal(q.status,'stopped');assert.equal(q.corrections,undefined);continue;}
    finish(q,repl([a,{...b,dependencies:mode==='drop'?[]:mode==='one'?['a','other']:['a']}]));
    await wait();
    assert.equal(q.corrections.length,1);
    assert.equal(q.status,mode==='cycle'?'done':'failed',mode);
    if(mode==='drop')assert.match(q.error,/有效依赖/);
    if(mode==='one')assert.equal(s.tasks.length,0);
  }
});

test('routing review requirement survives a planner opting out and uses bounded correction',async()=>{
  const {lockContract}=await import('../skills/codex-swarm/scripts/task-contract.mjs');
  const goal='A? B?';
  const items=['A','B'].map(quote=>({quote,id:quote,kind:'question'}));
  const {s,q,finish}=await start({routing:{selected:'swarm',needsReview:true},planRepairLimit:1,
    taskContract:lockContract(goal,{items})},goal);
  const assign=json=>JSON.stringify({...JSON.parse(json),acceptance:{assignments:[{id:'A',member:'a'},{id:'B',member:'b'}]}});
  finish(q,assign(repl([task('a'),task('b')],false)));await wait();
  assert.equal(q.corrections?.length,1);
  assert.equal(s.tasks.length,0);
  finish(q,assign(repl([task('a'),task('b'),task('check',{assignment:'verifier',dependencies:['a','b']})],true)));await wait();
  assert.equal(q.status,'done',q.error);
  assert.equal(q.review.needed,true);assert.equal(s.tasks[2].checkKind,'independent');
});

test('parallel write review covers every writer before dispatch and can extend a queued verifier',async()=>{
  for(const limit of [0,1]){
    const {s,q,finish}=await start({mode:'workspace-write',routing:{selected:'swarm',needsReview:true},planRepairLimit:limit});
    const writers=['core','client'].map(id=>task(id,{workspace:'inherit'}));
    const plan=deps=>repl([...writers,task('reviewer',{assignment:'verifier',dependencies:deps})],false);
    finish(q,plan(['core']));await wait();
    assert.equal(s.tasks.length,0);
    if(!limit){assert.equal(q.status,'failed');assert.match(q.error,/client/);continue;}
    assert.equal(q.corrections.length,1);
    finish(q,plan(['core','client']));await wait();
    assert.equal(q.status,'done',q.error);
    assert.equal(s.tasks[2].checkKind,'workspace');
    assert.deepEqual(s.tasks[2].dependencies,['core','client']);
  }
});

test('browser probe protects late arrivals during streaming planning',async()=>{
  const {s,q,delta,finish}=await start();
  const text=plan([task('a',{instruction:'Playwright 盲测'}),task('b',{instruction:'Playwright 盲测'})]);
  const split=text.indexOf('{"id":"b"');
  delta(text.slice(0,split));await wait();
  assert.equal(s.tasks[0].status,'running');
  finish(s.tasks[0],'[环境受阻] mkdtemp EPERM');await wait();
  delta(text.slice(split));finish(q,text);await wait();
  assert.equal(s.tasks[1].status,'failed');assert.equal(s.turnsUsed,1);
});

test('streamed handoffs deliver the side duty and only this link’s concrete scope before work starts',async()=>{
  const {s,q,delta,finish,calls}=await start();
  const links=[{from:['a'],to:'c',scope:'K1 K2，核对顶部提示'},{from:['d'],to:'e',scope:'M1 M2，核对人数'}];
  const text=compact({handoffs:[{sender:{...sender,instruction:'看图岗，逐张看 png'},
    receiver:{...receiver,assignment:'worker',instruction:'文字岗，仅逐份读取 txt'},links}]});
  const schema=calls.find(x=>x.p.outputSchema).p.outputSchema.properties.handoffs.items.properties;
  assert.equal(schema.receiver.properties.instruction.type,'string');
  assert.equal(schema.sender.properties.instruction.type,'string');
  assert.ok(schema.links.items.required.includes('scope'));
  const edge=text.indexOf('},{"from"')+1;
  delta(text.slice(0,edge));await wait();
  assert.deepEqual(s.tasks.map(t=>t.id),['a','c']);
  const before=s.tasks.map(t=>t.instruction);
  delta(text.slice(edge));await wait();finish(q,text);await wait();
  assert.deepEqual(s.tasks.slice(0,2).map(t=>t.instruction),before);
  assert.equal(s.tasks.length,4);
  for(const t of s.tasks){
    const first=['a','c'].includes(t.id),receiving=['c','e'].includes(t.id);
    const prompt=calls.find(x=>x.method==='turn/start'&&x.p.threadId===t.thread).p.input[0].text;
    assert.ok(prompt.includes(t.instruction));
    assert.ok(t.instruction.includes(links[first?0:1].scope));
    assert.ok(!t.instruction.includes(links[first?1:0].scope));
    assert.match(t.instruction,receiving?/文字岗.*txt/:/看图岗.*png/);
    assert.doesNotMatch(t.instruction,receiving?/看图岗/:/文字岗/);
  }
});
