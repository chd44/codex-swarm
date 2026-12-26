import {archivedTurn} from './fixtures/archived-turn.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {retryImpact} from '../skills/codex-swarm/scripts/retry.js';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

const settle=()=>new Promise(r=>setImmediate(r));
function fixture(fields={}){
  const api=new EventEmitter(),calls=[];
  api.call=async(method,params)=>{
    const n=calls.push({method,params});
    return {thread:{id:'th'+n},turn:{id:'tu'+n},model:params.model};
  };
  const s={cwd:'.',goal:'测试',title:'测试',mode:'read-only',tasks:[],timeline:[],paused:true,connection:'ready',version:0,
    models:[{id:'one',default:true},{id:'two'}],...fields};
  const h=new Swarm(api,s,()=>{});
  s.planner=h.task({id:'@plan',title:'协调',model:'one',instruction:'分工',dependencies:[]});
  s.planner.status='done';
  const act=(op,id,extra={})=>h.action({op,id,...extra});
  const add=async(id,extra={})=>{await act('add',id,{instruction:'工作要求',title:id||'成员',...extra});return s.tasks.at(-1);};
  const finish=(threadId,text)=>{
    h.notice('item/completed',{threadId,item:{type:'agentMessage',text}});
    h.notice('turn/completed',{threadId,turn:{status:'completed'}});
  };
  return {api,calls,h,s,act,add,finish};
}
function repository(ctx){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'codex-swarm-test-'));
  ctx.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const repo=fs.realpathSync(tmp);
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',repo,...args],{encoding:'utf8'});
  git('init','-q');fs.writeFileSync(path.join(repo,'tracked'),'original\n');
  git('add','tracked');git('-c','user.name=Swarm Test','-c','user.email=test@example.invalid','commit','-qm','base');
  const runDir=path.join(repo,'work','run');fs.mkdirSync(runDir,{recursive:true});
  return {repo,git,...fixture({cwd:repo,runDir,mode:'workspace-write'})};
}

test('custom and generated IDs, reserved names, dependencies, old mail and timeline survive removal',async()=>{
  const {s,h,act,add}=fixture();
  const a=await add('qa_2'),b=await add('',{dependencies:[a.id]});
  assert.equal(b.id,'bee-1');
  for(const id of ['all','coordinator','a/b','bad id','qa_2'])await assert.rejects(add(id));
  await assert.rejects(act('remove',a.id),/依赖/);
  await assert.rejects(act('remove','@plan'),/协调/);
  b.status='running';await assert.rejects(act('remove',b.id),/执行/);
  b.status='done';h.mailroom.route(a,'@bee-1 从旧成员来的消息');
  h.mailroom.mail[0].status='handled';h.mailroom.mail[0].reply='收到';
  h.mailroom.route(a,'@bee-1 待收');
  await act('remove',b.id);
  assert.equal(h.mailroom.mail[1].status,'failed');assert.match(h.mailroom.history([a.id]),/@bee-1/);
  assert.ok(s.timeline.some(e=>e.kind==='removed'&&e.agent.id===b.id));
  await assert.rejects(add(b.id),/使用/);assert.equal((await add('')).id,'bee-2');
});

