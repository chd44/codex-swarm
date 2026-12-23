import {archivedTurn} from './fixtures/archived-turn.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

const settle=()=>new Promise(done=>setImmediate(done));
const template={title:'检查',instruction:'比对',role:'worker',model:'test',effort:null,ids:['a','b']};
const plan=JSON.stringify({title:'检查',batches:[template],tasks:[]});

async function hive({delay=false,stream=false,holdSteer=false}={}){
  const state={cwd:'.',mode:'read-only',version:0,tasks:[],models:[{id:'test'}],connection:'ready'};
  const api=new EventEmitter(),calls=[],saves=[];
  let resolve,ack,seq=0;
  api.call=async(method,p)=>{
    calls.push({method,p});
    if(method==='thread/start')return {thread:{id:'th'+ ++seq},model:'test'};
    if(method==='turn/start'){
      if(delay&&p.threadId==='th2')await new Promise(done=>{resolve=done;});
      const nth=calls.filter(c=>c.method===method&&c.p.threadId===p.threadId).length;
      return {turn:{id:'t-'+p.threadId+(nth===1?'':'-'+nth)}};
    }
    if(method==='turn/steer'){
      if(holdSteer)await new Promise(done=>{ack=done;});
      return {};
    }
    throw Error('unexpected '+method);
  };
  const h=new Swarm(api,state,()=>{},()=>saves.push(JSON.parse(JSON.stringify(state))));
  await archivedTurn(h,'检查');
  const q=state.planner;
  function emit(t,event,p,turnId=t.turn||'t-'+t.thread){
    api.emit('notice',event,{threadId:t.thread,turnId,...p});
  }
  function item(t,text,turn,id='progress'){
    emit(t,'item/completed',{item:{type:'agentMessage',id,text}},turn);
  }
  function finish(t,text,status='completed'){
    item(t,text,undefined,'answer');
    emit(t,'turn/completed',{turn:{id:t.turn||'t-'+t.thread,status}});
  }
  if(stream){
    emit(q,'item/started',{item:{type:'agentMessage',phase:'final_answer',id:'answer'}});
    emit(q,'item/agentMessage/delta',{itemId:'answer',delta:plan});
  }else finish(q,plan);
  await settle();
  const [a,b]=state.tasks;
  return {h,api,s:state,q,a,b,calls,saves,emit,item,finish,confirm:()=>resolve(),accept:()=>ack()};
}

