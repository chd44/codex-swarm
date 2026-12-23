import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {taskCwd,makeSnapshot,jointSnapshot,applyWorktree,snapshotCwd} from '../skills/codex-swarm/scripts/worktrees.mjs';
import {reviewStage} from '../skills/codex-swarm/scripts/review-state.js';
import {lock,storageBlocker} from '../skills/codex-swarm/scripts/run-state.mjs';
import {storageRequest} from '../skills/codex-swarm/scripts/storage.mjs';

const launcher=fileURLToPath(new URL('../skills/codex-swarm/scripts/swarm.py',import.meta.url));
const id=i=>'20261214-125700-'+i.toString(16).padStart(6,'0');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,v)=>fs.writeFileSync(file,JSON.stringify(v));
const completed=Date.UTC(2026,10,1,9);
const task=(id='writer')=>({id,status:'done',events:[],dependencies:[],result:'kept answer'});
function fixture(t){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-data-')));
  const cwd=path.join(tmp,'project'),root=path.join(cwd,'work','codex-swarm','.development');
  const env={...process.env,CODEX_HOME:path.join(tmp,'home'),CODEX_THREAD_ID:'storage-test',PYTHONDONTWRITEBYTECODE:'1'};
  const sessions=[];
  const dir=i=>path.join(root,id(i)),file=i=>path.join(dir(i),'state.json');
  const make=(i,extra={})=>{
    fs.mkdirSync(dir(i),{recursive:true});
    const s={cwd,runDir:dir(i),title:'Hive '+i,goal:'private goal',mode:'read-only',tasks:[task()],
      planner:task('@plan'),paused:false,connection:'idle',version:9,swarmVersion:'1.7.0',
      timeline:[{kind:'done',message:'private timeline'}],messages:[{status:'handled',reply:'private receipt'}],
      usage:{total:{totalTokens:78}},completedAt:completed,idleSeconds:300,...extra};
    write(file(i),s);
    return s;
  };
  const cli=(...args)=>execFileSync('python3',['-B',launcher,'--workspace',cwd,...args],{env,encoding:'utf8'});
  const open=i=>{
    const output=cli('--open-history',id(i));
    const session=read(path.join(dir(i),'session.json'));
    const view='view-'+JSON.parse(output.trim().split('\n').at(-1)).watch.split('/').at(-1);
    sessions.push(session);
    const post=async (body,key=session.token)=>{
      const r=await fetch(session.url+'/storage',{method:'POST',headers:{Authorization:'Bearer '+key},body:JSON.stringify(body)});
      return {status:r.status,body:await r.json()};
    };
    const call=async body=>{
      const r=await post(body);
      assert.equal(r.status,200,JSON.stringify(r.body).slice(0,160));
      return r.body;
    };
    return {call,post,view};
  };
  t.after(async()=>{
    for(const s of sessions)await fetch(s.url+'/action',{method:'POST',headers:{Authorization:'Bearer '+s.token},
      body:JSON.stringify({op:'close'})}).catch(()=>{});
    const hub=path.join(env.CODEX_HOME,'codex-swarm','development-'+identity.coreId,'hub.json');
    for(let n=0;n<60&&fs.existsSync(hub);n++)await wait(35);
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  make(0);
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',cwd,...args],{encoding:'utf8'}).trim();
  function setupGit(){
    git('init','-q','--template=');
    fs.writeFileSync(path.join(cwd,'source.txt'),'unchanged\n');
    fs.writeFileSync(path.join(cwd,'.gitignore'),'work/\n');
    git('add','source.txt','.gitignore');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','seed');
  }
  function artifacts(i,apply=false){
    const writer={...task(),workspace:'worktree'};
    const s=make(i,{mode:'workspace-write',tasks:[writer]});
    const tree=taskCwd(s,writer);
    const name=path.join(tree,'source.txt');
    fs.writeFileSync(name,'temporary change\n');
    if(apply)fs.writeFileSync(path.join(tree,'new file.txt'),'user delivery\n');
    const snapshot=makeSnapshot(s,writer);
    if(apply)applyWorktree(s,writer,snapshot.revision);
    else fs.writeFileSync(name,'unchanged\n');
    writer.worktree.pendingFiles=0;
    writer.acceptance={stage:'applied',revision:snapshot.revision};
    s.tasks.push({...task('verify'),assignment:'verifier',reviewOf:'writer',workspace:'read-only',snapshot,
      verdict:{kind:'pass',revision:snapshot.revision}});
    write(file(i),s);
    return {tree,snap:path.join(dir(i),snapshot.key),s};
  }
  return {tmp,cwd,root,dir,file,make,cli,open,git,setupGit,artifacts};
}
const preview=(call,mode,...ids)=>call({op:'preview',mode,ids:ids.map(id)});
const confirm=(call,p)=>call({op:'confirm',ticket:p.ticket});

test('storage inventory is workspace-scoped, read-only, private to management and reports each category',async t=>{
  const f=fixture(t);
  f.setupGit();f.artifacts(1);f.make(2,{cwd:f.tmp,title:'another project secret'});
  f.make(3,{completedAt:undefined});
  const {call,post,view}=f.open(0);
  const before=fs.readdirSync(f.root), files=fs.readdirSync(f.dir(1)), state=fs.readFileSync(f.file(1));
  const result=await call({op:'list'});
  assert.equal(result.days,30);
  assert.deepEqual(result.rows.map(x=>x.id).sort(),[id(0),id(1),id(3)]);
  assert.match(result.rows.find(x=>x.id===id(0)).reason,/当前|在线/);
  const row=result.rows.find(x=>x.id===id(1));
  assert.ok(row.history>0&&row.trees>0&&row.snapshots>0);
  assert.equal(row.total,row.history+row.trees+row.snapshots);
  assert.equal(row.at,completed);
  assert.equal(result.rows.find(x=>x.id===id(3)).at,null);
  assert.equal(row.reason,'');
  assert.doesNotMatch(JSON.stringify(result),/private goal|another project secret|private receipt|private timeline|kept answer|state\.json/);
  assert.ok(!JSON.stringify(result).includes(f.tmp));
  assert.deepEqual(fs.readdirSync(f.root),before);
  assert.deepEqual(fs.readdirSync(f.dir(1)),files);
  assert.deepEqual(fs.readFileSync(f.file(1)),state);
  assert.ok(!fs.existsSync(path.join(f.dir(1),'session.json')));
  for(const op of ['list','pin','retention','preview','confirm','cancel']){
    const r=await post({op,id:id(1),pinned:true,days:10},view);
    assert.equal(r.status,401);
    assert.ok(!JSON.stringify(r).includes('Hive 1'));
  }
});

test('pin and retention survive panel changes and do not age out or rewrite saved records',async t=>{
  const f=fixture(t);f.make(1);f.make(2);
  const saved=fs.readFileSync(f.file(1));
  const a=f.open(0),b=f.open(2);
  await a.call({op:'pin',id:id(1),pinned:true});
  await b.call({op:'retention',days:7});
  const list=await a.call({op:'list'});
  assert.equal(list.days,7);
  assert.equal(list.rows.find(x=>x.id===id(1)).pinned,true);
  for(const mode of ['all','files']){
    const p=await preview(b.call,mode,1);
    assert.ok(!p.ticket);assert.match(p.rows[0].reason,/保留/);
  }
  for(const days of [0,-1,3651,1.5,null,'7']){
    assert.equal((await a.post({op:'retention',days})).status,400);
  }
  assert.equal((await b.call({op:'list'})).days,7);
  await b.call({op:'pin',id:id(1),pinned:false});
  assert.equal((await a.call({op:'list'})).rows.find(x=>x.id===id(1)).pinned,false);
  assert.deepEqual(fs.readFileSync(f.file(1)),saved);
});

test('both modes skip pending work, ambiguous state, open panels, broken records and external links',async t=>{
  const f=fixture(t);
  const unsafe=[
    {paused:true},{tasks:[{...task(),status:'running'}]},{tasks:[{...task(),status:'queued'}]},
    {pendingProgress:[{body:'sending'}]},{messages:[{status:'delivering'}]},{messages:[{status:'queued'}]},
    {tasks:[{...task(),acceptance:{stage:'checking'}}]},{tasks:[{...task(),acceptance:{stage:'blocked'}}]},
    {tasks:[{...task(),worktree:{pendingFiles:1}}]},{tasks:[{...task(),worktree:{pendingFiles:null}}]},
    {tasks:[{...task(),status:'stopped'}]},{tasks:[{...task(),status:'failed'}]},
    {planner:{...task('@plan'),status:'starting'}},{initialGoal:'pending'},
    {tasks:[{...task(),acceptance:{stage:'passed'}}]}, {messages:[{status:'unexpected'}]},
    {planner:{...task('@plan'),streaming:true}},{tasks:[task(),task()]},{tasks:[{...task(),reviewOf:'missing'}]},
    {runDir:undefined},{messages:null},{tasks:[{...task(),waiting:{kind:'paused'}}]},
    {connection:'正在连接'},{planner:{...task('@plan'),status:'done',worktree:{pendingFiles:0}}},
    {tasks:[{...task(),worktree:{pendingFiles:0},reviewRequired:true}]}
  ];
  unsafe.forEach((s,i)=>f.make(i+1,s));
  f.make(30);f.make(31);f.make(32);f.make(33);f.make(34);f.make(35);
  fs.writeFileSync(f.file(31),'{');
  const keep=path.join(f.tmp,'outside');fs.mkdirSync(keep);fs.writeFileSync(path.join(keep,'original'),'safe');
  fs.symlinkSync(keep,path.join(f.dir(32),'snapshot-abc123'));
  fs.symlinkSync(keep,f.dir(36));
  fs.writeFileSync(path.join(f.dir(33),'personal.txt'),'my draft');
  fs.writeFileSync(path.join(f.root,'.chat-'+'a'.repeat(64)),id(34));
  fs.writeFileSync(path.join(f.dir(35),'session.json'),'{}');
  const {call,post}=f.open(0);
  f.open(30);
  const list=await call({op:'list'});
  assert.ok(!list.rows.some(r=>r.id===id(36)));
  for(const mode of ['all','files']){
    const p=await preview(call,mode,0,...unsafe.map((s,i)=>i+1),30,31,32,33,34,35);
    assert.equal(p.rows.length,unsafe.length+7);
    assert.ok(p.rows.every(x=>x.reason));
    assert.equal(p.total,0);
    assert.ok(!p.ticket);
  }
  for(const invalid of ['../outside',f.tmp,'',null,id(1)+'/..']){
    assert.equal((await post({op:'preview',mode:'all',ids:[invalid]})).status,400);
    assert.equal((await post({op:'pin',id:invalid,pinned:true})).status,400);
  }
  assert.equal(fs.readFileSync(path.join(keep,'original'),'utf8'),'safe');
  assert.ok(fs.existsSync(f.file(34)));
});

test('preview is not deletion; cancellation, expiry by replacement, wrong panel and replay cannot clear history',async t=>{
  const f=fixture(t);f.make(1);f.make(2);f.make(3);
  const a=f.open(0),b=f.open(3);
  const p=await preview(a.call,'all',1);
  assert.ok(p.ticket&&p.total>0&&fs.existsSync(f.file(1)));
  assert.equal((await b.post({op:'confirm',ticket:p.ticket})).status,400);
  await a.call({op:'cancel',ticket:p.ticket});
  assert.equal((await a.post({op:'confirm',ticket:p.ticket})).status,400);
  const old=await preview(a.call,'all',1);
  const latest=await preview(a.call,'all',2);
  assert.equal((await a.post({op:'confirm',ticket:old.ticket})).status,400);
  const result=await confirm(a.call,latest);
  assert.equal(result.rows[0].done,true);
  assert.ok(fs.existsSync(f.file(1))&&!fs.existsSync(f.dir(2)));
  assert.equal((await a.post({op:'confirm',ticket:latest.ticket})).status,400);
  assert.ok(!JSON.parse(f.cli('--history')).runs.some(r=>r.id===id(2)));
});

test('batch confirmation checks changed records and pins again and never widens its scope',async t=>{
  const f=fixture(t);for(let i=1;i<=7;i++)f.make(i);
  const a=f.open(0),b=f.open(7);
  await b.call({op:'pin',id:id(5),pinned:true});
  const p=await preview(a.call,'all',1,2,3,4,5);
  assert.equal(p.rows.filter(x=>!x.reason).length,4);
  f.make(1,{title:'newer history'});
  f.make(2,{messages:[{status:'queued'}]});
  await b.call({op:'pin',id:id(3),pinned:true});
  await b.call({op:'pin',id:id(5),pinned:false});
  const result=await confirm(a.call,p);
  assert.deepEqual(result.rows.filter(r=>r.done).map(x=>x.id),[id(4)]);
  assert.equal(result.rows.length,5);
  for(const i of [0,1,2,3,5,6,7])assert.ok(fs.existsSync(f.file(i)));
  for(const i of [1,2,3,5])assert.deepEqual(fs.readdirSync(f.dir(i)),['state.json']);
  assert.ok(!fs.existsSync(f.dir(4)));
});

test('large files only cleans verified Git copies, while answers, mail, usage, timeline and source survive',async t=>{
  const f=fixture(t);f.setupGit();
  const {tree,snap,s}=f.artifacts(1);
  const {call}=f.open(0);
  const p=await preview(call,'files',1);
  assert.ok(p.total>0&&p.ticket&&fs.existsSync(tree)&&fs.existsSync(snap));
  assert.equal(p.total,p.rows[0].trees+p.rows[0].snapshots);
  const result=await confirm(call,p);
  assert.equal(result.rows[0].done,true);
  assert.equal(fs.existsSync(tree),false);
  assert.equal(fs.existsSync(snap),false);
  assert.ok(!f.git('worktree','list','--porcelain').includes(tree));
  const after=read(f.file(1));
  for(const k of ['messages','timeline','usage','goal'])assert.deepEqual(after[k],s[k]);
  assert.equal(after.tasks[0].result,s.tasks[0].result);
  assert.ok(!after.tasks[0].worktree&&!after.tasks[1].snapshot);
  assert.equal(fs.readFileSync(path.join(f.cwd,'source.txt'),'utf8'),'unchanged\n');
  assert.equal(JSON.parse(f.cli('--history')).runs.length,2);
  assert.ok(!(await preview(call,'files',1)).ticket);
  f.open(1);
});

test('changed, untracked and ignored files added after preview protect the whole group',async t=>{
  const f=fixture(t);f.setupGit();
  const a=f.artifacts(1),b=f.artifacts(2),c=f.artifacts(3);
  const {call}=f.open(0);
  const p=await preview(call,'all',1,2,3);
  assert.ok(p.ticket&&p.total>0);
  fs.writeFileSync(path.join(a.tree,'untracked.txt'),'new');
  fs.mkdirSync(path.join(b.tree,'work'));fs.writeFileSync(path.join(b.tree,'work','ignored.txt'),'keep');
  fs.writeFileSync(path.join(c.snap,'source.txt'),'tampered');
  const result=await confirm(call,p);
  assert.ok(result.rows.every(x=>!x.done&&x.reason));
  for(const obj of [a,b,c])assert.ok(fs.existsSync(obj.tree)&&fs.existsSync(obj.snap));
});

test('a genuinely applied delivery can be cleaned without changing the project or the review result',async t=>{
  const f=fixture(t);f.setupGit();
  const {tree,snap,s}=f.artifacts(1,true);
  const {call}=f.open(0);
  const status=f.git('status','--porcelain','--untracked-files=all');
  assert.match(status,/source\.txt/);
  const p=await preview(call,'files',1);
  assert.equal(p.rows[0].reason,'');
  const result=await confirm(call,p);
  assert.equal(result.rows[0].done,true);
  assert.ok(!fs.existsSync(tree)&&!fs.existsSync(snap));
  assert.equal(f.git('status','--porcelain','--untracked-files=all'),status);
  assert.equal(fs.readFileSync(path.join(f.cwd,'source.txt'),'utf8'),'temporary change\n');
  assert.equal(fs.readFileSync(path.join(f.cwd,'new file.txt'),'utf8'),'user delivery\n');
  assert.deepEqual(read(f.file(1)).tasks[1].verdict,s.tasks[1].verdict);
  assert.equal(f.git('for-each-ref','refs/codex-swarm'),'');
});

test('after application a changed main copy, staged edits or a new ignored file prevent deletion',async t=>{
  const f=fixture(t);f.setupGit();
  const {tree,snap}=f.artifacts(1,true);
  const {call}=f.open(0);
  const p=await preview(call,'all',1);
  assert.ok(p.ticket);
  const source=path.join(f.cwd,'source.txt');
  fs.writeFileSync(source,'newer main\n');
  const changed=await confirm(call,p);
  assert.ok(!changed.rows[0].done&&changed.rows[0].reason);
  fs.writeFileSync(source,'temporary change\n');
  const extra=path.join(tree,'work');
  fs.mkdirSync(extra);fs.writeFileSync(path.join(extra,'notes'),'personal');
  assert.ok(!(await preview(call,'all',1)).ticket);
  fs.unlinkSync(path.join(extra,'notes'));fs.rmdirSync(extra);
  f.git('-C',tree,'add','source.txt');
  assert.ok(!(await preview(call,'files',1)).ticket);
  assert.ok(fs.existsSync(tree)&&fs.existsSync(snap));
});

test('a reserved directory, a new panel or chat binding and an unsafe settings file are never deleted',async t=>{
  const f=fixture(t);for(let i=1;i<=5;i++)f.make(i);
  const {call,post}=f.open(0);
  const p=await preview(call,'all',1,2,3,4);
  const fds=[lock(f.dir(1),'launch'),lock(f.dir(2),'service')];
  try{
    write(path.join(f.dir(3),'session.json'),{});
    fs.writeFileSync(path.join(f.root,'.chat-'+'b'.repeat(64)),id(4));
    const result=await confirm(call,p);
    assert.ok(result.rows.every(x=>!x.done&&x.reason));
  }finally{for(const fd of fds)fs.closeSync(fd);}
  const other=await preview(call,'all',5);
  fs.symlinkSync(f.file(4),path.join(f.root,'.storage-v1.json'));
  assert.equal((await post({op:'confirm',ticket:other.ticket})).status,400);
  for(let i=1;i<=5;i++)assert.ok(fs.existsSync(f.file(i)));
});

test('do not write locks into a replaced project, or trust unknown lock content or a changed branch',async t=>{
  const f=fixture(t);f.setupGit();
  f.make(1);f.make(2);
  const {tree}=f.artifacts(3);
  const {call}=f.open(0);
  const p=await preview(call,'all',1);
  f.make(1,{cwd:f.tmp});
  const result=await confirm(call,p);
  assert.equal(result.rows[0].done,false);
  assert.deepEqual(fs.readdirSync(f.dir(1)),['state.json']);
  fs.writeFileSync(path.join(f.dir(2),'launch.lock'),'user data');
  f.git('-C',tree,'switch','-q','-c','personal');
  const guarded=await preview(call,'all',2,3);
  assert.ok(guarded.rows.every(x=>x.reason));
});

test('locked hives are already excluded from listing eligibility and preview without creating locks',async t=>{
  const f=fixture(t);f.make(1);f.make(2);f.make(3);
  const {call}=f.open(0);
  const locks=[lock(f.dir(1),'launch'),lock(f.dir(2),'service')];
  try{
    const rows=(await call({op:'list'})).rows.filter(x=>x.id!==id(0)&&x.id!==id(3));
    assert.ok(rows.every(r=>/占用|忙/.test(r.reason)));
    const p=await preview(call,'all',1,2,3);
    assert.equal(p.total,p.rows[2].total);
    assert.deepEqual(fs.readdirSync(f.dir(3)),['state.json']);
  }finally{for(const fd of locks)fs.closeSync(fd);}
  assert.ok((await preview(call,'all',1,2)).rows.every(x=>!x.reason));
});

test('a two-minute-old preview is refused before touching any run',async t=>{
  const f=fixture(t);f.make(1);
  const panel={dir:f.dir(0),cwd:f.cwd,owns:()=>true};
  const call=input=>storageRequest(panel,input);
  const p=await preview(call,'all',1);
  assert.ok(p.ticket);
  const realNow=Date.now,after=realNow()+120000;
  try{
    Date.now=()=>after;
    await assert.rejects(confirm(call,p),/失效/);
  }finally{Date.now=realNow;}
  assert.deepEqual(fs.readdirSync(f.dir(1)),['state.json']);
});

test('verifying review snapshots reads large files in chunks with the same digest',t=>{
  const f=fixture(t);f.setupGit();
  const writer={...task(),workspace:'worktree'};
  const s=f.make(1,{mode:'workspace-write',tasks:[writer]});
  const tree=taskCwd(s,writer),bytes=Buffer.alloc(2*1024*1024+7,38);
  fs.writeFileSync(path.join(tree,'large.bin'),bytes);
  const snapshot=makeSnapshot(s,writer);
  const reviewer={...task('qa'),workspace:'read-only',snapshot};
  const dest=path.join(f.dir(1),snapshot.key),file=path.join(dest,'large.bin');
  const readFile=fs.readFileSync;
  try{
    fs.readFileSync=(p,...args)=>{assert.notEqual(p,file,'keep memory bounded');return readFile(p,...args);};
    assert.equal(snapshotCwd(s,reviewer),dest);
    bytes[bytes.length-1]=72;fs.writeFileSync(file,bytes);
    assert.throws(()=>snapshotCwd(s,reviewer),/变化/);
  }finally{fs.readFileSync=readFile;}
});

for(const joint of [false,true])test('verified cleanup preserves command evidence and review history, joint='+joint,async t=>{
  const f=fixture(t);f.setupGit();
  const writers=(joint?['one','two']:['one']).map(id=>({...task(id),workspace:'worktree'}));
  const s=f.make(1,{mode:'workspace-write',tasks:writers.slice()});
  for(const w of writers)fs.writeFileSync(path.join(taskCwd(s,w),w.id),w.id);
  const snapshot=joint?jointSnapshot(s,writers):makeSnapshot(s,writers[0]);
  snapshot.commands=[{id:'test',status:'completed',exitCode:0}];
  const check={...task('check'),assignment:'verifier',dependencies:writers.map(w=>w.id),
    ...(joint?{checkKind:'combined'}:{reviewOf:'one'}),workspace:'read-only',snapshot,turn:'t',
    verdict:{kind:'pass',revision:snapshot.revision,turn:'t',execution:'done'}};
  s.tasks.push(check);
  const {call}=f.open(0);
  for(const [i,w] of writers.entries()){
    const revision=joint?snapshot.parts[i].revision:snapshot.revision;
    applyWorktree(s,w,revision);
    w.worktree.pendingFiles=0;
    if(!joint)w.acceptance={stage:'applied',revision};
  }
  if(joint){
    const original=snapshot.parts[1].tree;
    snapshot.parts[1].tree=snapshot.parts[0].tree;
    write(f.file(1),s);
    assert.ok(!(await preview(call,'files',1)).ticket);
    snapshot.parts[1].tree=original;
  }
  write(f.file(1),s);
  const p=await preview(call,'files',1);
  assert.ok(p.ticket,p.rows[0].reason);
  assert.equal((await confirm(call,p)).rows[0].done,true);
  const after=read(f.file(1)),saved=after.tasks.at(-1);
  assert.ok(!saved.snapshot);
  assert.equal(reviewStage(saved),'passed');
  assert.deepEqual(saved.checkEvidence.commands,snapshot.commands);
  assert.equal(storageBlocker(after),'');
  assert.equal(JSON.parse(f.cli('--status',f.dir(1))).reviews.check.stage,'passed');
  for(const w of writers)assert.equal(fs.readFileSync(path.join(f.cwd,w.id),'utf8'),w.id);
  saved.verdict.revision='different';
  assert.equal(reviewStage(saved),'blocked');
});

import {readerDirectory} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {lockProject,projectSources} from '../skills/codex-swarm/scripts/project-review.mjs';
test('sealed reader copies are history, require explicit full confirmation, and protect drift or extra files',async ctx=>{
  const f=fixture(ctx);
  const source=path.join(f.cwd,'nested','source.txt');
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source,'retained input');
  const make=i=>{
    const reader={...task('read'),assignment:'worker',workspace:'read-only'};
    const s=f.make(i,{tasks:[reader],routing:{needsReview:true},projectAudit:{state:'passed'},
      projectReview:{model:'test',files:['nested/source.txt'],controls:[{member:'read',read:['nested/source.txt'],write:[],checks:[]}]}});
    s.projectStamp=lockProject(s);
    const dir=readerDirectory(s,reader,projectSources(s));
    write(f.file(i),s);
    return dir;
  };
  const dir=make(1),other=make(2);
  const {call}=f.open(0);
  const filesOnly=await preview(call,'files',1);
  assert.ok(!filesOnly.ticket);
  const first=await preview(call,'all',1);
  assert.ok(first.ticket,first.rows[0].reason);
  fs.writeFileSync(path.join(dir,'mine.txt'),'unmanaged');
  assert.equal((await confirm(call,first)).rows[0].done,false);
  assert.equal(fs.readFileSync(path.join(dir,'mine.txt'),'utf8'),'unmanaged');
  const authorized=await preview(call,'all',2);
  assert.ok(authorized.ticket);
  assert.equal((await confirm(call,authorized)).rows[0].done,true);
  assert.equal(fs.existsSync(other),false);
  assert.equal(fs.readFileSync(source,'utf8'),'retained input');
  make(3);
  fs.writeFileSync(source,'changed');
  const changed=await preview(call,'all',3);
  assert.ok(!changed.ticket);
});