test('isolated cwd starts at HEAD, survives restore, reviewed patch applies incrementally, discard cleans Git registration',async ctx=>{
  const {s,h,api,calls,repo,git,add,act}=repository(ctx);
  const t=await add('builder',{workspace:'worktree'}),source=await add('source');source.status='done';
  const unrelated=path.join(repo,'other');fs.writeFileSync(unrelated,'main only');
  await h.launch(t);
  const dir=path.join(s.runDir,'worktrees','builder');
  assert.equal(calls[0].params.cwd,dir);assert.ok(!fs.existsSync(path.join(dir,'other')));
  fs.writeFileSync(path.join(dir,'tracked'),'one\n');fs.writeFileSync(path.join(dir,'new'),'new\n');
  assert.equal(fs.readFileSync(path.join(repo,'tracked'),'utf8'),'original\n');
  t.status='done';const resumed=new Swarm(api,JSON.parse(JSON.stringify(s)),()=>{});
  const rt=resumed.s.tasks[0];resumed.mailroom.route(source,'@builder 核验');resumed.s.paused=false;resumed.tick();await settle();
  assert.equal(calls.filter(c=>c.method==='thread/start').at(-1).params.cwd,dir);
  await resumed.action({op:'stop_mail',id:rt.id});
  const preview=await act('worktree_diff',t.id);
  assert.deepEqual(preview.files,['new','tracked']);assert.match(preview.diff,/^\+one$/m);
  fs.writeFileSync(path.join(dir,'tracked'),'two\n');
  await assert.rejects(act('worktree_apply',t.id,{revision:preview.revision}),/重新查看/);
  const apply=async()=>act('worktree_apply',t.id,{revision:(await act('worktree_diff',t.id)).revision});
  h.changed();assert.equal(t.worktree.pendingFiles,2);
  await apply();assert.equal(t.worktree.pendingFiles,0);assert.equal(fs.readFileSync(path.join(repo,'tracked'),'utf8'),'two\n');
  assert.equal(git('diff','--cached'),'');assert.equal(fs.readFileSync(unrelated,'utf8'),'main only');
  fs.appendFileSync(path.join(dir,'new'),'more\n');await apply();
  assert.equal(fs.readFileSync(path.join(repo,'new'),'utf8'),'new\nmore\n');
  assert.deepEqual((await act('worktree_diff',t.id)).files,[]);
  await act('worktree_discard',t.id);assert.ok(!fs.existsSync(dir));assert.ok(!git('worktree','list').includes(dir));
});

test('overlaps and untracked collisions do not partially apply; dirty retry and removal are rejected',async ctx=>{
  const {h,act,add,repo,git}=repository(ctx);const t=await add('code',{workspace:'worktree'});await h.launch(t);t.status='done';
  const file=(base,name,body)=>fs.writeFileSync(path.join(base,name),body);
  file(t.worktree.path,'tracked','worker\n');file(t.worktree.path,'extra','worker new\n');
  const {revision}=await act('worktree_diff',t.id);
  file(repo,'tracked','local\n');await assert.rejects(act('worktree_apply',t.id,{revision}),/冲突/);
  assert.ok(!fs.existsSync(path.join(repo,'extra')));assert.equal(fs.readFileSync(path.join(repo,'tracked'),'utf8'),'local\n');
  await assert.rejects(act('retry',t.id),/工作树/);await assert.rejects(act('remove',t.id),/工作树/);
  git('add','tracked');file(repo,'tracked','original\n');await assert.rejects(act('worktree_apply',t.id,{revision}),/冲突/);
  git('restore','--staged','tracked');file(repo,'extra','local new\n');
  await assert.rejects(act('worktree_apply',t.id,{revision}));
  assert.equal(fs.readFileSync(path.join(repo,'tracked'),'utf8'),'original\n');
  assert.equal(fs.readFileSync(path.join(repo,'extra'),'utf8'),'local new\n');
});

test('removing an unused clean worktree cleans registration; retry rebuilds from new HEAD',async ctx=>{
  const {h,act,add,repo,git}=repository(ctx);const t=await add('clean',{workspace:'worktree'});await h.launch(t);t.status='done';
  const dir=t.worktree.path;fs.writeFileSync(path.join(repo,'tracked'),'updated');
  git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qam','next');
  await act('retry',t.id);assert.ok(!fs.existsSync(dir));await h.launch(t);
  assert.equal(fs.readFileSync(path.join(dir,'tracked'),'utf8'),'updated');
  t.status='done';await act('remove',t.id);assert.ok(!fs.existsSync(dir));assert.ok(!git('worktree','list').includes(dir));
});