for(const trigger of ['response','notice'])test('a primary turn replays early progress only for its confirmed ID via '+trigger,async()=>{
  const f=await hive({delay:true});
  assert.equal(f.a.status,'starting');
  f.item(f.a,'发送 @b 过期','other');
  f.item(f.a,'发送 @b 核查');
  f.item(f.a,'继续工作');
  assert.equal(f.s.messages.length,0);
  if(trigger==='notice')f.emit(f.a,'turn/started',{turn:{id:'t-th2'}});
  else f.confirm();
  await settle();
  assert.deepEqual(f.s.messages.map(m=>[m.sourceTurn,m.body]),[['t-th2','@b 核查']]);
  if(trigger==='notice')f.confirm();
  f.item(f.a,'发送 @b 迟到的别轮','other');
  f.finish(f.a,'完成');await settle();
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,1);
});
test('a primary completion before the start response cannot erase progress or revive the task',async()=>{
  const f=await hive({delay:true,stream:true});
  f.item(f.a,'发送 @b 早到');
  f.finish(f.a,'交付');
  assert.equal(f.s.messages.length,0);
  f.confirm();await settle();
  assert.equal(f.a.status,'done');assert.equal(f.a.result,'交付');
  assert.equal(f.q.status,'running');
  assert.deepEqual(f.s.messages.map(m=>[m.turn,m.accepted]),[[f.b.turn,true]]);
  f.finish(f.q,plan);await settle();
  assert.deepEqual(f.s.messages.map(m=>m.body),['@b 早到']);
});
test('unknown explicit recipients are reported once, without routing quoted text, code or ordinary mentions',async()=>{
  const f=await hive();
  const text='> 发送 @ghost 引用\n~~~\n发送 @lost 示例\n~~~\n@note 叙述\n发送 @typo 核对\n发送 @b 好';
  f.item(f.a,text);f.item(f.a,text);await settle();
  assert.deepEqual(f.s.messages.map(m=>m.to),['b']);
  assert.deepEqual((f.s.unsent||[]).map(m=>[m.from,m.to,m.body]),[['a','typo','@typo 核对']]);
  assert.match(f.s.unsent[0].error,/收件/);
  assert.equal(f.s.timeline.filter(x=>x.kind==='mailFailed').length,1);
});
test('planning checkpoints retain explicit messages during pause and survive a paused restart exactly once',async()=>{
  const f=await hive({stream:true});
  await f.h.action({op:'pause',value:true});
  f.item(f.a,'发送 @b 留存');f.item(f.a,'继续工作');
  assert.ok(f.saves.at(-1)?.pendingProgress?.some(p=>p.body==='@b 留存'));
  f.finish(f.a,'完成');f.finish(f.b,'结束');
  f.finish(f.q,plan);
  const disk=f.saves.at(-1);
  assert.equal(disk.planner.status,'done');
  assert.equal(disk.pendingProgress.length,0);
  assert.deepEqual(disk.messages.map(m=>m.status),['queued']);
  const api=new EventEmitter(),calls=[];
  api.call=async method=>{calls.push(method);return {thread:{id:'new'},turn:{id:'new-reply'}};};
  const h=new Swarm(api,disk,()=>{});
  h.tick();assert.deepEqual(calls,[]);
  await h.action({op:'pause',value:false});await settle();h.tick();
  assert.deepEqual(calls,['thread/start','turn/start']);
  assert.equal(disk.messages[0].body,'@b 留存');
});
test('a stopped provisional roster preserves undelivered content for review without sending into a new plan',async()=>{
  const f=await hive({stream:true});
  await f.h.action({op:'pause',value:true});
  f.item(f.a,'发送 @b 旧计划');f.item(f.a,'覆盖');
  const copy=JSON.parse(JSON.stringify(f.s));
  copy.planner.status='stopped';for(const t of copy.tasks)t.status='stopped';
  const h=new Swarm(f.api,copy,()=>{});
  h.tick();assert.equal(copy.messages.length,0);
  assert.deepEqual((copy.unsent||[]).map(u=>u.body),['@b 旧计划']);
  assert.equal(copy.pendingProgress.length,0);
  await h.action({op:'retry',id:'@plan'});await settle();
  f.finish(copy.planner,plan);await settle();
  assert.equal(copy.planner.status,'done');
  assert.equal(copy.messages.length,0);assert.equal(copy.unsent.length,1);
});
test('a crash during an injection never restores a provisional answer or retries an unconfirmed delivery',async()=>{
  const f=await hive({holdSteer:true});
  f.item(f.a,'发送 @b 核查');f.finish(f.b,'其他结论');
  const copy=JSON.parse(JSON.stringify(f.s));
  const api=new EventEmitter();let calls=0;api.call=async()=>{calls++;};
  const h=new Swarm(api,copy,()=>{});h.tick();await settle();
  const [m]=copy.messages;
  assert.equal(m.status,'failed');assert.match(m.error,/未知/);
  assert.equal(m.turnResult,undefined);assert.equal(m.reply,undefined);assert.equal(calls,0);
});

