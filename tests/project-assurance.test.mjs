import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import * as review from '../skills/codex-swarm/scripts/project-review.mjs';
import * as evidence from '../skills/codex-swarm/scripts/project-proof.mjs';
import {WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
const model='test';
function setup(ctx,controlled=false){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'evidence-')));
 ctx.after(()=>rmSync(cwd,{force:true,recursive:true}));
 writeFileSync(join(cwd,'north.txt'),'North 12\n');writeFileSync(join(cwd,'south.txt'),'South 7\n');
 const s={cwd,mode:'workspace-write',connection:'ready',goal:controlled?'Compare using node run.js':'Compare the districts.',version:3,turnsUsed:0,planRepairLimit:2,
   projectReview:{model,files:['north.txt','south.txt']},routing:{selected:'swarm',needsReview:true},messages:[],tasks:[]};
 if(controlled)s.projectReview.controls=['red','blue','check'].map((member,i)=>({member,read:i===0?['north.txt']:['south.txt'],write:[],checks:i===2?['node run.js']:[]}));
 Object.assign(s,admit(s,s.goal));
 s.planner={id:'@plan',status:'done'};
 s.tasks=['red','blue','check'].map((id,i)=>({id,assignment:i===2?'verifier':'worker',workspace:'read-only',status:'queued',model,effort:'high',instruction:'old '+id,dependencies:i===2?['red','blue']:[]}));
 return s;
}
const reason='Assigned to original role.';
const binding=(id,owners,status)=>({id,owners,status,reason});
const waiting=[binding('p1',['red'],'gap'),binding('p2',['red'],'ask')];
const check={type:'explicit',ref:'r1',source:'r1',first:1,last:1,need:'Compare',test:'verify result'};
const amb={...check,type:'ambiguity',need:'Which boundary?'};
function host(s,answers){
 const api=new EventEmitter(),calls=[];
 const h={s,api,checkpoint:()=>true,tick(){},changed(){},model:x=>x,effort:()=>'high',dispatch:{available:()=>12-s.turnsUsed},mailroom:{jobs:new Map()},usage:{start(){}}};
 api.call=async(m,p)=>{
  if(m==='thread/start')return {thread:{id:'thread'+calls.length},model};
  const value=answers.shift(),turn={id:'turn'+calls.length,status:'completed'};
  calls.push(JSON.parse(p.input[0].text.split('\n').at(-1)));
  api.emit('notice','item/completed',{threadId:p.threadId,turnId:turn.id,item:{type:'agentMessage',phase:'final_answer',text:JSON.stringify(value)}});
  api.emit('notice','turn/completed',{threadId:p.threadId,turn});
  return {turn};
 };
 const pr=new review.ProjectReview(h);
 const step=async()=>{pr.advance();await pr.inflight};
 return {pr,step,calls,h};
}
test('a real ambiguity and a simultaneous plan gap leave the independent job free; answering does not count as fixing the gap',async ctx=>{
 const s=setup(ctx),{step,pr,calls}=host(s,[{checks:[check,amb],impact:'red'}, {rows:waiting,interfaces:'separate'}, {rows:[waiting[0],binding('p2',['red'],'covered')],interfaces:'independent'},
 {changes:[{member:'red',instruction:'Compare the confirmed district only.',issues:['p1']}]},
 {rows:waiting.map(x=>({...x,status:'covered'})),interfaces:'verified again'}]);
 await step();await step();
 assert.equal(s.projectAudit.state,'clarify');assert.equal(pr.held('blue'),false);assert.ok(pr.held('check'));
 Object.assign(s.tasks[1],{turn:'unchanged',status:'done',result:'seven'});
 assert.throws(()=>pr.answer({version:2,answers:{p2:'latest'}}));
 pr.answer({version:3,answers:{p2:'latest'}});
 await step();assert.equal(s.projectAudit.state,'replan');
 await step();assert.equal(s.projectAudit.state,'align');
 assert.equal(pr.advance(),false);await pr.inflight;
 assert.equal(s.projectAudit.state,'working',s.projectAudit.error);
 assert.equal(calls.at(-1).tasks[0].instruction,'Compare the confirmed district only.');
 assert.match(review.projectContext(s,s.tasks[0]),/latest/);
 assert.equal(s.tasks[1].turn,'unchanged');assert.equal(s.tasks[1].result,'seven');
 assert.equal(s.turnsUsed,5);
});
test('repair proposals cannot grant writes, modify unaffected work, omit a gap, or exceed budget',async ctx=>{
 for(const changes of [[{member:'red',instruction:'bad',issues:['p1'],workspace:'inherit'}],[{member:'blue',instruction:'bad',issues:['p1']}],[]]){
  const s=setup(ctx),before=JSON.stringify(s.tasks);
  const {step}=host(s,[{checks:[check],impact:'red'},{rows:[waiting[0]],interfaces:'gap'},{changes}]);
  await step();await step();assert.equal(s.projectAudit.state,'replan');await step();
  assert.equal(s.projectAudit.state,'blocked');assert.equal(JSON.stringify(s.tasks),before);
 }
 const s=setup(ctx),{step,h}=host(s,[{checks:[check],impact:'red'},{rows:[waiting[0]],interfaces:'gap'}]);
 await step();await step();h.dispatch.available=()=>2;await step();
 assert.equal(s.projectAudit.state,'blocked');assert.equal(s.turnsUsed,2);
});
test('a correction is not an approval and cannot spin on an identical gap',async ctx=>{
 const s=setup(ctx),gap={rows:[waiting[0]],interfaces:'gap'};
 const {step}=host(s,[{checks:[check],impact:'red'},gap,{changes:[{member:'red',instruction:'adjusted',issues:['p1']}]},gap]);
 for(let i=0;i<5;i++)await step();
 assert.equal(s.projectAudit.state,'blocked');assert.equal(s.turnsUsed,4);
});
test('bad source ranges require independent relocation, never copying an invalid quote or changing the check',async ctx=>{
 const s=setup(ctx),{step}=host(s,[{checks:[check,{...check,need:'condition',type:'necessary',source:'f1',last:45}],impact:'red'},
   {locations:[{index:1,source:'f1',first:1,last:1}]}]);
 await step();assert.equal(s.projectAudit.state,'relocate');await step();
 assert.equal(s.projectAudit.state,'align');assert.equal(s.projectAudit.reading.checks[1].quote,'North 12');
 assert.equal(s.projectAudit.reading.checks[1].need,'condition');
});
test('only a confirmed turn can request assigned immutable inputs; no other role or changed source can be read',ctx=>{
 const s=setup(ctx,true),t=s.tasks[0],writes=[];
 t.status='running';t.turn='active';t.thread='thread';
 const h={s,all:()=>s.tasks,mailroom:{jobs:new Map(),activeTurn:t=>t},api:{write:x=>writes.push(x)},changed(){},checkpoint:()=>true};
 const tools=new WorkerTools(h);
 evidence.prepareTrace(t,s.cwd,review.projectSources(s));
 evidence.traceProject(s,t,'turn/started',{turn:{id:t.turn}},1);
 function req(turnId,args={}){
  const handled=tools.request({method:'item/tool/call',id:2,params:{threadId:t.thread,turnId,tool:'swarm_originals',arguments:args}});
  assert.ok(handled);return writes.pop().result;
 }
 assert.equal(req('late').success,false);assert.equal(req('active',{file:'south.txt'}).success,false);
 assert.deepEqual(t.projectTrace.reads,[]);
 const res=req('active');assert.equal(res.success,true);
 assert.match(JSON.stringify(res),/North 12/);assert.doesNotMatch(JSON.stringify(res),/South 7/);
 assert.deepEqual(t.projectTrace.reads,['north.txt']);
 assert.doesNotMatch(JSON.stringify(t.projectTrace),/North 12|south.txt/);
 writeFileSync(join(s.cwd,'north.txt'),'changed');assert.equal(req('active').success,false);
});
test('observed confinement and exact checks are verified, never inferred from requested sandbox or command substrings',ctx=>{
 const s=setup(ctx,true),t=s.tasks[2],cfg={cwd:s.cwd,approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}};
 t.turn='check-turn';t.status='running';
 assert.throws(()=>evidence.confirmPolicy(s,t,s.cwd,{...cfg,sandbox:{...cfg.sandbox,networkAccess:true}}));
 assert.throws(()=>evidence.confirmPolicy(s,t,s.cwd,{...cfg,cwd:'/other'}));
 const scope=evidence.confirmPolicy(s,t,s.cwd,cfg);
 evidence.prepareTrace(t,s.cwd,review.projectSources(s),scope);
 evidence.traceProject(s,t,'turn/started',{turn:{id:t.turn}},5);
 for(const [i,cmd]of ['node run.js && echo SECRET','node run.js'].entries()){
  const item={type:'commandExecution',id:'op'+i,cwd:s.cwd,command:cmd,aggregatedOutput:'private'};
  for(const method of ['item/started','item/completed'])evidence.traceProject(s,t,method,{turnId:t.turn,item:{...item,status:'completed',exitCode:0}},6+i);
 }
 evidence.traceProject(s,t,'turn/completed',{turn:{id:t.turn,status:'completed'}},9);
 const p=evidence.proof(s,t);
 assert.equal(p.policy.networkAccess,false);assert.deepEqual(p.executed,['node run.js']);
 assert.doesNotMatch(JSON.stringify(p),/SECRET|private|Users/);
});
test('review gets observed upstream runtime and evidence only after registration; missing reads fail before a new paid global turn',ctx=>{
 const s=setup(ctx,true);
 const c=check;
 s.projectAudit={state:'working',answers:{},history:[],reading:{checks:[{...c,id:'p1'}]},alignment:{rows:[binding('p1',['red'],'covered')],hold:[],issues:[]}};
 for(const t of s.tasks){
   t.turn=t.id;t.status='done';t.result='7';t.effectiveModel='test';
   t.projectTrace={turn:t.turn,start:4,end:10,commands:0,reads:[],executed:[],policy:{cwdConfirmed:true,workspaceId:'here',networkAccess:false,approval:'never',owner:t.id}};
 }
 const inputs=review.projectContext(s,s.tasks[2]);
 assert.match(inputs,/"workspaceId":"here"/);
 assert.doesNotMatch(inputs,/North 12/);
 const {pr}=host(s,[]);pr.advance();
 assert.equal(s.projectAudit.state,'blocked');
 assert.match(s.projectAudit.error,/读取/);assert.equal(s.turnsUsed,0);
});
test('scope checks reject aliases, duplicate outputs, unassigned roles and a command not in the original request',ctx=>{
 const s=setup(ctx,true);
 for(const bad of [['read',['../outside']],['write',['../outside']],['checks',['python dangerous.py']]]){
  const next=structuredClone(s);next.projectReview.controls[0][bad[0]]=bad[1];
  assert.throws(()=>review.lockProject(next));
 }
 const duplicate=structuredClone(s);
 duplicate.projectReview.controls[0].write=['out'];
 duplicate.projectReview.controls[1].write=['OUT'];
 assert.throws(()=>review.lockProject(duplicate));
 s.projectReview.controls.pop();assert.throws(()=>evidence.controls(s,true));
});
test('an observed read cannot be reassigned to a different actor, version, turn or digest even with a plausible filename',ctx=>{
 const s=setup(ctx,true),t=s.tasks[0];t.turn='current';t.status='running';
 const policy=evidence.confirmPolicy(s,t,s.cwd,{cwd:s.cwd,approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}});
 evidence.prepareTrace(t,s.cwd,review.projectSources(s),policy);
 evidence.traceProject(s,t,'turn/started',{turn:{id:t.turn}},1);
 evidence.recordRead(s,t,review.projectSources(s));
 evidence.traceProject(s,t,'turn/completed',{turn:{id:t.turn,status:'completed'}},10);
 const seen=evidence.proof(s,t);evidence.verifyControl(s,t,seen,[],review.projectSources(s));
 for(const edit of [{member:'peer'},{turn:'obsolete'},{stamp:'wrong'},{files:[{file:'north.txt',sha256:'false',bytes:9}]}]){
   assert.throws(()=>evidence.verifyControl(s,t,{...seen,sourceReceipt:{...seen.sourceReceipt,...edit}},[],review.projectSources(s)));
 }
 assert.throws(()=>evidence.verifyControl(s,t,seen,['outside'],review.projectSources(s)));
});
test('matching command text is insufficient when a worker writes in the wrong checkout or the service has extra roots',ctx=>{
 const s=setup(ctx,true),t=s.tasks[0];
 t.workspace='worktree';
 const sandbox={type:'workspaceWrite',networkAccess:false,writableRoots:[],excludeTmpdirEnvVar:true,excludeSlashTmp:true};
 const reply={cwd:s.cwd,approvalPolicy:'never',sandbox};
 assert.throws(()=>evidence.confirmPolicy(s,t,s.cwd,reply));
 t.worktree={path:s.cwd,base:'empty'};
 assert.throws(()=>evidence.confirmPolicy(s,t,s.cwd,{...reply,sandbox:{...sandbox,writableRoots:['/tmp']}}));
});
test('scope obligations and frozen fact versions cannot be silently omitted in the final packet',async ctx=>{
 const s=setup(ctx,true);
 const {step}=host(s,[{checks:[check],impact:'audit'},{rows:[binding('p1',['red'],'covered')],interfaces:'none'}]);
 await step();await step();
 assert.equal(s.projectAudit.state,'working');
 s.projectReview.controls[0].read=[];
 await step();
 assert.equal(s.projectAudit.state,'blocked');
});

