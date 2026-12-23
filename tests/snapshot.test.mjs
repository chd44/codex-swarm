import {archivedTurn} from './fixtures/archived-turn.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {taskCwd} from '../skills/codex-swarm/scripts/worktrees.mjs';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function setup(ctx,{nested=false,repo=true,count=1,extra=[],review,custom,...config}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-snapshot-')));
  ctx.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=nested?path.join(root,'sub folder'):root;
  const runDir=path.join(cwd,'work/run');
  fs.mkdirSync(runDir,{recursive:true});
  const put=(dir,name,data)=>fs.writeFileSync(path.join(dir,name),data);
  put(cwd,'tracked','base');put(cwd,'removed','old');put(cwd,'.gitignore','ignored\nwork/\n');
  if(nested)put(root,'sibling','not a project file');
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',root,...args],{encoding:'utf8'});
  if(repo){
    git('init','-q');git('add','.');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  }
  const api=new EventEmitter(),calls=[];
  api.call=async(method,p)=>{
    const i=calls.push({method,p});
    return {thread:{id:'worker-'+i},turn:{id:'turn-'+i},model:p.model};
  };
  const s={cwd,runDir,mode:'workspace-write',tasks:[],version:0,connection:'ready',
    models:[{id:'one',default:true}],...config};
  if(config.routing?.parallelBase==='fixture')s.routing.parallelBase=git('rev-parse','HEAD').trim();
  const h=new Swarm(api,s,()=>{});
  if(config.reviewProtocol===2)await h.begin('Build and verify independently.');
  else await archivedTurn(h,'Build and verify independently.');
  function emit(t,method,p){api.emit('notice',method,{threadId:t.thread,turnId:t.turn,...p});}
  async function finish(t,text='done',phase='final_answer',status='completed'){
    emit(t,'item/completed',{item:{type:'agentMessage',id:'message',phase,text}});
    emit(t,'turn/completed',{turn:{id:t.turn,status}});
    await settle();
  }
  const spec=(id,workspace,assignment,dependencies=[])=>({id,title:id,instruction:'task '+id,role:assignment==='worker'?'builder':'verifier',assignment,workspace,model:'one',effort:null,dependencies});
  const specs=custom?.(spec)??[spec('build','worktree','worker'),...Array.from({length:count},(_,i)=>spec('qa'+i,'read-only','verifier',['build'])),...extra];
  if(!s.independent)await finish(s.planner,JSON.stringify({title:'code',review,tasks:specs}));
  const [b,v,v2]=s.tasks;
  const dirs=()=>calls.filter(c=>c.method==='thread/start').map(c=>c.p.cwd);
  function write(content='changed'){
    const dir=dirs()[1];
    put(dir,'tracked',content);put(dir,'new file','new');put(dir,'ignored','private');
    fs.rmSync(path.join(dir,'removed'),{force:true});
  }
  return {root,cwd,s,h,b,v,v2,git,calls,api,dirs,finish,write,emit,put,specs};
}

for(const nested of [false,true])test('verifier sees a frozen worktree before apply, nested='+nested,async ctx=>{
  const {s,h,b,v,cwd,dirs,calls,finish,write,git}=await setup(ctx,{nested});
  assert.equal(v.status,'queued');
  write();
  await finish(b);
  const dest=dirs()[2];
  assert.notEqual(dest,cwd);assert.notEqual(dest,dirs()[1]);
  assert.equal(calls.filter(c=>c.method==='thread/start').at(-1).p.sandbox,'read-only');
  assert.equal(fs.readFileSync(path.join(dest,'tracked'),'utf8'),'changed');
  assert.equal(fs.readFileSync(path.join(dest,'new file'),'utf8'),'new');
  for(const f of ['removed','ignored','sibling','work'])assert.equal(fs.existsSync(path.join(dest,f)),false);
  assert.equal(v.reviewOf,b.id);
  const review=await h.action({op:'worktree_diff',id:b.id});
  assert.equal(v.snapshot.revision,review.revision);
  assert.equal(v.snapshot.files.length,3);
  assert.ok(calls.at(-1).p.input[0].text.includes(review.revision.slice(0,12)));
  assert.equal(s.timeline.filter(e=>e.kind==='snapshotSent'&&e.from===b.id).length,1);
  write('later');
  assert.equal(fs.readFileSync(path.join(dest,'tracked'),'utf8'),'changed');
  assert.equal(fs.readFileSync(path.join(cwd,'tracked'),'utf8'),'base');
  assert.equal(git('status','--porcelain'),'');
  assert.equal(taskCwd(s,JSON.parse(JSON.stringify(v))),dest);
  fs.writeFileSync(path.join(dest,'rogue'),'bad');
  assert.throws(()=>taskCwd(s,v),/快照/);
});

test('plain report readers retain their default cwd, manual verifiers receive snapshots',async ctx=>{
  const {h,s,cwd,b,write,finish,dirs}=await setup(ctx,{count:0,paused:true});
  for(const id of ['text','check']){
    await h.action({op:'add',id,title:id,instruction:'inspect',dependencies:['build'],workspace:'read-only',
      assignment:id==='text'?'worker':'verifier'});
  }
  await h.action({op:'pause',value:false});await settle();write();await finish(b);
  assert.equal(s.tasks[2].reviewOf,'build');
  assert.notEqual(dirs().at(-1),cwd);
  assert.equal(taskCwd(s,s.tasks[1]),cwd);
});
test('a snapshot job fails closed before any shared write outside Git',async ctx=>{
  const {b,v,dirs}=await setup(ctx,{repo:false});
  assert.equal(b.status,'failed');assert.match(b.error,/Git|工作树/);
  assert.equal(v.status,'queued');assert.equal(dirs().length,1);
});
test('review refuses a link that escapes its isolated checkout',async ctx=>{
  const {b,v,write,finish,dirs}=await setup(ctx);
  write();fs.symlinkSync('../main',path.join(dirs()[1],'unsafe'));
  await finish(b);
  assert.equal(v.status,'failed');assert.match(v.error,/链接|快照/);assert.equal(dirs().length,2);
});
test('writer outside a nested workspace cannot pass changes to its reviewer',async ctx=>{
  const {b,v,write,finish,dirs}=await setup(ctx,{nested:true});
  write();fs.writeFileSync(path.join(dirs()[1],'../sibling'),'touched');await finish(b);
  assert.equal(v.status,'failed');assert.match(v.error,/授权|目录/);
});

const summary={id:'summary',title:'summary',instruction:'report',dependencies:['build'],workspace:'read-only',
  role:'scribe',assignment:'worker',model:'one',effort:null};
function checkCommand(f,v,exitCode=0) {
  f.emit(v,'item/completed',{item:{id:'check-'+v.turn,type:'commandExecution',status:exitCode?'failed':'completed',exitCode}});
}
async function vote(f,v,kind,body='boundary case'){
  checkCommand(f,v,kind==='退回'?1:0);
  await f.finish(v,'验收 '+v.snapshot.revision.slice(0,12)+' '+kind+' '+body);
}
async function submitted(ctx,config){
  const f=await setup(ctx,config);
  f.write();await f.finish(f.b,'first delivery');
  return f;
}
test('a bounded repair updates the original tree and rechecks before downstream or manual apply',async ctx=>{
  const f=await submitted(ctx,{extra:[summary],turnBudget:5});
  const {b,v,h,cwd,s,calls,dirs,finish,write}=f;
  const original=dirs()[1],first=v.snapshot.revision;
  assert.equal(s.tasks[2].status,'queued');
  const apply=revision=>h.action({op:'worktree_apply',id:b.id,revision});
  await assert.rejects(apply(first),/验收/);
  await vote(f,v,'退回','expected 12 but got 11');
  assert.equal(b.status,'running');assert.equal(b.reworkCount,1);
  assert.equal(dirs().at(-1),original);assert.equal(v.status,'queued');
  assert.match(calls.at(-1).p.input[0].text,/expected 12 but got 11/);
  assert.equal(fs.readFileSync(path.join(original,'tracked'),'utf8'),'changed');
  write('fixed');await finish(b,'corrected');
  assert.equal(v.status,'running');assert.notEqual(v.snapshot.revision,first);
  assert.equal(fs.readFileSync(path.join(dirs().at(-1),'tracked'),'utf8'),'fixed');
  await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'passed');
  assert.equal(s.tasks[2].status,'running');
  assert.equal(s.turnsUsed,5);
  assert.equal(s.timeline.filter(e=>e.kind==='snapshotSent').length,2);
  for(const k of ['reviewReturned','rework','reviewPassed','reviewReady'])assert.equal(s.timeline.filter(e=>e.kind===k).length,1,k);
  assert.equal(fs.readFileSync(path.join(cwd,'tracked'),'utf8'),'base');
  await assert.rejects(apply(first),/变化|验收/);
  await apply(v.snapshot.revision);
  assert.equal(fs.readFileSync(path.join(cwd,'tracked'),'utf8'),'fixed');
  assert.equal(b.acceptance.stage,'applied');
});

test('two independent reviewers finish before a single repair and both recheck the new revision',async ctx=>{
  const f=await submitted(ctx,{count:2});
  const {b,v,v2,dirs,write,finish,s}=f;
  assert.notEqual(dirs()[2],dirs()[3]);assert.equal(v.snapshot.revision,v2.snapshot.revision);
  await vote(f,v,'退回','case A');assert.equal(b.status,'done');assert.equal(s.turnsUsed,3);
  await vote(f,v2,'退回','case B');
  const prompt=f.calls.at(-1).p.input[0].text;
  assert.match(prompt,/case A/);assert.match(prompt,/case B/);assert.equal(b.reworkCount,1);
  write('retry');await finish(b);
  await vote(f,v,'通过');assert.notEqual(b.acceptance.stage,'passed');
  await vote(f,v2,'通过');assert.equal(b.acceptance.stage,'passed');assert.equal(s.turnsUsed,6);
});
test('default two reworks cap a persistent failure; only a user limit change can resume it',async ctx=>{
  const f=await submitted(ctx);
  const {s,b,v,write,finish,h}=f;
  assert.equal(s.maxReworks,2);
  for(let i=1;i<=2;i++){
    await vote(f,v,'退回');assert.equal(b.reworkCount,i);
    write('attempt '+i);await finish(b);
  }
  await vote(f,v,'退回');h.tick();h.tick();
  assert.equal(s.turnsUsed,6);assert.equal(b.status,'done');
  assert.equal(b.acceptance.stage,'blocked');assert.match(b.acceptance.reason,/上限/);
  await h.action({op:'limits',maxReworks:3});await settle();
  assert.equal(b.reworkCount,3);assert.equal(b.status,'running');
});
test('pause, zero reworks and budget never silently restart a writer',async ctx=>{
  const f=await submitted(ctx,{maxReworks:0,turnBudget:3});
  const {s,h,b,v}=f;
  await h.action({op:'pause',value:true});
  await vote(f,v,'退回');assert.equal(b.status,'done');
  await h.action({op:'pause',value:false});await settle();
  assert.equal(b.acceptance.stage,'blocked');assert.match(b.acceptance.reason,/关闭/);
  for(const bad of [-1,1.5,'2',null,Number.MAX_SAFE_INTEGER+1])await assert.rejects(h.action({op:'limits',maxReworks:bad}));
  await h.action({op:'limits',maxReworks:1});
  assert.match(b.acceptance.reason,/预算/);assert.equal(s.turnsUsed,2);
  await h.action({op:'limits',turnBudget:4});await settle();
  assert.equal(s.turnsUsed,3);assert.equal(b.status,'running');
});
for(const scenario of ['commentary','wrong revision','quoted','conflict','no command','interrupted','blocked','tamper','moved']){
  test('no implicit acceptance or rework for '+scenario,async ctx=>{
    const f=await submitted(ctx,{extra:[summary]});
    const {s,h,b,v,finish,write}=f;
    if(scenario!=='no command')checkCommand(f,v);
    const rev=v.snapshot.revision;
    let text='验收 '+rev.slice(0,12)+' 退回 reason';
    if(scenario==='wrong revision')text=text.replace(rev.slice(0,12),'000000000000');
    if(scenario==='quoted')text='```\n'+text+'\n```';
    if(scenario==='conflict')text+='\n'+text.replace('退回','通过');
    if(scenario==='blocked')text=text.replace('退回','受阻');
    if(scenario==='tamper')fs.writeFileSync(path.join(f.dirs().at(-1),'other'),'external');
    if(scenario==='moved')write('another revision');
    await finish(v,text,scenario==='commentary'?'commentary':'final_answer',scenario==='interrupted'?'interrupted':'completed');
    assert.equal(s.turnsUsed,2);assert.equal(b.acceptance.stage,'blocked');
    assert.equal(s.tasks[2].status,'queued');
    await assert.rejects(h.action({op:'worktree_apply',id:b.id,revision:rev}),/验收|变化/);
  });
}
test('a changed revision must be rechecked even after success; no hidden rework on restart',async ctx=>{
  const f=await submitted(ctx);
  const {s,b,v,write,h}=f;
  await vote(f,v,'通过');
  const old=v.snapshot.revision;
  write('modified');
  const change=await h.action({op:'worktree_diff',id:b.id});
  assert.notEqual(change.revision,old);assert.equal(change.canApply,false);
  await assert.rejects(h.action({op:'worktree_apply',id:b.id,revision:change.revision}),/验收/);
  await h.action({op:'recheck',id:b.id});await settle();
  assert.equal(v.snapshot.revision,change.revision);
  await vote(f,v,'通过');assert.equal(b.acceptance.stage,'passed');
  const saved=JSON.parse(JSON.stringify(s));
  const another=new Swarm(new EventEmitter(),saved,()=>{});
  another.tick();assert.equal(saved.turnsUsed,3);assert.equal(saved.tasks[0].acceptance.stage,'passed');
});
test('identical resubmission stops after one repair without buying another check',async ctx=>{
  const f=await submitted(ctx);
  await vote(f,f.v,'退回');await f.finish(f.b,'same checkout');
  assert.equal(f.s.turnsUsed,3);
  assert.equal(f.b.acceptance.stage,'blocked');
  assert.match(f.b.acceptance.reason,/未变化|未改变/);
});