test('one addressed receipt cannot acknowledge a second letter, fan out mentions, or leak into the deliverable',async()=>{
  const f=await hive();
  f.item(f.a,'发送 @b 甲\n发送 @b 乙');await settle();
  const [first,second]=f.s.messages;
  const sends=f.calls.filter(c=>c.method==='turn/steer');
  assert.equal(sends.length,2);
  assert.ok(sends[0].p.input[0].text.includes(first.id));
  assert.ok(sends[1].p.input[0].text.includes(second.id));
  f.finish(f.b,'报告正文\n回执 '+second.id+' 第二项归 @a 管理');
  await settle();
  assert.equal(f.s.messages.length,2);
  assert.deepEqual([first.status,first.reply],['delivered',undefined]);
  assert.deepEqual([second.status,second.reply,second.receipt],['handled','第二项归 @a 管理',true]);
  assert.equal(f.b.result,'报告正文');
  assert.deepEqual(f.s.timeline.filter(e=>e.kind==='mailReply').map(e=>e.mailId),[second.id]);
  assert.equal(f.s.timeline.filter(e=>e.kind==='mailUnconfirmed'&&e.mailId===first.id).length,1);
  assert.equal(f.s.turnsUsed,2);
});
test('an unrelated final answer, quoted, fenced, ambiguous and wrong-ID receipts never claim a reply',async()=>{
  for(const format of [()=> '独立报告',id=>'> 回执 '+id+' 否',id=>'~~~\n回执 '+id+' 否\n~~~',
    id=>'引文“\n回执 '+id+' 旧答复\n”',id=>'回执 '+id+'x 错误编号',id=>'回执 '+id+' 答案1\n回执 '+id+' 答案2',id=>'回执 '+id]){
    const f=await hive();
    f.item(f.a,'发送 @b 核查');await settle();
    const [m]=f.s.messages;f.finish(f.b,format(m.id));await settle();
    assert.equal(m.status,'delivered');assert.equal(m.reply,undefined);
    assert.equal(f.s.timeline.some(e=>e.kind==='mailReply'),false);
    assert.equal(f.s.turnsUsed,2);
  }
});
test('confirmed receipt survives late acceptance, but is never reported before confirmation',async()=>{
  const f=await hive({holdSteer:true});
  f.item(f.a,'发送 @b 早到');const [m]=f.s.messages;
  f.finish(f.b,'主任务\n回执 '+m.id+' 核对成功');
  assert.equal(m.status,'delivering');assert.equal(m.reply,undefined);
  f.accept();await settle();
  assert.equal(m.status,'handled');assert.equal(m.reply,'核对成功');
  assert.equal(f.s.timeline.filter(e=>e.kind==='mailReply').length,1);
});
test('two early sends to one busy peer straddle commit with no duplicate, skipped or premature receipt',async()=>{
  const f=await hive({stream:true,holdSteer:true});
  f.item(f.a,'发送 @b 甲\n发送 @b 乙');
  assert.equal(f.s.messages.length,1);
  const m=f.s.messages[0];
  assert.equal(m.status,'delivering');assert.equal(m.accepted,undefined);
  assert.deepEqual(f.saves.at(-1).pendingProgress.map(p=>p.body),['@b 乙']);
  f.finish(f.a,'发送 @b 甲\n发送 @b 乙');f.finish(f.q,plan);await settle();
  assert.deepEqual(f.s.messages.map(x=>x.status),['delivering','queued']);
  f.accept();await settle();
  assert.equal(m.accepted,true);assert.notEqual(m.acceptedDuringPlanning,true);
  const second=f.s.messages[1];
  assert.equal(second.turn,f.b.turn);
  f.finish(f.b,'回执 '+second.id+' 收到乙');
  assert.equal(second.receipt,undefined);
  f.accept();await settle();
  assert.deepEqual(f.s.messages.map(x=>[x.status,x.reply]),[['delivered',undefined],['handled','收到乙']]);
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,2);
});
test('a not-yet-confirmed recipient turn cannot be steered, and a mismatched source is not forwarded',async()=>{
  const f=await hive({stream:true,delay:true});
  f.item(f.b,'发送 @a 等你');
  f.item(f.a,'发送 @b 别轮','wrong');
  assert.equal(f.s.messages.length,0);
  f.confirm();await settle();
  assert.equal(f.q.status,'running');
  assert.deepEqual(f.s.messages.map(m=>[m.body,m.turn,m.accepted]),[['@a 等你',f.a.turn,true]]);
  assert.deepEqual(f.s.unsent.map(x=>x.body),['@b 别轮']);
  f.finish(f.q,plan);await settle();assert.equal(f.s.messages.length,1);
});
test('a pure delta send without item completion is released on sender completion before planning ends',async()=>{
  const f=await hive({stream:true});
  f.emit(f.a,'item/agentMessage/delta',{itemId:'last',delta:'发送 @b 校对'});
  assert.equal(f.s.messages.length,0);
  f.emit(f.a,'turn/completed',{turn:{id:f.a.turn,status:'completed'}});await settle();
  assert.deepEqual(f.s.messages.map(m=>[m.body,m.accepted]),[['@b 校对',true]]);
  f.finish(f.q,plan);await settle();
  assert.equal(f.s.messages.length,1);
});
test('an interrupted draft never retries the in-flight letter or releases the next after restart',async()=>{
  const f=await hive({stream:true,holdSteer:true});
  f.item(f.a,'发送 @b 第一封\n发送 @b 第二封');
  const copy=structuredClone(f.saves.at(-1));
  for(const t of [copy.planner,...copy.tasks])t.status='stopped';
  const h=new Swarm(new EventEmitter(),copy,()=>{});h.tick();
  assert.deepEqual(copy.messages.map(x=>[x.body,x.status]),[['@b 第一封','failed']]);
  assert.equal(copy.pendingProgress.length,0);
  assert.deepEqual(copy.unsent.map(x=>x.body),['@b 第二封']);
  f.finish(f.q,null,'interrupted');f.accept();await settle();
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,1);
  assert.deepEqual(f.s.unsent.map(x=>x.body),['@b 第二封']);
});