function readMeasured(ctx,text){
 const s=setup(ctx,true),t=s.tasks[0];
 s.projectReview.workflow={actors:s.tasks.map(x=>({member:x.id,after:x.dependencies,assignment:x.assignment})),
   parallel:[],traceCommands:false,singlePass:true,noMail:true};
 writeFileSync(join(s.cwd,'north.txt'),text);
 delete s.projectStamp;s.projectStamp=review.lockProject(s);
 t.turn='read';t.status='running';
 const policy=evidence.confirmPolicy(s,t,s.cwd,{cwd:s.cwd,approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}});
 const originals=review.projectSources(s);
 evidence.prepareTrace(t,s.cwd,originals,policy);
 evidence.traceProject(s,t,'turn/started',{turn:{id:t.turn}},1);
 const rows=JSON.parse(evidence.recordRead(s,t,originals));
 evidence.traceProject(s,t,'turn/completed',{turn:{id:t.turn,status:'completed'}},5);
 const seen=evidence.proof(s,t);
 evidence.verifyControl(s,t,seen,[],originals);
 return {rows,seen,validate:()=>evidence.verifyControl(s,t,seen,[],originals)};
}
test('measured physical lines distinguish record syntax, line endings and UTF-8 bytes without exposing peers',ctx=>{
 for(const [text,n] of [['',0],['\n',1],['a\r\n\r\nb',3],['a\rb\r',2],['id,value\n1,"北\n区"\n',3]]){
   const {rows,seen,validate}=readMeasured(ctx,text);
   assert.deepEqual(rows,[{file:'north.txt',text,bytes:Buffer.byteLength(text),physicalLines:n}]);
   const file=seen.sourceReceipt.files[0];
   assert.equal(file.physicalLines,n);assert.equal(file.bytes,Buffer.byteLength(text));
   assert.doesNotMatch(JSON.stringify(seen.sourceReceipt),/区|south/);
   file.physicalLines++;
   assert.throws(validate,/原件读取回执/);
 }
});
test('optional size hints must never displace an otherwise valid complete original at the byte limit',ctx=>{
 const text='"'.repeat(131050);
 const {rows,seen}=readMeasured(ctx,text);
 assert.equal(rows[0].text,text);
 assert.equal(seen.sourceReceipt.files[0].physicalLines,1);
 assert.ok(Buffer.byteLength(JSON.stringify(rows))<=256*1024);
});