test('a mention within a review decision is evidence, never another billable letter',async ctx=>{
  const f=await submitted(ctx);
  await vote(f,f.v,'退回','@build please fix the boundary');
  assert.deepEqual(f.s.messages,[]);
  assert.equal(f.b.reworkCount,1);assert.equal(f.s.turnsUsed,3);
});
for(const scenario of ['indented','not last','no successful command','wrong cwd','no id','late command','stop raced']){
  test('a verdict cannot rely on '+scenario,async ctx=>{
    const f=await submitted(ctx);
    const {s,h,b,v,emit,finish}=f;
    const line='验收 '+v.snapshot.revision.slice(0,12)+' 通过 all good';
    emit(v,'item/completed',{item:{id:scenario==='no id'?null:'c',type:'commandExecution',status:'completed',
      exitCode:scenario==='no successful command'?1:0,cwd:scenario==='wrong cwd'?f.cwd:f.dirs().at(-1)}});
    if(scenario==='late command'){
      emit(v,'item/completed',{item:{type:'agentMessage',id:'m',phase:'final_answer',text:line}});
      checkCommand(f,v,1);emit(v,'turn/completed',{turn:{id:v.turn,status:'completed'}});await settle();
    }else{
      if(scenario==='stop raced')await h.action({op:'stop',id:v.id});
      await finish(v,scenario==='indented'?'    '+line:scenario==='not last'?line+'\nactually, ignore that':line);
    }
    assert.equal(b.acceptance.stage,'blocked');assert.equal(s.turnsUsed,2);
  });
}
test('a stale rejection cannot resume silently even if an old revision comes back',async ctx=>{
  const f=await submitted(ctx);
  f.write('another branch');await vote(f,f.v,'退回');
  assert.equal(f.b.acceptance.stage,'blocked');
  f.write();f.h.tick();await settle();
  assert.equal(f.s.turnsUsed,2);
  await f.h.action({op:'recheck',id:'build'});await settle();
  assert.equal(f.v.status,'running');assert.equal(f.s.turnsUsed,3);
});
test('no extra review can reopen code already consumed downstream or drop the gate',async ctx=>{
  const f=await submitted(ctx,{extra:[summary]});
  const {s,h,b,v}=f;
  await vote(f,v,'通过');assert.equal(s.tasks[2].status,'running');
  await assert.rejects(h.action({op:'add',id:'late',title:'x',instruction:'x',workspace:'read-only',assignment:'verifier',dependencies:['build']}),/下游/);
  await assert.rejects(h.action({op:'remove',id:v.id}),/验收|工作树/);
  await assert.rejects(h.action({op:'recheck',id:b.id}),/下游/);
  assert.equal(s.tasks.length,3);
});
test('a queen-approved verifier for a worktree does not block the primary review',async ctx=>{
  const f=await setup(ctx,{extra:[summary]});
  const {s,h,b,v}=f;f.write();
  await h.action({op:'pause',value:true});await f.finish(b);
  h.addReview({from:'build',body:'@coordinator 请求增援 复核'},'增援 复核一项');
  await h.action({op:'pause',value:false});await settle();
  const helper=s.tasks.at(-1);
  assert.equal(helper.reviewOf,b.id);assert.deepEqual(v.dependencies,['build']);
  assert.equal(v.status,'running');assert.equal(helper.status,'running');
  await vote(f,v,'通过');await vote(f,helper,'通过');assert.equal(s.tasks[2].status,'running');
});
test('a replaced Git boundary invalidates the exported review directory',async ctx=>{
  const f=await submitted(ctx);
  const metadata=path.join(f.dirs().at(-1),'.git');
  fs.renameSync(metadata,metadata+'-missing');
  fs.renameSync(metadata+'-missing',path.join(f.root,'extra-meta'));
  fs.symlinkSync(path.join(f.root,'.git'),metadata);
  assert.throws(()=>taskCwd(f.s,f.v),/快照/);
});
test('when the isolated writer changes in a later reply, a past pass is withdrawn',async ctx=>{
  const f=await submitted(ctx);
  await vote(f,f.v,'通过');
  await f.h.action({op:'followup',id:'build',text:'review the boundary'});await settle();
  const job=f.h.mailroom.jobs.get('build');assert.ok(job?.turn);
  f.write('changed by followup');
  f.api.emit('notice','turn/completed',{threadId:job.thread,turn:{id:job.turn,status:'completed'}});await settle();
  assert.equal(f.b.acceptance.stage,'blocked');
  assert.match(f.b.acceptance.reason,/变化|重新验收/);
});

test('a snapshot is marked sent only after the actual review turn was accepted',async ctx=>{
  const f=await setup(ctx);
  const call=f.api.call;
  f.api.call=async(method,p)=>{
    if(method==='turn/start')throw Error('turn refused');
    return call(method,p);
  };
  f.write();await f.finish(f.b);
  assert.equal(f.v.status,'failed');
  assert.equal(f.s.timeline.filter(e=>e.kind==='snapshotSent').length,0);
  assert.equal(f.b.acceptance.stage,'blocked');assert.equal(f.v.turn,null);
  f.api.call=call;
  await f.h.action({op:'recheck',id:f.b.id});await settle();
  const sent=f.s.timeline.filter(e=>e.kind==='snapshotSent');
  assert.equal(sent.length,1);assert.equal(sent[0].agent.status,'running');
  assert.equal(sent[0].revision,f.v.snapshot.revision);
  await vote(f,f.v,'通过');assert.equal(f.b.acceptance.stage,'passed');
});
test('two independent writers cannot exchange revisions or release each other’s gate',async ctx=>{
  const f=await setup(ctx,{extra:[
    {id:'second',title:'second',instruction:'other',dependencies:[],workspace:'worktree',assignment:'worker',role:'builder',model:'one',effort:null},
    {id:'check2',title:'second check',instruction:'review second',dependencies:['second'],workspace:'read-only',assignment:'verifier',role:'verifier',model:'one',effort:null},
    {...summary,dependencies:['build','second']}
  ]});
  const {s,b,v,h}=f,[,,other,check2,end]=s.tasks;
  f.write();f.put(other.worktree.path,'tracked','second change');
  await f.finish(b);await f.finish(other);
  assert.notEqual(v.snapshot.revision,check2.snapshot.revision);
  await vote(f,v,'通过');assert.equal(end.status,'queued');
  await vote(f,check2,'退回');assert.equal(other.reworkCount,1);assert.equal(b.reworkCount,undefined);
  f.put(other.worktree.path,'tracked','fixed second');await f.finish(other);
  await vote(f,check2,'通过');assert.equal(end.status,'running');
  assert.ok((await h.action({op:'worktree_diff',id:b.id})).canApply);
  assert.ok(f.calls.at(-1).p.input[0].text.includes(v.snapshot.revision.slice(0,12)));
  assert.ok(f.calls.at(-1).p.input[0].text.includes(check2.snapshot.revision.slice(0,12)));
});
test('a failed repair freezes the remaining reviewers, keeps the tree, and never reopens a write',async ctx=>{
  const f=await submitted(ctx);
  await vote(f,f.v,'退回');await f.finish(f.b,'unfinished','final_answer','failed');
  assert.equal(f.b.status,'failed');assert.equal(f.b.acceptance.stage,'blocked');
  assert.equal(f.s.turnsUsed,3);assert.ok(fs.existsSync(f.b.worktree.path));
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'base');
  const saved=JSON.parse(JSON.stringify(f.s));
  const other=new Swarm(new EventEmitter(),saved,()=>{});other.tick();
  assert.equal(saved.turnsUsed,3);assert.equal(saved.tasks[0].acceptance.stage,'blocked');
});
test('reviewer export contains added binary, executability, and internal link but never live user files',async ctx=>{
  const f=await setup(ctx);
  f.put(f.cwd,'tracked','local draft');f.put(f.cwd,'local-only','untracked');
  const dest=f.dirs()[1];
  f.write();f.put(dest,'binary',Buffer.from([0,255,3,0]));
  fs.chmodSync(path.join(dest,'tracked'),0o755);
  fs.symlinkSync('tracked',path.join(dest,'inside'));
  await f.finish(f.b);const snap=taskCwd(f.s,f.v);
  assert.equal(fs.readFileSync(path.join(snap,'inside'),'utf8'),'changed');
  assert.equal(fs.existsSync(path.join(snap,'local-only')),false);
  assert.ok(fs.statSync(path.join(snap,'tracked')).mode&0o100);
  assert.deepEqual(fs.readFileSync(path.join(snap,'binary')),Buffer.from([0,255,3,0]));
  await vote(f,f.v,'通过');
  await assert.rejects(f.h.action({op:'worktree_apply',id:'build',revision:f.v.snapshot.revision}),/冲突/);
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'local draft');
});
test('a missing review snapshot prevents applying an old verdict',async ctx=>{
  const f=await submitted(ctx);await vote(f,f.v,'通过');
  fs.renameSync(f.dirs().at(-1),path.join(f.root,'relocated'));
  await assert.rejects(f.h.action({op:'worktree_apply',id:'build',revision:f.v.snapshot.revision}),/快照|验收/);
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'base');
});

for(const first of ['rpc','notice'])test('a review handoff is recorded exactly once with '+first+' first, including after repair',async ctx=>{
  const f=await setup(ctx);
  const {api,b,v,write,finish,s}=f,call=api.call;
  api.call=async(method,p)=>{
    const r=await call(method,p);
    if(method==='turn/start'&&p.threadId===v.thread&&first==='notice'){
      api.emit('notice','turn/started',{threadId:p.threadId,turn:r.turn});
    }
    return r;
  };
  for(let round=0;round<2;round++){
    write('iteration '+round);await finish(b);
    f.emit(v,'turn/started',{turn:{id:v.turn}});f.emit(v,'turn/started',{turn:{id:v.turn}});
    const rev=v.snapshot.revision;
    const steps=s.timeline.filter(e=>e.agent.id==='qa0'&&e.agent.snapshotTag===rev.slice(0,12));
    assert.deepEqual(steps.map(e=>e.kind),['snapshotSent','start']);
    assert.equal(steps[0].round,round);assert.equal(steps[0].from,'build');
    assert.equal(steps[0].revision,rev);
    await vote(f,v,round?'通过':'退回');
  }
  assert.equal(b.acceptance.stage,'passed');assert.equal(s.turnsUsed,4);
});