test('a rejected early send is visible once and does not block or resend the next letter at commit',async()=>{
  const f=await hive({stream:true});
  const call=f.api.call;
  let steers=0;
  f.api.call=async(method,p)=>{
    if(method==='turn/steer'&&++steers===1)throw Error('turn ended');
    return call(method,p);
  };
  f.item(f.a,'发送 @b 甲\n发送 @b 乙');await settle();
  assert.deepEqual(f.s.messages.map(m=>m.status),['failed','delivering']);
  f.finish(f.b,'回执 '+f.s.messages[1].id+' 乙收到');
  f.finish(f.a,'发送 @b 甲');f.finish(f.q,plan);await settle();
  assert.equal(steers,2);assert.equal(f.s.messages.length,2);
  assert.equal(f.s.messages[0].reply,undefined);assert.match(f.s.messages[0].error,/turn ended/);
  assert.equal(f.s.messages[1].receipt,true);
});

test('an empty independent reply does not generate an invented answer',async()=>{
  const f=await hive();
  f.finish(f.b,'完成');f.finish(f.a,'@b 是否通过');await settle();
  const [m]=f.s.messages;
  f.finish(m,'');await settle();
  assert.equal(m.status,'delivered');assert.equal(m.reply,undefined);
  assert.equal(f.s.timeline.some(e=>e.kind==='mailReply'),false);
});
test('legacy shared-turn output occurs once while separate questions and authors survive in downstream prompts',async()=>{
  const f=await hive();
  f.finish(f.a,'A 的交付');f.finish(f.b,'独有的长报告');
  const legacy={inline:true,from:'a',to:'b',turn:f.b.turn,status:'handled',reply:f.b.result};
  f.s.messages.push({...legacy,id:'1',body:'问题甲'},{...legacy,id:'2',body:'问题乙'},
    {...legacy,id:'3',body:'另外问题',reply:'独立答复',receipt:true});
  const summary=f.h.task({id:'c',title:'汇总',dependencies:['b'],instruction:'核查'});
  const prompt=f.h.prompt(summary);
  assert.equal(prompt.split('独有的长报告').length-1,1);
  for(const part of ['问题甲','问题乙','独立答复'])assert.ok(prompt.includes(part));
  const history=f.h.mailroom.history(['a']);
  assert.equal(history.split('独有的长报告').length-1,1);
  assert.match(history,/旧版|轮次结果/);
  const api=new EventEmitter(),requests=[];
  api.call=async(method,p)=>{requests.push(p);return {thread:{id:'restore'},turn:{id:'new'}};};
  const restored=new Swarm(api,JSON.parse(JSON.stringify(f.s)),()=>{});
  await restored.action({op:'followup',id:'b',text:'继续查'});await settle();
  const msg=requests.at(-1).input[0].text;
  assert.equal(msg.split('独有的长报告').length-1,1);
  assert.ok(msg.includes('问题乙')&&msg.includes('独立答复'));
});
test('an unconfirmed delivery is visible to downstream and does not block it or copy unrelated text',async()=>{
  const f=await hive();
  f.item(f.a,'发送 @b 请检查');await settle();
  await f.h.action({op:'add',id:'c',title:'下游',instruction:'总结',dependencies:['a']});
  f.finish(f.a,'结论');assert.equal(f.s.tasks[2].status,'queued');
  f.finish(f.b,'无关文字');await settle();
  assert.equal(f.s.tasks[2].status,'running');
  const prompt=f.calls.at(-1).p.input[0].text;
  assert.match(prompt,/请检查/);assert.match(prompt,/未回执|无回执/);assert.doesNotMatch(prompt,/无关文字/);
});