test('read-only Git and non-Git writable tasks share the original cwd',async ctx=>{
  const {s,repo,h,add,calls}=repository(ctx);
  s.mode='read-only';await h.launch(await add('reader',{workspace:'worktree'}));assert.equal(calls[0].params.cwd,repo);
  const empty=fs.mkdtempSync(path.join(os.tmpdir(),'codex-swarm-plain-'));ctx.after(()=>fs.rmSync(empty,{recursive:true,force:true}));
  const f=fixture({cwd:empty,mode:'workspace-write'});const t=await f.add('plain',{workspace:'worktree'});
  await f.h.launch(t);assert.equal(f.calls[0].params.cwd,empty);assert.equal(t.worktree,undefined);
});

test('mail model changes on next delivery, retains primary result and history',async()=>{
  const {s,h,act,add,calls,finish}=fixture();
  const a=await add('a'),b=await add('b');a.status='done';await h.launch(b);finish(b.thread,'原始交付');s.paused=false;
  h.mailroom.route(a,'@b 第一封');h.tick();await settle();finish(b.thread,'此前回执');
  await act('mail_model','b',{model:'two'});h.mailroom.route(a,'@b 第二封');h.tick();await settle();
  const start=calls.filter(c=>c.method==='thread/start').at(-1);assert.equal(start.params.model,'two');
  assert.notEqual(b.thread,b.mailThread);assert.equal(b.result,'原始交付');
  const prompt=calls.at(-1).params.input[0].text;assert.match(prompt,/原始交付/);assert.match(prompt,/此前回执/);
  finish(b.mailThread,'确认');const count=calls.filter(c=>c.method==='thread/start').length;
  h.mailroom.route(a,'@b 第三封');h.tick();await settle();assert.equal(calls.filter(c=>c.method==='thread/start').length,count);
});

test('interrupt a mail turn releases its occupied slot without interrupting the primary or forwarding late replies',async()=>{
  const {s,h,act,add,calls,finish}=fixture();const a=await add('a'),b=await add('b');
  a.status='done';b.status='done';b.result='原交付';
  s.parallelLimit=3;
  (await add('x')).status='running';(await add('y')).status='running';const next=await add('next');
  s.paused=false;h.mailroom.route(a,'@b 核验');h.tick();await settle();
  const m=s.messages[0],j=h.mailroom.jobs.get('b');await assert.rejects(act('remove','b'),/来信/);
  assert.equal(next.status,'queued');await act('stop_mail','b');await settle();
  const stop=calls.find(c=>c.method==='turn/interrupt');assert.deepEqual(stop.params,{threadId:m.thread,turnId:j.turn});
  assert.equal(m.status,'failed');assert.equal(m.error,'用户手动停止本次通信');assert.equal(next.status,'running');
  finish(m.thread,'@a 迟到回复');assert.equal(s.messages.length,1);assert.equal(b.status,'done');assert.equal(b.result,'原交付');
});

test('stall threshold, single alert per silent period, reset on item activity; no automatic interrupt',async()=>{
  const {s,h,add,calls,finish}=fixture({stallSeconds:2});const a=await add('a'),b=await add('b');await h.launch(a);
  b.status='done';h.mailroom.route(a,'@b 请核对');s.paused=false;h.tick();await settle();const m=s.messages[0];
  a.lastActivityAt=m.lastActivityAt=1000;
  h.checkStalls(2999);assert.ok(!a.stalled&&!m.stalled);
  h.checkStalls(3000);h.checkStalls(4000);assert.ok(a.stalled&&m.stalled);assert.equal(s.timeline.filter(e=>e.kind==='stalled').length,2);
  for(const obj of [a,m])h.notice('item/reasoning/delta',{threadId:obj.thread,delta:'x'});
  assert.ok(!a.stalled&&!m.stalled);assert.ok(a.lastActivityAt>4000&&m.lastActivityAt>4000);
  h.checkStalls(Math.max(a.lastActivityAt,m.lastActivityAt)+2000);
  assert.equal(s.timeline.filter(e=>e.kind==='stalled').length,4);
  assert.ok(!calls.some(c=>c.method==='turn/interrupt'));finish(m.thread,'结束');assert.equal(m.stalled,false);
});

