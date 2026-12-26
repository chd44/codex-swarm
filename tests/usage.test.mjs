import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {Usage} from '../skills/codex-swarm/scripts/usage.mjs';

const astra='gpt-6.3-astra',luna='gpt-6-luna';
const update='thread/tokenUsage/updated';
function snapshot(threadId,inputTokens,outputTokens,cachedInputTokens=0,reasoningOutputTokens=0){
  return {threadId,tokenUsage:{total:{inputTokens,outputTokens,cachedInputTokens,reasoningOutputTokens,totalTokens:inputTokens+outputTokens}}};
}

test('queen and workers reproduce the recorded two-function benchmark without counting reasoning twice',()=>{
  const s={version:0},u=new Usage(s,()=>{});
  for(const [id,model,input,output,reason] of [['@plan',astra,31900,147,70],['a',luna,29779,34,0],['b',luna,29779,39,0]]){
    u.start(id,id,model);
    u.notice(update,snapshot(id,input,output,0,reason));
  }
  assert.deepEqual(s.usage.total,{totalTokens:91678,inputTokens:91458,outputTokens:220,
    cachedInputTokens:0,reasoningOutputTokens:70,credits:6.6768075,unpricedTokens:0});
  assert.deepEqual(s.usage.members.map(m=>m.credits),[6.527,.0748725,.074935]);
  assert.equal(s.usage.missing,0);
});

test('reuse cumulative thread counters, ignore duplicate, malformed and older snapshots, count reroutes and cold restarts',()=>{
  const s={version:0},u=new Usage(s,()=>{});
  u.start('t','a',astra);
  u.notice(update,snapshot('t',1000,200,500,100));
  assert.equal(s.usage.total.credits,.305);
  for(const p of [snapshot('other',5000,100),snapshot('t',1000,200,500,100),snapshot('t',200,3),snapshot('t',1200,201,900,100),
    snapshot('t',1500,400,600,444),snapshot('t',NaN,2),{threadId:'t'}])u.notice(update,p);
  assert.equal(s.version,2);
  u.start('t','a',astra);
  u.notice(update,snapshot('t',1300,250,600,110));
  u.notice('model/rerouted',{threadId:'t',toModel:luna});
  u.notice(update,snapshot('t',1500,300,700,110));
  const resumed=JSON.parse(JSON.stringify(s)),v=new Usage(resumed,()=>{});
  v.start('new','a','future');
  v.notice(update,snapshot('new',200,5));
  const {members,total,missing}=resumed.usage;
  assert.equal(total.totalTokens,2005);
  assert.equal(total.unpricedTokens,205);
  assert.equal(total.credits,.3969);
  assert.deepEqual(members[0].models.map(r=>r.totalTokens),[1550,250,205]);
  assert.equal(missing,0);
});

test('real launch and independent reply use the same ledger even after completion and removal',async()=>{
  const api=new EventEmitter();
  let turn=0;
  api.call=async(method,p)=>{
    if(method==='thread/start')return {thread:{id:'th'},model:luna};
    if(method==='turn/start'){
      turn++;
      api.emit('notice',update,{...snapshot('th',turn*10,turn),turnId:'tu'+turn});
      return {turn:{id:'tu'+turn}};
    }
    assert.fail(method);
  };
  const s={cwd:'.',goal:'t',mode:'read-only',version:0,tasks:[],models:[{id:luna}],paused:true};
  const h=new Swarm(api,s,()=>{});
  const t=h.task({id:'a',model:luna,title:'a',dependencies:[],instruction:'test'});
  s.tasks.push(t);
  await h.launch(t);
  const finish=()=>api.emit('notice','turn/completed',{threadId:'th',turn:{id:'tu'+turn,status:'completed'}});
  finish();
  const letter={from:'@user',id:'m',to:'a',body:'test',status:'queued'};
  s.messages.push(letter);
  await h.mailroom.deliver(letter);
  finish();
  assert.equal(s.usage.total.totalTokens,22);
  assert.equal(s.usage.missing,0);
  s.tasks=[];
  api.emit('notice',update,snapshot('th',30,3));
  assert.equal(s.usage.members[0].totalTokens,33);
  assert.equal(s.usage.total.totalTokens,33);
});

test('legacy history keeps its unknown baseline and distinguishes missing data',()=>{
  const s={version:0,turnsUsed:3},u=new Usage(s,()=>{});
  assert.equal(s.usage,undefined);
  u.start('new','a',astra);
  assert.equal(s.usage.legacy,true);
  assert.equal(s.usage.missing,1);
  assert.deepEqual(s.usage.members,[]);
});

test('separate development, blind, fixed checks, repair and rechecks in the same total',()=>{
  const s={version:0},u=new Usage(s,()=>{});
  const phases=['development','check-blind','check-regression','repair','recheck-blind','recheck-regression','planning-repair'];
  for(const [i,phase] of phases.entries()){
    u.start(phase,'actor',luna,phase);
    u.notice(update,snapshot(phase,10,i));
    u.notice(update,snapshot(phase,10,i));
    assert.equal(s.usage.phases[phase].totalTokens,10+i);
  }
  assert.equal(s.usage.total.totalTokens,91);
  assert.equal(s.usage.members.length,1);
});

test('restore a pending usage cursor, settle a late receipt once and ignore older totals',()=>{
 const s={version:0},u=new Usage(s,()=>{});
 u.start('pending','w',luna,'development');
 const restored=structuredClone(s),v=new Usage(restored,()=>{});
 v.notice(update,snapshot('pending',200,8,123,3));
 assert.equal(restored.usage.missing,0);
 assert.equal(restored.usage.total.totalTokens,208);
 const state=structuredClone(restored),next=new Usage(state,()=>{});
 next.notice(update,snapshot('pending',200,8,123,3));
 next.notice(update,snapshot('pending',100,4,60,2));
 next.notice(update,snapshot('pending',250,10,155,4));
 assert.equal(state.usage.total.totalTokens,260);
 assert.equal(state.usage.phases.development.totalTokens,260);
 assert.equal(state.usage.members.length,1);
 assert.equal(state.usage.missing,0);
});
test('a repeat snapshot for a previous turn cannot settle a newer pending turn',()=>{
 const s={version:0},u=new Usage(s,()=>{});
 u.start('reused','w',luna);u.bind('reused','one');
 u.notice(update,{...snapshot('reused',10,2),turnId:'one'});
 u.start('reused','w',luna);u.bind('reused','two');
 const state=structuredClone(s),next=new Usage(state,()=>{});
 next.notice(update,{...snapshot('reused',11,3),turnId:'one'});
 assert.equal(state.usage.missing,1);
 next.notice(update,{...snapshot('reused',20,5),turnId:'two'});
 assert.equal(state.usage.missing,0);assert.equal(state.usage.total.totalTokens,25);
});
