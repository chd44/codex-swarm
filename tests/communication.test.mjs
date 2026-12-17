import {hive} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import vm from 'node:vm';
import { Swarm } from '../skills/codex-swarm/scripts/engine.mjs';
import { recipients } from '../skills/codex-swarm/scripts/messages.mjs';

const nextTick = () => new Promise(resolve => setImmediate(resolve));

function fixture(spec) {
  const api = new EventEmitter();
  const calls = [];
  let sequence = 0;
  api.call = async (method, params) => {
    calls.push({method, params});
    if (method === 'thread/start') return {thread:{id:'thread-'+ ++sequence},model:'test'};
    if (method === 'turn/start') return {turn:{id:'turn-'+ ++sequence}};
    throw Error('unexpected call '+method);
  };
  const state = {tasks:[],goal:'核对清单',title:'分工计划',cwd:'.',mode:'read-only',models:[{id:'test'}],
    version:1,connection:'ready',timeline:[],paused:false};
  const swarm = new Swarm(api,state,()=>{});
  const members = {};
  for (const [id,status,dependencies=[]] of spec) {
    const t = swarm.task({id,title:'标题 '+id,instruction:'职责 '+id,dependencies,model:'test'});
    t.status=status;
    if (id==='@plan') state.planner=t;
    else state.tasks.push(t);
    members[id]=t;
  }
  function finish(thread,text) {
    api.emit('notice','item/completed',{threadId:thread,item:{type:'agentMessage',text}});
    api.emit('notice','turn/completed',{threadId:thread,turn:{status:'completed'}});
  }
  return {swarm, ...members, calls, api, state, mail:swarm.mailroom,finish};
}

for (const status of ['stopped','failed']) test('retry preserves external queued mail for '+status, async () => {
  const f=fixture([['a','running'],['b',status],['c','done',['b']]]);
  f.a.thread='source';
  f.mail.route(f.c,'@b 旧任务信'); f.mail.route(f.b,'@a 旧交付'); f.mail.mail[1].status='handled';
  f.mail.route(f.a,'@b 旧回复'); f.mail.mail[2].status='handled';
  f.finish('source','@b 新问题');
  const letter=f.mail.mail.at(-1);
  assert.equal(letter.status,'queued');
  await f.swarm.action({op:'retry',id:'b'});
  assert.deepEqual(f.mail.mail.map(m=>m.status),['superseded','superseded','superseded','queued']);
  await nextTick(); f.finish(f.b.thread,'重跑完毕'); await nextTick();
  assert.equal(letter.status,'delivering');
  assert.equal(letter.thread,f.b.thread);
  f.finish(letter.thread,'处理完毕');
  assert.equal(letter.status,'handled');
  assert.equal(letter.reply,'处理完毕');
});

for (const kind of ['task','letter']) test('failed launch immediately releases slot for '+kind,async()=>{
  const f=fixture([['a','queued'],['b','queued'],['c','queued'],['d',kind==='task'?'queued':'done']]);
  const call=f.api.call.bind(f.api);
  f.state.parallelLimit=3;
  let rejectLaunch;
  f.api.call=(method,p)=>{
    if(method==='thread/start' && !rejectLaunch)return new Promise((_,reject)=>{rejectLaunch=reject;});
    return call(method,p);
  };
  f.swarm.tick();await nextTick();
  assert.equal(f.b.status,'running');assert.equal(f.c.status,'running');
  if(kind==='letter')f.mail.route(f.b,'@d 排队待送');
  rejectLaunch(Error('启动失败'));await nextTick();
  assert.equal(f.a.status,'failed');
  if(kind==='task')assert.equal(f.d.status,'running');
  else assert.equal(f.mail.mail[0].status,'delivering');
});