test('stop before turn ID is known interrupts upon acknowledgment; early and late messages stay isolated',async()=>{
  const {s,h,api,add,act}=fixture();const a=await add('a'),b=await add('b');
  a.status=b.status='done';s.paused=false;
  const original=api.call.bind(api);let acknowledge;
  api.call=(method,p)=>method==='turn/start'?new Promise(resolve=>{acknowledge=resolve;}):original(method,p);
  h.mailroom.route(a,'@b 请确认');h.tick();await settle();const m=s.messages[0];
  await act('stop_mail','b');assert.equal(m.stopRequested,true);assert.equal(m.status,'delivering');
  acknowledge({turn:{id:'late-id'}});await settle();assert.equal(m.status,'failed');
  assert.equal(m.error,'用户手动停止本次通信');assert.equal(h.mailroom.jobs.size,0);
});

test('interruption RPC rejection keeps a real mail turn active and stoppable',async()=>{
  const {s,h,api,add,act}=fixture();const a=await add('a'),b=await add('b');a.status=b.status='done';s.paused=false;
  h.mailroom.route(a,'@b 注记');h.tick();await settle();
  const original=api.call.bind(api);
  api.call=async(method,p)=>{if(method==='turn/interrupt')throw Error('暂时失败');return original(method,p);};
  await assert.rejects(act('stop_mail','b'),/暂时失败/);
  assert.equal(s.messages[0].status,'delivering');assert.equal(s.messages[0].stopRequested,false);
  api.call=original;await act('stop_mail','b');assert.equal(s.messages[0].status,'failed');
});

test('default model preference falls back to listed default, then first available model',async()=>{
  const {h,s,add}=fixture({defaultModel:'two'});
  assert.equal((await add('a')).model,'two');
  assert.match(h.prompt(s.planner),/默认模型 two/);
  s.defaultModel='missing';assert.equal(h.defaultModel(),'one');
  s.models=[{id:'other'},{id:'one'}];assert.equal(h.defaultModel(),'other');
  s.models=[];assert.equal(h.defaultModel(),undefined);
});

test('retry clears mail overrides and reusable threads throughout its downstream closure',async()=>{
  const {act,add,h}=fixture();
  const a=await add('a'),b=await add('b',{dependencies:['a']}),c=await add('c');
  for(const t of [a,b,c]){
    Object.assign(t,{status:'done',mailModel:'two',mailThreadModel:'two',mailThread:'mail-'+t.id});
    h.mailroom.threads.add(t.mailThread);
  }
  await act('retry','a');
  for(const t of [a,b]){
    assert.equal(t.mailModel,undefined);assert.equal(t.mailThreadModel,undefined);
    assert.equal(t.mailThread,null);assert.ok(!h.mailroom.threads.has('mail-'+t.id));
  }
  assert.equal(c.mailModel,'two');assert.ok(h.mailroom.threads.has('mail-c'));
});

test('isolated task and restored mail use the original workspace subdirectory',async ctx=>{
  const {s,h,api,calls,repo,add,git}=repository(ctx);
  s.cwd=path.join(repo,'apps','test app');fs.mkdirSync(s.cwd,{recursive:true});
  fs.writeFileSync(path.join(s.cwd,'input'),'seed');git('add','apps');
  git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','subproject');
  const t=await add('nested',{workspace:'worktree'});await h.launch(t);
  const cwd=path.join(t.worktree.path,'apps','test app');
  assert.equal(calls[0].params.cwd,cwd);assert.equal(fs.readFileSync(path.join(cwd,'input'),'utf8'),'seed');
  t.status='done';
  const resumed=new Swarm(api,JSON.parse(JSON.stringify(s)),()=>{});
  resumed.mailroom.route(resumed.s.planner,'@nested 补充');resumed.s.paused=false;resumed.tick();await settle();
  assert.equal(calls.filter(c=>c.method==='thread/start').at(-1).params.cwd,cwd);
});

