import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {admit,lockContract,contracted} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {prepareEnvironment} from '../skills/codex-swarm/scripts/review-environment.mjs';
import {diagnose} from '../skills/codex-swarm/scripts/run-state.mjs';
import {capabilities} from '../skills/codex-swarm/scripts/project-proof.mjs';
function fixture(ctx){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'blind-')));
 ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const runDir=join(cwd,'work','run');mkdirSync(runDir,{recursive:true});
 const t={id:'qa',workspace:'read-only',assignment:'worker',dependencies:[],status:'queued'};
 const s={privateScratch:true,workspaceOnly:true,routing:{selected:'swarm',needsReview:true},mode:'read-only',cwd,runDir,tasks:[t],messages:[],version:1,connection:'ready',models:[],goal:'inspect'};
 s.taskContract=lockContract(s.goal,{items:[{kind:'question',id:'R1',quote:'inspect'}]});
 return {s,t,cwd};
}
test('opt in is signed; shared writes, missing workspace limit and permission drift rejected',ctx=>{
 const {s}=fixture(ctx);
 for(const change of [{workspaceOnly:false},{mode:'workspace-write'},{routing:{}},{privateScratch:'yes'}])
  assert.throws(()=>admit({...s,...change},s.goal));
 Object.assign(s,admit(s,s.goal));
 assert.ok(capabilities(s).testStorage);
 const altered=structuredClone(s);delete altered.privateScratch;
 assert.throws(()=>contracted(altered));
});
test('ordinary QA receives private scratch only, missing or invented receipt blocks',async ctx=>{
 const {s,t,cwd}=fixture(ctx);
 const api=new EventEmitter(),host=new Swarm(api,s,()=>{});
 assert.throws(()=>host.startThread(t,cwd,'model','scope'),/临时目录/);
 const env=prepareEnvironment(cwd,[],()=>({status:0,stdout:'ready'}));
 ctx.after(env.close);host.environments.set(t,env);
 const tmp=env.config.shell_environment_policy.set.TMPDIR;
 let extra=true;
 api.call=async(method,p)=>{
   assert.equal(method,'thread/start');
   const cfg=p.config.permissions[p.config.default_permissions];
   assert.equal(cfg.network.enabled,false);assert.equal(cfg.filesystem[cwd],'read');
   assert.equal(cfg.filesystem[':root'],undefined);
   assert.deepEqual(Object.keys(cfg.filesystem).filter(k=>cfg.filesystem[k]==='write'),[tmp]);
   return {thread:{id:'private'},cwd,approvalPolicy:'never',activePermissionProfile:{id:p.config.default_permissions},
    sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:extra?[tmp,cwd]:[tmp],excludeTmpdirEnvVar:true,excludeSlashTmp:true}};
 };
 await assert.rejects(host.startThread(t,cwd,'model','scope'),/环境/);extra=false;
 await host.startThread(t,cwd,'model','scope');
 assert.equal(s.workspaceReceipts[0].owner,'qa');assert.match(s.workspaceReceipts[0].workspace,/private scratch/);
});
test('project gating is not an ordinary slot wait; blocked status is visible in live diagnostics',ctx=>{
 const {s,t}=fixture(ctx);
 const host=new Swarm(new EventEmitter(),s,()=>{});
 s.projectReview={files:['README.md'],model:'model'};
 for(const [state,kind] of [['align','projectReview'],['blocked','projectBlocked'],['clarify','projectClarify']]){
   s.projectAudit={state,alignment:{hold:['qa']}};
   host.changed();assert.equal(t.waiting.kind,kind);
   if(state==='blocked'){
    const d=diagnose(s,{shared:false,panelCount:1});
    assert.match(d.reason,/项目复核受阻/);assert.match(d.tasks[0].reason,/停止派工/);assert.match(d.next,/不会自动放行/);
   }
 }
});