function secondGroup(n=1){
  return [
    {...summary,id:'second',title:'second',instruction:'other',dependencies:[],workspace:'worktree',role:'builder'},
    ...Array.from({length:n},(_,i)=>({...summary,id:'qb'+i,title:'check B'+i,instruction:'check B',dependencies:['second'],assignment:'verifier',role:'verifier'}))
  ];
}
test('a second repair cannot spend the first repair’s recheck budget',async ctx=>{
  const f=await setup(ctx,{extra:secondGroup(),turnBudget:7,maxReworks:1});
  const {b,v,s,h}=f,[,,other,q]=s.tasks;
  f.write();f.put(other.worktree.path,'tracked','second');await f.finish(b);await f.finish(other);
  await vote(f,v,'退回','problem A');await vote(f,q,'退回','problem B');
  assert.equal(b.status,'running');assert.equal(other.acceptance.stage,'blocked');
  assert.match(other.acceptance.reason,/预算/);assert.equal(s.turnsUsed,5);
  f.write('fixed');await f.finish(b);await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'passed');assert.equal(s.turnsUsed,6);
  await h.action({op:'limits',turnBudget:8});await settle();
  assert.equal(other.status,'running');assert.equal(other.reworkCount,1);
  f.put(other.worktree.path,'tracked','second fixed');await f.finish(other);await vote(f,q,'通过');
  assert.equal(other.acceptance.stage,'passed');assert.equal(s.turnsUsed,8);
});
for(const scenario of ['success then failure','failure then unrelated success','foreign command','unreported exit','conflicting duplicate']){
  test('mixed review evidence blocks a pass: '+scenario,async ctx=>{
    const f=await submitted(ctx,{extra:[summary]});
    const {b,v,s,h}=f;
    const command=(id,exitCode,cwd=f.dirs().at(-1))=>f.emit(v,'item/completed',
      {item:{id,type:'commandExecution',status:exitCode?'failed':'completed',exitCode,cwd}});
    command('cmd',scenario==='failure then unrelated success'?1:0);
    if(scenario==='foreign command')command('second',0,f.cwd);
    else if(scenario==='unreported exit')command('second',null);
    else command(scenario==='conflicting duplicate'?'cmd':'second',scenario==='failure then unrelated success'?0:1);
    await f.finish(v,'验收 '+v.snapshot.revision.slice(0,12)+' 通过 supposedly fine');
    assert.equal(v.verdict.kind,'blocked');assert.equal(b.acceptance.stage,'blocked');
    assert.equal(s.tasks[2].status,'queued');assert.equal(s.turnsUsed,2);
    await assert.rejects(h.action({op:'worktree_apply',id:b.id,revision:v.snapshot.revision}),/验收/);
  });
}
test('a delayed reviewer must not pay for a different tree in the same round',async ctx=>{
  const f=await submitted(ctx,{count:3,parallelLimit:1,turnBudget:5});
  const {b,v,s,h}=f;
  const original=v.snapshot.revision;
  f.write('drift');await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'blocked');assert.equal(b.acceptance.revision,original);
  assert.equal(s.turnsUsed,2);assert.equal(f.dirs().length,3);
  h.tick();assert.equal(s.turnsUsed,2);
  await h.action({op:'recheck',id:b.id});await settle();
  const revision=v.snapshot.revision;assert.notEqual(revision,original);
  for(const q of s.tasks.slice(1)){
    assert.equal(q.status,'running');assert.equal(q.snapshot.revision,revision);
    await vote(f,q,'通过');
  }
  assert.equal(s.turnsUsed,5);assert.equal(b.acceptance.stage,'passed');
});
test('discarding an unreviewed tree does not spend a pending verifier turn',async ctx=>{
  const f=await setup(ctx,{turnBudget:1});
  f.write();await f.finish(f.b);
  await f.h.action({op:'worktree_discard',id:f.b.id});
  await f.h.action({op:'limits',turnBudget:2});await settle();
  assert.equal(f.s.turnsUsed,1);assert.equal(f.v.status,'stopped');
  assert.equal(f.dirs().length,2);assert.equal(f.b.worktree,undefined);
});
test('a failed snapshot on an explicit retry cannot leave a previous pass visible',async ctx=>{
  const f=await submitted(ctx);await vote(f,f.v,'通过');
  assert.equal(f.b.acceptance.stage,'passed');
  fs.symlinkSync('../main',path.join(f.dirs()[1],'unsafe'));
  await f.h.action({op:'retry',id:f.v.id});await settle();
  assert.equal(f.v.status,'failed');assert.equal(f.b.acceptance.stage,'blocked');
  assert.equal((await f.h.action({op:'worktree_diff',id:f.b.id})).canApply,false);
});

test('a completion with conflicting turn identities cannot end a check or trigger repair',async ctx=>{
  const f=await submitted(ctx);
  const {v,b,s}=f;
  f.emit(v,'turn/completed',{turn:{id:'not-'+v.turn,status:'failed'}});
  f.emit(v,'turn/completed',{turnId:'stale',turn:{id:v.turn,status:'completed'}});
  assert.equal(v.status,'running');assert.equal(b.acceptance.stage,'checking');
  await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'passed');assert.equal(s.turnsUsed,2);
});

test('two writers and six reviewers use 16 turns, keep 12 exports and group each pair of returns',async ctx=>{
  const f=await setup(ctx,{count:3,extra:secondGroup(3),turnBudget:16,maxReworks:1,parallelLimit:8});
  const {s,h,b}=f,[,a0,a1,a2,c,c0,c1,c2]=s.tasks;
  const writers=[b,c],checks=[a0,a1,a2,c0,c1,c2],dirs=new Set(),revs=new Set();
  for(let round=0;round<2;round++){
    for(const w of writers){
      assert.equal(w.status,'running');
      if(round){
        const feedback=w.acceptance.feedback;
        assert.equal(feedback.length,2);
        assert.deepEqual(feedback.map(x=>x.reason),[w.id+'-left',w.id+'-right']);
      }
      f.put(w.worktree.path,w.id+'.txt','round '+round);await f.finish(w);
    }
    assert.equal(s.turnsUsed,8*(round+1));
    for(const v of checks){
      assert.equal(v.status,'running');assert.equal(v.snapshot.round,round);
      const dir=taskCwd(s,v);dirs.add(dir);revs.add(v.snapshot.revision);
      assert.equal(fs.readFileSync(path.join(dir,v.reviewOf+'.txt'),'utf8'),'round '+round);
      assert.ok(!fs.existsSync(path.join(dir,(v.reviewOf===b.id?c.id:b.id)+'.txt')));
    }
    for(const v of [c1,a2,c0,a0]){
      await vote(f,v,round||v===a2?'通过':'退回',v.reviewOf+(v===c1?'-right':'-left'));
    }
    assert.ok(writers.every(w=>w.status==='done'&&w.acceptance.stage==='checking'));
    await vote(f,c2,'通过');assert.equal(b.acceptance.stage,'checking');
    assert.equal(c.acceptance.stage,round?'passed':'reworking');
    await vote(f,a1,round?'通过':'退回','build-right');
  }
  assert.equal(dirs.size,12);assert.equal(revs.size,4);
  assert.equal(s.turnsUsed,16);assert.equal(s.messages.length,0);
  assert.equal(f.git('status','--porcelain'),'');
  for(const [kind,n] of Object.entries({snapshotSent:12,reviewCheck:12,reviewReturned:4,rework:2,reviewPassed:8,reviewReady:2}))
    assert.equal(s.timeline.filter(e=>e.kind===kind).length,n,kind);
  for(const w of writers){
    assert.equal(w.acceptance.stage,'passed');assert.equal(w.reworkCount,1);
    assert.equal((await h.action({op:'worktree_diff',id:w.id})).canApply,true);
  }
});
test('a reserved recheck survives a lower limit and a restart, without blocking later work',async ctx=>{
  const f=await submitted(ctx,{count:2,turnBudget:6});
  const {b,h,v,v2,s}=f;
  await vote(f,v,'退回');await vote(f,v2,'通过');
  await h.action({op:'add',id:'later',title:'later',instruction:'separate task',workspace:'read-only'});
  const later=s.tasks.at(-1);
  assert.equal(later.status,'queued');assert.equal(s.turnsUsed,4);
  await h.action({op:'limits',turnBudget:5});f.write('fixed');await f.finish(b);
  assert.equal(v.status,'running');assert.equal(v2.waiting.kind,'budget');assert.equal(later.status,'queued');
  await vote(f,v,'通过');assert.equal(b.acceptance.stage,'checking');
  const copy=JSON.parse(JSON.stringify(s)),api=new EventEmitter();
  api.call=f.api.call;
  const restored=new Swarm(api,copy,()=>{});restored.changed();restored.tick();
  assert.equal(copy.turnsUsed,5);
  await restored.action({op:'limits',turnBudget:6});await settle();
  const [writer,,last,tail]=copy.tasks;
  assert.equal(last.status,'running');assert.equal(tail.status,'queued');
  const emit=(method,p)=>api.emit('notice',method,{threadId:last.thread,turnId:last.turn,...p});
  emit('item/completed',{item:{id:'c',type:'commandExecution',status:'completed',exitCode:0}});
  emit('item/completed',{item:{type:'agentMessage',text:'验收 '+last.snapshot.revision.slice(0,12)+' 通过 ok',phase:'final_answer'}});
  emit('turn/completed',{turn:{id:last.turn,status:'completed'}});await settle();
  assert.equal(copy.turnsUsed,6);assert.equal(writer.acceptance.stage,'passed');
  await restored.action({op:'limits',turnBudget:7});await settle();
  assert.equal(tail.status,'running');assert.equal(copy.turnsUsed,7);
});
for(const end of ['interrupted','unchanged','failed'])test('release a reservation after '+end+' repair without relaunching the writer',async ctx=>{
  const f=await submitted(ctx,{turnBudget:4});
  const {b,v,s,h}=f;await vote(f,v,'退回');
  await h.action({op:'add',id:'later',title:'later',instruction:'separate',workspace:'read-only'});
  await settle();assert.equal(s.turnsUsed,3);assert.equal(s.tasks[2].status,'queued');
  await f.finish(b,'return','final_answer',end==='unchanged'?'completed':end);
  assert.equal(s.tasks[2].status,'running');assert.equal(v.status,'stopped');
  assert.equal(b.acceptance.stage,'blocked');assert.equal(b.reworkCount,1);
  assert.equal(s.turnsUsed,4);assert.equal(f.git('status','--porcelain'),'');
});
test('two passed branches targeting the same file cannot overwrite the first application',async ctx=>{
  const f=await setup(ctx,{extra:secondGroup()});
  const {b,v,h,s}=f,[,,other,q]=s.tasks;
  for(const w of [b,other]){f.put(w.worktree.path,'tracked',w.id);await f.finish(w);}
  await vote(f,q,'通过');await vote(f,v,'通过');
  const apply=w=>h.action({op:'worktree_apply',id:w.id,revision:w.acceptance.revision});
  await apply(other);await assert.rejects(apply(b),/冲突/);
  assert.equal(other.acceptance.stage,'applied');assert.equal(b.acceptance.stage,'passed');
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),other.id);
  assert.equal(f.git('diff','--cached','--name-only'),'');
});
test('a started command without a result cannot hide behind a prior success',async ctx=>{
  const f=await submitted(ctx);
  checkCommand(f,f.v);
  f.emit(f.v,'item/started',{item:{id:'not-finished',type:'commandExecution',status:'inProgress'}});
  await f.finish(f.v,'验收 '+f.v.snapshot.revision.slice(0,12)+' 通过 supposedly complete');
  assert.equal(f.v.verdict.kind,'blocked');assert.equal(f.b.acceptance.stage,'blocked');
});

for(const fault of ['changed tree','missing snapshot'])test('a deferred downstream cannot consume a stale pass: '+fault,async ctx=>{
  const f=await submitted(ctx,{extra:[summary],turnBudget:2});
  const {b,v,s,h}=f;await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'passed');assert.equal(s.tasks[2].status,'queued');
  if(fault==='changed tree')f.write('changed during wait');
  else fs.renameSync(taskCwd(s,v),path.join(s.runDir,'missing'));
  await h.action({op:'limits',turnBudget:4});await settle();
  assert.equal(b.acceptance.stage,'blocked');assert.equal(s.tasks[2].status,'queued');
  assert.equal(s.turnsUsed,2);
  await h.action({op:'recheck',id:b.id});await settle();await vote(f,v,'通过');
  assert.equal(b.acceptance.stage,'passed');assert.equal(s.tasks[2].status,'running');assert.equal(s.turnsUsed,4);
});
test('idempotent completed checks and a real command start allow one successful decision',async ctx=>{
  const f=await submitted(ctx); const {v,b,s}=f;
  const item={id:'one',type:'commandExecution',cwd:taskCwd(s,v)};
  f.emit(v,'item/started',{item:{...item,status:'inProgress'}});
  f.emit(v,'item/started',{item:{...item,status:'inProgress'}});
  for(let i=0;i<2;i++)f.emit(v,'item/completed',{item:{...item,status:'completed',exitCode:0}});
  await f.finish(v,'验收 '+v.snapshot.revision.slice(0,12)+' 通过 ok');
  assert.equal(b.acceptance.stage,'passed');assert.equal(v.snapshot.commands.length,1);
  assert.equal(s.timeline.filter(e=>e.kind==='reviewCheck').length,1);
});