test('batch admits ordered goals or numbered shards and respects an optional three-turn concurrency limit',async()=>{
  const {s,h,act}=fixture({mode:'workspace-write',parallelLimit:3});
  await act('add_batch',undefined,{prefix:'check',workspace:'read-only',goals:'第一项\n\n 第二项  \r\n第三项'});
  assert.deepEqual(s.tasks.map(t=>[t.id,t.instruction]),[['check-1','第一项'],['check-2','第二项'],['check-3','第三项']]);
  await act('add_batch',undefined,{prefix:'build',count:3,instruction:'分工构建',dependencies:['check-1'],workspace:'worktree',model:'two'});
  assert.equal(s.tasks.at(-1).instruction,'分工构建\n分片 3/3');
  assert.equal(s.tasks.at(-1).model,'two');assert.equal(s.tasks.at(-1).workspace,'worktree');
  s.paused=false;h.tick();await settle();assert.equal(s.tasks.filter(t=>t.status==='running').length,3);
  assert.ok(s.tasks.slice(3).every(t=>t.status==='queued'));
});

test('batch rejects late collisions, invalid dependencies, oversize counts and failed persistence atomically',async()=>{
  const {s,h,act,add,calls}=fixture();await add('test-3');await add('gone-2');await act('remove','gone-2');
  const previous=JSON.stringify(s);
  for(const options of [{prefix:'test',count:3},{prefix:'gone',count:2},{prefix:'ok',count:20},
    {prefix:'ok',count:1.5},{prefix:'ok',goals:[]},{prefix:'ok',count:1,goals:'one'},
    {prefix:'ok',count:1,dependencies:['missing']},{prefix:'???',count:1}]){
    await assert.rejects(act('add_batch',undefined,options));assert.equal(JSON.stringify(s),previous);
  }
  h.checkpoint=()=>{throw Error('write failed');};
  await assert.rejects(act('add_batch',undefined,{prefix:'ok',count:2}),/write failed/);
  assert.equal(JSON.stringify(s),previous);assert.deepEqual(calls,[]);
  h.checkpoint=()=>{};
  await act('add_batch',undefined,{prefix:'ok',count:19});assert.equal(s.tasks.length,20);
});

