import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {taskCwd,worktreeDiff,applyWorktree,makeSnapshot,jointSnapshot,comparisonPage,checkJoint,projectDiff} from '../skills/codex-swarm/scripts/worktrees.mjs';

import {proof} from '../skills/codex-swarm/scripts/project-proof.mjs';
function setup(ctx,nested){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'review isolate-')));
  ctx.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=nested?path.join(root,'sub dir'):root;
  const runDir=path.join(cwd,'work/run');
  fs.mkdirSync(runDir,{recursive:true});
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',root,...args],{encoding:'utf8'});
  const put=(dir,file,text)=>fs.writeFileSync(path.join(dir,file),text);
  git('init','-q');put(cwd,'source','original\n');put(root,'.gitignore','work/\n');
  git('add','.');git('-c','user.name=Test','-c','user.email=sample@example.invalid','commit','-qm','start');
  const [a,b]=['left','right'].map(id=>({id,workspace:'worktree',assignment:'worker',status:'done',dependencies:[]}));
  const t={id:'v',workspace:'read-only',assignment:'verifier',dependencies:[a.id,b.id],checkKind:'combined'};
  const s={mode:'workspace-write',cwd,runDir,projectReview:{workflow:{}},tasks:[a,b,t],coreId:'active'};
  const left=taskCwd(s,a),right=taskCwd(s,b);
  const inventory=()=>git('cat-file','--batch-all-objects','--batch-check=%(objectname)').split('\n').sort();
  const empty=()=>assert.deepEqual(fs.readdirSync(runDir).filter(n=>/^combine-|^review-|^snapshot-index-/.test(n)),[]);
  return {cwd,root,s,a,b,t,left,right,git,inventory,empty,put};
}
for(const nested of [true,false])test('no shared objects during review, re-export or stale rejection; manual application remains possible '+nested,ctx=>{
  const {cwd,root,s,a,b,t,left,right,git,inventory,empty,put}=setup(ctx,nested);
  const before=inventory(),index=fs.readFileSync(path.join(root,'.git/index')),base=git('rev-parse','HEAD');
  put(left,'source','new value\n');put(right,'second','other\n');
  const delta=worktreeDiff(s,a);
  const one=makeSnapshot(s,a,delta.revision);
  assert.equal(fs.readFileSync(path.join(s.runDir,one.key,'source'),'utf8'),'new value\n');
  t.snapshot=jointSnapshot(s,[a,b]);
  assert.equal(one.storage,'private-index-and-objects');
  assert.equal(proof(s,t).storage,one.storage);
  const serialized=JSON.parse(JSON.stringify(s));
  delete serialized.tasks[2].snapshot.storage;
  assert.throws(()=>comparisonPage(serialized,serialized.tasks[2]),/对象库/);
  serialized.tasks[2].snapshot.storage=one.storage;
  const page=comparisonPage(serialized,serialized.tasks[2]);
  assert.match(page.diff,/other/);assert.match(page.diff,/new value/);
  assert.equal(git('rev-parse','HEAD'),base);
  assert.deepEqual(fs.readFileSync(path.join(root,'.git/index')),index);
  assert.deepEqual(inventory(),before);empty();
  put(right,'second','changed\n');
  assert.throws(()=>checkJoint(s,t));
  assert.throws(()=>applyWorktree(s,a,'stale'));
  assert.deepEqual(inventory(),before);empty();
  put(right,'second','other\n');
  applyWorktree(s,a,delta.revision);
  assert.equal(fs.readFileSync(path.join(cwd,'source'),'utf8'),'new value\n');
  assert.equal(git('cat-file','-t',a.worktree.appliedTree).trim(),'tree');
  const after=inventory();
  assert.equal(projectDiff(s,a).revision,delta.revision);
  assert.equal(comparisonPage(s,t).diff,page.diff);
  assert.deepEqual(inventory(),after);empty();
});
test('overlapping paths fail without leaking blobs to the source store',ctx=>{
  const {s,a,b,left,right,inventory,empty,put}=setup(ctx,false);
  const before=inventory();
  put(left,'source','one');put(right,'source','two');
  assert.throws(()=>jointSnapshot(s,[a,b]),/冲突/);
  assert.deepEqual(inventory(),before);empty();
});