test('a released recheck wakes an earlier waiting group even without another event',async ctx=>{
  const f=await setup(ctx,{extra:secondGroup(),turnBudget:7,maxReworks:1});
  const {s,v,b}=f,[,,other,q]=s.tasks;
  f.write();f.put(other.worktree.path,'tracked','other');await f.finish(b);await f.finish(other);
  await vote(f,q,'退回');await vote(f,v,'退回');
  assert.equal(other.status,'running');assert.equal(b.acceptance.stage,'blocked');
  assert.equal(s.turnsUsed,5);await f.finish(other,'unchanged');await settle();
  assert.equal(other.acceptance.stage,'blocked');assert.equal(b.status,'running');
  f.write('fixed');await f.finish(b);await vote(f,v,'通过');
  assert.equal(s.turnsUsed,7);assert.equal(b.acceptance.stage,'passed');
});
test('a stale Diff confirmation after external edits withdraws the approval immediately',async ctx=>{
  const f=await submitted(ctx);await vote(f,f.v,'通过');
  const approved=await f.h.action({op:'worktree_diff',id:f.b.id});
  assert.equal(approved.canApply,true);f.write('edited after opening Diff');
  await assert.rejects(f.h.action({op:'worktree_apply',id:f.b.id,revision:approved.revision}),/变化|验收/);
  assert.equal(f.b.acceptance.stage,'blocked');assert.equal(f.git('status','--porcelain'),'');
});

test('a submitted worktree awaiting its first check reports pending even with no available turn',async ctx=>{
  const f=await submitted(ctx,{turnBudget:1,count:2});
  const {b,v,v2,h,s}=f;
  assert.equal(v.waiting.kind,'budget');assert.equal(s.turnsUsed,1);
  assert.equal(b.acceptance?.stage,'checking');
  assert.equal(s.timeline.find(e=>e.kind==='done'&&e.agent.id===b.id).agent.reviewStage,'checking');
  assert.equal(s.timeline.filter(e=>e.kind==='snapshotSent').length,0);
  await h.action({op:'limits',turnBudget:3});await settle();
  await vote(f,v,'通过');assert.equal(b.acceptance.stage,'checking');
  await vote(f,v2,'通过');assert.equal(b.acceptance.stage,'passed');
});

async function answerMail(f,id,text){
  const job=f.h.mailroom.jobs.get(id);
  assert.ok(job?.turn);
  const turn={threadId:job.thread,turnId:job.turn};
  f.api.emit('notice','item/completed',{...turn,item:{type:'agentMessage',id:'response',phase:'final_answer',text}});
  f.api.emit('notice','turn/completed',{...turn,turn:{id:job.turn,status:'completed'}});
  await settle();
}
async function appliedOnce(ctx,config){
  const f=await submitted(ctx,config);
  await vote(f,f.v,'通过');
  await f.h.action({op:'worktree_apply',id:f.b.id,revision:f.b.acceptance.revision});
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'changed');
  return f;
}
test('applied work cannot lose its gate when a later reply changes the delivery',async ctx=>{
  const f=await appliedOnce(ctx);
  const {h,b,v}=f;
  const old=b.acceptance.revision;
  await h.action({op:'followup',id:b.id,text:'第二版'});await settle();
  f.write('second');await answerMail(f,b.id,'edited again');
  assert.equal(b.acceptance.stage,'blocked');
  const delta=await h.action({op:'worktree_diff',id:b.id});
  assert.equal(delta.canApply,false);assert.notEqual(delta.revision,old);
  await assert.rejects(h.action({op:'remove',id:v.id}),/验收/);
  await assert.rejects(h.action({op:'worktree_apply',id:b.id,revision:delta.revision}),/验收/);
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'changed');
  await h.action({op:'recheck',id:b.id});await settle();
  await vote(f,v,'通过');assert.equal(v.verdict.revision,delta.revision);
  await h.action({op:'worktree_apply',id:b.id,revision:delta.revision});
  assert.equal(fs.readFileSync(path.join(f.cwd,'tracked'),'utf8'),'second');
});
test('a clean applied group can retire its verifier but new work needs a replacement even after restart',async ctx=>{
  const f=await appliedOnce(ctx);
  await f.h.action({op:'remove',id:f.v.id});
  assert.equal(f.s.tasks.length,1);
  f.write('second');
  const saved=JSON.parse(JSON.stringify(f.s));
  const api=new EventEmitter();api.call=f.api.call;
  const h=new Swarm(api,saved,()=>{});h.changed();h.tick();
  const delta=await h.action({op:'worktree_diff',id:'build'});
  assert.equal(delta.canApply,false);
  await assert.rejects(h.action({op:'worktree_apply',id:'build',revision:delta.revision}),/验收/);
  await h.action({op:'add',...summary});await settle();
  assert.equal(saved.tasks[1].status,'queued');
  await h.action({op:'add',...f.specs[1],id:'replacement'});await settle();
  assert.equal(saved.tasks.at(-1).status,'running',saved.tasks.at(-1).error);
  assert.equal(saved.tasks.at(-1).snapshot.revision,delta.revision);
});
test('pending downstream and verifier removal revalidate external edits to an applied tree',async ctx=>{
  const f=await appliedOnce(ctx);
  const {h,b,v}=f;
  f.write('changed outside the panel');
  await h.action({op:'add',...summary});await settle();
  assert.equal(f.s.tasks.at(-1).status,'queued');assert.equal(b.acceptance.stage,'blocked');
  await assert.rejects(h.action({op:'remove',id:v.id}),/验收/);
  assert.equal(f.s.turnsUsed,2);
});
for(const returned of [true,false])test('discarded deliveries cannot feed summaries after all verifiers are removed: '+returned,async ctx=>{
  const f=await submitted(ctx,{extra:[summary],maxReworks:0,turnBudget:returned?4:1});
  if(returned)await vote(f,f.v,'退回');
  const {h,b,v,s}=f;
  await h.action({op:'worktree_discard',id:b.id});
  await h.action({op:'remove',id:v.id});
  await h.action({op:'limits',turnBudget:6});await settle();
  const child=s.tasks.at(-1);
  assert.equal(child.status,'queued');assert.equal(child.waiting.kind,'discarded');
  assert.equal(s.turnsUsed,returned?2:1);
  const copy=JSON.parse(JSON.stringify(s));new Swarm(new EventEmitter(),copy,()=>{}).tick();
  assert.equal(copy.tasks.at(-1).status,'queued');assert.equal(copy.turnsUsed,s.turnsUsed);
  await h.action({op:'retry',id:b.id});await settle();
  f.put(b.worktree.path,'tracked','fresh');await f.finish(b,'new work');
  assert.equal(child.status,'queued');
  await h.action({op:'add',...f.specs[1],id:'another'});await settle();
  await vote(f,s.tasks.at(-1),'通过');assert.equal(child.status,'running');
  const input=f.calls.filter(c=>c.method==='turn/start').at(-1).p.input[0].text;
  assert.match(input,/new work/);assert.doesNotMatch(input,/first delivery/);
});
for(const status of ['failed','interrupted'])test('explicit recheck recovers a '+status+' repair without replaying the write',async ctx=>{
  const f=await submitted(ctx,{count:2,maxReworks:1,turnBudget:6});
  const {h,b,v,v2,s}=f;
  await vote(f,v,'退回');await vote(f,v2,'通过');
  f.write('unfinished');await f.finish(b,'stale partial answer','final_answer',status);
  assert.equal(s.turnsUsed,4);assert.equal(b.acceptance.stage,'blocked');
  const original=b.worktree.path;
  const stale=(await h.action({op:'worktree_diff',id:b.id})).revision;
  f.write('fixed by inspection');
  await assert.rejects(h.action({op:'recheck',id:b.id,revision:stale}),/变化/);
  assert.equal(s.turnsUsed,4);assert.notEqual(b.status,'done');
  const diff=await h.action({op:'worktree_diff',id:b.id});
  await h.action({op:'recheck',id:b.id,revision:diff.revision});await settle();
  assert.equal(s.turnsUsed,6);assert.equal(b.reworkCount,1);
  assert.equal(b.worktree.path,original);assert.equal(b.status,'done');assert.equal(b.error,'');
  assert.doesNotMatch(b.result,/stale partial answer/);
  for(const q of [v,v2]){
    assert.equal(q.snapshot.revision,diff.revision);
    assert.equal(fs.readFileSync(path.join(taskCwd(s,q),'tracked'),'utf8'),'fixed by inspection');
    await vote(f,q,'通过');
  }
  assert.equal(b.acceptance.stage,'passed');assert.equal(f.git('status','--porcelain'),'');
});
test('a failed initial build cannot be promoted with the interrupted repair recovery action',async ctx=>{
  const f=await setup(ctx);f.write();await f.finish(f.b,'partial','final_answer','failed');
  await assert.rejects(f.h.action({op:'recheck',id:'build'}),/交付/);
  assert.equal(f.b.status,'failed');assert.equal(f.s.turnsUsed,1);
});

test('two cross-group letters explain the missing reply turns and resume all six reserved checks',async ctx=>{
  const f=await setup(ctx,{count:3,extra:secondGroup(3),turnBudget:16,maxReworks:1});
  const {s,h,b}=f, other=s.tasks[4], writers=[b,other], checks=s.tasks.filter(t=>t.reviewOf);
  for(const t of writers){
    f.put(t.worktree.path,t.id+'.txt','first');await f.finish(t,'first');
  }
  for(const [i,t] of checks.entries())await vote(f,t,i%3?'通过':'退回');
  assert.equal(s.turnsUsed,10);
  for(const w of writers){
    f.put(w.worktree.path,w.id+'.txt','second');
    await f.finish(w,'second\n@'+(w===b?other:b).id+' 请核对 '+w.id);
  }
  assert.equal(s.messages.length,2);
  assert.equal(s.turnsUsed,10);assert.equal(h.mailroom.jobs.size,0);
  assert.ok(checks.every(t=>t.recheckReserved&&t.waiting.kind==='budget'&&t.waiting.mailTurns===2));
  assert.deepEqual(s.mailBudget,{pending:2,needed:2,reserved:6,minimum:18,recipients:['second','build']});
  const copy=JSON.parse(JSON.stringify(s)),restored=new Swarm(new EventEmitter(),copy,()=>{});
  restored.changed();restored.tick();assert.deepEqual(copy.mailBudget,s.mailBudget);
  assert.equal(copy.turnsUsed,10);assert.equal(copy.messages.length,2);
  await h.action({op:'pause',value:true});assert.ok(!s.mailBudget);
  await h.action({op:'pause',value:false});assert.equal(s.mailBudget.needed,2);
  await h.action({op:'limits',turnBudget:17});await settle();
  assert.equal(s.turnsUsed,11);assert.equal(h.mailroom.jobs.size,1);
  await answerMail(f,'second','已核对 build');
  assert.equal(s.mailBudget.needed,1);assert.equal(s.mailBudget.pending,1);
  assert.ok(checks.every(t=>t.recheckReserved&&t.waiting.mailTurns===1));
  await h.action({op:'limits',turnBudget:18});await settle();
  assert.equal(s.turnsUsed,12);assert.ok(!s.mailBudget);
  await answerMail(f,'build','已核对 second');
  assert.equal(s.turnsUsed,18);assert.ok(!s.mailBudget);
  assert.ok(s.messages.every(m=>m.status==='handled'&&m.reply));
  assert.equal(new Set(s.messages.map(m=>m.turn)).size,2);
  for(const t of checks){
    assert.equal(t.status,'running');assert.ok(!t.recheckReserved);
    const prompt=f.calls.find(c=>c.method==='turn/start'&&c.p.threadId===t.thread).p.input[0].text;
    assert.match(prompt,/已核对 second/);assert.match(prompt,/已核对 build/);
    await vote(f,t,'通过');
  }
  assert.ok(writers.every(w=>w.acceptance.stage==='passed'&&w.reworkCount===1));
  assert.equal(f.git('status','--porcelain'),'');assert.equal(s.turnsUsed,18);
});
test('a pending user reply cannot consume a reservation or show as six different letters',async ctx=>{
  const f=await submitted(ctx,{turnBudget:4});
  await vote(f,f.v,'退回');await f.h.action({op:'pause',value:true});
  f.write('fixed');await f.finish(f.b,'fixed');
  await f.h.action({op:'followup',id:'build',text:'请确认'});
  await f.h.action({op:'pause',value:false});await settle();
  assert.equal(f.s.mailBudget.needed,1);assert.equal(f.s.mailBudget.minimum,5);
  assert.equal(f.v.waiting.kind,'budget');assert.equal(f.v.waiting.mailTurns,1);
  await f.h.action({op:'limits',turnBudget:3});assert.equal(f.s.mailBudget.needed,2);
  await f.h.action({op:'limits',turnBudget:null});await settle();
  assert.ok(!f.s.mailBudget);await answerMail(f,'build','已确认');
  assert.equal(f.v.status,'running');assert.equal(f.s.turnsUsed,5);
});