import {registerChecks,align,stageProtocol,verifiedDelivery} from '../skills/codex-swarm/scripts/project-review.mjs';
test('dynamic audit binds engine duties without inventing a member, never drops a content owner',ctx=>{
 const {s,t}=fixture(ctx);s.projectReview={};
 const goal=[{id:'r1',text:'schedule and inspect'}], data={goal,excerpts:[]};
 assert.ok(stageProtocol(s,'discover',data).schema.properties.checks.items.properties.subject);
 const checks=['engine','member','both'].map(subject=>({subject,type:'explicit',need:subject,ref:'r1',test:'proof',support:{clauses:[],excerpts:[]}}));
 const a=registerChecks(goal,[],{checks,decisions:[],impact:'coverage'});
 const rows=a.checks.map(c=>({id:c.id,owners:c.subject==='engine'?[]:[t.id],runtime:c.subject==='member'?[]:['roster'],status:'covered',reason:'proof'}));
 const run=()=>align(s,a.checks,{}, {rows,interfaces:'ok'});
 assert.deepEqual(run().hold,[]);
 assert.deepEqual(stageProtocol(s,'align',data).schema.properties.rows.items.properties.runtime.items.enum,capabilities(s).obligations);
 rows[1].owners=[];assert.throws(run,/缺少责任岗/);rows[1].owners=[t.id];
 rows[0].runtime=[];assert.throws(run,/缺少引擎/);rows[0].runtime=['invented'];assert.throws(run,/未绑定/);
 rows[0].runtime=['roster'];rows[2].owners=[];assert.throws(run,/缺少责任岗/);
});
test('scratch audit rechecks receipt identity and network denial before handoff',ctx=>{
 const {s,t}=fixture(ctx);s.projectReview={};t.thread='x';
 const r={owner:'qa',thread:'other',workspace:'read-only snapshot + private scratch',profile:'p',workspaceId:'c',networkAccess:false,approval:'never'};
 s.workspaceReceipts=[r];
 const run=()=>verifiedDelivery(s,t,[]);
 assert.throws(run,/测试目录回执/);r.thread=t.thread;r.networkAccess=true;assert.throws(run,/测试目录回执/);
 r.networkAccess=false;s.workspaceReceipts.push(r);assert.throws(run,/测试目录回执/);
});

test('automatic reports do not grant the verifier outbound messages or imply an engine-wide mail ban',ctx=>{
 const {s}=fixture(ctx);
 s.tasks.push({id:'review',assignment:'verifier',workspace:'read-only',dependencies:['qa']});
 const c=capabilities(s);
 assert.equal(c.dispatch.communication.noMail,false);
 assert.deepEqual(c.dispatch.communication.allowedTargets[1].targets,[]);
 assert.deepEqual(c.handoffs[0].reports,['qa']);
 s.reviewSend={review:['qa']};
 assert.deepEqual(capabilities(s).dispatch.communication.allowedTargets[1].targets,['qa']);
 delete s.privateScratch;assert.equal(capabilities(s).dispatch.communication,undefined);
});

import {prepareTrace,confirmBoundary,traceProject} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('private scratch identity survives the read-only handoff without exposing a path',async ctx=>{
 const {s,t,cwd}=fixture(ctx);
 const api=new EventEmitter(),host=new Swarm(api,s,()=>{});
 s.projectReview={files:[],model:'m'};s.projectStamp='snapshot';
 const env=prepareEnvironment(cwd,[],()=>({status:0,stdout:'ready'}));ctx.after(env.close);
 const tmp=env.config.shell_environment_policy.set.TMPDIR;
 let serial=0;
 api.call=async(method,p)=>({thread:{id:'x'+(++serial)},cwd,approvalPolicy:'never',
   activePermissionProfile:{id:p.config.default_permissions},
   sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:[tmp],excludeTmpdirEnvVar:true,excludeSlashTmp:true}});
 host.environments.set(t,env);
 const r=await host.startThread(t,cwd,'m','scope');
 const receipt=s.workspaceReceipts[0];
 assert.match(receipt.scratchId,/^[a-f0-9]{64}$/);
 assert.ok(!JSON.stringify(receipt).includes(tmp));
 Object.assign(t,{thread:r.thread.id,turn:'one',model:'m'});
 prepareTrace(t,cwd,[],confirmBoundary(s,t,cwd,r,env));
 traceProject(s,t,'turn/started',{turn:{id:'one'}},1);
 traceProject(s,t,'turn/completed',{turn:{id:'one',status:'completed'}},2);
 const inspect=()=>verifiedDelivery(s,t,[]).observed;
 assert.equal(inspect().policy.scratchId,receipt.scratchId);
 const b={...t,id:'peer'};s.tasks.push(b);host.environments.set(b,env);
 await assert.rejects(host.startThread(b,cwd,'m','scope'),/临时目录/);
 const original=receipt.scratchId;
 receipt.scratchId='f'.repeat(64);assert.throws(inspect,/独立测试目录回执/);
 receipt.scratchId=original;
 s.workspaceReceipts.push({...receipt,owner:'peer',thread:'x2'});assert.throws(inspect,/独立测试目录回执/);
});
test('review must learn the evidence ceiling before dispatch, never infer command sharing from scratch',ctx=>{
 const {s}=fixture(ctx);s.projectReview={files:[],model:'m'};
 assert.equal(capabilities(s).testStorage.evidence,'status-only');
 assert.match(stageProtocol(s,'align',{goal:[]}).prompt,/status-only/);
 s.projectReview.workflow={actors:[],traceCommands:true,noMail:true,parallel:[],singlePass:true};
 s.projectReview.controls=[{member:'qa',read:[],write:[],checks:[]}];
 assert.equal(capabilities(s).testStorage.evidence,'bound-steps');
});