test('capacity-queued sibling must process mail before downstream runs',async()=>{
  const f=fixture([['a','done'],['x','running'],['y','running'],['z','running'],['c','queued',['a']],['b','queued']]);
  f.state.parallelLimit=3;
  f.mail.route(f.a,'@b 查证');f.swarm.tick();assert.equal(f.b.status,'queued');
  f.x.thread='free';f.finish('free','完成');await nextTick();
  assert.equal(f.b.status,'running');assert.equal(f.c.status,'queued');
  f.finish(f.b.thread,'成员交付');await nextTick();
  assert.equal(f.c.status,'queued');
  f.finish(f.b.thread,'处理完毕');await nextTick();assert.equal(f.c.status,'running');
});

test('three-hop participants hold dependent until the last reply completes',async()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a']],['d','done']]);
  f.mail.mail.push(
    {id:'old-root',chain:'old',from:'a',to:'b',status:'superseded',body:'旧请求'},
    {id:'old-tail',chain:'old',from:'b',to:'d',status:'handled',body:'旧转交',reply:'旧结论'},
    {id:'other',from:'b',to:'d',status:'handled',body:'无关请求',reply:'无关结论'}
  );
  f.mail.route(f.a,'@b 查证');
  const first=f.mail.mail.at(-1);
  f.swarm.tick();await nextTick();
  f.finish(first.thread,'@d 请再核对');await nextTick();
  const last=f.mail.mail.at(-1);
  assert.equal(last.status,'delivering');assert.equal(f.c.status,'queued');
  f.finish(last.thread,'核对完毕');await nextTick();assert.equal(f.c.status,'running');
  const start=f.calls.find(call=>call.method==='turn/start' && call.params.threadId===f.c.thread);
  const prompt=start.params.input[0].text;
  assert.ok(prompt.includes('@a → @b：@b 查证\n处理结果：@d 请再核对\n@b → @d：@d 请再核对\n处理结果：核对完毕'));
  assert.doesNotMatch(prompt,/旧请求|旧转交|旧结论|无关请求|无关结论/);
});

test('history keeps legacy envelopes without a chain independent',()=>{
  const f=fixture([['a','done'],['b','done'],['d','done']]);
  f.mail.mail.push(
    {id:'one',from:'a',to:'b',status:'handled',body:'查证',reply:'完成'},
    {id:'two',from:'b',to:'d',status:'handled',body:'旁支',reply:'完成'}
  );
  assert.equal(f.mail.history([]),'');
  assert.equal(f.mail.history(['a']),'@a → @b：查证\n处理结果：完成');
});

test('a task with unfinished dependencies cannot introduce a communication wait edge',async()=>{
  const f=fixture([['a','done'],['x','running'],['t','queued',['a','x']],['b','queued',['a']]]);
  f.mail.route(f.a,'@b @t 请核对');
  f.swarm.tick();await nextTick();
  assert.equal(f.t.status,'queued');
  assert.equal(f.b.status,'queued');
  f.x.thread='upstream';f.finish(f.x.thread,'完成');await nextTick();
  assert.equal(f.b.status,'running');
});

for(const [target, deps, status] of [['c',['a'],'queued'],['d',['e'],'queued'],['d',[],'failed'],['d',[],'stopped']]){
  test('mail cannot block prerequisite or unavailable recipient '+target+' '+deps+' '+status,async()=>{
    const f=fixture([['a','done'],['c','queued',['a']],['e','queued',['c']],...(target==='c'?[]:[[target,status,deps]])]);
    f.mail.route(f.a,'@'+target+' 请求');f.swarm.tick();await nextTick();
    assert.equal(f.c.status,'running');
  });
}