test('discard ends obsolete queued letters without launching extra turns or erasing the evidence',async ctx=>{
  const f=await submitted(ctx,{turnBudget:2,maxReworks:0});
  const {s,h,b,v}=f;
  await vote(f,v,'退回');
  const mark=await h.action({op:'followup',id:b.id,text:'核对旧提交'});
  await h.action({op:'followup',id:v.id,text:'补充旧版检查'});
  assert.equal(s.messages.length,2);assert.equal(s.mailBudget.needed,2);
  await h.action({op:'worktree_discard',id:b.id});
  assert.equal(s.messages[0].id,mark.id);assert.equal(s.messages[0].body,'核对旧提交');
  assert.ok(s.messages.every(m=>m.status==='failed'&&m.error.includes('丢弃')));
  assert.ok(!s.mailBudget);
  assert.equal(s.timeline.filter(e=>e.kind==='mailFailed').length,2);
  await assert.rejects(h.action({op:'followup',id:v.id,text:'旧验收'}),/丢弃/);
  await h.action({op:'limits',turnBudget:8});await settle();
  assert.equal(s.turnsUsed,2);assert.equal(h.mailroom.jobs.size,0);
});
test('applied approval survives read-only follow-up but removal is forbidden while a reply can still write',async ctx=>{
  const f=await appliedOnce(ctx);
  await f.h.action({op:'followup',id:f.b.id,text:'只解释'});await settle();
  await assert.rejects(f.h.action({op:'remove',id:f.v.id}),/验收/);
  await answerMail(f,f.b.id,'未修改');
  assert.equal(f.b.acceptance.stage,'applied');
  await f.h.action({op:'add',...summary});await settle();
  assert.equal(f.s.tasks.at(-1).status,'running');
  assert.equal(f.s.turnsUsed,4);
});
test('saved interrupted rework waits for explicit recovery and a funded check',async ctx=>{
  const f=await submitted(ctx,{turnBudget:4,maxReworks:1});
  await vote(f,f.v,'退回');f.write('preserved by user');
  const saved=JSON.parse(JSON.stringify(f.s)),[b,v]=saved.tasks;
  b.status='stopped';saved.turnBudget=3;
  const api=new EventEmitter();api.call=f.api.call;
  const h=new Swarm(api,saved,()=>{});h.changed();h.tick();
  assert.equal(b.acceptance.stage,'blocked');assert.equal(v.status,'stopped');assert.equal(saved.turnsUsed,3);
  const d=await h.action({op:'worktree_diff',id:b.id});
  await h.action({op:'recheck',id:b.id,revision:d.revision});await settle();
  assert.equal(v.status,'queued');assert.equal(v.waiting.kind,'budget');
  assert.equal(saved.turnsUsed,3);assert.equal(b.reworkCount,1);
  await h.action({op:'limits',turnBudget:4});await settle();
  assert.equal(v.status,'running');assert.equal(v.snapshot.revision,d.revision);
  assert.equal(saved.turnsUsed,4);assert.equal(f.git('status','--porcelain'),'');
});

// Planned checks carry an explicit rationale. They are not inferred from
// keywords in a goal or from how many people the planner chose.
const risk={needed:true,reason:'Check an interface across independently delivered modules.'};
function combined(ctx,overrides={}){
  return setup(ctx,{review:risk,custom:spec=>[
    spec('a','worktree','worker'),spec('b','worktree','worker'),
    spec('joint','read-only','verifier',['a','b'])],...overrides});
}
async function joined(ctx,config={}){
  const f=await combined(ctx,config);
  const [a,b,v]=f.s.tasks;
  assert.equal(f.s.planner.status,'done',f.s.planner.error);
  f.put(f.dirs()[1],'tracked','first');f.put(f.dirs()[2],'second','new file');
  await f.finish(a);assert.equal(v.status,'queued');
  await f.finish(b);assert.equal(v.status,'running',v.error);
  return {...f,a,b,v};
}
test('declared risks cannot be silently removed, low-risk work needs no quota',async ctx=>{
  const rejected=await setup(ctx,{review:risk,count:0});
  assert.equal(rejected.s.planner.status,'failed');
  assert.match(rejected.s.planner.error,/独立复核/);
  assert.equal(rejected.dirs().length,1);
  const simple=await setup(ctx,{review:{needed:false,reason:'local display text'},count:0});
  assert.equal(simple.s.tasks.length,1);assert.equal(simple.b.status,'running');
  assert.equal(simple.s.planner.review.needed,false);
  assert.match(simple.calls[1].p.input[0].text,/自测.*独立复核/);
  assert.ok(simple.calls[1].p.outputSchema.properties.review);
});
for(const nested of [false,true])test('combined check sees actual files and leaves both source trees independent, nested='+nested,async ctx=>{
  const f=await joined(ctx,{nested});
  const {a,b,v,h,s,cwd}=f;
  const file=(dir,key)=>fs.readFileSync(path.join(dir,key),'utf8');
  const dir=taskCwd(s,v);
  assert.equal(file(dir,'tracked'),'first');assert.equal(file(dir,'second'),'new file');
  assert.equal(fs.existsSync(path.join(dir,'sibling')),false);
  assert.equal(file(cwd,'tracked'),'base');
  assert.equal(fs.existsSync(path.join(cwd,'second')),false);
  assert.equal(fs.existsSync(path.join(f.dirs()[1],'second')),false);
  assert.equal(file(f.dirs()[2],'tracked'),'base');
  assert.equal(f.calls.filter(x=>x.method==='thread/start').at(-1).p.sandbox,'read-only');
  const diff=id=>h.action({op:'worktree_diff',id});
  const before=await diff(a.id);assert.equal(before.canApply,false);
  await assert.rejects(h.action({op:'worktree_apply',id:a.id,revision:before.revision}),/验收|复核/);
  await vote(f,v,'通过','independent assertion');
  assert.equal(v.verdict.kind,'pass');assert.equal(v.status,'done');
  assert.equal((await diff(b.id)).canApply,true);
  for(const t of [a,b]){
    const current=await diff(t.id);
    assert.equal(current.canApply,true);
    await h.action({op:'worktree_apply',id:t.id,revision:current.revision});
  }
  assert.equal(file(cwd,'tracked'),'first');assert.equal(file(cwd,'second'),'new file');
});
test('worktrees touching the same file never silently overwrite one another',async ctx=>{
  const f=await combined(ctx),[a,b,v]=f.s.tasks;
  for(const [i,x] of [a,b].entries()){
    f.put(f.dirs()[i+1],'tracked',x.id);await f.finish(x);
  }
  assert.equal(v.status,'failed');assert.match(v.error,/冲突|重叠|同一/);
  assert.equal(v.verdict.execution,'notStarted');
  assert.equal(v.verdict.kind,'blocked');
  assert.equal(f.s.turnsUsed,2);assert.equal(f.dirs().length,3);
  assert.equal((await f.h.action({op:'worktree_diff',id:'a'})).canApply,false);
});
for(const mode of ['no-evidence','wrong-revision','failed-command','return','stopped','late-edit','tampered','during-check'])test('a joint check cannot authorize application after '+mode,async ctx=>{
  const f=await joined(ctx),{a,b,v,h,s}=f;
  const rev=v.snapshot.revision.slice(0,12);
  if(mode==='no-evidence')await f.finish(v,'验收 '+rev+' 通过 trust me');
  else if(mode==='failed-command'){checkCommand(f,v,1);await f.finish(v,'验收 '+rev+' 通过 skipped');}
  else if(mode==='wrong-revision'){checkCommand(f,v);await f.finish(v,'验收 000000000000 通过 stale');}
  else if(mode==='stopped')await f.finish(v,'stopped','final_answer','interrupted');
  else if(mode==='return')await vote(f,v,'退回');
  else{
    if(mode==='during-check')f.put(f.dirs()[2],'second','modified');
    await vote(f,v,'通过');
    if(mode==='late-edit')f.put(f.dirs()[2],'second','modified');
    if(mode==='tampered')f.put(taskCwd(s,v),'second','modified');
  }
  const result=await h.action({op:'worktree_diff',id:a.id});
  assert.equal(result.canApply,false);
  await assert.rejects(h.action({op:'worktree_apply',id:a.id,revision:result.revision}),/验收|复核/);
  assert.equal(a.reworkCount,undefined);assert.equal(b.reworkCount,undefined);
  assert.notEqual(v.verdict?.kind,'pass');
});
test('budget exhaustion keeps the check visible and the outputs unapproved',async ctx=>{
  const f=await combined(ctx,{turnBudget:2}),[a,b,v]=f.s.tasks;
  f.put(f.dirs()[1],'tracked','one');f.put(f.dirs()[2],'second','two');
  await f.finish(a);await f.finish(b);
  assert.equal(v.status,'queued');assert.equal(v.waiting.kind,'budget');
  assert.equal((await f.h.action({op:'worktree_diff',id:a.id})).canApply,false);
  await assert.rejects(f.h.action({op:'remove',id:v.id}),/验收|复核/);
  await f.h.action({op:'limits',turnBudget:3});await settle();
  assert.equal(v.status,'running');await vote(f,v,'通过');assert.equal(v.verdict.kind,'pass');
});
test('a joint review can be retried on fresh files without rerunning the writers',async ctx=>{
  const f=await joined(ctx),{a,v,h}=f;
  const old=v.snapshot.revision;
  await vote(f,v,'退回');assert.equal(v.status,'failed');
  f.put(f.dirs()[2],'second','fixed');
  await h.action({op:'retry',id:v.id});await settle();
  assert.notEqual(v.snapshot.revision,old);assert.equal(v.status,'running');
  await vote(f,v,'通过');
  assert.equal((await h.action({op:'worktree_diff',id:a.id})).canApply,true);
  assert.equal(f.s.turnsUsed,4);
});

test('the integrated revision covers new files even when their owner applies first',async ctx=>{
  const {v,h,b,a,cwd,...f}=await joined(ctx);
  await vote(f,v,'通过');
  const diff=t=>h.action({op:'worktree_diff',id:t.id});
  await h.action({op:'worktree_apply',id:b.id,revision:(await diff(b)).revision});
  assert.equal((await diff(a)).canApply,true);
  f.put(cwd,'second','different');
  assert.equal((await diff(a)).canApply,false);
  assert.equal(v.verdict.kind,'blocked');
});

test('combined check allows multiple independent methods covering the same files',async ctx=>{
  const f=await joined(ctx,{custom:spec=>[
    spec('a','worktree','worker'),spec('b','worktree','worker'),
    spec('contract','read-only','verifier',['a','b']),
    spec('boundaries','read-only','verifier',['a','b'])]});
  const second=f.s.tasks[3];
  assert.notEqual(f.v.snapshot.key,second.snapshot.key);
  assert.equal(f.v.snapshot.revision,second.snapshot.revision);
  await vote(f,f.v,'通过');
  const diff=()=>f.h.action({op:'worktree_diff',id:'b'});
  assert.equal((await diff()).canApply,false);
  await vote(f,second,'通过');
  assert.equal((await diff()).canApply,true);
});

