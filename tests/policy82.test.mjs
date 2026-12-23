import assert from 'node:assert/strict';
import {test} from 'node:test';
import {facts,stageGate,policy,impacted,recovery,automatic,observations} from '../skills/codex-swarm/scripts/project-policy.mjs';
import {prepareTrace,traceProject,boundary,stageTransfer,proof} from '../skills/codex-swarm/scripts/project-proof.mjs';
const fixture=()=>{
 const actors=['one','two','judge'].map((member,i)=>({member,assignment:i===2?'verifier':'worker',after:i===2?['one','two']:[]}));
 const workflow={actors,singlePass:true,noMail:true,traceCommands:false,parallel:[['one','two']]};
 const tasks=actors.map(({member:id,assignment,after},i)=>({id,assignment,dependencies:[...after],thread:id,turn:id,model:'m',effectiveModel:'m',status:'done',
   projectTrace:{turn:id,policy:{profile:'x'},start:i===2?10:1,end:i===2?12:8},
   verdict:i===2?{turn:id,kind:'pass',evidence:[{kind:'pass'}]}:undefined}));
 const history=['discover','align','final'].map((stage,i)=>({stage,turn:stage,thread:stage,outcome:['align','working','passed'][i]}));
 return {tasks,projectReview:{workflow,controls:actors.map(a=>({member:a.member,checks:[],read:[],write:[]}))},projectAudit:{history,alignment:{hold:[],issues:[]}}};
};
test('contract binds the actual actor, handoffs, review evidence, concurrency and no-mail rule',()=>{
 const s=fixture();assert.equal(facts(s).overlaps[0].ms,7);
 for(const edit of [s=>s.tasks.push({}),s=>s.tasks[2].dependencies.pop(),s=>s.tasks[0].assignment='verifier',s=>s.messages=[{}],
   s=>s.tasks[0].projectTrace.end=11,s=>s.tasks[0].projectTrace.end=1,s=>s.tasks[2].verdict.evidence=[],s=>s.tasks[1].thread='one',s=>s.tasks[2].reviewAttempts=[{}]]){
   const changed=fixture();edit(changed);assert.throws(()=>facts(changed));
 }
});
test('unplanned extra stages, forged answers and reused sessions cannot authorize',()=>{
 const s=fixture(),a=s.projectAudit;
 stageGate(s,a);a.history.splice(1,0,{stage:'relocate',turn:'x',thread:'y'});
 assert.throws(()=>stageGate(s,a));a.history[1].stage='align';
 a.answers={x:'north'};a.confirmation={answers:{x:'south'}};a.history[1].outcome='clarify';
 assert.throws(()=>stageGate(s,a));a.confirmation.answers.x='north';stageGate(s,a);
 a.history[1].thread='align';assert.throws(()=>stageGate(s,a));
});
test('unaffected rows survive, downstream and changed roles never inherit them',()=>{
 const s=fixture(),a=s.projectAudit;
 a.alignment.hold=['one'];a.alignment.rows=s.tasks.map(t=>({id:t.id,owners:[t.id],status:'covered'}));a.reading={checks:a.alignment.rows};
 assert.deepEqual(impacted(s,a).ids,['one','judge']);
 a.amendments=[{member:'two'}];assert.equal(impacted(s,a).keep.length,0);
});
test('recovery obeys the strict workflow and cannot replay disputed operations',()=>{
 const s=fixture(),t=s.tasks[2];t.verdict={kind:'blocked',correctedProbe:{}};
 assert.equal(automatic(s,t,'review-script'),false);assert.equal(recovery(s,'relocate').action,'stop');
 s.projectReview.workflow.singlePass=false;assert.ok(automatic(s,t,'review-script'));
 t.operationConflict=true;assert.equal(automatic(s,t,'review-script'),false);
 assert.equal(recovery(s,'relocate').action,'repair-source');
});
test('raw steps are ephemeral and rejected on stale, foreign or lost observations',()=>{
 const s=fixture(),t=s.tasks[0];s.projectReview.workflow.traceCommands=true;
 prepareTrace(t,'/test',[],{profile:'x'});
 const item={type:'commandExecution',command:'echo 173',cwd:'/test',id:'cmd',status:'completed',exitCode:0,aggregatedOutput:'173'};
 for(const method of ['turn/started','item/started','item/completed','turn/completed'])
   traceProject(s,t,method,{turnId:t.turn,turn:{status:'completed'},item},1);
 assert.equal(observations(s,t)[0].output,'173');assert.ok(!JSON.stringify(t).includes('echo 173'));
 assert.throws(()=>observations(s,structuredClone(t)));t.turn='another';assert.throws(()=>observations(s,t));
});
test('node entry resolution keeps parent denied and isolated scratch intact',()=>{
 const s=fixture();s.cwd='/app';s.runDir='/app/work/run';s.projectReview.controls[2].checks=['node smoke.cjs'];
 const cfg=boundary(s,s.tasks[2],s.runDir+'/snapshot',{shell_environment_policy:{set:{TMPDIR:'/scratch'}}});
 assert.equal(cfg.permissions[cfg.default_permissions].filesystem['/app/work'],'none');
 assert.equal(cfg.shell_environment_policy.set.TMPDIR,'/scratch');assert.match(cfg.shell_environment_policy.set.NODE_OPTIONS,/--preserve-symlinks-main/);
 assert.throws(()=>policy({...s,projectReview:{...s.projectReview,workflow:{}}}));
});
import {ProjectReview,authorizeProject} from '../skills/codex-swarm/scripts/project-review.mjs';
import {admit,lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {EventEmitter} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('strict workflow rechecks verdict, stage chain and receipts even after serialization',async ctx=>{
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'swarm-policy-')));
 ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
 writeFileSync(join(cwd,'note.txt'),'text');
 const s=fixture();delete s.projectAudit;
 Object.assign(s,{cwd,goal:'Verify entries',mode:'read-only',connection:'ready',messages:[],turnsUsed:0,
   routing:{needsReview:true,selected:'swarm'},planner:{status:'done'}});
 Object.assign(s.projectReview,{files:['note.txt'],model:'m'});
 s.projectReview.workflow.traceCommands=true;
 s.taskContract=lockContract(s.goal,{items:[{id:'req1',kind:'question',member:'one',quote:s.goal}]}); Object.assign(s,admit(s,s.goal));
 for(const t of s.tasks){
   t.result='confirmed';if(t.verdict){t.checkKind='independent';t.checkEvidence={commands:[{id:'op',status:'completed',exitCode:0}]};}
   const step={id:'op',type:'commandExecution',command:'printf sample',cwd,status:'completed',exitCode:0,aggregatedOutput:'sample'};
   prepareTrace(t,cwd,[],{profile:'confirmed',owner:t.id,networkAccess:false,approval:'never',cwdConfirmed:true});
   if(t.dependencies.length){
     const sources=s.tasks.slice(0,2);
     const reports=sources.map(x=>({member:x.id,text:x.id+' '+x.result}));
     const data={upstream:sources.map(x=>proof(s,x)),steps:sources.flatMap(x=>observations(s,x))};
     const context={text:'\n'+JSON.stringify(data),data};
     const input=[{type:'text',text:reports.map(x=>x.text).join('\n')+context.text}];
     stageTransfer(s,t,input,context,reports,'turn/start');
   }
   let at=t.assignment==='worker'?1:6;
   for(const method of ['turn/started','item/started','item/completed','turn/completed'])
     traceProject(s,t,method,{turnId:t.turn,turn:{status:'completed'},item:step},at++);
 }
 const calls=[],api=new EventEmitter();
 api.call=async(method,p)=>{
   if(method==='thread/start')return {thread:{id:'r'+calls.length},model:'m'};
   const payload=JSON.parse(p.input[0].text.split('\n').at(-1));calls.push(payload);
   const result=[{decisions:[],checks:[{ref:'r1',subject:'member',support:{clauses:[],excerpts:[]},type:'explicit',need:'verify',test:'verify'}],impact:'all'},
    {rows:[{id:'p1',owners:['one','two','judge'],runtime:[],status:'covered',reason:'all'}],interfaces:'matched'},
    {rows:[{id:'p1',kind:'pass',reason:'verified',citation:payload.evidence?.['result/one'][0][0]}],overall:'pass',counterexample:'absent',consistency:'ok',summary:'confirmed'}][calls.length-1];
   const turn={id:'t'+calls.length,status:'completed'};
   api.emit('notice','item/completed',{threadId:p.threadId,turnId:turn.id,item:{type:'agentMessage',phase:'final_answer',text:JSON.stringify(result)}});
   api.emit('notice','turn/completed',{threadId:p.threadId,turn});
   return {turn};
 };
 const pr=new ProjectReview({s,api,usage:{start(){}},model:x=>x,effort:()=>'high',dispatch:{available:()=>12},mailroom:{jobs:new Map()},changed(){},checkpoint:()=>true,tick(){}});
 for(let i=0;i<3;i++){pr.advance();await pr.inflight;}
 assert.equal(s.projectAudit.state,'passed',s.projectAudit.error);
 assert.equal(calls[2].observedSteps.length,3);
 assert.equal(calls[2].files[0].bytes,4);
 assert.equal(calls[2].files[0].text,'text');
 assert.deepEqual(calls[2].files[0].readBy,[]);
 assert.equal(JSON.parse(calls[2].evidence['runtime/judge'].map(x=>x[1]).join('')).handoff.stepCount,2);
 assert.equal(s.projectAudit.final.rows[0].quote,'confirmed');
 assert.equal(s.projectAudit.final.rows[0].source,'result/one');
 assert.ok(!JSON.stringify(s).includes('printf sample'));
 const restored=JSON.parse(JSON.stringify(s));assert.equal(authorizeProject(restored),true);
 for(const edit of [x=>x.projectAudit.selection.rows[0].citation='none',x=>x.projectAudit.final.rows[0].kind='blocked',x=>x.projectAudit.history.pop(),x=>x.tasks[0].projectTrace.steps[0].hash='changed']){
  const changed=structuredClone(restored);edit(changed);assert.throws(()=>authorizeProject(changed));
 }
});