for(const recipient of ['b','@plan'])test('failed restored turn retries full context for '+recipient,async()=>{
  const f=fixture([['a','done'],['b','done'],['@plan','done']]);
  const target=f[recipient], handle=recipient==='@plan'?'@coordinator':'@b';
  target.result='先前的交付';target.mailThread='stale';target.thread='original';
  f.mail.route(f.a,handle+' 第一封');f.mail.route(f.a,handle+' 第二封');
  const rpc=f.api.call.bind(f.api);let attempts=0;const prompts=[];
  f.api.call=async(method,p)=>{
    if(method==='turn/start'){
      prompts.push(p.input[0].text);
      if(++attempts===1)throw Error('首轮未启动');
    }
    return rpc(method,p);
  };
  f.swarm.tick();await nextTick();
  assert.deepEqual(f.mail.mail.map(m=>m.status),['failed','delivering']);
  assert.notEqual(f.mail.mail[0].thread,f.mail.mail[1].thread);
  assert.equal(f.mail.threads.has(f.mail.mail[0].thread),false);
  assert.equal(target.mailThread,f.mail.mail[1].thread);
  for(const text of prompts){
    assert.match(text,/总目标：核对清单/);
    if(recipient==='b')assert.match(text,/此前交付：先前的交付/);
    else for(const word of ['@a','标题 a','职责 a','done','职责 b'])assert.ok(text.includes(word),word);
  }
  f.finish(target.mailThread,'收到');assert.equal(f.mail.mail[1].status,'handled');
});

const parserCases=[
  ['```@hidden```\n@b 收到',['b']],
  ['```js\n@hidden\n``` trailing\n@hidden\n````\t\n@b',['b']],
  ['  ~~~js\n@hidden\n```\n@hidden\n  ~~~~ \n@b',['b']],
  ['> @hidden\n\\@hidden\nx@hidden.org\n@a 自己\n`@hidden` 与 @b @b',['b']],
  ['``a` @hidden `` @coordinator',['@plan']],
  ['`跨行\n@hidden` @b',['b']],
  ['`没有闭合 @b',['b']],
];
for(const [i,[source,expected]] of parserCases.entries())test('same named mentions in router and panel '+(i+1),()=>{
  const members=['a','b','hidden','@plan'].map(id=>({id}));
  assert.deepEqual(recipients(source,members,'a').map(m=>m.to),expected);
  const browser=hive({source,ids:members.map(t=>t.id)});
  const actual=vm.runInContext("mentionIds({e:{kind:'done',message:source},sender:'a'},ids)",browser);
  assert.deepEqual(Array.from(actual),expected);
});

test('coordinator receives the current plan, including edited assignments and status',async()=>{
  const f=fixture([['@plan','done'],['a','running'],['b','failed']]);
  f.b.instruction='更新后的验收标准';
  f.mail.route(f.a,'@coordinator 请检查分工');f.swarm.tick();await nextTick();
  const prompt=f.calls.find(c=>c.method==='turn/start').params.input[0].text;
  for(const value of ['@a','标题 a','职责 a','running','@b','标题 b','更新后的验收标准','failed'])
    assert.ok(prompt.includes(value),value);
});

test('two queued sibling recipients sharing an upstream can both make progress',async()=>{
  const f=fixture([['a','done'],['b','queued',['a']],['d','queued',['a']]]);
  f.mail.route(f.a,'@b @d 请确认');f.swarm.tick();await nextTick();
  for(let i=0;i<6;i++){
    for(const j of [...f.mail.jobs.values()])f.finish(j.thread,'确认');
    for(const t of f.state.tasks.filter(t=>t.status==='running'))f.finish(t.thread,'已完成');
    await nextTick();
  }
  assert.ok(f.state.tasks.every(t=>t.status==='done'));
  assert.ok(f.mail.mail.every(m=>m.status==='handled'));
});

test('failed remote hop and unrelated open chain release only their own waiters',async()=>{
  const f=fixture([['a','done'],['b','done'],['d','done'],['x','running'],['c','queued',['a']]]);
  f.mail.route(f.a,'@b 查证');f.mail.route(f.d,'@x 无关请求');f.swarm.tick();await nextTick();
  f.finish(f.mail.mail[0].thread,'@d 再核对');await nextTick();
  assert.equal(f.c.status,'queued');
  const hop=f.mail.mail.at(-1);
  f.api.emit('notice','turn/completed',{threadId:hop.thread,turn:{status:'failed'}});
  await nextTick();
  assert.equal(hop.status,'failed');assert.equal(f.c.status,'running');
  assert.equal(f.mail.mail[1].status,'queued');
});