test('mixed shared and isolated implementations cannot masquerade as one snapshot',async ctx=>{
  const f=await combined(ctx,{custom:spec=>[
    spec('a','worktree','worker'),spec('b','inherit','worker'),
    spec('joint','read-only','verifier',['a','b'])]});
  assert.equal(f.s.planner.status,'failed');assert.equal(f.s.turnsUsed,0);
  assert.match(f.s.planner.error,/分开/);
});
test('shared code checks require evidence in the authorized project',async ctx=>{
  const f=await setup(ctx,{review:risk,custom:spec=>[
    spec('feature','inherit','worker'),spec('review','read-only','verifier',['feature'])]});
  const {h,v,b,finish}=f;
  await finish(b);
  assert.equal(v.checkKind,'workspace');
  assert.equal(f.calls.filter(c=>c.method==='thread/start').at(-1).p.sandbox,'read-only');
  await finish(v,'复核 通过 no evidence');
  assert.equal(v.status,'failed');
  await h.action({op:'retry',id:v.id});await settle();
  checkCommand(f,v,0);await finish(v,'复核 通过 证据与输入一致');
  assert.equal(v.status,'done');assert.equal(v.verdict.kind,'pass');
  assert.equal(v.checkEvidence.commands.length,1);
});
test('read-only primary investigation and independent reasoning can overlap',async ctx=>{
  const f=await setup(ctx,{review:risk,mode:'read-only',custom:spec=>[
    spec('first','read-only','worker'),spec('alternative','read-only','verifier')]});
  const {v,b,finish}=f;
  assert.equal(b.status,'running');assert.equal(v.status,'running');
  assert.equal(v.checkKind,'independent');assert.equal(b.checkKind,undefined);
  await finish(v,'复核 通过 从原始表逐项还原公式');await finish(b);
  assert.equal(v.verdict.kind,'pass');
});
test('a single assessed snapshot keeps the normal rework path',async ctx=>{
  const f=await submitted(ctx,{review:risk});
  assert.equal(f.v.reviewOf,'build');
  await vote(f,f.v,'退回');
  assert.equal(f.b.reworkCount,1);assert.equal(f.b.status,'running');
  f.write('fixed');await f.finish(f.b);await vote(f,f.v,'通过');
  assert.equal(f.b.acceptance.stage,'passed');
});
test('a planned joint reviewer cannot silently stop covering a source',async ctx=>{
  const {s,h}=await combined(ctx,{paused:true});
  const check=s.tasks.at(-1);
  await assert.rejects(h.action({op:'edit',id:check.id,instruction:'skip source',dependencies:['a']}),/独立复核/);
  await assert.rejects(h.action({op:'edit',id:'b',workspace:'inherit',instruction:'change route'}),/独立复核/);
  assert.deepEqual(check.dependencies,['a','b']);
});

test('a failed source or missing HEAD cannot expose an unverified combination',async ctx=>{
  const f=await combined(ctx,{repo:false});
  assert.equal(f.s.tasks[0].status,'failed');
  assert.equal(f.s.tasks[1].status,'failed');
  assert.equal(f.s.tasks[2].status,'queued');
  assert.equal(f.dirs().length,1);
});
test('permission limits and read-only checks are not inferred from an avatar',async ctx=>{
  for(const workspace of ['inherit','worktree']){
    const f=await setup(ctx,{review:risk,custom:spec=>[spec('a','worktree','worker'),spec('b',workspace,'verifier')]});
    assert.equal(f.s.planner.status,'failed');assert.equal(f.dirs().length,1);
  }
  const f=await setup(ctx,{review:risk,custom:spec=>[{...spec('a','read-only','worker'),role:'verifier'}]});
  assert.equal(f.s.planner.status,'failed');assert.equal(f.s.turnsUsed,0);
});
test('a joint reviewer gets no access to edits outside the authorized subtree',async ctx=>{
  const f=await combined(ctx,{nested:true}),[a,b,v]=f.s.tasks;
  f.put(f.dirs()[1],'../sibling','wrong');f.put(f.dirs()[2],'tracked','valid');
  await f.finish(a);await f.finish(b);
  assert.equal(v.status,'failed');assert.match(v.error,/授权|目录/);
  assert.equal(f.s.turnsUsed,2);
});

test('reviewers get the actual change list and know the export has no Git HEAD', async ()=>{
  const {reviewPrompt}=await import('../skills/codex-swarm/scripts/reviews.mjs');
  const snapshot={revision:'1234567890abcdef',files:['a file.mjs','nested/b.mjs']};
  for(const role of [{reviewOf:'writer'},{checkKind:'combined',dependencies:['one','two']}]){
    const prompt=reviewPrompt({...role,snapshot});
    assert.match(prompt,/改动清单/);
    assert.ok(prompt.includes(JSON.stringify(snapshot.files)));
    assert.match(prompt,/没有 Git HEAD/);
    assert.match(prompt,/空 .*\.git.*不属于交付/);
    assert.match(prompt,/临时文件/);
    assert.match(prompt,/here-doc/);
    assert.match(prompt,/内联/);
    assert.match(prompt,/对照.*受阻/);
    assert.match(prompt,/命令.*失败.*无法通过/);
    assert.doesNotMatch(prompt,/仅列前/);
    const long=reviewPrompt({...role,snapshot:{...snapshot,files:Array.from({length:102},(_,i)=>i+'.mjs')}});
    assert.match(long,/共 102 项，仅列前 100 项/);
    assert.ok(long.includes('"99.mjs"')&&!long.includes('"100.mjs"'));
  }
});

for(const outcome of ['first','last','return','changed'])test('joint sources stay ordered during reinforcement: '+outcome,async ctx=>{
  const f=await combined(ctx,{maxReworks:0}),[a,b,joint]=f.s.tasks;
  f.put(f.dirs()[1],'tracked','first');f.put(f.dirs()[2],'second','second');
  await f.finish(a,'@coordinator 请求增援 单独核查 A');
  await f.finish(f.h.mailroom.jobs.get('@plan'),'增援 核查 A');
  const helper=f.s.tasks.at(-1);
  assert.equal(helper.reviewOf,'a');
  if(outcome!=='first')await f.finish(b);
  assert.equal(joint.status,'queued');
  await vote(f,helper,outcome==='return'?'退回':'通过');
  if(outcome==='first'){assert.equal(joint.status,'queued');await f.finish(b);}
  assert.deepEqual(joint.dependencies,['a','b']);
  const diff=()=>f.h.action({op:'worktree_diff',id:'a'});
  if(outcome==='return'){
    assert.equal(joint.status,'queued');assert.equal((await diff()).canApply,false);
    await f.h.action({op:'retry',id:helper.id});await settle();
    assert.equal(joint.status,'queued');await vote(f,helper,'通过');
  }
  assert.equal(joint.status,'running',joint.error);
  assert.deepEqual(joint.snapshot.parts.map(p=>p.id),['a','b']);
  if(outcome==='changed')f.put(f.dirs()[1],'tracked','edited');
  await vote(f,joint,'通过');
  assert.equal((await diff()).canApply,outcome!=='changed');
});

const direct={independent:{commands:['node tests/known.js']},models:[{id:'one',default:true},{id:'gpt-6.2-sol',efforts:['high']}]};
async function directVote(f,v,command,kind='通过'){
  const cwd=taskCwd(f.s,v);
  f.emit(v,'item/completed',{item:{id:'run-'+v.turn,type:'commandExecution',cwd,command,status:kind==='通过'?'completed':'failed',exitCode:kind==='通过'?0:1}});
  const witness=v.phase==='blind'?'反例命令 '+command+'\n':'';
  await f.finish(v,witness+'验收 '+v.snapshot.revision.slice(0,12)+' '+kind+' boundary proof');
}
test('independent mode skips planner, hides writer and regression, gates the identical revision',async ctx=>{
  const f=await setup(ctx,direct),{s,b,v,v2,h}=f;
  assert.equal(s.planner.thread,null);assert.equal(f.dirs().length,1);
  assert.equal(v.status,'queued');assert.equal(b.model,'one');
  f.put(b.worktree.path,'tracked','first');await f.finish(b,'secret proof\n@blind trust me');
  assert.equal(s.messages.length,0);
  assert.equal(v.model,'gpt-6.2-sol');assert.equal(v.effort,'high');
  assert.equal(v.status,'running');assert.equal(v2.status,'queued');
  assert.doesNotMatch(h.prompt(v),/secret proof|trust me|known.js/);
  await assert.rejects(h.action({op:'steer',id:'blind',text:'hint'}),/固定/);
  await directVote(f,v,'node -e test');
  assert.equal(v2.status,'running');assert.equal(v.snapshot.revision,v2.snapshot.revision);
  assert.notEqual(v.thread,v2.thread);
  assert.doesNotMatch(h.prompt(v2),/secret proof/);
  assert.match(h.prompt(v2),/known.js/);
  await directVote(f,v2,"/bin/zsh -lc 'node tests/known.js'");
  assert.equal(b.acceptance.stage,'passed',b.acceptance.reason);
  assert.equal((await h.action({op:'worktree_diff',id:b.id})).canApply,true);
  assert.equal(s.turnsUsed,3);
});
test('independent mode will not accept a missing or substituted fixed command',async ctx=>{
  const f=await setup(ctx,direct);
  f.put(f.b.worktree.path,'tracked','one');await f.finish(f.b);
  await directVote(f,f.v,'node -e probe');
  await directVote(f,f.v2,'node tests/known.js || true');
  assert.equal(f.v2.verdict.kind,'blocked');
  assert.equal(f.b.acceptance.stage,'blocked');
});
test('independent return keeps the writer tree and requires replaying the counterexample',async ctx=>{
  const f=await setup(ctx,direct),{b,v,v2}=f,tree=b.worktree.path;
  f.put(tree,'tracked','bad');await f.finish(b);
  await directVote(f,v,'node probe.js','退回');
  await directVote(f,v2,'node tests/known.js');
  assert.equal(b.reworkCount,1);assert.equal(b.worktree.path,tree);
  f.put(tree,'tracked','fixed');await f.finish(b);
  assert.deepEqual(v.snapshot.required,['node probe.js']);
  await directVote(f,v,'node probe.js');
  await directVote(f,v2,'node tests/known.js');
  assert.equal(b.acceptance.stage,'passed');
  assert.equal(f.s.turnsUsed,6);
});
test('reports stay out of combined code and invalidate a prior pass on change',async ctx=>{
  const f=await combined(ctx,{custom:spec=>[
    spec('a','worktree','worker'),spec('audit','read-only','worker'),
    spec('joint','read-only','verifier',['audit','a'])]});
  const {s,h,b,v:audit,v2:joint}=f;
  assert.equal(s.planner.status,'done',s.planner.error);
  f.put(b.worktree.path,'tracked','new');await f.finish(b);
  assert.equal(joint.status,'queued');await f.finish(audit,'reference only');
  assert.deepEqual(joint.snapshot.parts.map(p=>p.id),['a']);
  assert.match(h.prompt(joint),/reference only/);
  await vote(f,joint,'通过');
  const diff=()=>h.action({op:'worktree_diff',id:'a'});
  assert.equal((await diff()).canApply,true);
  audit.result='changed';
  assert.equal((await diff()).canApply,false);
  assert.match(joint.error,/报告/);
});

test('20-member incident graph joins code, audits and upstream checks without dropping a source',async ctx=>{
  // Only the dependency graph from the incident, no project files or prompts.
  const f=await combined(ctx,{planRepairLimit:2,custom:spec=>[
    spec('archive','worktree','worker'),
    spec('identity','worktree','worker'),
    spec('recovery','worktree','worker'),
    spec('report','worktree','worker'),
    spec('realtime','worktree','worker'),
    spec('media','worktree','worker'),
    spec('http','worktree','worker'),
    spec('account','worktree','worker'),
    spec('interact','worktree','worker'),
    spec('maps','worktree','worker'),
    spec('share','worktree','worker'),
    spec('runtime','worktree','worker'),
    spec('integration','worktree','worker'),
    {...spec('audit-data','read-only','worker'),role:'scout'},
    {...spec('audit-app','read-only','worker'),role:'scout'},
    {...spec('audit-infra','read-only','worker'),role:'scout'},
    {...spec('docs','worktree','worker',['http','realtime','media','account','interact','runtime','archive','identity','recovery','report']),role:'scribe'},
    spec('verify-data','read-only','verifier',['archive','identity','recovery','audit-data']),
    spec('verify-network','read-only','verifier',['http','realtime','media','account','interact','report','recovery','identity','archive','runtime','integration']),
    spec('verify-release','read-only','verifier',['archive','identity','recovery','report','realtime','media','http','account','interact','maps','share','runtime','integration','audit-data','audit-app','audit-infra','docs','verify-data','verify-network']),
  ]});
  const {s,h}=f;
  assert.equal(s.planner.status,'done',s.planner.error);
  assert.equal(s.tasks.length,20);assert.equal(s.planner.corrections,undefined);
  const [data,network,release]=s.tasks.slice(-3);
  for(const t of s.tasks.slice(0,-3)){
    assert.equal(t.status,'running',t.id);
    if(t.worktree)f.put(t.worktree.path,t.id+'.txt','review me');
    await f.finish(t,'result '+t.id);
  }
  assert.equal(data.snapshot.parts.length,3);assert.equal(data.snapshot.reports.length,1);
  assert.equal(network.snapshot.parts.length,11);
  await vote(f,data,'通过');assert.equal(release.status,'queued');
  await vote(f,network,'通过');
  assert.equal(release.snapshot.parts.length,14);assert.equal(release.snapshot.reports.length,5);
  await vote(f,release,'通过');assert.equal(release.verdict.kind,'pass');
  assert.equal(h.reviews.jointReady(release),true);
  s.tasks.find(t=>t.id==='audit-data').result='revision';
  assert.equal(h.reviews.jointReady(release),false);
});

