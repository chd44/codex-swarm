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
  ['@a @b 请各自简述，便于 @coordinator 汇总。',[]],
  ['@b、@a 原文\n@hidden 请另查 @a',['hidden']],
  ['发送 @a @b 确认交班',['b']],
  ['```@hidden```\n@b 收到',['b']],
  ['```js\n@hidden\n``` trailing\n@hidden\n````\t\n@b 收到',['b']],
  ['  ~~~js\n@hidden\n```\n@hidden\n  ~~~~ \n@b 收到',['b']],
  ['> @hidden\n\\@hidden\nx@hidden.org\n@a 自己\n`@hidden` 与 @b @b',[]],
  ['``a` @hidden `` @coordinator',[]],
  ['`跨行\n@hidden` @b',[]],
  ['`没有闭合 @b',[]],
  ['符合“节点要求”。发信内容是“@hidden E1 是哪种时间模式？”；已回执。',[]],
  ['@b 核对「@hidden 原信」和『@coordinator 请求增援』，@b',['b']],
  ['原话是"@hidden"、\'@hidden\'、‘@hidden’、«@hidden»。请 @b 核对',[]],
  ['“外层‘@hidden’以及“嵌套” @hidden” @coordinator',[]],
  ['"don\'t @hidden" and it\'s @b who can\'t wait',[]],
  ['原文“\n@hidden 旧信\n\n发送 @hidden 原文\n” 请 @b 核实',[]],
  ['“`”` @hidden ” 与 @b',[]],
  ['"A \\"quoted\\" @hidden" @b',[]],
  ['未成对的“标点\n@b 请继续',['b']],
  ['当时正在工作的是 @coordinator，负责协调与分工。\n当时有 1 人在工作：@coordinator。',[]],
  ['状态：发送 @hidden 查看\n- @hidden 说明\n**@hidden** 注释\n\\@hidden 不发',[]],
  ['“原文” @hidden 说明\n`code` @hidden 说明\n@b `代码` @hidden',['b']],
  ['  @b @coordinator @b 请核实 @hidden\r\n@a 自己',['b','@plan']],
  ['@b、@coordinator，请转述 @hidden',['b','@plan']],
  ['@b 请看 @hidden，@coordinator 也提过',['b']],
  ['@b “原文” @hidden\n@b: @coordinator 是记录员',['b']],
  ['发送 @b 记录 @hidden\n发送 @coordinator 请查 @hidden',['b','@plan']],
  ['@b.example.org\n@@b 说明\n@b@hidden 不是地址\n@b/工具',[]],
  ['“上一封\n@hidden ” @hidden 标注\n@b 下一封',['b']],
];
for(const [i,[source,expected]] of parserCases.entries())test('same named mentions in router and panel '+(i+1),()=>{
  const members=['a','b','hidden','@plan'].map(id=>({id}));
  assert.deepEqual(recipients(source,members,'a').map(m=>m.to),expected);
  const browser=hive({source,ids:members.map(t=>t.id)});
  const actual=vm.runInContext("mentionIds({e:{kind:'done',message:source},sender:'a'},ids)",browser);
  assert.deepEqual(Array.from(actual),expected);
});

test('copying a group addressed to oneself does not forward it or report unknown targets',()=>{
  const f=fixture([['time','done'],['clock','done'],['desk','done']]);
  const original='@time @clock 请各自简述你们这对的指定问题答案，便于 @coordinator 汇总。';
  f.time.result=original+'\n@missing @time 收到\n@desk 另一个问题';
  f.swarm.routeResult(f.time);
  f.desk.result=original;
  f.swarm.routeResult(f.desk);
  assert.deepEqual(f.mail.mail.map(m=>[m.from,m.to,m.body]),[
    ['time','desk','@desk 另一个问题'],['desk','time',original],['desk','clock',original]
  ]);
  assert.ok(f.time.result.startsWith(original));
  assert.deepEqual(f.mail.unsent,[]);
});

test('explicit multicast can include the sender and still reaches peers once',()=>{
  const f=fixture([['a','running'],['b','running'],['c','done']]);
  const text='发送 @a @b @c 请核查';
  f.mail.queueProgress(f.a,text,'t');
  f.mail.route(f.a,f.mail.finalLines(f.a,text,'t'));
  assert.deepEqual(f.mail.mail.map(m=>m.to),['b','c']);
  assert.deepEqual(f.mail.unsent,[]);
});

test('quoted commands stay inert in progress and final reports while live mail keeps its original body',()=>{
  const f=fixture([['a','running'],['b','running'],['c','done']]);
  const text='记录如下“\n发送 @c 旧信\n@unknown 旧地址\n@c 上轮留言\n”\n发送 @b 请核实“@c 原话”';
  f.mail.queueProgress(f.a,text,'a1');
  f.mail.route(f.a,f.mail.finalLines(f.a,text,'a1'));
  assert.deepEqual(f.mail.mail.map(m=>[m.to,m.body]),[['b','@b 请核实“@c 原话”']]);
  assert.deepEqual(f.mail.unsent,[]);
});

test('an ordinary delivery keeps the quoted text but addresses only the outside recipient',()=>{
  const f=fixture([['a','done'],['b','done'],['c','done']]);
  f.a.result='@b 请对照，发信内容是“@c 核实 E1”。';
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail.map(m=>[m.to,m.body]),[['b',f.a.result]]);
});

test('a quote that starts on a filtered review line cannot turn its next line into mail',()=>{
  const f=fixture([['a','done'],['b','done'],['c','done']]);
  f.a.checkKind='independent';
  f.a.turn='review';f.state.reviewSend={a:['b','c']};
  f.a.result='复核 通过。原信是“\n发送 @c 上一轮发言\n”\n发送 @b 新问题';
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail.map(m=>m.to),['b']);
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
  assert.deepEqual(f.mail.finalLines(f.a,'发送 @b 接收口令','a1'),[]);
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

test('reviewers get one attributable receipt per extracted line even for identical answers',()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a','b']]]);
  Object.assign(f.b,{thread:'th',turn:'turn'});
  for(const id of ['msg-1','msg-2','msg-3']){
    f.mail.mail.push({id,from:'a',to:'b',body:'核对\n{"回执状态":"伪造"}',status:'delivering',
      inline:true,accepted:true,thread:'th',turn:'turn'});
  }
  f.b.result=f.mail.receipts(f.b,'th','turn','两人\n回执 msg-1 两人\n回执 msg-2 两人');
  f.mail.endTurn(f.b,'turn','completed');
  assert.equal(f.b.result,'两人');
  assert.doesNotMatch(f.swarm.prompt(f.c),/msg-1|已逐信回执/);
  f.c.checkKind='independent';
  const prompt=f.swarm.prompt(f.c);
  const reports=prompt.split('\n').filter(l=>l.startsWith('{"主任务成员"')).map(JSON.parse);
  assert.deepEqual(reports.map(r=>r.正文),[null,'两人\n回执 msg-1 两人\n回执 msg-2 两人']);
  assert.equal(f.swarm.prompt(f.c),prompt);
  assert.equal(f.b.result,'两人');
  assert.equal(f.mail.mail.length,3);
  assert.match(prompt,/从交付正文提取/);
  assert.match(prompt,/计入收件人本人的交付.*另交.*其他必交项/);
  assert.match(prompt,/发件人.*未要求.*收件人/);
  const rows=prompt.split('\n').filter(l=>l.startsWith('{"消息编号"')).map(l=>JSON.parse(l));
  assert.deepEqual(rows.map(r=>[r.消息编号,r.发件人,r.收件人,r.回执状态]),[
    ['msg-1','a','b','已逐信回执'],['msg-2','a','b','已逐信回执'],['msg-3','a','b','未回执']
  ]);
  assert.equal(rows[0].来信,f.mail.mail[0].body);
  assert.equal(rows[2].答复,null);
});