test('live mention graph counts accepted envelopes once, including in replay',()=>{
  const context=hive({state:{goal:'实测',messages:[]}});
  const result=vm.runInContext(`(()=>{
    const events=[
      {kind:'assign',agent:{id:'b'},from:'a',message:'@b 任务说明'},
      {kind:'done',agent:{id:'a'},message:'@b 工作留言'},
      {kind:'mailQueued',agent:{id:'b'},from:'a',message:'@b 工作留言'},
      {kind:'mailReply',agent:{id:'b'},message:'@a 重复已收束'},
      {kind:'mailLimited',agent:{id:'b'},message:'@a 重复已收束'}];
    return [edges(posts(events.slice(0,2)),'mention'),edges(posts(events),'mention')];
  })()`,context);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),[[],[{from:'a',to:'b',count:1}]]);
});

test('synchronous transport failure cannot double-book a freed slot',async()=>{
  const f=fixture(['a','b','c','d','e','f'].map(id=>[id,'queued']));
  f.state.parallelLimit=3;
  let fail=true;
  const call=f.api.call.bind(f.api);
  f.api.call=(method,p)=>{
    if(fail){fail=false;throw Error('transport unavailable');}
    return call(method,p);
  };
  f.swarm.tick();await nextTick();
  assert.equal(f.a.status,'failed');
  assert.equal(f.state.tasks.filter(t=>t.status==='running').length,3);
  assert.equal(f.state.tasks.filter(t=>t.status==='queued').length,2);
});

test('live send accepts one explicit progress line once and submits to the running turn',async()=>{
  const f=fixture([['a','running'],['b','running']]);
  Object.assign(f.a,{turn:'a1',thread:'ta'});Object.assign(f.b,{turn:'b1',thread:'tb'});
  const steers=[];f.api.call=async(method,params)=>{assert.equal(method,'turn/steer');steers.push(params);};
  const progress='> 发送 @b 引用\n\n```\n发送 @b 示例\n```\n发送 @b 接收口令';
  f.mail.progress(f.a,progress,'a1');f.mail.progress(f.a,progress,'a1');await nextTick();
  assert.equal(steers.length,1);assert.equal(steers[0].expectedTurnId,'b1');
  assert.equal(f.mail.mail.length,1);assert.equal(f.mail.mail[0].accepted,true);
  assert.equal(f.mail.finalText(f.a,'发送 @b 接收口令','a1'),'');
  f.finish('tb','回执 '+f.mail.mail[0].id+' 收到');assert.equal(f.mail.mail[0].status,'handled');
});
test('ordinary mentions only route on sender completion and use a separate reply turn',async()=>{
  const f=fixture([['a','running'],['b','running']]);
  Object.assign(f.a,{turn:'a1',thread:'ta'});Object.assign(f.b,{turn:'b1',thread:'tb'});
  f.api.emit('notice','item/completed',{threadId:'ta',turnId:'a1',item:{type:'agentMessage',text:'@b 核对'}});
  assert.equal(f.state.messages.length,0);assert.equal(f.calls.length,0);
  f.api.emit('notice','turn/completed',{threadId:'ta',turn:{id:'a1',status:'completed'}});
  assert.equal(f.state.messages[0].status,'queued');assert.equal(f.state.turnsUsed,0);
  f.finish('tb','初次交付');await nextTick();
  assert.equal(f.state.turnsUsed,1);
  assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
  assert.equal(f.calls.some(c=>c.method==='turn/steer'),false);
});
test('a late rejection of a worker live send cannot claim the original answer or retry silently',async()=>{
  const f=fixture([['a','running'],['b','running']]);
  Object.assign(f.a,{turn:'a1',thread:'ta'});Object.assign(f.b,{turn:'b1',thread:'tb'});
  let reject;
  const calls=[];
  f.api.call=(method,p)=>{calls.push([method,p.expectedTurnId]);return new Promise((_,no)=>{reject=no;});};
  f.api.emit('notice','item/completed',{threadId:'ta',turnId:'a1',item:{type:'agentMessage',text:'发送 @b 交付'}});
  f.finish('tb','与该消息无关的结果');
  reject(Error('turn ended'));await nextTick();
  f.finish('ta','发送 @b 交付');await nextTick();
  assert.deepEqual(calls,[['turn/steer','b1']]);assert.equal(f.state.turnsUsed,0);
  assert.equal(f.state.messages.length,1);
  const [m]=f.state.messages;
  assert.equal(m.status,'failed');assert.match(m.error,/turn ended/);
  assert.equal(m.reply,undefined);assert.equal(m.turnResult,undefined);
});
test('a late live-send acknowledgement is bound to its original turn',async()=>{
  const f=fixture([['a','running'],['b','running']]);
  Object.assign(f.b,{turn:'b1',thread:'tb'});
  let ack;f.api.call=()=>new Promise(resolve=>{ack=resolve;});
  f.mail.progress(f.a,'发送 @b 交付','a1');
  f.finish('tb','回执 '+f.mail.mail[0].id+' 完成');ack();await nextTick();assert.equal(f.mail.mail[0].status,'handled');
  f.b.status='running';f.b.turn='b2';await assert.rejects(f.swarm.action({op:'steer',id:'b',turn:'b1',text:'late'}),/已经结束/);
});