test('independent blind check without reproducible evidence stops the queued regression',async ctx=>{
  const f=await setup(ctx,direct);
  f.put(f.b.worktree.path,'tracked','bug');await f.finish(f.b);
  await vote(f,f.v,'通过');
  assert.equal(f.v.verdict.kind,'blocked');assert.equal(f.v2.status,'stopped');
  assert.equal(f.b.acceptance.stage,'blocked');
});

test('independent snapshot runs a real boundary assertion before and after a targeted repair',async ctx=>{
  const fixed='node -e "require(\'assert\').equal(require(\'./page.cjs\')(1),1)"';
  const probe=fixed.replace('(1),1','(-1),0');
  const f=await setup(ctx,{...direct,independent:{commands:[fixed]}});
  const {b,v,v2}=f;
  function run(t,cmd){
    return execFileSync('/bin/sh',['-c',cmd],{cwd:taskCwd(f.s,t),stdio:'pipe'});
  }
  f.put(b.worktree.path,'page.cjs','module.exports = n => n');
  await f.finish(b);
  assert.throws(()=>run(v,probe),e=>e.status===1&&e.stderr.toString().includes('AssertionError'));
  await directVote(f,v,probe,'退回');
  run(v2,fixed);await directVote(f,v2,fixed);
  assert.match(f.h.prompt(b),/page.cjs/);
  f.put(b.worktree.path,'page.cjs','module.exports = n => Math.max(0,n)');
  await f.finish(b);
  run(v,probe);await directVote(f,v,probe);
  run(v2,fixed);await directVote(f,v2,fixed);
  assert.equal(b.acceptance.stage,'passed');
  assert.equal(fs.existsSync(path.join(f.cwd,'page.cjs')),false);
});

test('automatic parallel writes isolate inherited roots before either writer starts',async ctx=>{
  const f=await setup(ctx,{routing:{selected:'swarm',needsReview:true,parallelBase:'fixture'},custom:spec=>[
    spec('a','inherit','worker'),spec('b','inherit','worker'),spec('joint','read-only','verifier',['a','b'])]});
  assert.equal(f.s.planner.status,'done',f.s.planner.error);
  assert.equal(f.s.routing.expectedWriters,2);
  assert.equal(f.b.status,'running');assert.equal(f.v.status,'running');
  assert.notEqual(f.b.worktree.path,f.v.worktree.path);
  assert.equal(f.v2.checkKind,'combined');
});
test('automatic parallel plan refuses serial writers before dispatch',async ctx=>{
  const f=await setup(ctx,{routing:{selected:'swarm',needsReview:true,parallelBase:'fixture'},custom:spec=>[
    spec('a','inherit','worker'),spec('b','inherit','worker',['a']),spec('joint','read-only','verifier',['a','b'])]});
  assert.match(f.s.planner.error,/并行/);assert.equal(f.s.tasks.length,0);
});

const corrected="node -e 'require(\"node:assert\")(1)'";
async function scriptError(f,v,mode='correct'){
  const cwd=taskCwd(f.s,v);
  const command=(id,command,exitCode,aggregatedOutput)=>f.emit(v,'item/completed',{item:{
    id,type:'commandExecution',cwd,command,exitCode,aggregatedOutput,status:exitCode?'failed':'completed'}});
  command('fail',"node -e 'secret_private'",mode==='environment'?127:1,mode==='unknown'?'unknown':'AssertionError private_payload');
  if(mode!=='missing')command('ok','/bin/zsh -c '+JSON.stringify(corrected),0,'ok');
  await f.finish(v,'复验命令 '+corrected+'\n验收 '+v.snapshot.revision.slice(0,12)+' 受阻 [脚本] 已纠正排序断言');
}
test('one fresh script retry pins the corrected check, preserves failure and still runs fixed regression',async ctx=>{
  const f=await setup(ctx,{...direct,turnBudget:4}),{b,v,v2}=f;
  f.put(b.worktree.path,'tracked','one');await f.finish(b);
  const thread=v.thread,rev=v.snapshot.revision;
  await scriptError(f,v);
  assert.equal(v.status,'running',b.acceptance.reason);assert.notEqual(v.thread,thread);
  assert.deepEqual(v.snapshot.required,[corrected]);assert.equal(v.snapshot.revision,rev);
  assert.equal(v.reviewAttempts[0].commands[0].failure,'断言失败');
  assert.doesNotMatch(JSON.stringify(v.reviewAttempts),/secret_private|private_payload/);
  assert.equal(v2.status,'queued');await directVote(f,v,corrected);
  assert.equal(v2.status,'running');await directVote(f,v2,'node tests/known.js');
  assert.equal(b.acceptance.stage,'passed');assert.equal(f.s.turnsUsed,4);
});
for(const mode of ['environment','missing','unknown','budget','twice','substitute','changed'])test('script retry fails closed '+mode,async ctx=>{
  const f=await setup(ctx,{...direct,turnBudget:mode==='budget'?3:6}),{b,v,v2}=f;
  f.put(b.worktree.path,'tracked','one');await f.finish(b);
  if(mode==='changed')f.put(b.worktree.path,'tracked','two');
  await scriptError(f,v,mode);
  if(mode==='twice')await scriptError(f,v);
  if(mode==='substitute')await directVote(f,v,'node -e true');
  assert.equal(b.acceptance.stage,'blocked');assert.equal(v2.status,'stopped');
  assert.equal(f.s.turnsUsed,['twice','substitute'].includes(mode)?3:2);
});