function governed(ctx,kinds,options={}){
 const s=setup(ctx);
 s.maxReworks=options.cap??2;s.turnBudget=12;
 const [red,blue,check]=s.tasks;
 check.checkKind='independent';
 if(options.branch){
  s.tasks.push({...check,id:'second',dependencies:['red']},{...check,id:'unrelated',dependencies:['blue']});
 }
 s.projectReview.controls=s.tasks.map(t=>({member:t.id,read:[],write:[],checks:[]}));
 s.projectReview.workflow={actors:s.tasks.map(t=>({member:t.id,assignment:t.assignment,after:t.dependencies})),
  traceCommands:true,noMail:true,singlePass:!!options.strict,parallel:[]};
 s.projectStamp=review.lockProject(s);
 s.projectAudit={state:'working',answers:{},history:[],reading:{checks:[{id:'p1',type:'explicit',ref:'r1',quote:s.goal,need:'compare',test:'compare',subject:'delivery'}],impact:'none'},
   alignment:{rows:[binding('p1',['red'],'covered')],issues:[],hold:[],interfaces:'none'}};
 const h=host(s,[]),api=h.h.api;
 h.h.busy=()=>false;h.h.record=()=>{};h.h.log=()=>{};
 h.h.dispatch.available=()=>s.turnBudget-s.turnsUsed;
 h.h.resetTurn=t=>{for(const key of ['projectTrace','verdict','checkEvidence'])delete t[key];Object.assign(t,{status:'queued',thread:null,turn:null,result:''});};
 let now=100;
 function complete(t,label,value){
   Object.assign(t,{thread:'local-'+label,turn:'turn-'+label,status:'done',result:value,effectiveModel:model});
   const privilege={cwdConfirmed:true,profile:'private',owner:t.id,networkAccess:false,approval:'never'};
   evidence.prepareTrace(t,s.cwd,review.projectSources(s),privilege);
   if(t.dependencies.length){
    const context=review.projectInput(s,t);
    const reports=t.dependencies.map(id=>({member:id,text:s.tasks.find(x=>x.id===id).result}));
    evidence.stageTransfer(s,t,[{type:'text',text:reports.map(x=>x.text).join(' ')+context.text}],context,reports,'turn/start');
   }
   const event=(m,item)=>evidence.traceProject(s,t,m,{turnId:t.turn,turn:{id:t.turn,status:'completed'},item},now++);
   event('turn/started');
   const cmd={type:'commandExecution',id:'op-'+label,cwd:s.cwd,command:'node --version'};
   event('item/started',cmd);event('item/completed',{...cmd,status:'completed',exitCode:0,aggregatedOutput:'v22'});
   event('turn/completed');
   if(t.checkKind){
    t.checkEvidence={commands:[]};
    t.verdict={kind:'pass',execution:'done',turn:t.turn,evidence:[{kind:'pass'}]};
   }
 }
 for(const t of s.tasks)complete(t,t.id,'initial '+t.id);
 api.call=async(m,p)=>{
   const i=h.calls.length;
   if(m==='thread/start')return {thread:{id:'review-'+i},model};
   const input=JSON.parse(p.input[0].text.split('\n').at(-1));h.calls.push(input);
   const k=kinds[i]||'pass',kind=k==='missing'?'return':k;
   const v={rows:[{id:'p1',kind,citation:k==='missing'?'none':input.evidence['result/red'][0][0],reason:'verified source '+i}],
     overall:kind,summary:'assessment '+i,counterexample:'checked actual case',consistency:'independently recomputed'};
   const turn={id:'project-'+i,status:'completed'};
   api.emit('notice','item/completed',{threadId:p.threadId,turnId:turn.id,item:{type:'agentMessage',phase:'final_answer',text:JSON.stringify(v)}});
   api.emit('notice','turn/completed',{threadId:p.threadId,turn});return {turn};
 };
 return {...h,s,red,blue,check,complete};
}
test('a contested final is judged independently against unchanged original records',async ctx=>{
 const {step,s,calls}=governed(ctx,['return','pass']);
 await step();
 assert.equal(s.projectAudit.state,'final',s.projectAudit.error);
 assert.equal(s.projectAudit.history.length,1);
 assert.throws(()=>review.authorizeProject(s));
 await step();
 assert.equal(s.projectAudit.state,'passed',s.projectAudit.error);
 assert.deepEqual(calls[1].evidence,calls[0].evidence);
 assert.equal(calls[1].arbitration.items[0].id,'p1');
 assert.equal(calls[1].arbitration.items[0].quote,'initial red');
 assert.equal(s.turnsUsed,2);assert.ok(review.authorizeProject(s));
 s.projectAudit.challenge.items[0].reason='overwritten';
 assert.throws(()=>review.authorizeProject(s));
});
test('a confirming judge reopens only the cited producer and all its consumers',async ctx=>{
 const {step,s,red,blue,check,complete}=governed(ctx,['return','return','pass'],{branch:true});
 const old=structuredClone([blue,s.tasks[4]]);
 await step();await step();
 assert.equal(s.projectAudit.state,'working',s.projectAudit.error);
 assert.deepEqual(s.tasks.map(t=>t.status),['queued','done','queued','queued','done']);
 assert.equal(red.reworkCount,1);
 assert.ok(check.recheckReserved&&red.recheckReserved&&s.tasks[3].recheckReserved);
 assert.deepEqual([blue,s.tasks[4]],old);assert.equal(s.projectAudit.corrections.length,1);
 assert.ok(review.projectInput(s,red).text.includes('p1'));
 for(const t of [red,check,s.tasks[3]]){
   delete t.recheckReserved;
   complete(t,'new-'+t.id,'fresh '+t.id);
 }
 await step();assert.equal(s.projectAudit.state,'passed',s.projectAudit.error);assert.ok(review.authorizeProject(s));
 assert.deepEqual([blue,s.tasks[4]],old);
 s.projectAudit.corrections[0].owner='blue';assert.throws(()=>review.authorizeProject(s));
});
test('no appeal without affirmative evidence, permission, remaining turns and an unchanged verdict',async ctx=>{
 for(const k of ['blocked','missing','zero','paused','mail','insufficient','changed']){
  const {step,s,calls,red}=governed(ctx,[k==='blocked'||k==='missing'?k:'return','return'],{cap:k==='zero'?0:2});
  if(k==='insufficient')s.turnBudget=1;
  if(k==='mail')s.projectReview.workflow.noMail=false;
  await step();
  if(k==='changed')red.result='changed';
  if(k==='paused')s.paused=true;
  await step();
  assert.equal(calls.length,1,k);
  assert.notEqual(s.projectAudit.state,'passed');assert.equal(red.status,'done');
 }
});
test('unchanged producer result cannot inherit prior approvals after a correction',async ctx=>{
 const {s,step,red,check,complete}=governed(ctx,['return','return','pass']);
 await step();await step();
 assert.equal(red.status,'queued');
 for(const t of [red,check]){delete t.recheckReserved;complete(t,'after-'+t.id,'initial '+t.id);}
 await step();assert.equal(s.projectAudit.state,'blocked');assert.equal(s.turnsUsed,2);
});
test('the capabilities shown to project reviewers come from actual recovery permissions',ctx=>{
 const {s}=governed(ctx,[]);
 const p=s.projectReview;
 s.maxReworks=6;
 const v=evidence.capabilities(s);
 assert.ok(v.obligations.includes('boundedRecovery'));
 assert.equal(v.correction.limit,2);
 assert.deepEqual(v.correction.local,[]);
 assert.ok(v.correction.arbitration);
 s.tasks[0].workspace='worktree';p.controls[0].write=['main.js'];p.controls[0].checks=['node verify.js'];
 assert.deepEqual(evidence.capabilities(s).correction.local,[{member:'red',checks:['node verify.js'],affected:['red','check'],requiredTurns:3}]);
 s.maxReworks=1;assert.equal(evidence.capabilities(s).correction.limit,1);
 for(const mutate of [x=>x.maxReworks=0,x=>x.projectReview.workflow.singlePass=true,x=>x.projectReview.workflow.traceCommands=false,
   x=>x.operationGrants={},x=>x.projectReview.workflow.noMail=false]){
  const t=structuredClone(s);mutate(t);
  const caps=evidence.capabilities(t);
  assert.equal(caps.correction,undefined);assert.ok(!caps.obligations.includes('boundedRecovery'));
 }
});
test('full history goes to the new independent decision, with separate citable receipts for superseded attempts',async ctx=>{
 const {s,step,red,check,complete,calls}=governed(ctx,['return','return','pass']);
 await step();await step();
 for(const t of [red,check]){
  delete t.recheckReserved;complete(t,'revision-'+t.id,'verified '+t.id);
 }
 await step();assert.ok(review.authorizeProject(s));
 assert.equal(calls.length,3);
 const last=calls.at(-1);
 assert.deepEqual(last.priorAttempts.map(x=>x.member),[red.id,check.id]);
 assert.ok(last.evidence['prior/1/red']&&last.evidence['prior/1/check']);
 assert.ok(last.priorAttempts.every(x=>x.commands[0].output==='v22'));
 assert.equal(last.priorAttempts[0].report,'initial red');
 assert.ok(last.observedSteps.every(x=>x.turn!=='turn-red'));
 assert.ok(review.authorizeProject(JSON.parse(JSON.stringify(s))));
});