test('single-pass audit cannot reuse a planner or worker session or turn',()=>{
 for(const key of ['thread','turn'])for(const stage of ['discover','align','final']){
  const s=fixture(),a=s.projectAudit;
  s.planner={thread:'planner-thread',turn:'planner-turn'};
  stageGate(s,a);
  const row=a.history.find(h=>h.stage===stage);
  row[key]=s.tasks[0][key];
  assert.throws(()=>stageGate(s,a),/复用/);
  row[key]=s.planner[key];
  assert.throws(()=>stageGate(s,a),/复用/);
 }
});

test('release requires distinct physical registration and execution identities, with a shared read-only source allowed',()=>{
 const s=fixture();
 for(const t of s.tasks.slice(0,2)){
  t.workspace='worktree';
  t.projectTrace.policy.registry={owner:t.id,sourceId:'source',directoryId:'git-'+t.id,workspaceId:'cwd-'+t.id};
 }
 assert.equal(facts(s).registries.length,2);
 for(const prop of ['directoryId','workspaceId']){
  const copy=structuredClone(s),[a,b]=copy.tasks;
  a.projectTrace.policy.registry[prop]=b.projectTrace.policy.registry[prop];
  assert.throws(()=>facts(copy),/复用/);
 }
 s.tasks[1].projectTrace.policy.registry.directoryId='source';
 assert.throws(()=>facts(s),/复用/);
});