test('a message with a code-only payload survives the visible-text filter; a code example stays inert',async()=>{
  const f=await hive();
  f.item(f.a,'发送 @b '+String.fromCharCode(96)+'git diff'+String.fromCharCode(96));
  await settle();
  assert.equal(f.s.messages.length,1);
  assert.match(f.s.messages[0].body,/git diff/);
});
test('misspelled targets on explicit or addressed final lines remain recoverable without forwarding quoted recipients',async()=>{
  const f=await hive();
  f.finish(f.a,'发送 @typo 转述 @b 结果\n@missing 等待核查\n> @notreal 引用\n~~~\n@notreal 示例\n~~~');
  await settle();
  assert.equal(f.s.messages.length,0);
  assert.deepEqual(f.s.unsent.map(m=>m.to),['typo','missing']);
});
test('an inline receipt for another ID never routes @mentions as fresh mail',async()=>{
  const f=await hive();
  f.item(f.a,'发送 @b 核查');await settle();
  f.finish(f.b,'答复\n回执 00000000-0000-0000-0000-000000000000 只与 @a 有关');
  assert.equal(f.s.messages.length,1);assert.equal(f.s.messages[0].status,'delivered');
});
test('a reply accepted before a restart is distinguished from an unknown delivery without re-sending either',async()=>{
  const f=await hive();
  f.item(f.a,'发送 @b 核查');await settle();
  const disk=f.saves.at(-1);
  assert.equal(disk.messages[0].accepted,true);
  const api=new EventEmitter();let calls=0;api.call=async()=>{calls++;};
  const restored=new Swarm(api,disk,()=>{});restored.tick();await settle();
  const [m]=disk.messages;
  assert.equal(m.status,'delivered');assert.equal(m.reply,undefined);
  assert.equal(disk.timeline.filter(e=>e.kind==='mailUnconfirmed').length,1);
  assert.equal(calls,0);
});

test('a delta-only final item still sends once if its item completion is missing',async()=>{
  const f=await hive();
  f.emit(f.a,'item/started',{item:{type:'agentMessage',phase:'final_answer',id:'end'}});
  f.emit(f.a,'item/agentMessage/delta',{itemId:'end',delta:'发送 @b 校对'});
  f.emit(f.a,'turn/completed',{turn:{id:f.a.turn,status:'completed'}});
  await settle();
  assert.deepEqual(f.s.messages.map(m=>m.body),['@b 校对']);
});
test('progress from a starting reply is durable but only its confirmed turn may route the letter',async()=>{
  const f=await hive();
  f.finish(f.b,'交付');
  let confirm;
  const original=f.api.call;
  f.api.call=(method,p)=>method==='turn/start'?new Promise(done=>{confirm=done;}):original(method,p);
  f.h.mailroom.followup(f.b,'补充证据');await settle();
  f.item(f.b,'发送 @a 来自回信','reply-b');
  assert.ok(f.saves.at(-1).pendingProgress.some(m=>m.body==='@a 来自回信'));
  assert.equal(f.s.messages.length,1);
  confirm({turn:{id:'reply-b'}});await settle();
  assert.equal(f.s.pendingProgress.length,0);
  assert.deepEqual(f.s.messages.map(m=>m.body),['补充证据','@a 来自回信']);
  assert.equal(f.s.messages[1].chain,f.s.messages[0].chain);
});

test('timing separates recipient work from a pause, delivery confirmation and a separate answer',async ctx=>{
  const f=await hive();
  let now=1000;const clock=Date.now;Date.now=()=>now;ctx.after(()=>{Date.now=clock;});
  f.finish(f.a,'@b 请回传结果');
  const [m]=f.s.messages;
  assert.equal(m.status,'queued');
  now=1200;await f.h.action({op:'pause',value:true});
  now=3200;f.finish(f.b,'主任务完成');await settle();
  assert.equal(m.status,'queued');
  assert.equal(f.saves.at(-1).messages[0].readyAt,3200,'paused recipient became eligible at primary completion');
  assert.equal(f.s.turnsUsed,2);
  now=5200;const resumed=f.h.action({op:'pause',value:false});
  assert.equal(m.deliveredAt,undefined);
  now=5240;await resumed;await settle();
  assert.equal(m.deliveredAt,5240,'turn/start was acknowledged without a started notice');
  now=5250;f.emit(f.b,'turn/started',{turn:{id:m.turn}},m.turn);
  assert.equal(m.deliveredAt,5240,'a late notice overwrote first confirmation');
  now=5540;f.finish({thread:m.thread,turn:m.turn},'已核对');
  await settle();
  assert.equal(m.status,'handled');
  assert.equal(f.s.turnsUsed,3);
  assert.deepEqual([m.created,m.readyAt,m.deliveredAt,m.ended],[1000,3200,5240,5540]);
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,0);
});

