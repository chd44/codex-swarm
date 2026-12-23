import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {boundary,confirmBoundary} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {admit,contracted} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
function example(ctx){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'swarm-scoped-')));
 ctx.after(()=>rmSync(root,{force:true,recursive:true}));
 const cwd=join(root,'repo'),runDir=join(cwd,'work','run'),worker=join(runDir,'worktrees','build');
 const snapshot=join(runDir,'snapshot-a'),scratch=join(root,'swarm-verify-s','tmp');
 for(const d of [worker,snapshot,scratch])mkdirSync(d,{recursive:true});
 const planner={id:'@plan',workspace:'inherit',dependencies:[],status:'done'};
 const writer={id:'build',assignment:'worker',workspace:'worktree',worktree:{path:worker},dependencies:[]};
 const reader={id:'reader',workspace:'read-only',assignment:'worker',dependencies:[]};
 const judge={id:'audit',workspace:'read-only',assignment:'verifier',dependencies:['build'],reviewOf:'build',snapshot:{key:'snapshot-a'}};
 const s={workspaceOnly:true,mode:'workspace-write',cwd,runDir,planner,tasks:[writer,reader,judge],messages:[],version:1,connection:'ready',models:[],goal:'inspect'};
 const env={default_permissions:'old',permissions:{old:{filesystem:{':root':'read',[scratch]:'write'}}},shell_environment_policy:{set:{TMPDIR:scratch}}};
 return {s,root,cwd,worker,snapshot,scratch,planner,writer,reader,judge,env};
}
function reply(p,writer=false,roots=[]){
 const sandbox={type:writer?'workspaceWrite':'readOnly',networkAccess:false,writableRoots:roots,excludeTmpdirEnvVar:true,excludeSlashTmp:true};
 return {cwd:p.cwd,approvalPolicy:'never',activePermissionProfile:{id:p.config.default_permissions},sandbox,thread:{id:'new'}};
}
test('workspace-only isolation applies to ordinary planners, private writers, readers and joint scratch',ctx=>{
 const {s,cwd,worker,snapshot,scratch,planner,writer,reader,judge,env}=example(ctx);
 for(const [member,dir,kind]of [[planner,cwd,'read'],[writer,worker,'write'],[reader,cwd,'read'],[judge,snapshot,'read']]){
  const config=boundary(s,member,dir,member===judge?env:undefined);
  assert.ok(config.default_permissions?.startsWith('role_'));
  const {filesystem:f,network}=config.permissions[config.default_permissions];
  assert.deepEqual(Object.keys(config.permissions),[config.default_permissions]);
  assert.equal(f[':root'],undefined);assert.equal(f[':minimal'],'read');assert.equal(f[dir],kind);
  assert.equal(f[join(cwd,'work')],'none');assert.equal(f[join(dir,'.git')],'none');
  if(cwd!==dir)assert.equal(f[cwd],undefined);
  assert.equal(f[scratch],member===judge?'write':undefined);
  assert.equal(network.enabled,false);assert.equal(config.features.multi_agent,false);
  assert.equal(config.memories.use_memories,false);
 }
});
test('a workspace-only role cannot bind a sibling checkout, arbitrary writable root, shared writer or a symlink',ctx=>{
 const {s,cwd,root,worker,snapshot,writer,reader,judge}=example(ctx);
 for(const [t,dir]of [[writer,cwd],[reader,worker],[judge,worker],[writer,snapshot],[writer,root],
  [{...writer,worktree:{path:snapshot}},snapshot],[{...writer,workspace:'inherit'},cwd]])
   assert.throws(()=>boundary(s,t,dir));
 const linked=join(s.runDir,'worktrees','second');symlinkSync(root,linked);
 assert.throws(()=>boundary(s,{...writer,id:'second',worktree:{path:linked}},linked));
 assert.throws(()=>boundary({...s,mode:'read-only'},writer,worker));
});
test('a missing or different workspace policy never reaches the model request',async ctx=>{
 const {s,worker,writer}=example(ctx);
 const api=new EventEmitter(),methods=[],host=new Swarm(api,s,()=>{});
 api.call=async(method,p)=>{methods.push(method);return {...reply(p,true),activePermissionProfile:{id:'other'}};};
 await assert.rejects(host.startThread(writer,worker,'model','scope'),/权限/);
 assert.deepEqual(methods,['thread/start']);
 const config=boundary(s,writer,worker),actual=reply({cwd:worker,config},true);
 for(const mutate of [p=>delete p.activePermissionProfile,p=>p.activePermissionProfile.extends='any',p=>p.sandbox.networkAccess=true,
  p=>p.cwd=s.cwd,p=>p.approvalPolicy='on-request',p=>p.sandbox.writableRoots.push(s.cwd)]){
  const p=structuredClone(actual);mutate(p);assert.throws(()=>confirmBoundary(s,writer,worker,p));
 }
});
test('actual read scope persists without raw paths and cannot change during restore',async ctx=>{
 const {s,reader,cwd}=example(ctx);s.tasks=[reader];
 Object.assign(s,admit(s,s.goal));Ledger.initialize(s);const ledger=new Ledger(s);
 const api=new EventEmitter(),host=new Swarm(api,s,()=>{},()=>{ledger.commit();return true;});
 api.call=async(method,p)=>{assert.equal(method,'thread/start');assert.equal(p.sandbox,undefined);
   assert.equal(p.approvalPolicy,'never');return reply(p);};
 await host.startThread(reader,cwd,'model','scope');
 assert.equal(s.workspaceReceipts.length,1);
 assert.equal(s.workspaceReceipts[0].owner,reader.id);assert.equal(s.workspaceReceipts[0].thread,'new');
 assert.ok(!JSON.stringify(s.workspaceReceipts).includes(cwd));
 ledger.commit();checkLedger(s);
 const altered=structuredClone(s);delete altered.workspaceOnly;
 assert.throws(()=>contracted(altered));assert.throws(()=>checkLedger(altered));
 const missing=structuredClone(s);missing.workspaceReceipts.length=0;assert.throws(()=>checkLedger(missing));
});
test('policy is explicit and cannot be weakened by a malformed admission value',ctx=>{
 const {s,cwd,reader}=example(ctx);
 for(const x of ['true',0,null])assert.throws(()=>admit({...s,workspaceOnly:x},s.goal));
 delete s.workspaceOnly;
 assert.deepEqual(boundary(s,reader,cwd,{legacy:true}),{legacy:true});
});
test('real dispatch and a fresh reply both bind their own scope before submitting a user message',async ctx=>{
 const {s,reader}=example(ctx);
 Object.assign(reader,{events:[],title:'read',instruction:'use one original',model:'mock',status:'queued'});
 s.tasks=[reader];s.models=[{id:'mock',default:true}];
 const api=new EventEmitter(),calls=[];
 const host=new Swarm(api,s,()=>{},()=>true);
 let threads=0;
 api.call=async(method,p)=>{
  calls.push(method);
  if(method==='thread/start'){
   const result=reply(p);result.thread.id='read'+(++threads);return result;
  }
  assert.equal(method,'turn/start');
  assert.equal(s.workspaceReceipts.at(-1).thread,p.threadId);
  return {turn:{id:'run'+threads}};
 };
 host.tick();await new Promise(done=>setImmediate(done));
 assert.equal(reader.status,'running',reader.error);
 Object.assign(reader,{status:'done',result:'ok'});host.mailroom.threads.clear();
 s.messages.push({id:'note',from:'@user',to:reader.id,chain:'note',depth:1,body:'one',status:'queued',created:1});
 host.mailroom.dispatch();await new Promise(done=>setImmediate(done));
 assert.deepEqual(calls,['thread/start','turn/start','thread/start','turn/start']);
 assert.deepEqual(s.workspaceReceipts.map(x=>x.thread),['read1','read2']);
});