const numeric=evidence;
const sheet=(file,text)=>({file,text,sha256:'verified in project'});
test('orders exact decimal values in pooled matching columns, with one-based rank and physical source line',()=>{
 const a=sheet('a.csv','\ufeffid,price,label\r\n01,1.20,"one,two"\r\n04,-2.7,"line 1\nline 2"\r\n06,1.200,"""ok"""\r\n');
 const b=sheet('b.csv','id,price,label\n03,1.00000000000000001,bar\n05,-0.0,foo\n');
 const files=[a,b,sheet('readme.txt','id,price,label\n05,100,foo\n')];
 const old=structuredClone(files),[view]=numeric.tableViews(files);
 assert.deepEqual(view.sources.map(x=>[x.file,x.count]),[['a.csv',3],['b.csv',2]]);
 const col=view.columns.find(x=>x.name==='price');
 assert.equal(col.sum,'0.70000000000000001');
 assert.deepEqual(col.ascending,[[1,'-2.7',1,3],[2,'-0.0',2,3],[3,'1.00000000000000001',2,2],
  [4,'1.20',1,2],[5,'1.200',1,5]]);
 assert.equal(view.columns.find(x=>x.name==='id').sum,'19');
 assert.equal(view.columns.some(x=>x.name==='label'),false);
 assert.deepEqual(files,old);
});
test('integer order, cancellation and signs never use binary float, dynamic keys or executable formulas',()=>{
 const [view]=numeric.tableViews([sheet('x.tsv','__proto__\tconstructor\tname\n9007199254740993\t-0.25\t1\n-9007199254740992\t+0.20\t=1+1\n9007199254740992\t+0.05\t3\n')]);
 assert.equal(view.columns.length,2);
 assert.deepEqual(view.columns[0].ascending.map(x=>x[1]),['-9007199254740992','9007199254740992','9007199254740993']);
 assert.equal(view.columns[0].sum,'9007199254740993');assert.equal(view.columns[1].sum,'0');
 assert.doesNotMatch(JSON.stringify(view),/=1\+1/);
});
test('feedback never supplies a truncated or guessed numeric view',()=>{
 for(const text of ['n,n\n1,2','n,m\n1','n,m\n1,2,3','n\n0\n\n1','n\n3.2e1','n\n 4','n\n="42"',
  'n\n"4','n\n"5"2','n\n5"','n\n','n\n'+('6'.repeat(1024)),'n\n0\n \n3']){
  assert.deepEqual(numeric.tableViews([sheet('reject.csv',text)]),[],text.slice(0,40));
 }
 const rows=[sheet('a.csv','a,b\n1,2\n3,4\n')];
 assert.deepEqual(numeric.tableViews(rows,2),[]);
 assert.deepEqual(numeric.tableViews([sheet('a.csv','v\n1\n'),sheet('b.csv','v\n2,3\n')]),[]);
 assert.deepEqual(numeric.tableViews([sheet('x.txt','v\n12\n')]),[]);
 assert.deepEqual(numeric.tableViews([sheet('csv','v\n12\n')]),[]);
 const mixed=numeric.tableViews([...rows,sheet('c.tsv','a\tb\n3\t4\n'),sheet('d.csv','b,a\n2,1\n')]);
 assert.equal(mixed.length,3);
});
test('only independent final review receives the optional derived tables and their receipt survives reload',async ctx=>{
 const {s,step,calls,complete}=governed(ctx,['pass']);
 s.projectReview.files=['real.csv','parts.csv'];
 writeFileSync(join(s.cwd,'real.csv'),'n,u\n6,900\n7,1\n');
 writeFileSync(join(s.cwd,'parts.csv'),'n,u\n1,50\n');
 delete s.projectStamp;s.projectStamp=review.lockProject(s);
 for(const t of s.tasks)complete(t,'again-'+t.id,'new '+t.id);
 assert.doesNotMatch(review.projectInput(s,s.tasks[0]).text,/tableViews/);
 await step();assert.equal(s.projectAudit.state,'passed',s.projectAudit.error);
 assert.ok(calls.at(-1).tableViews);
 assert.equal(calls.at(-1).tableViews[0].columns[1].sum,'951');
 assert.equal(calls.at(-1).tableViews[0].columns[1].ascending[1][1],'50');
 const saved=JSON.parse(JSON.stringify(s));
 assert.equal(saved.projectAudit.history.at(-1).tableReceipt.tables,1);
 assert.ok(review.authorizeProject(saved));
 saved.projectAudit.history.at(-1).tableReceipt.hash='stale';
 assert.throws(()=>review.authorizeProject(saved));
});