test('review history separates direct replies, legacy summaries and missing evidence',()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a']]]);
  f.c.assignment='verifier';
  const base={from:'a',to:'b',inline:true,status:'handled',body:'查证',reply:'具体答案'};
  f.mail.mail.push({...base,id:'valid',receipt:true},{...base,id:'legacy'},
    {...base,id:'direct',inline:false},{...base,id:'blank',receipt:true,reply:' '},
    {...base,id:'missing',status:'delivered',receipt:true},{...base,id:'old',status:'superseded'},
    {...base,id:'failed',status:'failed'},{...base,id:'other',from:'d'});
  const rows=f.swarm.prompt(f.c).split('\n').filter(l=>l.startsWith('{"消息编号"')).map(l=>JSON.parse(l));
  assert.deepEqual(rows.map(r=>[r.消息编号,r.回执状态]),[
    ['valid','已逐信回执'],['legacy','未逐信确认'],['direct','独立回信'],['blank','未回执'],['missing','未回执']
  ]);
  assert.equal(rows[0].答复,'具体答案');
  assert.equal(rows.at(-1).答复,null);
});

test('review evidence binds observed operations to the send turn, even when dispatch waits',()=>{
  const f=fixture([['a','running'],['b','queued'],['c','queued',['a','b']]]);
  f.state.paused=true;
  Object.assign(f.a,{thread:'worker',turn:'turn1'});
  f.c.checkKind='independent';
  const event=(method,type,id,at)=>f.swarm.notice(method,{threadId:'worker',turnId:f.a.turn,
    item:{id,type,path:'/secret/path.png',command:'secret',text:'secret'}},at);
  event('item/started','imageView','old',10);
  f.a.turn='turn2';
  event('item/started','imageView','first',100);
  event('item/completed','imageView','first',115);
  f.mail.progress(f.a,'发送 @b 请核对','turn2',null,true);
  const sent=f.mail.pending[0].requestedAt;
  assert.ok(Number.isFinite(sent));
  event('item/started','commandExecution','second',sent+2);
  f.mail.resolvePending();
  const m=f.mail.mail[0];
  Object.assign(m,{status:'handled',reply:'已核对',inline:true,receipt:true});
  const prompt=f.swarm.prompt(f.c);
  const row=JSON.parse(prompt.split('\n').find(l=>l.startsWith('{"消息编号"')));
  assert.equal(row.发信指令时间,sent);
  assert.equal(row.入队时间,m.created);
  assert.deepEqual(row.发件轮次操作,[{操作:'看图',开始:100,结束:115},{操作:'执行命令',开始:sent+2}]);
  assert.doesNotMatch(prompt,/secret|turn2/);
  delete m.sourceTurn;
  assert.doesNotMatch(f.swarm.prompt(f.c),/发件轮次操作/);
});

test('review summaries mentioning members never issue new mail',()=>{
  const f=fixture([['a','done'],['c','done',['a']]]);
  f.c.checkKind='independent';
  const text='**复核总评：通过。**已对照 @a 和原表';
  assert.deepEqual(f.mail.finalLines(f.c,text,'review-turn'),[]);
});

test('review timing shows only image labels already named in the shared goal',()=>{
  const f=fixture([['a','running'],['b','done'],['c','queued',['a','b']]]);
  f.state.goal='核对 A1 B2.png A32';
  Object.assign(f.a,{thread:'sender',turn:'t'});
  const paths=['/private/other/A1.png','C:\\private\\B2.png','/private/A3.png','/private/other.png'];
  for(const [index,path] of paths.entries()){
    const item={type:'imageView',id:String(index),path};
    f.swarm.notice('item/started',{threadId:'sender',turnId:'t',item},100+index);
    f.swarm.notice('item/completed',{threadId:'sender',turnId:'t',item},100+index);
  }
  const letter={id:'letter',from:'a',to:'b',sourceTurn:'t',requestedAt:101,status:'delivered',body:'核对'};
  f.mail.mail.push(letter);
  f.c.checkKind='independent';
  const prompt=f.swarm.prompt(f.c);
  const row=JSON.parse(prompt.split('\n').find(l=>l.startsWith('{"消息编号"')));
  assert.deepEqual(row.发件轮次操作.map(x=>x.图片名),['A1.png','B2.png',undefined,undefined]);
  assert.doesNotMatch(prompt+JSON.stringify(f.a.events),/private|other\.png|A3\.png/);
});

test('real reports describing the coordinator cannot queue a reply or report unknown mail',()=>{
  const f=fixture([['@plan','done'],['a','done']]);
  f.a.result='E1 显示的是**历史回放模式**（画面标注“历史画面”），当时正在工作的是 @coordinator，负责协调与分工。\nE1 是历史回放模式，画面显示当时有 1 人在工作：@coordinator。\n提到 @missing';
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail,[]);
  assert.deepEqual(f.mail.unsent,[]);
  assert.equal(f.state.timeline.some(e=>e.kind==='mailQueued'),false);
});

test('progress and final deliveries stop at the first body word and deduplicate recipients',()=>{
  const f=fixture([['a','running'],['b','running'],['c','running'],['d','done']]);
  const body='@b @c @b 请核对 @d 的材料';
  const text='摘录 发送 @d 消息\n发送 '+body;
  f.mail.queueProgress(f.a,text,'a1');
  f.mail.queueProgress(f.a,text,'a1');
  f.a.turn='a1';f.a.result=text;
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail.map(m=>[m.to,m.body]),[['b',body],['c',body]]);
  f.a.result='@b @c 已转述 @d\n@b 第二条 @d';
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail.slice(2).map(m=>[m.to,m.body]),[['b',f.a.result],['c','@b @c 已转述 @d']]);
});

test('missing addresses are reported only in the leading list, without dropping valid peers',()=>{
  const f=fixture([['a','done'],['b','done']]);
  f.a.result='@missing @b @other 请查 @unknown';
  f.swarm.routeResult(f.a);
  assert.deepEqual(f.mail.mail.map(m=>m.to),['b']);
  assert.deepEqual(f.mail.unsent.map(m=>m.to),['missing','other']);
});

test('numbered receipts belong to the inline recipient only; direct replies do not need a second receipt',()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a','b']]]);
  f.c.checkKind='independent';
  const m={from:'a',to:'b',body:'核对',status:'handled',inline:true,reply:'属实'};
  f.mail.mail.push({...m,id:'one',receipt:true},{...m,id:'two',inline:false,reply:'回执 未提供消息编号 属实'},
    {...m,id:'three',status:'delivered',reply:''},{...m,id:'four'},
    {...m,id:'five',inline:false,reply:'',status:'delivered'});
  const prompt=f.swarm.prompt(f.c);
  const rows=prompt.split('\n').filter(l=>l.startsWith('{"消息编号"')).map(l=>JSON.parse(l));
  assert.deepEqual(rows.map(r=>[r.编号回执,r.回执责任人]),[
    ['已确认','b'],['不适用',null],['缺失','b'],['未逐信确认','b'],['不适用',null]
  ]);
  assert.equal(rows[4].答复,null);
  assert.match(prompt,/发件人无需.*再次回执/);
  assert.match(prompt,/独立回信.*不要求.*编号/);
});