test('replay slots stay fixed when a hive grows beyond its first ring or a worker retires',()=>{
  const context=hive({});
  const {memberLayout,rosterIds}=context;
  const events=Array.from({length:20},(_,n)=>({kind:'assign',agent:{id:'worker-'+n}}));
  for(const width of [390,820])for(const hive of [true,false]){
    const early=memberLayout(rosterIds(events.slice(0,3),[]),width,hive);
    const late=memberLayout(rosterIds([...events,{kind:'removed',agent:events[0].agent}],[]),width,hive);
    for(const [id,point] of early.coords)assert.deepEqual(late.coords.get(id),point);
    assert.equal(new Set([...late.coords.values()].map(p=>p.join(','))).size,21);
  }
});

test('board groups interleaved hops by recorded chain, leaving unrelated and legacy posts separate',()=>{
  const context=hive({});
  const rows=['ab','xy',undefined,'bd','ab','bd','old'].map((mailId,i)=>({i,e:{mailId}}));
  const letters=new Map([['ab',{id:'ab',chain:'first'}],['bd',{id:'bd',chain:'first'}],['xy',{id:'xy',chain:'second'}],['old',{id:'old'}]]);
  const groups=context.boardGroups(rows,letters);
  assert.deepEqual(Array.from(groups,g=>[g.chain,Array.from(g.posts,p=>p.i)]),[['second',[1]],[null,[2]],['first',[0,3,4,5]],['old',[6]]]);
});

test('chat follow-up reaches the existing team and preserves the original delivery',async()=>{
  const f=fixture([['@plan','done'],['review','done']]);
  f.review.result='初次交付';
  await f.swarm.action({op:'followup',id:'review',text:'复查边界'});await nextTick();
  const m=f.mail.mail[0];
  assert.equal(m.from,'@user');assert.equal(m.to,'review');assert.equal(m.status,'delivering');
  const prompt=f.calls.filter(c=>c.method==='turn/start').at(-1).params.input[0].text;
  for(const phrase of ['初次交付','复查边界'])assert.ok(prompt.includes(phrase));
  f.finish(m.thread,'复查已完成');
  assert.equal(m.reply,'复查已完成');assert.equal(f.review.result,'初次交付');
  assert.deepEqual(f.state.tasks.map(t=>t.id),['review']);
});

test('scheduler identifies the actual pending mail recipient',async()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a']]]);
  f.mail.route(f.a,'@b 请核对');f.swarm.tick();await nextTick();
  assert.deepEqual(f.c.waitingMail,['b']);
  f.finish(f.mail.mail[0].thread,'已核对');await nextTick();
  assert.equal(f.c.status,'running');assert.deepEqual(f.c.waitingMail,[]);
});