test('timing of inline mail starts at acceptance, never at the steer request, and persists without a receipt',async ctx=>{
  const f=await hive({holdSteer:true});
  let now=1000;const clock=Date.now;Date.now=()=>now;ctx.after(()=>{Date.now=clock;});
  f.item(f.a,'发送 @b 核查');await settle();
  const [m]=f.s.messages;
  assert.equal(m.accepted,undefined);
  assert.equal(m.deliveredAt,undefined);
  now=1150;f.accept();await settle();
  assert.equal(m.readyAt,1000);
  assert.equal(m.deliveredAt,1150);
  now=1300;f.finish(f.b,'独立任务结论');await settle();
  assert.equal(m.status,'delivered');
  assert.equal(m.reply,undefined);
  assert.equal(f.saves.at(-1).messages[0].deliveredAt,1150);
  assert.equal(f.s.turnsUsed,2);
});

test('timing of a follow-up to an idle member starts immediately even while paused',async()=>{
  const f=await hive();
  f.finish(f.b,'完成');await f.h.action({op:'pause',value:true});
  f.h.mailroom.followup(f.b,'核对备注');
  const [m]=f.s.messages;
  assert.equal(m.readyAt,m.created);
  assert.equal(m.status,'queued');
  assert.equal(m.deliveredAt,undefined);
});

test('15-role ring keeps ten progress sends, five ordinary sends and one verified reply per ticket',async()=>{
  const ids='statistics fractions decimal heapq bisect graphlib collections functools typing copy dataclasses enum difflib textwrap pprint'.split(' ');
  const s={cwd:'.',mode:'read-only',version:0,tasks:[],models:[{id:'test'}],connection:'ready',turnBudget:30};
  const api=new EventEmitter(),threads=[],turns=[],steers=[];
  api.call=async(method,p)=>{
    if(method==='thread/start'){const id='thread-'+threads.length;threads.push(id);return {thread:{id},model:'test'};}
    if(method==='turn/start'){turns.push(p.threadId);return {turn:{id:'turn-'+turns.length}};}
    if(method==='turn/steer'){steers.push(p.threadId);return {};}
    throw Error('unexpected '+method);
  };
  const hive=new Swarm(api,s,()=>{});
  function item(t,text){
    api.emit('notice','item/completed',{threadId:t.thread,turnId:t.turn,item:{type:'agentMessage',text}});
  }
  function finish(t,text){
    item(t,text);
    api.emit('notice','turn/completed',{threadId:t.thread,turn:{id:t.turn,status:'completed'}});
  }
  await archivedTurn(hive,'ring '+ids.join(' '));
  finish(s.planner,JSON.stringify({title:'15 roles',common:null,handoffs:[],batches:[{...template,ids}],tasks:[]}));
  await settle();
  assert.deepEqual(s.tasks.map(t=>t.id),ids);
  assert.equal(s.turnsUsed,15);
  const letter=i=>'@'+ids[(i+1)%15]+' 交接 P-'+i+' '+ids[i]+' '+(i+10)+' 2';
  const answer=i=>'已核 P-'+i+' '+ids[i]+' '+(i+8);
  for(const [i,t] of s.tasks.entries())if(i%3!==2)item(t,'发送 '+letter(i));
  await settle();
  assert.equal(steers.length,10);
  for(const [i,t] of s.tasks.entries()){
    const inbox=s.messages.find(m=>m.to===t.id);
    const lines=['完成 '+t.id];
    if(inbox?.inline)lines.push('回执 '+inbox.id+' '+answer(i-1));
    if(i%3===2)lines.push(letter(i));
    finish(t,lines.join('\n'));
  }
  await settle();
  assert.equal(s.messages.length,15);
  assert.equal(s.messages.filter(m=>m.inline).length,10);
  for(const m of s.messages.filter(m=>!m.inline)){
    assert.equal(m.status,'delivering');
    finish(m,answer(ids.indexOf(m.from)));
  }
  await settle();
  for(const [i,id] of ids.entries()){
    const letters=s.messages.filter(m=>m.from===id);
    assert.equal(letters.length,1);
    const [m]=letters;
    assert.equal(m.to,ids[(i+1)%15]);assert.equal(m.body,letter(i));
    assert.equal(m.status,'handled');assert.equal(m.reply,answer(i));
    if(m.inline)assert.equal(m.receipt,true);
    assert.ok(m.created<=m.readyAt&&m.readyAt<=m.deliveredAt&&m.deliveredAt<=m.ended);
    assert.equal(turns.filter(x=>x===s.tasks[i].thread).length,i%3===0?2:1);
  }
  assert.equal(threads.length,16);assert.equal(turns.length,21);
  assert.equal(s.turnsUsed,20);assert.equal(s.unsent.length,0);assert.equal(s.pendingProgress.length,0);
  assert.equal(s.tasks.filter(t=>t.status==='done').length,15);
});