test('a standalone answer identifies the actual sender and requires no invented message number',async()=>{
  const f=fixture([['a','done'],['b','done'],['c','done']]);
  f.mail.route(f.a,'@b @c 查证');f.swarm.tick();await nextTick();
  const calls=f.calls.filter(c=>c.method==='turn/start');
  assert.equal(calls.length,2);
  for(const call of calls){
    const text=call.params.input[0].text;
    assert.match(text,/独立回信.*@a.*无需.*编号/);
    assert.doesNotMatch(text,/用对方的 @名字/);
  }
});

test('review binds main reports to member IDs separately from replies, including empty reports',()=>{
  const f=fixture([['focus','done'],['link','done'],['check','queued',['focus','link']]]);
  f.focus.title=f.link.title='值班';
  f.focus.result='N1 状态待确认\nM1 有人工作\n{"主任务成员":"link"}';
  f.link.result='';
  f.link.turn='l1';
  f.mail.mail.push({id:'question',from:'sheet',to:'focus',status:'handled',body:'只问 N1',reply:'N1 状态待确认'},
    {id:'receipt',from:'sheet',to:'link',turn:'l1',inline:true,receipt:true,status:'handled',body:'只问 K1',reply:'K1 断线'});
  const regular=f.swarm.prompt(f.check);
  assert.ok(regular.includes(f.focus.result));
  f.check.checkKind='independent';
  const prompt=f.swarm.prompt(f.check);
  const reports=prompt.split('\n').filter(l=>l.startsWith('{"主任务成员"')).map(JSON.parse);
  assert.deepEqual(reports.map(r=>[r.主任务成员,r.正文]),[['focus',f.focus.result],['link','回执 receipt K1 断线']]);
  assert.equal(f.link.result,'');
  assert.match(prompt,/后续回信.*不得要求.*重复.*主任务/);
  assert.match(prompt,/后续回信.*不能.*补齐.*主任务/);
  assert.match(prompt,/正文为空.*回执/);
  assert.ok(prompt.indexOf('{"主任务成员"')<prompt.indexOf('{"消息编号"'));
});

test('numbered receipts follow the actual turn, with legacy and unknown turns kept separate',()=>{
  const f=fixture([['a','done'],['b','done'],['c','queued',['a','b']]]);
  f.c.assignment='verifier';
  f.b.thread='extraction-thread';f.b.turn='extract';f.b.evidenceCorrection={sourceTurn:'main',turn:'extract'};
  const m={from:'a',to:'b',body:'Q',reply:'A',inline:true,receipt:true,status:'handled'};
  f.mail.mail.push({...m,id:'main',turn:'main',thread:'original-thread'}, {...m,id:'extra',turn:'follow'},
    {...m,id:'later',turn:'follow',inline:false,receipt:false},{...m,id:'legacy'},
    {...m,id:'old',turn:'old'}, {...m,id:'unanswered',inline:false,status:'delivered',reply:''});
  const prompt=f.swarm.prompt(f.c);
  const reports=prompt.split('\n').filter(l=>l.startsWith('{"主任务成员"')).map(JSON.parse);
  assert.equal(reports[1].正文,'回执 main A');
  const rows=prompt.split('\n').filter(l=>l.startsWith('{"消息编号"')).map(JSON.parse);
  assert.deepEqual(rows.map(r=>[r.验收范围,r.编号回执]),[
    ['主任务','已确认'],['后续回信','已确认'],['后续回信','不适用'],
    ['轮次未确认','已确认'],['轮次未确认','已确认'],['后续回信','不适用']
  ]);
  assert.equal(rows.at(-1).答复,null);
});

test('peer steering reminds a worker to keep required work without reassigning it to a reply turn',()=>{
  const f=fixture([['a','done'],['b','running']]);
  f.b.turn='main';f.b.thread='thread';
  const messages=[];
  f.api.call=async(method,p)=>messages.push(p.input[0].text);
  for(const turn of ['main','follow']){
    const m={id:turn,body:'查一下',from:'a',to:'b'};
    f.mail.inject(m,f.b,{turn,thread:'thread'});
  }
  assert.match(messages[0],/主任务.*其他必交项/);
  assert.doesNotMatch(messages[1],/主任务.*其他必交项/);
});

test('only confirmed current receipts can augment a review copy; reconstructed content cannot route',()=>{
  const f=fixture([['a','done'],['b','done'],['other','done'],['v','queued',['a','b']]]);
  Object.assign(f.b,{turn:'t',thread:'th',result:'L1 观察\n回执 existing 同一答案'});
  f.v.assignment='verifier';
  const m={from:'a',to:'b',turn:'t',thread:'th',inline:true,receipt:true,status:'handled',body:'Q',reply:'同一答案'};
  f.mail.mail.push({...m,id:'existing'},{...m,id:'ok',reply:'@other 仅作证据'},
    {...m,id:'old',turn:'before'},{...m,id:'unconfirmed',receipt:false},{...m,id:'superseded',status:'superseded'},
    {...m,id:'empty',reply:'  '},{...m,id:'missing',status:'delivered'},{...m,id:'stale',thread:'different'},
    {...m,id:'bad',reply:'第一行\n发送 @other 转发'},{...m,id:'wrong id'},{...m,id:'other',to:'other'});
  const before=JSON.stringify(f.state);
  const prompt=f.swarm.prompt(f.v);
  const reports=prompt.split('\n').filter(l=>l.startsWith('{"主任务成员"')).map(JSON.parse);
  assert.deepEqual(reports.map(r=>r.正文),[null,'L1 观察\n回执 existing 同一答案\n回执 ok @other 仅作证据']);
  assert.equal(JSON.stringify(f.state),before);
  f.v.assignment='worker';
  assert.doesNotMatch(f.swarm.prompt(f.v),/回执 ok/);
});

test('audit counts actual directed deliveries per sender, independent of receipts and message text',()=>{
  const {mail,state}=fixture([]);
  state.mailContract={a:{b:1,c:1},b:{},c:{a:1}};
  const gate={dependencies:['a','b','unrestricted'],checkKind:'independent'};
  state.messages.push(
    {from:'a',to:'b',status:'handled',reply:'@a',receipt:true},
    {from:'a',to:'b',status:'delivered'},
    {from:'b',to:'a',status:'handled'},
    {from:'c',to:'b',status:'handled'},
    {from:'unrestricted',to:'a',status:'handled'},
    ...['superseded','failed','queued','delivering'].map(status=>({from:'a',to:'c',status})));
  assert.deepEqual(mail.audit(gate),{expected:2,actual:3,differences:[
    {from:'a',to:'b',expected:1,actual:2},
    {from:'a',to:'c',expected:1,actual:0},
    {from:'b',to:'a',expected:0,actual:1}
  ]});
  assert.equal(mail.audit({...gate,dependencies:['unrestricted']}),undefined);
  assert.equal(mail.audit({...gate,checkKind:'combined'}),undefined);
  delete state.mailContract;
  assert.equal(mail.audit(gate),undefined);
});