const roleModels=[
  {id:'basic',default:true,efforts:['low','medium'],defaultEffort:'medium'},
  {id:'planner',efforts:['medium','high'],defaultEffort:'medium'}
];
test('the queen inherits both chat settings and launches workers at their assigned effort',async()=>{
  const {h,s,calls,finish}=fixture({models:roleModels,chatProfile:{model:'planner',effort:'high'},goal:''});
  await archivedTurn(h,'divide');
  assert.equal(calls[0].params.model,'planner');
  assert.equal(calls[1].params.effort,'high');
  assert.match(calls[1].params.input[0].text,/"efforts":\["low","medium"\]/);
  const task={id:'test',title:'test',instruction:'test',dependencies:[],model:'basic',effort:'low'};
  finish(s.planner.thread,JSON.stringify({title:'plan',tasks:[task]}));
  await h.launch(s.tasks[0]);
  assert.equal(calls.at(-2).params.model,'basic');
  assert.equal(calls.at(-1).params.effort,'low');
  s.tasks[0].status='done';
  h.mailroom.route(s.planner,'@test check');
  await h.mailroom.deliver(s.messages[0]);
  assert.equal(calls.at(-1).params.effort,'low');
});
test('missing or unavailable chat model uses Swarm default, missing effort keeps chat model',async()=>{
  const {h}=fixture({models:roleModels});
  for(const info of [undefined,{}, {model:'gone',effort:'high'}]){
    assert.deepEqual(h.queenSettings(info),{model:'basic',modelSource:'default',effort:'medium',effortSource:'default'});
  }
  for(const effort of [undefined,'unknown']){
    assert.deepEqual(h.queenSettings({model:'planner',effort}),{model:'planner',modelSource:'chat',effort:'medium',effortSource:'default'});
  }
});
test('manual worker effort is validated against the selected model before changing state',async()=>{
  const {act,add,s}=fixture({models:roleModels});
  await assert.rejects(add('w',{model:'basic',effort:'high'}),/不支持推理强度/);
  assert.equal(s.tasks.length,0);
  const t=await add('w',{model:'basic',effort:'low'});
  await act('edit','w',{instruction:'updated',model:'planner',effort:'high'});
  assert.deepEqual([t.model,t.effort],['planner','high']);
  t.status='done';
  await act('retry','w',{model:'basic'});
  assert.deepEqual([t.model,t.effort],['basic','medium']);
});
test('a shared writer does not serialize independent Git checkouts in the same plan',async ctx=>{
  const {act,add,calls,repo}=repository(ctx);
  const main=await add('main'),a=await add('a',{workspace:'worktree'}),b=await add('b',{workspace:'worktree'});
  const other=await add('other');
  await act('pause',null,{value:false});await settle();
  assert.deepEqual([main,a,b,other].map(t=>t.status),['running','running','running','queued']);
  const dirs=calls.filter(c=>c.method==='thread/start').map(c=>c.params.cwd);
  assert.deepEqual(dirs,[repo,a.worktree.path,b.worktree.path]);
  assert.equal(new Set(dirs).size,3);
});

test('manual review edits bind one worktree only and never grant a joint snapshot implicitly',async()=>{
  const {add,act,s}=fixture({mode:'workspace-write'});
  await add('a',{workspace:'worktree'});
  await add('b',{workspace:'worktree'});
  await add('report');
  const check=await add('qa',{workspace:'read-only',assignment:'verifier',dependencies:['report']});
  assert.equal(check.reviewOf,undefined);
  assert.equal(check.checkKind,undefined);
  await act('edit','qa',{instruction:'check a',dependencies:['a']});
  assert.equal(check.reviewOf,'a');
  const before=structuredClone(s);
  await assert.rejects(act('edit','qa',{instruction:'check both',dependencies:['a','b']}),/工作树/);
  assert.deepEqual(s,before);
});

test('files edited after forecasting cancel the whole retry before either worktree is removed',async ctx=>{
  const {add,act,h,s}=repository(ctx);
  const a=await add('a',{workspace:'worktree'});
  const b=await add('b',{workspace:'worktree',dependencies:['a']});
  for(const t of [a,b]){await h.launch(t);t.status='done';}
  assert.deepEqual(retryImpact(s.tasks,a,s.messages).reset.map(t=>t.id),['a','b']);
  const file=path.join(b.worktree.path,'local.txt');
  fs.writeFileSync(file,'keep');
  const before=structuredClone(s);
  await assert.rejects(act('retry','a'),/工作树/);
  assert.deepEqual(s,before);
  assert.ok(fs.existsSync(a.worktree.path));
  assert.equal(fs.readFileSync(file,'utf8'),'keep');
});

for(const [from,to] of [['worktree','inherit'],['inherit','worktree'],['read-only','inherit']]){
  test('editing a source cannot silently change its planned review from '+from+' to '+to,async()=>{
    const {s,h,add,act}=fixture({mode:'workspace-write'});
    const writer=await add('writer',{workspace:from});
    const check=await add('qa',{assignment:'verifier',workspace:'read-only',dependencies:['writer']});
    h.reviews.bind(s.tasks);
    const before=structuredClone(s);
    await assert.rejects(act('edit','writer',{workspace:to,instruction:'new'}),/复核|验收/);
    assert.deepEqual(s,before);
    await act('edit','writer',{instruction:'clarified'});
    assert.equal(writer.instruction,'clarified');
    assert.ok(check.checkKind||check.reviewOf);
  });
}