test('script retry also pins the combined revision and keeps both worktrees gated',async ctx=>{
  const f=await joined(ctx),{h,a,b,v}=f;
  const rev=v.snapshot.revision;
  await scriptError(f,v);
  assert.equal(v.status,'running');assert.equal(v.snapshot.revision,rev);
  for(const t of [a,b])assert.equal((await h.action({op:'worktree_diff',id:t.id})).canApply,false);
  await directVote(f,v,corrected);
  assert.equal(h.reviews.jointReady(v),true);
  for(const t of [a,b])assert.equal((await h.action({op:'worktree_diff',id:t.id})).canApply,true);
});
test('script retry cannot replace a failing fixed command or a previously returned counterexample',async ctx=>{
  for(const fixed of [true,false]){
    const f=await setup(ctx,direct),{b,v,v2}=f;
    f.put(b.worktree.path,'tracked','one');await f.finish(b);
    if(fixed)await directVote(f,v,'node -e test');
    else v.snapshot.required=["node -e 'secret_private'"];
    await scriptError(f,fixed?v2:v);
    assert.equal(b.acceptance.stage,'blocked');
    assert.equal(f.s.turnsUsed,fixed?3:2);
  }
});
test('shared checks retain failure context without copying arguments or output into the log',async ctx=>{
  const f=await setup(ctx,{review:risk,custom:spec=>[spec('a','inherit','worker'),spec('check','read-only','verifier',['a'])]});
  await f.finish(f.b);
  f.emit(f.v,'item/completed',{item:{id:'cmd',type:'commandExecution',command:"node -e 'private_input'",cwd:f.cwd,status:'failed',exitCode:1,aggregatedOutput:'AssertionError private_output'}});
  await f.finish(f.v,'复核 通过 自述成功');
  assert.equal(f.v.verdict.kind,'blocked');
  const c=f.v.checkEvidence.commands[0];
  assert.match(c.summary,/node 内联检查 #[a-f0-9]{12}/);assert.equal(c.failure,'断言失败');
  assert.doesNotMatch(JSON.stringify([c,f.s.timeline]),/private_input|private_output/);
});

test('script retry reproduces a reversed JS sort assertion using real Node exits',async ctx=>{
  const f=await setup(ctx,{...direct,turnBudget:4}),{b,v,v2}=f;
  f.put(b.worktree.path,'sort.cjs','module.exports = items => items.slice().sort();');
  await f.finish(b);
  const execute=(id,expected)=>{
    const cwd=taskCwd(f.s,v);
    const body='require("node:assert/strict").deepEqual(require("./sort.cjs")(["é","t"]),'+JSON.stringify(expected)+')';
    const cmd="node -e '"+body+"'";
    const actual='/bin/zsh -c '+JSON.stringify(cmd);
    let exitCode=0,aggregatedOutput='';
    try{execFileSync(process.execPath,['-e',body],{cwd,stdio:'pipe'});}
    catch(e){exitCode=e.status;aggregatedOutput=e.stderr.toString();}
    f.emit(v,'item/completed',{item:{id,type:'commandExecution',cwd,command:actual,exitCode,aggregatedOutput,status:exitCode?'failed':'completed'}});
    return cmd;
  };
  execute('wrong',['é','t']);
  const cmd=execute('fixed',['t','é']);
  assert.deepEqual(v.snapshot.commands.map(c=>c.exitCode),[1,0]);
  await f.finish(v,'复验命令 '+cmd+'\n验收 '+v.snapshot.revision.slice(0,12)+' 受阻 [脚本] JS 默认排序预期倒置，已修正');
  assert.equal(v.status,'running');assert.equal(v.reviewAttempts[0].commands[0].exitCode,1);
  execute('replay',['t','é']);
  await f.finish(v,'反例命令 '+cmd+'\n验收 '+v.snapshot.revision.slice(0,12)+' 通过 原样重跑排序反例');
  assert.equal(v2.status,'running');
  await directVote(f,v2,'node tests/known.js');
  assert.equal(b.acceptance.stage,'passed');
});

const graded={...direct,gradedReviews:true};
const violation='[缺陷] 依据：同版删除优先｜预期：删除记录不可见｜实际：测试中仍然可见';
async function gradedVote(f,v,decision,reason,exitCode=0){
  const cwd=taskCwd(f.s,v),command=v.phase==='regression'?'node tests/known.js':'node -e probe';
  f.emit(v,'item/completed',{item:{type:'commandExecution',id:'grade',cwd,command,exitCode,status:exitCode?'failed':'completed'}});
  await f.finish(v,(v.phase==='blind'?'反例命令 '+command+'\n':'')+'验收 '+v.snapshot.revision.slice(0,12)+' '+decision+' '+reason);
}
test('graded advice preserves evidence, runs regression and never reworks the writer',async ctx=>{
  const f=await setup(ctx,graded),{b,v,v2,h}=f;
  f.put(b.worktree.path,'tracked','one');await f.finish(b);
  assert.match(h.prompt(v),/通过 \[建议\]/);
  await gradedVote(f,v,'通过','[建议] 满足排序要求，建议约定同值顺序');
  assert.equal(v.verdict.severity,'advisory');
  assert.equal(v2.status,'running');assert.equal(b.acceptance.stage,'checking');
  await gradedVote(f,v2,'通过','回归正常');
  assert.equal(b.acceptance.stage,'passed');assert.equal(v2.verdict.severity,'clean');
  assert.equal(f.s.turnsUsed,3);assert.equal(b.reworkCount||0,0);
});
for(const [decision,reason,exitCode] of [
  ['退回','[建议] 未约定的行为',0],['退回','可选的变化',0],
  ['退回','[缺陷] 依据：规则｜预期：不可见｜实际：',1],
  ['通过',violation,0],['通过','[建议] 非阻断',1],
  ['退回',violation,127],['受阻','[待确认] 未知风险',0]
])test('graded verdict fails closed '+decision+reason+exitCode,async ctx=>{
  const f=await setup(ctx,graded),{b,v}=f;
  f.put(b.worktree.path,'tracked','one');await f.finish(b);
  await gradedVote(f,v,decision,reason,exitCode);
  assert.equal(v.verdict.severity,'blocked');assert.equal(b.acceptance.stage,'blocked');
  assert.equal(f.s.turnsUsed,2);assert.equal(b.reworkCount||0,0);
});
test('graded defect still triggers repair and keeps prior checks',async ctx=>{
  const f=await setup(ctx,graded),{b,v,v2}=f;
  f.put(b.worktree.path,'tracked','one');await f.finish(b);
  await gradedVote(f,v,'退回',violation,1);assert.equal(v.verdict.severity,'defect');
  await gradedVote(f,v2,'通过','回归正常');assert.equal(b.reworkCount,1);
  assert.equal(b.acceptance.feedback[0].reason,violation);
  f.put(b.worktree.path,'tracked','two');await f.finish(b);
  assert.deepEqual(v.snapshot.required,['node -e probe']);
  await gradedVote(f,v,'通过','复验正常');await gradedVote(f,v2,'通过','回归正常');
  assert.equal(b.acceptance.stage,'passed');
});
test('graded joint advice needs a successful check and protects both patches',async ctx=>{
  const f=await joined(ctx,{gradedReviews:true});
  await gradedVote(f,f.v,'通过','[建议] 界面文案可优化');
  assert.equal(f.v.verdict.severity,'advisory');assert.equal(f.h.reviews.jointReady(f.v),true);
});

test('environment preflight failure blocks review before dispatch without spending a turn',async ctx=>{
  const f=await setup(ctx);
  f.api.prepareReview=(cwd,needs)=>{
    assert.notEqual(cwd,f.cwd);
    assert.deepEqual(needs,['loopback']);
    throw Error('无法监听 127.0.0.1');
  };
  f.v.instruction='启动本地服务';
  f.write();
  const before=f.s.turnsUsed;
  await f.finish(f.b);
  assert.equal(f.s.turnsUsed,before);
  assert.equal(f.v.verdict.category,'环境');
  assert.equal(f.v.verdict.execution,'notStarted');
  assert.match(f.v.error,/127\.0\.0\.1/);
  assert.equal(f.b.acceptance.stage,'blocked');
  assert.equal(f.dirs().length,2);
});

for(const end of ['complete','disconnect','mismatch','startup'])test('private review scratch lifetime: '+end,async ctx=>{
  const f=await setup(ctx);
  let closed=0,checked=0;
  f.api.prepareReview=()=>({config:{default_permissions:'fixture'},close(){closed++;},
    check(){checked++;if(end==='mismatch')throw Error('[环境] 不匹配');}});
  if(end==='startup')f.api.call=async()=>{throw Error('startup failed');};
  f.write();
  await f.finish(f.b);
  if(end==='startup'||end==='mismatch'){
    assert.equal(f.v.status,'failed');
    assert.equal(f.calls.filter(c=>c.method==='turn/start').length,2);
  }else{
    const start=f.calls.filter(c=>c.method==='thread/start').at(-1).p;
    assert.equal(start.config.default_permissions,'fixture');
    assert.equal(start.approvalPolicy,'never');
    assert.equal(start.sandbox,undefined);
    assert.equal(closed,0);
    assert.equal(checked,1);
    if(end==='disconnect')f.api.emit('disconnect','closed');
    else await f.finish(f.v);
  }
  f.h.closeReviews();
  assert.equal(closed,1);
  assert.equal(f.h.environments.size,0);
});

async function blockedCheck(ctx){
  const f=await setup(ctx);
  let attempts=0;
  f.api.prepareReview=()=>{
    if(++attempts===1)throw Object.assign(Error('临时目录无法写入'),{retryableProbe:true});
    return {config:{},check(){},close(){}};
  };
  f.write();
  const before=f.s.turnsUsed;
  await f.finish(f.b);
  assert.equal(f.v.status,'queued');
  assert.equal(f.v.environmentWait.attempts,1);
  assert.equal(f.s.turnsUsed,before);
  f.v.environmentWait.next=0;
  return {...f,before,attempts:()=>attempts};
}
test('resume only after preflight recovery, pause and budget checks, without repeating the writer',async ctx=>{
  const f=await blockedCheck(ctx);
  f.s.paused=true;f.h.tick();
  f.s.paused=false;f.s.turnBudget=f.before;f.h.tick();
  assert.equal(f.attempts(),1);
  f.s.turnBudget=f.before+1;
  f.h.checkStalls(Date.now()+20000);f.h.tick();await settle();
  assert.equal(f.attempts(),2,JSON.stringify([f.v.error,f.v.status,f.v.verdict,f.b.acceptance]));
  assert.equal(f.v.status,'running');
  assert.equal(f.v.environmentWait,undefined);
  assert.equal(f.s.turnsUsed,f.before+1);
  assert.equal(f.dirs().length,3);
  assert.equal(f.b.status,'done');
  await f.finish(f.v,'failed check','final_answer','failed');
  f.h.checkStalls(Date.now()+900000);
  assert.equal(f.attempts(),2,JSON.stringify([f.v.error,f.v.status,f.v.verdict,f.b.acceptance]));
});
for(const mutation of ['source','snapshot','permissions','goal','restart','unknownTurn','stop'])
test('no automatic verification after '+mutation,async ctx=>{
  const f=await blockedCheck(ctx);
  if(mutation==='source')f.write('changed after failure');
  if(mutation==='snapshot')f.put(taskCwd(f.s,f.v),'tracked','edited');
  if(mutation==='permissions')f.s.mode='read-only';
  if(mutation==='goal')f.s.goal='changed';
  if(mutation==='restart')f.h.resumeChecks.entries.clear();
  if(mutation==='unknownTurn')f.v.turn='unknown';
  if(mutation==='stop')await f.h.action({op:'stop',id:f.v.id});
  f.h.tick();await settle();
  assert.equal(f.s.turnsUsed,f.before);
  assert.equal(f.attempts(),1);
  assert.ok(['failed','stopped'].includes(f.v.status));
});
test('repeated transient probe failures stop without new snapshots or model charges',async ctx=>{
  const f=await blockedCheck(ctx),key=f.v.snapshot.key;
  f.api.prepareReview=()=>{throw Object.assign(Error('无法监听'),{retryableProbe:true});};
  for(let i=0;i<3;i++){
    f.v.environmentWait.next=0;
    f.h.tick();
    assert.equal(f.v.snapshot.key,key);
  }
  assert.equal(f.v.verdict.category,'环境');
  assert.equal(f.v.status,'failed');
  assert.equal(f.b.acceptance.stage,'blocked');
  assert.equal(f.s.turnsUsed,f.before);
});

test('resume rechecks the source between creating a thread and starting the model',async ctx=>{
  const f=await blockedCheck(ctx);
  const call=f.api.call;
  f.api.call=async(method,p)=>{
    if(method==='thread/start')f.write('changed during connection');
    return call(method,p);
  };
  f.h.tick();await settle();
  assert.equal(f.v.status,'failed');
  assert.equal(f.v.turn,null);
  assert.equal(f.calls.filter(c=>c.method==='turn/start').length,2);
  assert.match(f.v.error,/验收依据/);
});

test('missing temporary root recovers once without recreating it or rerunning the writer',async ctx=>{
  const f=await setup(ctx),base=path.join(f.root,'missing-tmp');
  const {prepareEnvironment}=await import('../skills/codex-swarm/scripts/review-environment.mjs');
  let probes=0;
  f.api.prepareReview=(cwd,needs)=>{
    const mock=ctx.mock.method(os,'tmpdir',()=>base);
    try{
      const env=prepareEnvironment(cwd,needs,()=>{probes++;return {status:0,stdout:'ready'};});
      return {...env,check(){}};
    }finally{mock.mock.restore();}
  };
  f.write();
  const before=f.s.turnsUsed;
  await f.finish(f.b);
  assert.equal(f.v.status,'queued');
  assert.equal(f.v.environmentWait.attempts,1);
  assert.equal(f.s.turnsUsed,before);
  assert.equal(fs.existsSync(base),false);
  assert.equal(probes,0);
  fs.mkdirSync(base);
  f.v.environmentWait.next=0;
  f.h.checkStalls(Date.now()+20000);f.h.tick();await settle();
  assert.equal(probes,1);
  assert.equal(f.v.status,'running');
  assert.equal(f.s.turnsUsed,before+1);
  assert.equal(f.b.status,'done');
  await f.finish(f.v);
  assert.deepEqual(fs.readdirSync(base),[]);
});

for(const stale of [false,true])test('structured verdict bound to complete snapshot revision, stale='+stale,async ctx=>{
  const f=await submitted(ctx,{reviewProtocol:2,gradedReviews:true});
  const {v}=f,revision=v.snapshot.revision;
  checkCommand(f,v);
  await f.finish(v,JSON.stringify({revision:stale?revision.slice(0,-1)+'x':revision,
    report:'全部依据在报告中。',decision:{kind:'pass',reason:'已运行指定检查',advice:null}}));
  assert.equal(v.verdict.kind,stale?'blocked':'pass');
  assert.equal(v.verdict.revision,revision);
  const schema=f.calls.findLast(c=>c.method==='turn/start').p.outputSchema;
  assert.deepEqual(schema?.properties.revision.enum,[revision]);
});
test('structured snapshot returns carry the defect evidence into feedback',async ctx=>{
  const f=await submitted(ctx,{reviewProtocol:2,gradedReviews:true,maxReworks:0});
  checkCommand(f,f.v,1);
  await f.finish(f.v,JSON.stringify({revision:f.v.snapshot.revision,report:'检查订单',decision:{
    kind:'return',basis:'订单契约',expected:'两行',actual:'一行'}}));
  assert.equal(f.v.verdict.kind,'return');
  assert.equal(f.v.verdict.severity,'defect');
  assert.match(f.v.verdict.reason,/订单契约.*两行.*一行/);
});

test('a snapshot and its actual checks share a versioned evidence record without command data',async ctx=>{
  for(const exitCode of [0,127]){
    const f=await submitted(ctx),{v}=f;
    const secret='do_not_persist';
    f.emit(v,'item/completed',{item:{type:'commandExecution',id:'c',command:'node '+secret,
      status:exitCode?'failed':'completed',exitCode,aggregatedOutput:secret}});
    await f.finish(v,'验收 '+v.snapshot.revision.slice(0,12)+' 通过 checked');
    assert.equal(v.verdict.kind,exitCode?'blocked':'pass');
    const log=v.verdict.evidence;
    assert.ok(log.every(r=>r.version===v.snapshot.revision&&r.turn===v.turn));
    assert.ok(log.some(r=>r.source==='snapshot'&&r.requirement===f.b.id));
    const check=log.find(r=>r.source==='commands');
    assert.equal(check.commands[0].exitCode,exitCode);
    if(exitCode)assert.equal(check.category,'环境');
    assert.doesNotMatch(JSON.stringify(log),/do_not_persist/);
  }
});

import {comparisonPage} from '../skills/codex-swarm/scripts/worktrees.mjs';
for(const nested of [false,true])test('joint review provides pinned base diff without sibling files or live metadata, nested='+nested,async ctx=>{
  const f=await combined(ctx,{nested}),[a,b,v]=f.s.tasks;
  f.put(f.dirs()[1],'tracked','revised\n');f.put(f.dirs()[2],'other','new addition\n');
  await f.finish(a);await f.finish(b);
  assert.equal(v.status,'running',v.error);
  const page=comparisonPage(f.s,v);
  assert.match(page.diff,/-base/);
  assert.match(page.diff,/\+revised/);
  assert.match(page.diff,/\+new addition/);
  assert.doesNotMatch(page.diff,/sibling|not a project file/);
  assert.equal(page.base,a.worktree.base);
  assert.equal(page.base,b.worktree.base);
  assert.ok(f.calls.at(-1).p.input[0].text.includes(page.sha256));
  assert.throws(()=>comparisonPage(f.s,v,page.pages));
  v.snapshot.comparison.sha256='wrong';
  assert.throws(()=>comparisonPage(f.s,v),/不一致/);
});

test('project evidence reconstructs the original review after partial application and rejects subsequent drift',async ctx=>{
  const {applyWorktree,projectDiff,appliedSources}=await import('../skills/codex-swarm/scripts/worktrees.mjs');
  const {s,b,put,dirs,cwd}=await setup(ctx);
  s.projectReview={files:['tracked']};
  put(dirs()[1],'tracked','checked');
  const before=projectDiff(s,b);
  applyWorktree(s,b,before.revision);
  assert.deepEqual(projectDiff(s,b),before);
  assert.equal(appliedSources(s).get('tracked').toString(),'base');
  put(cwd,'tracked','changed');
  assert.throws(()=>projectDiff(s,b));
});