import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {lockProject} from '../skills/codex-swarm/scripts/project-review.mjs';
function finishWorker({codes,state='working',strict=true}){
 const s=fixture(),t=s.tasks[0];
 Object.assign(s,{cwd:process.cwd(),goal:'Check the sums',mode:'read-only',connection:'ready',messages:[],
   turnsUsed:2,routing:{needsReview:true},planner:{id:'plan',status:'done',dependencies:[],events:[]},paused:true});
 Object.assign(s.projectReview,{files:['package.json'],model:'m'});
 Object.assign(s.projectReview.workflow,{traceCommands:true,singlePass:strict});
 s.projectStamp=lockProject(s);
 s.projectAudit={state,history:[],environment:{}};
 for(const task of s.tasks)Object.assign(task,{status:'queued',events:[],workspace:'read-only'});
 Object.assign(t,{status:'running',result:'submitted'});
 const host=new Swarm(new EventEmitter(),s,()=>true);
 let routed=false;
 host.routeResult=()=>{routed=true;};
 prepareTrace(t,s.cwd,[],{profile:'confirmed',owner:t.id,networkAccess:false,approval:'never',cwdConfirmed:true});
 const turn={id:t.turn,status:'completed'};
 traceProject(s,t,'turn/started',{turn},1);
 for(const [i,exitCode] of codes.entries()){
   const item={id:'cmd'+i,type:'commandExecution',cwd:s.cwd,command:'printf private',exitCode,
     status:exitCode?'failed':'completed',aggregatedOutput:exitCode?'AssertionError: private':'valid'};
   for(const method of ['item/started','item/completed'])host.notice(method,{threadId:t.thread,turnId:turn.id,item});
 }
 host.notice('turn/completed',{threadId:t.thread,turn});
 return {s,t,host,routed};
}
test('a failing operation prevents a done event and automatic handoff even before the next tick',()=>{
 for(const state of ['working','clarify']){
  const {s,t,host,routed}=finishWorker({codes:[1,0],state});
  assert.equal(t.status,'failed');assert.equal(t.result,'submitted');assert.equal(routed,false);
  assert.equal(s.timeline.at(-1).kind,'failed');
  assert.match(t.error,/第 1 项.*退出码 1/);assert.doesNotMatch(t.error,/private/);
  assert.equal(host.project.advance(),false);assert.equal(s.projectAudit.state,'blocked');
  assert.equal(s.projectAudit.error,t.error);assert.equal(s.turnsUsed,2);
 }
});
test('a strict worker needs the same live evidence as the project, while ordinary review stays deferred',()=>{
 const ok=finishWorker({codes:[0]});
 assert.equal(ok.t.status,'done',ok.t.error);assert.equal(ok.routed,true);
 const missing=finishWorker({codes:[]});
 assert.equal(missing.t.status,'failed');assert.match(missing.t.error,/操作/);
 const ordinary=finishWorker({codes:[1],strict:false});
 assert.equal(ordinary.t.status,'done');assert.equal(ordinary.routed,true);
});