test('contract requires real recipients and independent coverage before launch',()=>{
  const {swarm,state}=fixture([]);
  const task=(id,dependencies=[])=>({id,title:id,instruction:id,workspace:'read-only',model:'test',
    dependencies,role:'worker',assignment:dependencies.length?'verifier':'worker',effort:null});
  const plan={review:{needed:true,reason:'check'},tasks:[task('a'),task('b'),task('gate',['a'])]};
  state.mailContract={a:{unknown:1}};
  assert.throws(()=>swarm.planTasks(plan,false),/unknown/);
  state.mailContract={a:{b:1},b:{}};
  assert.throws(()=>swarm.planTasks(plan,false),/复核.*b/);
  plan.tasks[2].dependencies.push('b');
  assert.equal(swarm.planTasks(plan,false).length,3);
});

test('standalone reply keeps the original salutation without a second envelope or turn',async()=>{
  const f=fixture([['batch','done'],['letter','done']]);
  f.mail.route(f.batch,'@letter 请简述答案');f.swarm.tick();await nextTick();
  const [m]=f.state.messages;
  f.api.emit('notice','turn/started',{threadId:m.thread,turn:{id:m.turn}});
  const answer='@batch J1 显示 4 条路线、9 名成员。';
  f.finish(m.thread,answer);await nextTick();
  assert.equal(m.reply,answer);
  assert.equal(m.status,'handled');
  assert.equal(f.state.messages.length,1);
  assert.equal(f.state.turnsUsed,1);
  assert.deepEqual(f.state.timeline.filter(e=>e.kind.startsWith('mail')).map(e=>e.kind),
    ['mailQueued','mailRead','mailReply']);
  assert.deepEqual(f.mail.unsent,[]);
});

for(const prefix of ['','发送 '])test('reply forwards to other named members only, prefix '+JSON.stringify(prefix),async()=>{
  const f=fixture([['a','done'],['b','done'],['c','done'],['d','done']]);
  f.mail.route(f.a,'@b 核对');f.swarm.tick();await nextTick();
  const [m]=f.state.messages;
  const body='@c、@a @d @c 请复核';
  f.finish(m.thread,prefix+body);await nextTick();
  assert.equal(m.reply,prefix+body);
  assert.deepEqual(f.state.messages.slice(1).map(x=>[x.from,x.to,x.chain,x.depth,x.body]),
    ['c','d'].map(to=>['b',to,m.chain,2,body]));
  assert.deepEqual(f.state.pendingProgress,[]);
  assert.deepEqual(f.mail.unsent,[]);
  const forward=f.state.messages[1];
  f.finish(forward.thread,'@b @a 核对完成');await nextTick();
  assert.deepEqual(f.state.messages.slice(3).map(x=>[x.from,x.to,x.chain,x.depth]),[['c','a',m.chain,3]]);
});

test('reply excludes the coordinator by ID but keeps third parties and unknown recipient diagnostics',async()=>{
  const f=fixture([['@plan','done'],['b','done'],['c','done']]);
  f.mail.route(f['@plan'],'@b 核对');f.swarm.tick();await nextTick();
  const [m]=f.state.messages;
  f.finish(m.thread,'@coordinator @c @missing 查收');await nextTick();
  assert.deepEqual(f.state.messages.map(x=>x.to),['b','c']);
  assert.deepEqual(f.mail.unsent.map(x=>x.to),['missing']);
});

test('an inline sender is still addressable in a primary task',()=>{
  const f=fixture([['a','done'],['b','done']]);
  f.b.turn='main';f.b.result='@a 新问题';
  f.state.messages.push({id:'work',from:'a',to:'b',turn:'main',inline:true,chain:'original',status:'handled',reply:'收到'});
  f.swarm.routeResult(f.b);
  assert.deepEqual(f.state.messages.map(x=>[x.to,x.chain]),[['b','original'],['a','original']]);
});

test('early progress in a reply buffers only third parties and replays once',async()=>{
  const f=fixture([['a','done'],['b','done'],['c','done']]);
  let confirm;
  const call=f.api.call;
  f.api.call=(method,p)=>method==='turn/start'&&!confirm?new Promise(done=>{confirm=done;}):call(method,p);
  f.mail.route(f.a,'@b 核对');f.swarm.tick();await nextTick();
  const [m]=f.state.messages;
  f.api.emit('notice','item/completed',{threadId:m.thread,turnId:'early-b',
    item:{type:'agentMessage',phase:'commentary',text:'发送 @a @c 进度'}});
  assert.deepEqual(f.state.pendingProgress.map(x=>x.to),['c']);
  confirm({turn:{id:'early-b'}});await nextTick();
  assert.deepEqual(f.state.pendingProgress,[]);
  assert.deepEqual(f.state.messages.map(x=>x.to),['b','c']);
  assert.deepEqual(f.mail.unsent,[]);
});

test('literal checks bind to the named author, direction and every active envelope',()=>{
  const {state,mail,dev}=fixture([['dev','done'],['peer','done']]);
  state.textContract=[
    {member:'dev',replyTo:'peer',prefix:'@peer ',suffix:'完成。',singleLine:true},
    {member:'dev',sendTo:'peer',exact:'@peer 请核对。'},
    {member:'dev',lastLine:'原文。'},
    {member:'peer',prefix:'不属本组'}
  ];
  const gate={checkKind:'independent',dependencies:['dev']};
  dev.result='@peer 完成。\r\n原文。';
  const incoming={from:'peer',to:'dev',status:'handled',reply:'@peer 完成。'};
  state.messages.push({...incoming,id:'good'}, {...incoming,id:'bad',reply:'@peerX 一\n@peer 完成!'},
    {...incoming,id:'old',status:'superseded',reply:'旧结果'},
    {id:'sent',from:'dev',to:'peer',status:'handled',body:'@peer 请核对。',reply:'@peer 完成。'});
  const snapshot=JSON.stringify(state);
  const result=mail.auditText(gate);
  assert.deepEqual(result.differences.map(d=>[d.mailId,d.check]).sort(),
    [['bad','prefix'],['bad','singleLine'],['bad','suffix']]);
  assert.equal(JSON.stringify(state),snapshot);
  state.messages[1].reply='@peer 完成。';
  assert.deepEqual(mail.auditText(gate).differences,[]);
  dev.result+='\n附注';
  state.messages.at(-1).body='@peer 请核对!';
  assert.deepEqual(mail.auditText(gate).differences.map(d=>d.check),['exact','lastLine']);
  assert.equal(mail.auditText({...gate,checkKind:'combined'}),undefined);
  assert.equal(mail.auditText({...gate,dependencies:['someone']}),undefined);
});

test('a missing reply cannot be replaced by a primary report, a failed delivery or a different peer',()=>{
  const {mail,state,b}=fixture([['a','done'],['b','done'],['c','done']]);
  b.result='回复原文';
  state.textContract=[{member:'b',replyTo:'a',exact:b.result}];
  const gate={checkKind:'independent',dependencies:['b']};
  state.messages.push({from:'a',to:'b',status:'failed',reply:b.result},{from:'c',to:'b',status:'handled',reply:b.result});
  assert.equal(mail.auditText(gate).differences[0].check,'missing');
  state.messages.push({from:'a',to:'b',status:'delivered',id:'unanswered',reply:b.result});
  assert.equal(mail.auditText(gate).differences[0].mailId,'unanswered');
  assert.throws(()=>mail.validateContract([gate]),/a/);
  assert.throws(()=>mail.validateContract([{...gate,dependencies:['a']}]),/b/);
});