test('chat follow-up waits for structured planning and preserves manual pause',async()=>{
  const f=fixture([['@plan','running']]);
  f['@plan'].thread='planning';f['@plan'].turn='plan-turn';
  await f.swarm.action({op:'followup',id:'@plan',text:'复核计划'});
  assert.equal(f.mail.mail[0].status,'queued');assert.equal(f.calls.length,0);
  f['@plan'].status='done';f.state.paused=true;f.state.pausedBeforeClose=true;
  await f.swarm.action({op:'followup',id:'@plan',text:'补充细节'});
  assert.ok(f.state.paused);assert.equal(f.calls.length,0);
  await f.swarm.action({op:'pause',value:false});await nextTick();
  assert.equal(f.mail.mail[0].status,'delivering');
});

test('member number is stable across removed teammates and replay',()=>{
  const context=hive({});
  assert.equal(vm.runInContext(`(()=>{
    const events=['a','b','a','c'].map(id=>({agent:{id}}));
    const ids=rosterIds(events,[{id:'b'},{id:'c'}]);
    return memberMark('b',ids).number==='02' && memberMark('c',ids).number==='03'
      && memberMark('@plan',ids)===null && memberMark('b',ids).color!==memberMark('c',ids).color;
  })()`,context),true);
});

test('coordinator sees current worker deliverables after reopening an automatically paused run',async()=>{
  const f=fixture([['@plan','done'],['a','done']]);
  f.state.paused=true;f.state.pausedBeforeClose=false;f.a.result='验收值为 47';
  await f.swarm.action({op:'followup',id:'@plan',text:'验收值是多少？'});await nextTick();
  assert.equal(f.state.paused,false);
  assert.match(f.calls.at(-1).params.input[0].text,/@a：验收值为 47/);
});

test('user follow-up injected into an active worker returns only its own explicit reply',async()=>{
  const f=fixture([['a','running']]);
  f.a.thread='original-thread';f.a.turn='original-turn';
  f.api.call=async(method,p)=>{assert.equal(method,'turn/steer');assert.equal(p.expectedTurnId,'original-turn');return {};};
  const receipt=await f.swarm.action({op:'followup',id:'a',text:'请补充来源'});
  await nextTick();f.finish('original-thread','任务报告\n回执 '+receipt.id+' 已补充来源');
  const m=f.mail.mail.find(m=>m.id===receipt.id);
  assert.equal(m.reply,'已补充来源');assert.equal(m.status,'handled');
});

for(const [answer,label] of [['**手机竖屏盲测受阻，尚未完成首轮。**','环境受阻'],['[部分完成] 第二项还需验证','部分完成'],['[等待协助] 请提供输入','等待协助']]){
  test('incomplete worker blocks dependent delivery '+label,async()=>{
    const f=fixture([['a','running'],['b','queued',['a']]]);
    f.a.thread='worker';f.finish('worker',answer);await nextTick();
    assert.equal(f.a.status,'failed');assert.ok(f.a.error.includes(label));
    assert.equal(f.b.status,'queued');assert.equal(f.a.result,answer);
  });
}

test('failed reviewer returns coordinator letter without spending a turn',()=>{
  const f=fixture([['@plan','done'],['b','failed']]);
  f.mail.route(f['@plan'],'@b 改看截图');f.swarm.tick();
  assert.equal(f.mail.mail[0].status,'failed');assert.match(f.mail.mail[0].error,/重跑/);
  assert.equal(f.calls.length,0);
});

test('one browser probe protects peers on sandbox failure',async()=>{
  const f=fixture([['a','queued'],['b','queued'],['c','queued']]);
  f.a.instruction=f.b.instruction='使用 Playwright 启动 Chromium 实操盲测';
  f.swarm.tick();await nextTick();
  assert.equal(f.c.status,'running');
  const [probe,peer]=[f.a,f.b].sort((a,b)=>b.status.localeCompare(a.status));
  assert.equal(peer.status,'queued');
  f.finish(probe.thread,'[环境受阻] mkdtemp EPERM');await nextTick();
  assert.equal(peer.status,'failed');assert.match(peer.error,/预检/);
});

