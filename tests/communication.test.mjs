import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { Swarm } from '../scripts/engine.mjs';
import { recipients } from '../scripts/messages.mjs';

const nextTick = () => new Promise(resolve => setImmediate(resolve));
const script = name => readFileSync(new URL('../scripts/'+name, import.meta.url),'utf8');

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
  const browser=vm.createContext({source,ids:members.map(t=>t.id)});
  for(const url of script('panel.html').matchAll(/<script defer src="\/([^"]+)"/g)){
    if(url[1]==='panel.js')break;
    vm.runInContext(script(url[1]==='mentions.js'?'mentions.cjs':url[1]),browser);
  }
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
  const context=vm.createContext({state:{goal:'实测',messages:[]}});
  vm.runInContext(script('hive.js'),context);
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