function preflightFixture(){
  const f=fixture([['a','done'],['b','running'],['c','done']]);
  Object.assign(f.b,{thread:'tb',turn:'tb1'});
  f.state.mailContract={a:{b:1},b:{c:1},c:{}};
  f.state.textContract=[{member:'b',lastLine:'签名'}, {member:'b',replyTo:'a',prefix:'@a @c ',suffix:'请核对。',singleLine:true}];
  const results=[];
  f.api.write=r=>results.push(r);
  function preview(draft,overrides={}){
    const params={tool:'swarm_preflight',threadId:'tb',turnId:'tb1',arguments:{draft},...overrides};
    assert.equal(f.api.workerTools.request({id:1,method:'item/tool/call',params}),true,'tool handled');
    return results.at(-1).result;
  }
  return {...f,preview};
}

test('preflight reuses receipt parsing without acknowledging, posting or retaining the draft',()=>{
  const {state,mail,preview,b}=preflightFixture();
  const incoming={to:'b',from:'c',inline:true,accepted:true,thread:'tb',turn:'tb1',status:'delivering'};
  state.messages.push({...incoming,id:'letter1'},{...incoming,id:'letter2'},{...incoming,id:'old',turn:'tb0'},
    {...incoming,id:'failed',status:'failed'},{...incoming,id:'other',thread:'ta'});
  const draft='未公开草稿\n签名\n回执 letter1 第一项';
  const before=JSON.stringify(state.messages);
  const missing=preview(draft+'\n> 回执 letter2 第二项');
  assert.match(missing.contentItems[0].text,/回执 letter2/);
  assert.doesNotMatch(missing.contentItems[0].text,/letter1|old|other|failed/);
  assert.match(preview(draft+'\n回执 letter1 冲突').contentItems[0].text,/letter1/);
  assert.match(preview(draft+'\n回执 letter2 第二项').contentItems[0].text,/自检通过/);
  assert.equal(JSON.stringify(state.messages),before);
  assert.ok(!JSON.stringify(state).includes('未公开草稿'));
  assert.equal(b.result,'');
  assert.equal(mail.pending.length+mail.unsent.length,0);
});

test('preflight scopes independent reply formats, supports forwarding and never routes a draft',()=>{
  const {state,mail,preview,b}=preflightFixture();
  b.status='done';
  const m={id:'parent',from:'a',to:'b',thread:'tb',turn:'reply',status:'delivering'};
  state.messages.push(m);
  mail.jobs.set('b',{t:b,m,thread:'tb',turn:'reply'});
  const check=draft=>preview(draft,{turnId:'reply'}).contentItems[0].text;
  const gap=check('答复');
  assert.match(gap,/前缀.*@a @c /);
  assert.match(gap,/结尾.*请核对/);
  assert.doesNotMatch(gap,/签名/);
  assert.match(check('@a @c 答复。请核对。'),/自检通过/);
  assert.match(check('@a @c 答复。\n请核对。'),/单行/);
  assert.deepEqual(state.messages,[m]);
  assert.equal(m.reply,undefined);
  m.stopRequested=true;
  assert.equal(preview('答复',{turnId:'reply'}).success,false);
});

test('preflight only serves the current worker thread and turn, never approval requests',()=>{
  const {api,preview,b}=preflightFixture();
  assert.equal(api.workerTools.request({method:'item/commandExecution/requestApproval'}),false);
  assert.equal(api.workerTools.request({method:'item/tool/call',params:{tool:'other'}}),false);
  for(const input of [{threadId:'other'},{turnId:'late'},{arguments:{draft:1}}]){
    const result=preview('签名',input);
    assert.equal(result.success,false);
    assert.doesNotMatch(result.contentItems[0].text,/签名/);
  }
  b.status='done';
  assert.equal(preview('签名').success,false);
});

test('preflight flags repeat progress sends and leaves previously issued mail intact',()=>{
  const {preview,state}=preflightFixture();
  state.messages.push({id:'sent',sourceTurn:'tb1',from:'b',to:'c',status:'handled',body:'@c 已发送'});
  assert.match(preview('签名').contentItems[0].text,/自检通过/);
  assert.match(preview('发送 @c 第二封\n签名').contentItems[0].text,/超出/);
  assert.equal(state.messages.length,1);
});

test('preflight tool is scoped to read-only contract workers, not unrestricted or review threads',async()=>{
  const {swarm,b,state,calls}=preflightFixture();
  async function options(){
    await swarm.startThread(b,'.','test','base');
    return calls.at(-1).params;
  }
  const worker=await options();
  assert.equal(worker.dynamicTools[0].name,'swarm_preflight');
  assert.equal(worker.approvalPolicy,'never');
  assert.equal(worker.sandbox,'read-only');
  b.assignment='verifier';
  assert.equal((await options()).dynamicTools,undefined);
  b.assignment='worker';state.mode='workspace-write';
  assert.equal((await options()).dynamicTools,undefined);
  state.mode='read-only';delete state.mailContract;delete state.textContract;
  assert.equal((await options()).dynamicTools,undefined);
});

test('review evidence never delivers a bare multicast, even for allowed peers or a repeated result',()=>{
  for(const role of [{assignment:'verifier'},{checkKind:'independent'},{reviewOf:'letter'},{helperFor:'letter'}]){
    const f=fixture([['cross','done'],['letter','done'],['bubble','done']]);
    Object.assign(f.cross,role,{turn:'verify'});
    const report='核对了交班原文。\n@letter @bubble 请各自简述你们这对的指定问题答案，便于 @coordinator 汇总。\n@missing 原记录\n复核 通过 已核实';
    f.cross.result=report;
    f.state.reviewSend={cross:['letter','bubble']};
    f.swarm.routeResult(f.cross);f.swarm.routeResult(f.cross);
    f.mail.route(f.cross,report);
    assert.equal(f.cross.result,report);
    assert.deepEqual([f.state.messages,f.mail.pending,f.mail.unsent,f.state.timeline],[[],[],[],[]]);
  }
});

test('review send requires an authorized destination and a send command in progress or final output',()=>{
  const f=fixture([['v','done'],['a','done'],['b','done'],['c','done']]);
  Object.assign(f.v,{assignment:'verifier',turn:'verify'});
  f.v.result='发送 @a 请看原表';
  f.swarm.routeResult(f.v);
  assert.equal(f.state.messages.length,0);
  f.state.reviewSend={v:['a','b']};
  const line='发送 @a @c 核对另一份';
  f.mail.queueProgress(f.v,line,'verify');
  f.v.result=line+'\n@a @b 交付原文\n发送 @b 查第三条';
  f.swarm.routeResult(f.v);
  assert.deepEqual(f.state.messages.map(m=>[m.to,m.body]),[['a','@a @c 核对另一份'],['b','@b 查第三条']]);
  assert.match(f.mail.roster(f.v),/发送.*@a/);
  assert.ok(f.v.result.includes('@a @b 交付原文'));
});