test('planner sees followup and missing receipts without repeating unchanged deliveries',async()=>{
  const f=fixture([['@plan','done'],['b','done']]);
  const q=f['@plan'];f.b.result='原始报告';f.b.verdict={kind:'return'};
  const send=async()=>{
    await f.swarm.action({op:'followup',id:'@plan',text:'检查结果'});await nextTick();
    const prompt=f.calls.filter(c=>c.method==='turn/start').at(-1).params.input[0].text;
    f.finish(q.mailThread||f.mail.mail.at(-1).thread,'已查');await nextTick();return prompt;
  };
  assert.match(await send(),/原始报告/);
  f.mail.mail.push({id:'r',to:'b',from:'@plan',body:'复查'},{id:'u',to:'b',from:'@plan',body:'查 b.md'});f.mail.recordAnswer(f.mail.mail.at(-2),f.b,'[补测] 已通过，报告 b.md');
  f.mail.recordAnswer(f.mail.mail.at(-1),f.b,'');
  const next=await send();
  assert.match(next,/报告 b.md/);assert.match(next,/未回执/);assert.doesNotMatch(next,/原始报告/);
  assert.equal(f.b.verdict.kind,'return');
});

test('recover missing final event from matching completed mail turn only',async()=>{
  const f=fixture([['a','done'],['b','done']]);
  f.mail.route(f.a,'@b 请交报告');f.swarm.tick();await nextTick();
  const m=f.mail.mail[0];
  const job=f.mail.jobs.get('b');
  f.api.emit('notice','turn/completed',{threadId:m.thread,turn:{id:job.turn,status:'completed',
    items:[{type:'agentMessage',phase:'final_answer',text:'报告完成'}]}});
  assert.equal(m.reply,'报告完成');
});

test('panel distinguishes later recheck from original review and warns before repeat',()=>{
  const workers=[{id:'a',status:'failed',error:'原验收失败'}];
  const messages=[{to:'a',status:'handled',reply:'补测完成'},{to:'a',status:'delivered'}];
  const ctx=hive({workers,messages});
  const text=vm.runInContext('nextSteps({workers,messages}).map(x=>x.text).join(" ")',ctx);
  assert.match(text,/原验收失败/);assert.match(text,/补测完成/);assert.match(text,/核对成果/);
});

test('successful browser preflight releases peers while pilot still runs',async()=>{
  const f=fixture([['a','queued'],['b','queued']]);
  f.a.instruction=f.b.instruction='Playwright 实操';
  f.swarm.tick();await nextTick();
  const pilot=f.state.tasks.find(t=>t.status==='running');
  f.api.emit('notice','item/completed',{threadId:pilot.thread,item:{type:'agentMessage',phase:'commentary',text:'[浏览器预检通过]'}});
  await nextTick();assert.ok(f.state.tasks.every(t=>t.status==='running'));
});

test('a commentary-only blocked turn cannot deliver',()=>{
  const f=fixture([['a','running']]);f.a.thread='worker';
  f.api.emit('notice','item/completed',{threadId:'worker',item:{type:'agentMessage',phase:'commentary',text:'正在测试'}});
  f.api.emit('notice','turn/completed',{threadId:'worker',turn:{status:'completed'}});
  assert.equal(f.a.status,'failed');
});

test('fresh planner thread receives current evidence again after live delta suppression',async()=>{
  const f=fixture([['@plan','done'],['b','done']]);
  const q=f['@plan'];f.b.result='结果'.repeat(700);
  f.mail.mail.push({id:'m',to:'b',from:'@plan',body:'复查',status:'handled',reply:'复测证据'.repeat(100)});
  async function ask(){
    f.mail.followup(q,'进度');await nextTick();
    const prompt=f.calls.filter(c=>c.method==='turn/start').at(-1).params.input[0].text;
    f.finish(f.mail.mail.at(-1).thread,'收到');await nextTick();return prompt;
  }
  const full=await ask(),delta=await ask();
  assert.ok(full.length-delta.length>=1800);
  assert.doesNotMatch(delta,/复测证据/);
  f.mail.threads.clear();
  const restored=await ask();
  assert.ok(restored.includes(f.b.result)&&restored.includes('复测证据'));
});