import {recordRead,prepareTrace,traceProject,verifyControl,stageTransfer} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('reviewer gets scoped byte comparisons bound to the read receipt and exported tree',ctx=>{
  const {s,a,b,t,left,right,put}=setup(ctx,true);
  put(left,'source','original\nmore\n');put(right,'second','other');
  t.snapshot=jointSnapshot(s,[a,b]);
  const dir=path.join(s.runDir,t.snapshot.key);
  const originals=[{file:'source',text:'original\n'},{file:'private',text:'unshared'}];
  t.turn='active';t.status='running';
  s.projectReview.controls=[{member:t.id,read:['source'],checks:[],write:[]}];
  s.projectStamp='current';
  prepareTrace(t,dir,originals,{owner:t.id,cwdConfirmed:true,networkAccess:false,approval:'never'});
  t.thread='audit';
  for(const actor of [a,b])Object.assign(actor,{result:actor.id,turn:actor.id,thread:actor.id,projectTrace:{turn:actor.id,start:0,end:1}});
  const data={upstream:[proof(s,a),proof(s,b)]};
  const context={text:JSON.stringify(data),data};
  stageTransfer(s,t,[{text:'left right '+context.text}],context,[a,b].map(x=>({member:x.id,text:x.result})),'turn/start');
  traceProject(s,t,'turn/started',{turn:{id:t.turn}},2);
  const response=recordRead(s,t,originals);
  assert.doesNotMatch(response,/unshared|private"|other/);
  const [row]=JSON.parse(response);
  assert.equal(row.comparison.identical,false);
  assert.equal(row.comparison.originalPrefix,true);
  assert.equal(row.comparison.snapshotBytes,14);
  traceProject(s,t,'turn/completed',{turn:{id:t.turn,status:'completed'}},3);
  const seen=proof(s,t);
  verifyControl(s,t,seen,[],originals);
  seen.sourceReceipt.comparison[0].identical=true;
  assert.throws(()=>verifyControl(s,t,seen,[],originals),/原件与快照/);
  seen.sourceReceipt.comparison[0].identical=false;
  put(dir,'source','modified');
  assert.throws(()=>verifyControl(s,t,seen,[],originals),/快照/);
});

import {discardWorktree,restoreCleanWorkspace,verifyStorageTree,discardStorageTree} from '../skills/codex-swarm/scripts/worktrees.mjs';
test('locked workers register outside the source repository and can be restored independently',ctx=>{
 const {s,root,a,b,left,right,git,put}=setup(ctx,false);
 const listing=()=>git('worktree','list','--porcelain');
 assert.equal(listing().split('worktree ').length,2);
 assert.equal(fs.existsSync(path.join(root,'.git/worktrees')),false);
 const admin=dir=>execFileSync('git',['-C',dir,'rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();
 const leftAdmin=admin(left),rightAdmin=admin(right);
 assert.notEqual(leftAdmin,rightAdmin);
 assert.ok(leftAdmin.startsWith(s.runDir+'/worktrees/'));
 assert.ok(rightAdmin.startsWith(s.runDir+'/worktrees/'));
 const saved=structuredClone(a.worktree);
 verifyStorageTree(s,a);discardWorktree(s,a);
 assert.ok(!fs.existsSync(leftAdmin)&&!fs.existsSync(left));
 restoreCleanWorkspace(s,a,saved);
 verifyStorageTree(s,a);
 assert.equal(admin(left),leftAdmin);
 put(left,'source','different\n');
 assert.throws(()=>discardWorktree(s,a));
 const delta=worktreeDiff(s,a);applyWorktree(s,a,delta.revision);
 verifyStorageTree(s,a);
 discardStorageTree(s,a);
 discardStorageTree(s,b);
 assert.deepEqual(fs.readdirSync(path.join(s.runDir,'worktrees')),[]);
 assert.equal(listing().split('worktree ').length,2);
});
test('extra repository data prevents removal and is not erased',ctx=>{
 const {s,a,left}=setup(ctx,false);
 const meta=execFileSync('git',['-C',left,'rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();
 const extra=path.join(meta,'notes');
 fs.writeFileSync(extra,'retain');
 assert.throws(()=>discardWorktree(s,a,true));
 assert.equal(fs.readFileSync(extra,'utf8'),'retain');
 assert.ok(fs.existsSync(left));
});

import {inspectChanges} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';
test('producer compares only its own authorized files after the original read, including a nested checkout',ctx=>{
  const {s,a,b,left,right,put,inventory}=setup(ctx,true);
  s.projectReview.controls=[{member:a.id,read:['source'],write:['source'],checks:[]},{member:b.id,read:[],write:['other'],checks:[]}];
  const tools=new WorkerTools({s,mailroom:{structured:false}});
  assert.ok(tools.available(a).some(t=>t.name==='swarm_changes'));
  assert.ok(!tools.available(s.tasks[2]).some(t=>t.name==='swarm_changes'));
  const rows=[{file:'source',text:'original\n'}];
  a.turn='w';a.status='running';s.projectStamp='base';
  prepareTrace(a,left,rows,{});traceProject(s,a,'turn/started',{turnId:a.turn},1);
  assert.throws(()=>inspectChanges(s,a,rows));
  recordRead(s,a,rows);
  const before=inventory();
  put(left,'source','original\nmore\n');put(right,'other','private');
  const x=inspectChanges(s,a,rows);
  assert.deepEqual(x.changed,['source']);assert.equal(x.comparison[0].originalPrefix,true);
  assert.equal(x.comparison[0].identical,false);
  assert.doesNotMatch(JSON.stringify(x),/private|other|more|Users/);
  assert.deepEqual(inventory(),before);
  put(left,'unassigned','withheld');
  assert.throws(()=>inspectChanges(s,a,rows),/范围/);
  a.turn='elsewhere';assert.throws(()=>inspectChanges(s,a,rows),/本轮/);
});

import {registryEvidence} from '../skills/codex-swarm/scripts/worktrees.mjs';
import {outputInventory} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('identical layouts are distinct directories bound to a verified checkout and owner',ctx=>{
 const {s,a,b,left,right,put}=setup(ctx,true);
 const x=registryEvidence(s,a),y=registryEvidence(s,b);
 assert.equal(a.worktree.registry,b.worktree.registry);
 assert.equal(x.owner,a.id);assert.equal(y.owner,b.id);
 assert.notEqual(x.directoryId,y.directoryId);
 assert.notEqual(x.sourceId,x.directoryId);assert.equal(x.sourceId,y.sourceId);
 assert.notEqual(x.workspaceId,y.workspaceId);
 assert.doesNotMatch(JSON.stringify(x),/Users|private\/|\.admin/);
 assert.deepEqual(registryEvidence(structuredClone(s),structuredClone(a)),x);
 s.projectReview.controls=[{member:a.id,read:['source'],write:['source','add','new/foo'],checks:[]}];
 const files=outputInventory(s,a,left);
 assert.deepEqual(files,[{file:'source',state:'file'},{file:'add',state:'absent'},{file:'new/foo',state:'absent'}]);
 assert.throws(()=>outputInventory(s,a,right));
 put(left,'add','other');assert.equal(outputInventory(s,a,left)[1].state,'file');
 fs.symlinkSync(right,path.join(left,'new'));
 assert.throws(()=>outputInventory(s,a,left));
 const forged={...a,worktree:{...a.worktree,path:b.worktree.path}};
 assert.throws(()=>registryEvidence(s,forged));
});

import {createHash} from 'node:crypto';
import {ProjectReview,projectInput,lockProject,projectSources} from '../skills/codex-swarm/scripts/project-review.mjs';
import {facts,confirmSteps} from '../skills/codex-swarm/scripts/project-policy.mjs';

function jointFailure(ctx,opts={}){
 const f=setup(ctx,false),{s,a,b,t,put,left,right}=f;
 const model='test';
 Object.assign(s,{connection:'ready',planner:{id:'@plan',status:'done'},goal:'Left fixes a. Right fixes b. Run node inspect.js. Also run node local.js',
   routing:{needsReview:true},version:3,maxReworks:1,turnsUsed:6,turnBudget:9,messages:[]});
 for(const x of s.tasks)Object.assign(x,{model,effectiveModel:model,effort:'high',instruction:x.id});
 s.projectReview={model,files:['source'],controls:s.tasks.map(x=>({
   member:x.id,read:[],write:x===t?[]:[x===a?'source':'second'],checks:x===t?['node inspect.js']:opts.local&&x===a?['node local.js']:[]})),
   workflow:{noMail:true,traceCommands:true,singlePass:!!opts.strict,actors:s.tasks.map(x=>({member:x.id,assignment:x.assignment,after:x.dependencies})),parallel:[[a.id,b.id]]}};
 s.projectStamp=lockProject(s);
 const task={id:'p1',ref:'r1',source:'r1',type:'explicit',quote:'Left fixes a.',need:'left',test:'first',subject:'delivery'};
 s.projectAudit={state:'working',answers:{},history:[],reading:{checks:[task],impact:'repair'},alignment:{
   rows:[{id:'p1',owners:opts.shared?[a.id,b.id]:[a.id],status:'covered',reason:'left'}],issues:[],hold:[],interfaces:'module'}};
 put(left,'source','broken\n');put(right,'second','ok\n');
 function finish(x,dir,at,fail=false){
  const id=x.id+'-'+at;
  Object.assign(x,{status:'done',turn:'turn-'+id,thread:'session-'+id,result:'done '+id});
  const policy={approval:'never',networkAccess:false,cwdConfirmed:true,owner:x.id,profile:'profile',workspaceId:createHash('sha256').update(dir).digest('hex')};
  if(x.worktree)policy.registry=registryEvidence(s,x);
  prepareTrace(x,dir,projectSources(s),policy);
  if(x===t){
   const c=projectInput(s,t),r=[a,b].map(y=>({member:y.id,text:y.result}));
   stageTransfer(s,t,[{type:'text',text:r.map(y=>y.text).join(' ')+c.text}],c,r,'turn/start');
  }
  const event=(m,item)=>traceProject(s,x,m,{turnId:x.turn,turn:{id:x.turn,status:'completed'},item},at++);
  event('turn/started');
  const cmd={type:'commandExecution',cwd:dir,id:'cmd-'+id,command:x===t?'node inspect.js':opts.local&&x===a?'node local.js':'node --version'};
  event('item/started',cmd);
  const status=fail?'failed':'completed',exitCode=fail?1:0;
  event('item/completed',{...cmd,exitCode,status,aggregatedOutput:fail?'Expected different value':'ok'});
  event('turn/completed');
  if(x===t){
   const kind=fail?'return':'pass';
   t.snapshot.commands=[{id:cmd.id,exitCode,status}];t.snapshot.graded=true;
   t.snapshot.sourceTerms=[{id:'r1',text:task.quote}];
   t.verdict={turn:t.turn,revision:t.snapshot.revision,kind,execution:'done',reason:'wrong value',
    evidence:[{kind:'pass',source:'snapshot'},{kind:'pass',source:'commands'},{kind,source:'review'}],
    submission:{kind,basis:{source:'user',ref:'r1',quote:task.quote,origin:'contract',justification:'violates requirement'}}};
   t.status=fail?'failed':'done';
  }
 }
 finish(a,left,100,!!opts.local);finish(b,right,101);
 if(opts.local)t.status='queued';
 else{t.snapshot=jointSnapshot(s,[a,b]);finish(t,path.join(s.runDir,t.snapshot.key),110,true);}
 const h={s,mailroom:{jobs:new Map()},busy:()=>false,dispatch:{available:()=>s.turnBudget-s.turnsUsed},
   resetTurn(x){for(const k of ['projectTrace','snapshot','verdict','thread','turn'])delete x[k];x.result='';x.status='queued';},
   record(){},log(){},changed(){},checkpoint(){return true;}};
 return {...f,pr:new ProjectReview(h),finish};
}
test('joint failure with one owner keeps the original writer, revalidates only the affected joint and preserves initial overlap',ctx=>{
 const {s,a,b,t,left,right,put,finish,pr}=jointFailure(ctx);
 const old=structuredClone(b),initial=t.snapshot.revision;
 assert.ok(pr.advance(),s.projectAudit.error);
 assert.equal(a.status,'queued',s.projectAudit.error);assert.equal(t.status,'queued');
 assert.equal(a.worktree.path,left);assert.deepEqual(b,old);
 assert.equal(s.projectAudit.corrections[0].proof.exit,1);
 assert.equal(s.projectAudit.corrections[0].proof.revision,initial);
 assert.ok(a.recheckReserved&&t.recheckReserved);
 a.status='starting';assert.ok(projectInput(s,a).text.includes('p1'));
 put(left,'source','fixed\n');
 assert.throws(()=>projectInput(s,a),/版本|变化/);
 delete a.recheckReserved;finish(a,left,200);
 t.snapshot=jointSnapshot(s,[a,b]);assert.notEqual(t.snapshot.revision,initial);
 delete t.recheckReserved;finish(t,path.join(s.runDir,t.snapshot.key),220);
 const result=facts(s);
 assert.equal(result.overlaps[0].ms,2);assert.equal(result.overlaps[0].initial,true);
 assert.deepEqual(b,old);
 assert.equal(fs.readFileSync(path.join(right,'second'),'utf8'),'ok\n');
 assert.equal(fs.readFileSync(path.join(s.cwd,'source'),'utf8'),'original\n');
});
for(const issue of ['strict','shared','budget','snapshot','old worktree','different check','missing command','scope','unknown exit','different ref','paused']){
 test('joint return cannot reopen when '+issue,ctx=>{
  const {s,a,b,t,left,put,pr}=jointFailure(ctx,{[issue]:true});
  if(issue==='budget')s.turnBudget=8;
  if(issue==='snapshot')t.snapshot.revision='changed';
  if(issue==='old worktree')put(left,'source','changed\n');
  if(issue==='different check')t.projectTrace.outcomes[0].check='node other.js';
  if(issue==='missing command')t.snapshot.commands=[];
  if(issue==='unknown exit')t.snapshot.commands[0].exitCode=null;
  if(issue==='scope')t.projectTrace.violation=true;
  if(issue==='different ref')t.verdict.submission.basis.ref='r22';
  if(issue==='paused')s.paused=true;
  pr.advance();
  assert.equal(a.status,'done');assert.equal(t.status,'failed');assert.equal(b.status,'done');
  assert.ok(!s.projectAudit.corrections?.length);assert.notEqual(s.projectAudit.state,'passed');
 });
}
function assessment(pr,t,outcome='repair'){
 t.result=JSON.stringify({outcome,report:t.result});
 pr.checkWorker(t,true);
}
test('a confirmed failure of the developer’s own declared test goes back to that worktree before downstream review',ctx=>{
 const {s,a,b,t,left,put,finish,pr}=jointFailure(ctx,{local:true});
 const other=structuredClone(b);
 assessment(pr,a);
 assert.ok(pr.advance(),s.projectAudit.error);
 assert.equal(a.status,'queued');assert.equal(a.worktree.path,left);
 assert.equal(t.status,'queued');assert.ok(t.recheckReserved&&a.recheckReserved);
 assert.deepEqual(b,other);
 const prior=s.projectAudit.corrections[0];assert.equal(prior.proof.kind,'owner-check');
 assert.equal(prior.proof.exit,1);assert.equal(prior.before.length,1);
 put(left,'source','fixed\n');delete a.recheckReserved;finish(a,left,300);assessment(pr,a,'complete');
 assert.ok(pr.advance(),s.projectAudit.error);assert.equal(a.status,'done');
 const disclosure=projectInput(s,t).data.correction;
 assert.equal(disclosure.owner,a.id);assert.equal(disclosure.prior.exit,1);
 assert.equal(disclosure.prior.turn,prior.before[0].turn);
 assert.equal(disclosure.prior.command,prior.proof.command);
 assert.equal(projectInput(s,b).data.correction,undefined);
 assert.doesNotMatch(JSON.stringify(disclosure),/Expected different|still broken/);
 assert.equal(a.projectTrace.executed[0],'node local.js');
 delete t.recheckReserved;t.snapshot=jointSnapshot(s,[a,b]);finish(t,path.join(s.runDir,t.snapshot.key),310);
 const proof=facts(s);
 assert.ok(proof.overlaps[0].initial);
 assert.equal(proof.corrections[0].owner,a.id);
 assert.equal(proof.corrections[0].previousExit,1);
 assert.equal(proof.corrections[0].originalTurn,prior.before[0].turn);
 assert.equal(proof.corrections[0].replacementTurn,a.turn);
 assert.doesNotMatch(JSON.stringify(proof.corrections),/Expected different|still broken/);
});
test('the same test failure is retained, cannot be hidden, and does not buy a second attempt',ctx=>{
 const {s,a,b,left,put,finish,pr}=jointFailure(ctx,{local:true});
 s.maxReworks=2;s.turnBudget=20;assessment(pr,a);
 assert.ok(pr.advance());assert.equal(a.status,'queued');
 put(left,'source','still broken\n');delete a.recheckReserved;finish(a,left,400,true);assessment(pr,a);
 pr.advance();assert.equal(a.reworkCount,1);assert.equal(s.projectAudit.state,'blocked');
 assert.equal(b.status,'done');assert.equal(s.projectAudit.corrections.length,1);
});
for(const cause of ['strict','unknown','pause','bad scope','changed tree','budget','queued outgoing mail']){
 test('local repair cannot assume permission on '+cause,ctx=>{
  const {s,a,pr,left,put}=jointFailure(ctx,{local:true,strict:cause==='strict'});
  assessment(pr,a);
  if(cause==='unknown')a.projectTrace.incomplete=true;
  if(cause==='pause')s.paused=true;
  if(cause==='bad scope')a.projectTrace.violation=true;
  if(cause==='changed tree')put(left,'other','outside\n');
  if(cause==='budget')s.turnBudget=8;
  if(cause==='queued outgoing mail')s.messages=[{from:a.id,to:'right',status:'queued'}];
  pr.advance();
  assert.equal(a.status,'failed');assert.ok(!a.reworkCount&&!s.projectAudit.corrections);
  assert.notEqual(s.projectAudit.state,'passed');
 });
}
test('completed RPC with recoverable failed test is held until the scheduler actually accepts a structured request',ctx=>{
 const {s,a,b,t,pr}=jointFailure(ctx,{local:true});
 a.result=JSON.stringify({outcome:'repair',report:'A bound assertion failed; original owner can fix this.'});
 pr.checkWorker(a,true);
 assert.equal(a.status,'failed');assert.equal(t.status,'queued');
 assert.equal(a.projectTrace.response.outcome,'repair');
 assert.equal(a.projectTrace.response.turn,a.turn);
 assert.ok(pr.advance(),s.projectAudit.error);
 assert.equal(a.status,'queued');assert.equal(a.reworkCount,1);assert.equal(b.status,'done');
 assert.ok(s.projectAudit.corrections[0].proof.response);
});
for(const kind of ['unknown','success','blocked','no receipt','duplicate','stale','late','unstructured','missing turn']){
 test('a self-test may not purchase a retry on '+kind,ctx=>{
  const {s,a,pr}=jointFailure(ctx,{local:true});
  a.result=JSON.stringify({outcome:['unknown','success','blocked'].includes(kind)?kind:'repair',report:'waiting'});
  if(kind==='duplicate')a.result='{"outcome":"blocked","outcome":"repair","report":"waiting"}';
  if(kind==='unstructured')a.result='[等待协助] request a repair';
  if(kind==='no receipt')delete a.projectTrace.rejectedChecks;
  if(kind==='missing turn')a.projectTrace.turn='stale';
  pr.checkWorker(a,kind!=='late');
  if(kind==='stale')a.result='edited';
  pr.advance();
  assert.equal(a.status,'failed');assert.ok(!s.projectAudit.corrections);
  assert.notEqual(s.projectAudit.state,'passed');
 });
}
test('successful self-test uses the normal report, never a wrapper or a false failure',ctx=>{
 const {s,a,left,put,pr,finish}=jointFailure(ctx,{local:true});
 put(left,'source','fixed\n');finish(a,left,502);
 a.result=JSON.stringify({outcome:'complete',report:'Ready and checked'});
 pr.checkWorker(a,true);
 assert.equal(a.status,'done');assert.equal(a.result,'Ready and checked');
 assert.equal(a.projectTrace.response.outcome,'complete');
 assert.ok(pr.advance(),s.projectAudit.error);
 assert.ok(!s.projectAudit.corrections);
});
test('final assessment receives the original self-test proof without persisting its command output',async ctx=>{
 const {s,a,b,t,left,put,pr}=jointFailure(ctx,{local:true});
 assessment(pr,a);const old=a.turn;const report=a.result;
 assert.ok(pr.advance(),s.projectAudit.error);
 const history=await import('../skills/codex-swarm/scripts/project-correction.mjs');
 const first=history.attemptDetails(s);
 assert.equal(first.length,1);assert.equal(first[0].member,a.id);
 assert.equal(first[0].turn,old);assert.equal(first[0].report,report);
 assert.match(first[0].diff,/\+broken/);
 assert.equal(first[0].commands[0].command,'node local.js');
 assert.equal(first[0].commands[0].output,'Expected different value');
 const entry=s.projectAudit.corrections[0].before[0].receipt;
 assert.equal(entry.runtime.turn,old);assert.equal(entry.runtime.policy.owner,a.id);
 assert.equal(entry.runtime.actions[0].end,102);assert.equal(entry.runtime.actions[0].start,101);
 assert.deepEqual(entry.owner.files,['source']);
 put(left,'source','new version\n');
 assert.deepEqual(history.attemptDetails(s),first);
 assert.doesNotMatch(JSON.stringify(s.projectAudit),/Expected different value|\+broken/);
 assert.doesNotMatch(projectInput(s,b).text,/Expected different value|\+broken/);
 assert.throws(()=>history.attemptDetails(structuredClone(s)),/不可用|缺失|重启/);
 entry.runtime.policy.owner=b.id;
 assert.throws(()=>history.attemptDetails(s));
});
import {attemptDetails} from '../skills/codex-swarm/scripts/project-attempts.mjs';
import {capabilities,verifyTransfer} from '../skills/codex-swarm/scripts/project-proof.mjs';
function revisedOwner(ctx){
 const f=jointFailure(ctx,{local:true}),{s,a,t,left,put,finish,pr}=f;
 assessment(pr,a);assert.ok(pr.advance(),s.projectAudit.error);
 put(left,'source','correct now\n');delete a.recheckReserved;finish(a,left,200);
 t.snapshot=jointSnapshot(s,[a,f.b]);delete t.recheckReserved;
 return f;
}
test('a correcting owner sends the previous trace only to a verifier entitled to the same inputs and output',ctx=>{
 const {s,a,b,t,finish}=revisedOwner(ctx);
 const caps=()=>capabilities(s).transfers.find(x=>x.to===t.id);
 assert.deepEqual(caps().priorAttempts,[a.id,b.id]);
 const first=projectInput(s,t).data.priorAttempts;
 assert.deepEqual(first.map(x=>x.member),[a.id]);
 assert.equal(first[0].receipt,'prior/1/left');
 assert.equal(first[0].commands[0].output,'Expected different value');
 assert.equal(first[0].runtime.turn,s.projectAudit.corrections[0].before[0].turn);
 assert.match(first[0].diff,/\+broken/);
 first[0].commands[0].output='tampered';
 assert.equal(projectInput(s,t).data.priorAttempts[0].commands[0].output,'Expected different value');
 assert.equal(projectInput(s,b).data.priorAttempts,undefined);
 assert.equal(projectInput(s,a).data.priorAttempts,undefined);
 finish(t,path.join(s.runDir,t.snapshot.key),220);
 assert.deepEqual(t.projectTrace.handoff.priorAttempts.map(x=>x.receipt),['prior/1/left']);
 assert.doesNotMatch(JSON.stringify(s),/Expected different value|\+broken/);
 const saved=JSON.parse(JSON.stringify(s));
 verifyTransfer(saved,saved.tasks[2]);
 assert.throws(()=>projectInput(saved,saved.tasks[2]),/完整步骤已失效|历史执行原件不可用/);
 assert.throws(()=>attemptDetails(saved,[a.id]),/历史执行原件不可用/);
 saved.projectAudit.corrections[0].before[0].receipt.details='forged';
 assert.throws(()=>verifyTransfer(saved,saved.tasks[2]));
});
test('history needs a direct read-only review route covering inputs and output and an enabled recovery policy',ctx=>{
 const {s,t,a,b}=revisedOwner(ctx);
 for(const change of [
   (v,x)=>v.projectReview.controls[0].read=['extra'],
   (v,x)=>x.codeSources=[b.id],(v,x)=>x.assignment='worker',(v,x)=>x.workspace='worktree',
   (v,x)=>v.projectReview.workflow.singlePass=true,(v,x)=>x.dependencies=[b.id],
   (v,x)=>v.projectReview.workflow.traceCommands=false,(v,x)=>v.maxReworks=0]){
   const v=structuredClone(s),x=v.tasks[2];change(v,x);
   assert.ok(!capabilities(v).transfers[2].priorAttempts?.includes(a.id));
 }
});
test('altered, missing, duplicated or substituted prior detail blocks the real delivery',ctx=>{
 const {s,t,a,b}=revisedOwner(ctx);
 Object.assign(t,{thread:'session-review',turn:'turn-review'});
 prepareTrace(t,path.join(s.runDir,t.snapshot.key),projectSources(s),{});
 const reports=[a,b].map(y=>({member:y.id,text:y.result}));
 for(const mutate of [p=>delete p.priorAttempts,p=>p.priorAttempts.push(p.priorAttempts[0]),
   p=>p.priorAttempts[0].commands[0].output='ok',p=>p.priorAttempts[0].runtime.turn=a.turn,
   p=>p.priorAttempts[0].member=b.id]){
   const c=projectInput(s,t);
   assert.ok(c.data.priorAttempts);
   mutate(c.data);c.text='\n'+JSON.stringify(c.data);
   const input=[{type:'text',text:reports.map(x=>x.text).join(' ')+c.text}];
   assert.throws(()=>stageTransfer(s,t,input,c,reports,'turn/start'),/历史|返工/);
 }
});

function textAuthor(ctx,{nested=false,output='labels.txt',saved=true}={}){
 const f=setup(ctx,nested),{s,a,left}=f,rows=[{file:'source',text:'original\n'}];
 Object.assign(s,{projectStamp:createHash('sha256').update(JSON.stringify(rows)).digest('hex')});
 s.projectReview.files=['source'];
 s.projectReview.controls=[{member:a.id,read:['source'],write:[output],checks:[]}];
 Object.assign(s.projectReview.workflow,{traceCommands:true,singlePass:true,parallel:[]});
 Object.assign(a,{turn:'primary',thread:'active',status:'running'});
 const reg=registryEvidence(s,a),policy={owner:a.id,cwdConfirmed:true,networkAccess:false,approval:'never',profile:'private',
   registry:reg,workspaceId:reg.workspaceId,initialOutputs:outputInventory(s,a,left)};
 prepareTrace(a,left,rows,policy);traceProject(s,a,'turn/started',{turnId:a.turn},1);recordRead(s,a,rows);
 let reply,id=0;
 const host={s,all:()=>s.tasks,changed(){},checkpoint:()=>saved,api:{write:r=>reply=r.result},
   mailroom:{jobs:new Map(),activeTurn:x=>x}};
 const tools=new WorkerTools(host);
 function ask(args,turn=a.turn){
   const tool='swarm_check_lines',key='line'+(++id);
   const item={id:key,tool,type:'dynamicToolCall'};
   if(turn===a.turn)traceProject(s,a,'item/started',{item,turnId:turn},2);
   assert.ok(tools.request({method:'item/tool/call',id,params:{callId:key,threadId:a.thread,turnId:turn,tool,arguments:args}}));
   return reply;
 }
 function end(){
  traceProject(s,a,'turn/completed',{turn:{id:a.turn,status:'completed'}},8);
  return ()=>verifyControl(s,a,proof(s,a),[output],rows);
 }
 return {...f,ask,end,tools};
}
test('literal output comparison works on the exact authored file without shell expansion or raw line storage',ctx=>{
 const {s,a,b,t,left,put,ask,end,tools}=textAuthor(ctx,{nested:true});
 const text='题 (原样)\r\n\r\nuser.*= A$1\\n\n包含 😃 与 ?\r行末空格 ';
 put(left,'labels.txt',text);
 const args={file:'labels.txt',lines:['包含 😃 与 ?','user.*= A$1\\n','行末空格 ']};
 assert.ok(tools.available(a).some(x=>x.name==='swarm_check_lines'));
 for(const role of [b,t])assert.ok(!tools.available(role).some(x=>x.name==='swarm_check_lines'));
 assert.equal(ask(args,'earlier').success,false);
 const res=ask(args);assert.ok(res.success,res.contentItems[0].text);
 const detail=JSON.parse(res.contentItems[0].text);
 assert.deepEqual(detail.positions,[4,3,5]);
 assert.equal(detail.physicalLines,5);
 assert.equal(detail.bytes,Buffer.byteLength(text));
 assert.doesNotMatch(JSON.stringify([res,a.projectTrace.lineChecks]),/行末空格|A\$1|包含|原样|labels\.txt/);
 assert.doesNotMatch(JSON.stringify(a.projectTrace),/行末空格|包含|原样/);
 const validate=end();
 validate();assert.equal(proof(s,a).lineChecks.length,1);
 assert.throws(()=>confirmSteps(s,a),/实际成功操作/);
 const saved=JSON.parse(JSON.stringify(s)),t2=saved.tasks[0];
 verifyControl(saved,t2,proof(saved,t2),['labels.txt'],[{file:'source',text:'original\n'}]);
 delete t2.projectTrace.lineChecks;
 assert.throws(()=>verifyControl(saved,t2,proof(saved,t2),['labels.txt'],[{file:'source',text:'original\n'}]),/文本回读/);
 put(left,'labels.txt',text+'\n');
 assert.throws(validate,/行核对|文本回读/);
 put(left,'labels.txt',text);
 validate();a.projectTrace.lineChecks[0].positions[0]=1;
 assert.throws(validate,/行核对|文本回读/);
});
test('a failed literal output check is terminal for the traced attempt, even after a later successful comparison',ctx=>{
 const {a,put,left,ask,end}=textAuthor(ctx);
 put(left,'labels.txt','x=4\nx=4\nABC\n');
 for(const lines of [['x=4'],['x=.*'],['ABC '],['abc'],['A\nB'],['ABC','ABC'],[],['\0'],Array(65).fill('ABC')]){
   assert.equal(ask({file:'labels.txt',lines}).success,false);
 }
 assert.ok(ask({file:'labels.txt',lines:['ABC']}).success);
 assert.ok(a.projectTrace.violation||a.projectTrace.incomplete);
 assert.throws(end());
});
test('literal comparison refuses unowned, outside, pending, linked, invalid and unconfirmed files',ctx=>{
 const {s,left,put,ask,end}=textAuthor(ctx);
 const run=(file,more={})=>ask({file,lines:['ok'],...more});
 for(const file of ['labels.txt','source','../source','/text','.git/index'])assert.equal(run(file).success,false);
 put(left,'labels.txt','ok\n');
 assert.equal(run('labels.txt',{path:'source'}).success,false);
 fs.unlinkSync(path.join(left,'labels.txt'));
 fs.symlinkSync(path.join(s.cwd,'source'),path.join(left,'labels.txt'));
 assert.equal(run('labels.txt').success,false);
 fs.unlinkSync(path.join(left,'labels.txt'));
 fs.linkSync(path.join(s.cwd,'source'),path.join(left,'labels.txt'));
 assert.equal(run('labels.txt').success,false);
 fs.unlinkSync(path.join(left,'labels.txt'));
 put(left,'labels.txt',Buffer.from([111,107,10,255]));
 assert.equal(run('labels.txt').success,false);
 put(left,'labels.txt','ok\n'+'a'.repeat(262144));
 assert.equal(run('labels.txt').success,false);
 assert.throws(end());
 const other=textAuthor(ctx,{saved:false});
 other.put(other.left,'labels.txt','ok\n');
 assert.equal(other.ask({file:'labels.txt',lines:['ok']}).success,false);
 assert.throws(other.end());
});
test('line comparison capability is described only for controlled, traced authors before alignment',ctx=>{
 const {s,a,b,t,tools}=textAuthor(ctx);
 const permitted=()=>capabilities(s).textComparison;
 assert.deepEqual(permitted().members,[a.id]);
 assert.equal(permitted().tool,'swarm_check_lines');
 assert.match(permitted().scope,/独立/);
 assert.ok(!tools.available(b).some(x=>x.name===permitted().tool));
 assert.ok(!tools.available(t).some(x=>x.name===permitted().tool));
 s.projectReview.workflow.traceCommands=false;
 assert.equal(permitted(),undefined);assert.ok(!tools.available(a).some(x=>x.name==='swarm_check_lines'));
});

import {compareLines} from '../skills/codex-swarm/scripts/project-proof.mjs';
function copyConfig(ctx){
 const f=setup(ctx,true),{s,a,b,t,put,cwd}=f;
 put(cwd,'source','region: [x.ß+5] — live\r\nnote: 原样  \n');
 const row={member:a.id,source:'source',sourceLine:1,left:'region: ',right:' — live',
    output:'sign.txt',outputLine:2,prefix:'code=',suffix:'!'};
 Object.assign(s,{workspaceOnly:true,routing:{needsReview:true},goal:'Keep the code in sign.txt with code= and !.'});
 s.projectReview={files:['source'],model:'test',controls:s.tasks.map(x=>({member:x.id,read:x===b?[]:['source'],
   write:x===a?['sign.txt']:x===b?['other']:[],checks:[]})),copies:[row],workflow:{
   actors:s.tasks.map(x=>({member:x.id,assignment:x.assignment,after:x.dependencies})),noMail:true,traceCommands:true,
   parallel:[[a.id,b.id]],singlePass:true}};
 return {...f,row};
}
function copyRound(ctx){
 const f=copyConfig(ctx),{s,a,b,left,right,put}=f;
 s.projectStamp=lockProject(s);
 const files=projectSources(s);
 function start(x,dir){
  Object.assign(x,{turn:'main-'+x.id,status:'running'});
  const registry=registryEvidence(s,x);
  prepareTrace(x,dir,files,{owner:x.id,cwdConfirmed:true,networkAccess:false,approval:'never',profile:'isolated',
    registry,workspaceId:registry.workspaceId,initialOutputs:outputInventory(s,x,dir)});
  traceProject(s,x,'turn/started',{turnId:x.turn},1);
  return JSON.parse(recordRead(s,x,files));
 }
 const input=start(a,left),other=start(b,right);
 const validate=()=>verifyControl(s,a,proof(s,a),['sign.txt'],files);
 const finish=()=>traceProject(s,a,'turn/completed',{turn:{id:a.turn,status:'completed'}},9);
 return {...f,files,input,other,validate,finish};
}
test('source-bound literal copies pin punctuation and position even without voluntary self-checks',ctx=>{
 const {s,a,b,left,put,input,other,finish,validate}=copyRound(ctx);
 assert.equal(input.length,1);
 assert.deepEqual(input[0].outputCopies,[{file:'sign.txt',position:2,text:'code=[x.ß+5]!'}]);
 assert.deepEqual(other,[]);
 assert.equal(capabilities(s).materials.find(r=>r.member===b.id).copies,undefined);
 assert.doesNotMatch(JSON.stringify(a.projectTrace),/x\.ß|region:/);
 put(left,'sign.txt','Name\ncode=x.ß+5!\n');finish();
 assert.throws(validate,/原件复制/);
 put(left,'sign.txt','code=[x.ß+5]!\nName\n');assert.throws(validate,/原件复制/);
 put(left,'sign.txt','Name\r\ncode=[x.ß+5]!\r\n');validate();
 put(left,'sign.txt','Name\ncode=[x.ß+5]! \n');assert.throws(validate,/原件复制/);
});
test('matching an author guess never substitutes for the original literal',ctx=>{
 const {s,a,files,left,put}=copyRound(ctx);
 put(left,'sign.txt','Name\ncode=x.ß+5!\n');
 assert.throws(()=>compareLines(s,a,files,{file:'sign.txt',lines:['code=x.ß+5!']}),/原件复制/);
});
test('source-bound copies are a restriction with no added read, write, role, path or evaluator authority',ctx=>{
 const {s}=copyConfig(ctx);
 assert.ok(lockProject(s));
 for(const change of [v=>v.copies=[],v=>v.copies.push({...v.copies[0]}),
  v=>v.workflow.traceCommands=false,v=>v.controls[0].read=[],v=>v.copies[0].member='v',
  v=>v.copies[0].output='other',v=>v.copies[0].source='../source',v=>v.copies[0].sourceLine=3,
  v=>v.copies[0].left='not present',v=>v.copies[0].right='region',v=>v.copies[0].left=' ',
  v=>v.copies[0].outputLine=0,v=>v.copies[0].suffix='\n',v=>v.copies[0].match='.*']){
  const x=structuredClone(s);change(x.projectReview);assert.throws(()=>lockProject(x),String(change));
 }
 assert.throws(()=>lockProject({...s,workspaceOnly:false}));
});
test('copy selectors preserve significant trailing spaces and never trim, evaluate or merge lines',ctx=>{
 const {s,a,row,left,put}=copyConfig(ctx);
 Object.assign(row,{sourceLine:2,left:'note: ',right:'',prefix:'',suffix:''});
 s.projectStamp=lockProject(s);
 const files=projectSources(s);
 Object.assign(a,{turn:'t',status:'running'});
 prepareTrace(a,left,files,{});
 traceProject(s,a,'turn/started',{turnId:a.turn},1);
 const input=JSON.parse(recordRead(s,a,files));
 assert.equal(input[0].outputCopies[0].text,'原样  ');
 assert.equal(input[0].outputCopies[0].position,2);
});
test('a repairing author can verify a newly created prior output only with the original sealed owner receipt',async ctx=>{
 const {matchLines}=await import('../skills/codex-swarm/scripts/output-lines.mjs');
 const {stamp}=await import('../skills/codex-swarm/scripts/project-policy.mjs');
 const {s,a,left,put}=copyRound(ctx);
 const c=s.projectReview.controls[0],args={file:'sign.txt',lines:['sample']};
 put(left,args.file,'sample\n');
 s.projectReview.workflow.singlePass=false;
 const prior=structuredClone(a.projectTrace.policy);
 a.projectTrace.policy.initialOutputs[0].state='file';
 const priorId='first';
 const change={owner:a.id,before:[{id:a.id,turn:priorId,receipt:{owner:{member:a.id,files:[args.file]},
   runtime:{turn:priorId,member:a.id,policy:prior}}}]};
 const run=()=>matchLines(s,a,c,left,args,{changed:[args.file]});
 assert.throws(run);
 change.seal=stamp([s.contractVersion,s.projectStamp,change]);
 s.projectAudit={corrections:[change]};
 assert.deepEqual(run().positions,[1]);
 s.projectReview.workflow.singlePass=true;assert.throws(run);s.projectReview.workflow.singlePass=false;
 change.before[0].receipt.runtime.policy.workspaceId='somewhere-else';
 assert.throws(run);
});
test('source copies reject invalid UTF-16 without depending on optional Node string methods',ctx=>{
 const {row,s}=copyConfig(ctx);
 row.prefix='\ud800';
 assert.throws(()=>lockProject(s),/原件复制/);
});