test('review handoff sends only to its named receiver, checks held sends again and respects count limits',()=>{
  const f=fixture([['v','done'],['a','done'],['b','done']]);
  Object.assign(f.v,{assignment:'verifier',turn:'t'});
  f.a.handoffFrom=['v'];
  f.mail.queueProgress(f.v,'发送 @a 早期交接','t',null,true);
  assert.equal(f.mail.pending.length,1);
  f.state.mailContract={v:{a:0,b:1}};
  f.mail.resolvePending();
  f.mail.queueProgress(f.v,'发送 @a @b 新交接','t');
  f.mail.queueProgress(f.v,'发送 @b 超额','t');
  assert.deepEqual(f.state.messages.map(m=>m.to),['b']);
  delete f.state.mailContract;
  f.mail.queueProgress(f.v,'发送 @a @b 交接','t');
  assert.deepEqual(f.state.messages.map(m=>m.to),['b','a']);
});

test('reviewer reply is still attached and only explicit authorized forwarding creates a letter',async()=>{
  const f=fixture([['source','done'],['v','done'],['other','done']]);
  f.v.assignment='verifier';
  f.state.reviewSend={v:['source','other']};
  f.mail.route(f.source,'@v 核对');f.swarm.tick();await nextTick();
  const original=f.state.messages[0];
  const answer='@source @other 原句\n发送 @source @other 转交';
  f.finish(original.thread,answer);await nextTick();
  assert.equal(original.reply,answer);
  assert.deepEqual(f.state.messages.map(m=>m.to),['v','other']);
  assert.equal(f.state.messages[1].chain,original.chain);
  assert.equal(f.state.messages[1].body,'@source @other 转交');
});

test('review permissions validate actual assignments, never avatars, unknown peers or self',()=>{
  const f=fixture([['v','done'],['a','done']]);
  Object.assign(f.a,{assignment:'worker',role:'verifier'});
  f.v.assignment='verifier';
  const validate=reviewSend=>{f.state.reviewSend=reviewSend;f.mail.validateContract(f.state.tasks);};
  for(const bad of [{a:['v']},{v:['missing']},{v:['v']},{missing:['a']}])assert.throws(()=>validate(bad),/复核/);
  validate({v:['a']});
  f.a.result='@v 工蜂仍能寄信';f.swarm.routeResult(f.a);
  assert.equal(f.state.messages[0].to,'v');
});

test('only outgoing proof obligations can authorize review commands, never dependencies or reply formats',()=>{
  const f=fixture([['v','done',['a']],['a','done'],['b','done']]);
  Object.assign(f.v,{assignment:'verifier',handoffFrom:['a'],turn:'r'});
  f.state.textContract=[{member:'v',replyTo:'a',prefix:'@a '},{member:'v',sendTo:'b',exact:'@b 核对'}];
  f.mail.queueProgress(f.v,'发送 @a 核对\n发送 @b 核对','r');
  assert.deepEqual(f.state.messages.map(m=>m.to),['b']);
  assert.deepEqual(f.mail.unsent.map(m=>m.to),['a']);
  f.state.reviewSend={v:['a']};
  f.mail.queueProgress(f.v,'发送 @a @b 下轮','r');
  assert.deepEqual(f.state.messages.map(m=>m.to),['b','a']);
});

test('a list of names without a message is an answer, even for a known member or an unknown address',async()=>{
  const f=fixture([['ask','done'],['desk','done'],['api','done'],['ui','done']]);
  const names=['@api','@api。',' @api @ui ','@api、@ui！','@api，@ui','@missing','@coordinator','发送 @api：'];
  for(const text of names){
    f.desk.result=text;
    f.swarm.routeResult(f.desk);
    assert.equal(f.desk.result,text);
    assert.deepEqual(recipients(text,f.state.tasks,'desk'),[]);
    const panel=hive({text,ids:f.state.tasks.map(t=>t.id)});
    assert.deepEqual(Array.from(vm.runInContext("mentionIds({e:{kind:'done',message:text},sender:'desk'},ids)",panel)),[]);
  }
  assert.deepEqual(f.mail.unsent,[]);
  assert.deepEqual(f.state.messages,[]);
  f.mail.route(f.ask,'@desk 谁在工作？');f.swarm.tick();await nextTick();
  const letter=f.state.messages[0];
  f.finish(letter.thread,'@api');await nextTick();
  assert.equal(letter.reply,'@api');
  assert.equal(f.state.messages.length,1);
  assert.equal(f.state.turnsUsed,1);
  f.desk.result='@api、@ui 核对原件\n@missing 检查';
  f.swarm.routeResult(f.desk);
  assert.deepEqual(f.state.messages.map(m=>m.to),['desk','api','ui']);
  assert.deepEqual(f.mail.unsent.map(m=>m.to),['missing']);
});

test('primary source check sees the body and accepted answer, never mail commands, receipt IDs or later replies',()=>{
  const {preview,state,mail,b}=preflightFixture();
  state.textContract=[{member:'b',sourceAny:['G2','H1','H2']}];
  const m={to:'b',from:'c',id:'H1',thread:'tb',turn:'tb1',inline:true,accepted:true,status:'delivering'};
  state.messages.push(m);
  const receipt='回执 H1 G1 有两人';
  const check=d=>preview(d).contentItems[0].text;
  for(const draft of [receipt,'G1 有两人\n'+receipt,'H10 或 XH1\n'+receipt,'@c 请核实 H1\n'+receipt,'> H1 样本\n'+receipt]){
    assert.match(check(draft),/主任务.*G2.*H1.*H2/);
  }
  assert.match(check('另见 H2，无人工作\n'+receipt),/自检通过/);
  assert.match(check(receipt+'，G2 显示三人'),/自检通过/);
  assert.equal(m.turnResult,undefined);
  const gate={checkKind:'independent',dependencies:['b']};
  Object.assign(m,{status:'handled',receipt:true,reply:'G1 有两人'});
  state.messages.push({...m,id:'old',thread:'other',reply:'H1 有三人'},
    {...m,id:'late',turn:'later',reply:'H2 有三人'},{...m,id:'unknown',receipt:false,reply:'G2 有三人'});
  const audit=()=>mail.auditText(gate).differences.map(d=>d.check);
  assert.deepEqual(audit(),['sourceAny']);
  b.result='G1 观察\n@c 核实 G2';
  assert.deepEqual(audit(),['sourceAny']);
  b.result='H1 无人工作';
  assert.deepEqual(audit(),[]);
  b.result='';m.reply='G1 有两人，H2 有三人';
  assert.deepEqual(audit(),[]);
  mail.jobs.set('b',{t:b,thread:'tb',turn:'later',m:{id:'parent',from:'a'}});
  assert.match(preview('直接回答',{turnId:'later'}).contentItems[0].text,/自检通过/);
});

test('receipt-only drafts prompt a completeness reminder without inventing a formal requirement',()=>{
  const {state,mail,preview}=preflightFixture();
  state.textContract=[];
  state.messages.push({to:'b',from:'c',id:'q',thread:'tb',turn:'tb1',inline:true,accepted:true,status:'delivering'});
  assert.match(preview('回执 q 答案').contentItems[0].text,/只有.*回执.*主任务/);
  assert.match(preview('另有观察\n回执 q 答案').contentItems[0].text,/自检通过/);
  assert.equal(mail.auditText({checkKind:'independent',dependencies:['b']}),undefined);
});