test('failed additional review checkpoint keeps the original approval and pause state',async ctx=>{
  const {s,h,add}=repository(ctx);
  const writer=await add('writer',{workspace:'worktree'});
  await h.launch(writer);
  writer.status='done';
  const revision=(await h.action({op:'worktree_diff',id:'writer'})).revision;
  writer.acceptance={stage:'passed',revision};
  writer.reviewRequired=true;
  s.pausedBeforeClose=false;
  h.changed();
  const before=structuredClone(s);
  h.checkpoint=()=>{throw Error('write failed');};
  await assert.rejects(add('check',{workspace:'read-only',assignment:'verifier',dependencies:['writer']}),/write failed/);
  assert.deepEqual(s,before);
  assert.equal(s.tasks[0],writer);
  h.checkpoint=()=>{};
  s.pausedBeforeClose=true;
  await add('check',{workspace:'read-only',assignment:'verifier',dependencies:['writer']});
  assert.equal(writer.acceptance.stage,'checking');
});

test('editing a queued verifier cannot drop a planned single-tree review',async()=>{
  const {s,add,act}=fixture({mode:'workspace-write'});
  await add('writer',{workspace:'worktree'});
  await add('qa',{assignment:'verifier',workspace:'read-only',dependencies:['writer']});
  s.planner.review={needed:true,reason:'required'};
  const before=structuredClone(s);
  await assert.rejects(act('edit','qa',{instruction:'edit',dependencies:[]}),/验收|复核/);
  assert.deepEqual(s,before);
});

test('manual additions, batches and edits validate before read-only workspace fallback',async()=>{
  const {s,act,add}=fixture();
  const a=await add('a',{workspace:'worktree'});
  assert.equal(a.workspace,'inherit');
  for(const field of ['workspace','assignment','role']){
    const invalid={[field]:'unsupported'};
    await assert.rejects(add('b',invalid),/未知/);
    await assert.rejects(act('add_batch',null,{prefix:'batch',count:2,...invalid}),/未知/);
    await assert.rejects(act('edit','a',{instruction:'edited',...invalid}),/未知/);
  }
  assert.deepEqual(s.tasks,[a]);assert.equal(a.instruction,'工作要求');
});

test('planning baseline comes from the chosen launch model before any response',async()=>{
  const {s,h}=fixture({models:structuredClone(roleModels),defaultModel:'planner',goal:''});
  await archivedTurn(h,'divide');
  const q=s.planner;
  assert.deepEqual(q.planningBaseline,{defaultModel:'planner',defaultEffort:'medium',
    selectedModel:'planner',selectedEffort:'medium',modelSource:'default',effortSource:'default'});
  s.models[1].defaultEffort='high';
  assert.equal(q.planningBaseline.defaultEffort,'medium');
});
test('chat settings retain their origin even when equal to model defaults',async()=>{
  const {s,h}=fixture({models:roleModels,chatProfile:{model:'basic',effort:'medium'},goal:''});
  await archivedTurn(h,'divide');
  assert.equal(s.planner.planningBaseline.effortSource,'chat');
  assert.equal(s.planner.planningBaseline.modelSource,'chat');
});
test('explicit retry values do not acquire default origin by equality',async()=>{
  const {s,h,act}=fixture({models:roleModels,goal:''});
  await archivedTurn(h,'divide');
  s.planner.status='failed';
  await act('retry','@plan',{model:'basic',modelSelected:true,effort:'medium'});
  assert.equal(s.planner.planningBaseline.effortSource,'manual');
  assert.equal(s.planner.planningBaseline.modelSource,'manual');
  s.planner.status='failed';
  await act('retry','@plan',{effort:''});
  assert.equal(s.planner.planningBaseline.effortSource,'default');
});