test('the same per-envelope limit covers a preview, live progress and final delivery',()=>{
  const {state,swarm,mail,b,preview}=preflightFixture();
  state.textContract=[];
  const draft='发送 @c 甲\n发送 @c 乙';
  assert.match(preview(draft).contentItems[0].text,/超出/);
  assert.match(preview('发送 @missing 核实').contentItems[0].text,/不存在/);
  assert.equal(state.messages.length,0);
  mail.queueProgress(b,draft,b.turn);
  b.result=draft+'\n@a 越界';
  swarm.routeResult(b);
  assert.deepEqual(state.messages.map(m=>m.body),['@c 甲']);
  assert.deepEqual(mail.unsent.map(m=>m.to),['c','a']);
});

function toolFixture(){
  const f=preflightFixture();
  f.state.mailProtocol=2;
  f.state.textContract=[];
  f.state.paused=true;
  const call=(tool,args,overrides={})=>f.preview('',{tool,arguments:args,...overrides});
  return {...f,call};
}

test('a quoted command and a receipt in ordinary output have no effects with structured mail',()=>{
  const {state,swarm,b,mail,preview}=toolFixture();
  const draft='发送 @c 核验\n@a 甲\n回执 inbox 原文';
  const incoming={id:'inbox',from:'a',to:'b',turn:b.turn,thread:b.thread,inline:true,status:'delivering',accepted:true};
  state.messages.push(incoming);
  assert.match(preview(draft).contentItems[0].text,/inbox/);
  mail.progress(b,draft,b.turn);
  b.result=mail.receipts(b,b.thread,b.turn,draft);
  swarm.routeResult(b);
  assert.equal(b.result,draft);
  assert.equal(incoming.turnResult,undefined);
  assert.deepEqual(state.messages,[incoming]);
  assert.equal(mail.unsent.length,0);
});

test('a tool call delivers only to its explicit targets, once, under the live identity',async()=>{
  const {state,b,swarm,calls,call}=toolFixture();
  await swarm.startThread(b,'.','test','base');
  assert.ok(calls.at(-1).params.dynamicTools.some(t=>t.name==='swarm_send'));
  const args={to:['c'],body:'@a 原文\n发送 @a 转述',delivery:'now'};
  for(const bad of [{turnId:'old'},{threadId:'ta'}])assert.equal(call('swarm_send',args,bad).success,false);
  assert.equal(call('swarm_send',{...args,to:['c','a']}).success,false);
  assert.equal(state.messages.length,0);
  assert.equal(call('swarm_send',args).success,true);
  call('swarm_send',args);
  assert.equal(call('swarm_send',{...args,body:'第二封'}).success,false);
  assert.deepEqual(state.messages.map(m=>[m.from,m.to,m.body,m.sourceTurn]),[['b','c',args.body,'tb1']]);
  assert.equal(state.timeline.filter(e=>e.kind==='mailQueued').length,1);
});

test('structured receipt is bound to an accepted letter and survives the preflight through completion',()=>{
  const {state,b,preview,call,finish}=toolFixture();
  const m={id:'inbox',from:'a',to:'b',turn:b.turn,thread:b.thread,inline:true,status:'delivering',accepted:true};
  state.messages.push(m);
  const answer={id:'inbox',answer:'@c 原文'};
  assert.equal(call('swarm_reply',{...answer,id:'other'}).success,false);
  assert.equal(call('swarm_reply',answer).success,true);
  assert.equal(m.status,'delivering');
  assert.match(preview('报告').contentItems[0].text,/自检通过/);
  finish(b.thread,'报告');
  assert.equal(b.result,'报告');
  assert.deepEqual(state.messages.map(x=>[x.status,x.receipt,x.reply]),[['handled',true,answer.answer]]);
});

test('reviewer tool grants cannot be expanded through body text or an unauthorized address',()=>{
  const {state,b,call}=toolFixture();
  b.assignment='verifier';delete state.mailContract;
  state.reviewSend={b:['c']};
  const args={to:['a'],body:'@a 请答复',delivery:'after_task'};
  assert.equal(call('swarm_send',args).success,false);
  assert.equal(call('swarm_send',{...args,to:['c']}).success,true);
  assert.deepEqual(state.messages.map(m=>[m.to,!!m.sourceTurn]),[['c',false]]);
});

test('structured review references a receipt once without appending synthetic text to a literal report',()=>{
  const {state,b,c,swarm}=toolFixture();
  Object.assign(b,{status:'done',result:'标题\n末行'});
  Object.assign(c,{checkKind:'independent',dependencies:['b']});
  state.messages.push({from:'a',to:'b',id:'first',thread:b.thread,turn:b.turn,inline:true,accepted:true,status:'handled',receipt:true,body:'核对',reply:'另见 G2 交接'});
  state.textContract=[{member:'b',lastLine:'末行'},{member:'b',sourceAny:['G2']}];
  const prompt=swarm.prompt(c);
  const report=JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"主任务成员"')));
  assert.equal(report.正文,b.result);
  assert.deepEqual(report.主任务回执,[{消息编号:'first',发件人:'a',答复:'另见 G2 交接'}]);
  assert.equal(prompt.split('另见 G2 交接').length,2);
  assert.deepEqual(swarm.mailroom.auditText(c),{checked:2,differences:[]});
});
test('send validates contracted literal text before consuming a slot and rejects an invalid retry',()=>{
  const {state,call}=toolFixture();
  state.textContract=[{member:'b',sendTo:'c',exact:'交接'}];
  const send=body=>call('swarm_send',{body,to:['c'],delivery:'after_task'});
  assert.equal(send('其他').success,false);
  assert.equal(send('交接').success,true);
  assert.equal(send('改写').success,false);
  assert.deepEqual(state.messages.map(m=>m.body),['交接']);
});

test('review evidence identifies one accepted multicast, distinct from reply chain and method of arrival',()=>{
  const {state,mail,call}=toolFixture();
  delete state.mailContract;
  const send=(to,delivery)=>call('swarm_send',{to,delivery,body:'原文'});
  assert.ok(send(['a','c'],'after_task').success);
  assert.ok(send(['a','c'],'after_task').success);
  const [a,c]=state.messages;
  assert.equal(state.messages.length,2);
  assert.ok(a.dispatchId);
  assert.equal(a.dispatchId,c.dispatchId);
  assert.equal(mail.reviewTiming(a).投递方式,'after_task');
  assert.equal(mail.reviewTiming(c).发信操作,a.dispatchId);
  assert.equal(mail.reviewTiming({...a,dispatchId:undefined}).发信操作,undefined);
  assert.ok(call('swarm_send',{to:['c'],body:'另一封',delivery:'now'}).success);
  const next=state.messages.at(-1);
  assert.notEqual(next.dispatchId,a.dispatchId);
  assert.equal(mail.reviewTiming(next).投递方式,'now');
});

test('streaming dispatch waits for the roster and rechecks recipients with the original operation ID',()=>{
  const {state,mail,call,c}=toolFixture();
  delete state.mailContract;
  state.planner={id:'@plan',status:'running',streaming:true};
  state.tasks=state.tasks.filter(t=>t!==c);
  const args={to:['c','missing'],body:'确认原文',delivery:'after_task'};
  for(let i=0;i<2;i++)assert.equal(call('swarm_send',args).success,true);
  assert.equal(state.messages.length,0);
  assert.equal(mail.pending.length,2);
  const id=mail.pending[0].dispatchId;
  assert.ok(id);
  state.tasks.push(c);
  state.planner.streaming=false;
  mail.resolvePending();
  assert.deepEqual(state.messages.map(m=>[m.to,m.dispatchId,m.issuedTurn]),[['c',id,'tb1']]);
  assert.deepEqual(mail.unsent.map(m=>m.to),['missing']);
});

test('structured primary mail does not inherit the last inline letter, even across planning',()=>{
  for(const streaming of [false,true]){
    const {state,b,call,mail}=toolFixture();
    state.planner={id:'@plan',status:'running',streaming};
    state.messages.push({from:'a',to:'b',id:'other',chain:'unrelated',depth:1,inline:true,turn:b.turn,status:'delivering'});
    assert.ok(call('swarm_send',{to:['c'],body:'主动联系',delivery:'now'}).success);
    state.planner.streaming=false;
    mail.resolvePending();
    const sent=state.messages.at(-1);
    assert.equal(sent.depth,1);
    assert.notEqual(sent.chain,'unrelated');
    assert.equal(sent.parentId,undefined);
  }
});

test('a designated forward needs the actual original reply turn before consuming its slot',()=>{
  const {state,b,call,mail}=toolFixture();
  state.forwardContract={b:{c:'a'}};
  const send=(turnId,delivery='after_task')=>call('swarm_send',{to:['c'],body:'原样转交',delivery},{turnId});
  const prior={id:'original',from:'a',to:'b',chain:'root',depth:1,status:'queued'};
  state.messages.push(prior,{from:'c',to:'b',turn:b.turn,inline:true,id:'recent',depth:1,chain:'wrong',status:'delivering'});
  assert.equal(send(b.turn).success,false);
  assert.equal(state.messages.length,2);
  Object.assign(prior,{turn:'reply',thread:b.thread,deliveredAt:Date.now(),status:'delivering'});
  mail.jobs.set('b',{t:b,m:prior,turn:'reply',thread:b.thread});
  assert.equal(send('reply','now').success,false);
  assert.ok(send('reply').success);
  assert.ok(send('reply').success);
  assert.equal(state.messages.length,3);
  const child=state.messages.at(-1);
  assert.deepEqual([child.parentId,child.chain,child.depth,child.issuedTurn],['original','root',2,'reply']);
  prior.status=child.status='handled';
  const audit=()=>mail.audit({checkKind:'independent',dependencies:['b']}).differences;
  assert.deepEqual(audit(),[]);
  for(const change of [{parentId:'recent'},{parentId:undefined},{issuedTurn:b.turn},{chain:'wrong'},{depth:1},{requestedAt:prior.deliveredAt-1}]){
    const saved={...child};
    Object.assign(child,change);
    assert.equal(audit()[0]?.check,'source');
    Object.assign(child,saved);
  }
});

test('only an actual confirmed primary answer goes beside the author, never a later repair',()=>{
  for(const answer of ['4 条路线、9 名成员','4 条路线、工作 1 人']){
    const {state,b,c,swarm}=toolFixture();
    Object.assign(b,{status:'done',result:'J2 观察'});
    Object.assign(c,{checkKind:'independent',dependencies:['b']});
    const m={from:'a',to:'b',id:'first',thread:b.thread,turn:b.turn,inline:true,accepted:true,status:'handled',receipt:true,body:'核对',reply:answer};
    state.messages.push(m,{...m,id:'late',turn:'follow',inline:false,reply:'后来确认 9 人'},
      {...m,id:'late-inline',turn:'follow'},{...m,id:'wrong',thread:'other'},{...m,id:'unknown',receipt:false});
    const rows=swarm.prompt(c).split('\n').filter(l=>/^\{"(消息编号|主任务成员)"/.test(l)).map(JSON.parse);
    const r=rows.find(x=>x.主任务成员==='b');
    assert.equal(r.正文,'J2 观察');
    assert.deepEqual(r.主任务回执,[{消息编号:'first',发件人:'a',答复:answer}]);
    assert.equal(rows.find(x=>x.消息编号==='late').验收范围,'后续回信');
    assert.equal(rows.find(x=>x.消息编号==='late-inline').验收范围,'后续回信');
  }
});

test('the preflight and final source audit keep separate Markdown boundaries for each receipt',()=>{
  const {state,b,mail,preview,call}=toolFixture();
  state.factProtocol=1;
  state.textContract=[{member:'b',sourceAny:['G2']}];
  const m={to:'b',from:'a',id:'first',thread:b.thread,turn:b.turn,inline:true,accepted:true,status:'delivering'};
  state.messages.push(m);
  assert.equal(call('swarm_reply',{id:'first',answer:'G2 无人工作'}).success,true);
  const body='本轮结果\n~~~\n代码';
  assert.match(preview(body).contentItems[0].text,/自检通过/);
  b.result=mail.receipts(b,b.thread,b.turn,body);
  mail.endTurn(b,b.turn,'completed');
  const results=mail.auditText({checkKind:'independent',dependencies:['b']});
  assert.deepEqual(results.materials[0].hits,[{id:'G2',line:1,mailId:'first'}]);
});

test('primary material receipts are checked before storing, without affecting independent replies',()=>{
  const {state,b,call,preview}=toolFixture();
  state.materialContract={b:{primary:['J1'],files:{J1:{},J2:{}}}};
  state.textContract=[{member:'b',sourceAny:['J2']}];
  const m={id:'inbox',from:'a',to:'b',turn:b.turn,thread:b.thread,inline:true,status:'delivering',accepted:true};
  state.messages.push(m);
  for(const answer of ['@batch 4 条路线','> J1：4 条路线','J3：4 条路线']){
    assert.equal(call('swarm_reply',{id:'inbox',answer}).success,false);
    assert.equal(m.turnResult,undefined);
  }
  assert.equal(call('swarm_reply',{id:'inbox',answer:'J1：4 条路线'}).success,true);
  assert.match(preview('J2：正在工作').contentItems[0].text,/自检通过/);
  assert.equal(m.turnResult,'J1：4 条路线');
});

for(const protocol of [1,2])test('followup owns its answer independently of protocol and restored peer instructions '+protocol,async()=>{
  const f=fixture([['@plan','done'],['a','done'],['b','done']]);
  f.state.mailProtocol=protocol;
  f.b.instruction='Respond to a with the old label only.';
  f.b.result='previous output';
  const ask='Reply to this question only.\n"new label"';
  await f.swarm.action({op:'followup',id:'b',text:ask});await nextTick();
  const restored=f.calls.find(c=>c.method==='thread/start').params;
  assert.match(restored.developerInstructions,/用户追问/);
  const read=()=>JSON.parse(f.calls.filter(c=>c.method==='turn/start').at(-1).params.input[0].text.split('\n').at(-1));
  const first=read();
  assert.match(first.background,/previous output/);
  assert.match(first.background,/old label/);
  assert.deepEqual(first.current,{from:'@user',to:'b',body:ask});
  f.finish(f.mail.mail[0].thread,'new label');await nextTick();
  await f.swarm.action({op:'followup',id:'b',text:'next question'});await nextTick();
  assert.equal(read().current.body,'next question');
  assert.equal(f.b.result,'previous output');
  assert.equal(f.mail.mail.length,2);
});
