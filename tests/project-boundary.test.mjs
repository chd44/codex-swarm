import test from 'node:test';
import assert from 'node:assert/strict';
import {boundary,confirmBoundary,capabilities,prepareTrace,traceProject,proof} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {planNeeds} from '../skills/codex-swarm/scripts/project-coordination.mjs';
const t={id:'audit',dependencies:['left','right'],workspace:'read-only'};
const s={tasks:[t],mode:'read-only',cwd:'/repo',runDir:'/repo/work/run',projectReview:{controls:[{member:t.id,checks:[]}]}};
test('reports follow actual dependencies without write or mail rights',()=>{
 const [row]=capabilities(s).handoffs;
 assert.deepEqual(row,{to:t.id,kind:'reports',reports:t.dependencies,code:[]});
 assert.deepEqual(capabilities({...s,tasks:[{...t,dependencies:[]}]}).handoffs,[]);
});
test('capability disputes cannot trigger assignment repair or silently pass',()=>{
 const issues=[{status:'capability'}];
 assert.equal(planNeeds(s,{}, {issues}),'align');
 assert.throws(()=>planNeeds(s,{dispute:issues},{issues}));
 assert.equal(planNeeds(s,{dispute:issues},{issues:[{status:'gap',id:'x'}]}),'replan');
 assert.equal(planNeeds(s,{}, {issues:[...issues,{status:'ask'}]}),'clarify');
});
test('profile confirmation fails on missing or mismatched service identity',()=>{
 const b=boundary(s,t,s.cwd),id=b.default_permissions;
 assert.equal(b.permissions[id].filesystem['/repo/work'],'none');
 const reply={cwd:s.cwd,approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}};
 for(const x of [null,{id:'wrong'},{id,extends:'other'}])assert.throws(()=>confirmBoundary(s,t,s.cwd,{...reply,activePermissionProfile:x}));
 assert.equal(confirmBoundary(s,t,s.cwd,{...reply,activePermissionProfile:{id}},null).profile,id);
 assert.throws(()=>boundary(s,t,'/other'));
});
test('unrecognized tools and swapped commands do not certify clean execution',()=>{
 const task={...t,turn:'x'};
 prepareTrace(task,s.cwd,[]);
 const emit=(method,item)=>traceProject(s,task,method,{turnId:'x',turn:{status:'completed'},item},101);
 emit('turn/started');emit('item/started',{id:'ext',type:'mcpToolCall'});
 const item={id:'c',type:'commandExecution',command:'pwd',cwd:s.cwd};
 emit('item/started',item);emit('item/completed',{...item,command:'echo private'});
 emit('turn/completed');
 const log=proof(s,task);
 assert.ok(log.violation&&log.incomplete);
 assert.ok(!JSON.stringify(log).includes('private'));
});

test('a nested producer resolves local Node imports with the same boundary as its reviewer',()=>{
 const task={id:'left',workspace:'worktree'};
 const locked={...s,projectReview:{workflow:{},controls:[{member:task.id,checks:[],write:['entry.cjs']}]}};
 const dir=s.runDir+'/worktrees/left';
 const profile=boundary(locked,task,dir);
 assert.match(profile.shell_environment_policy.set.NODE_OPTIONS,/--preserve-symlinks-main --preserve-symlinks/);
 const rules=profile.permissions[profile.default_permissions].filesystem;
 assert.equal(rules[s.cwd+'/work'],'none');
 assert.equal(rules[dir],'write');
 assert.equal(rules[dir+'/.git'],'none');
 const reader=boundary(locked,{...task,workspace:'read-only'},s.cwd);
 assert.equal(reader.shell_environment_policy?.set?.NODE_OPTIONS,undefined);
});

test('controlled readers expose only their listed original files, not the home or whole project',()=>{
 const state={...s,projectReview:{...s.projectReview,controls:[{member:t.id,read:['src/allowed.txt'],checks:[]}]}};
 const cfg=boundary(state,t,s.cwd);
 const files=cfg.permissions[cfg.default_permissions].filesystem;
 assert.equal(files[':root'],undefined);
 assert.equal(files[':minimal'],'read');
 assert.equal(files[s.cwd+'/src/allowed.txt'],'read');
 assert.notEqual(files[s.cwd],'read');
 assert.equal(files[s.cwd+'/src'],undefined);
 assert.equal(cfg.memories.use_memories,false);
 assert.equal(cfg.memories.generate_memories,false);
 for(const file of ['../outside','/private/input','work/data','.git/index','src/../../private']){
  state.projectReview.controls[0].read=[file];
  assert.throws(()=>boundary(state,t,s.cwd));
 }
});
test('preparing private scratch never reopens the broad read profile for a project snapshot',()=>{
 const dir=s.runDir+'/snapshot-test';
 const set={TMPDIR:'/private/tmp/swarm-verify-example/tmp'};
 const cfg=boundary(s,t,dir,{default_permissions:'scratch',shell_environment_policy:{set},
   permissions:{scratch:{filesystem:{':root':'read',[set.TMPDIR]:'write'}}}});
 const files=cfg.permissions[cfg.default_permissions].filesystem;
 assert.equal(files[dir],'read');assert.equal(files[set.TMPDIR],'write');
 assert.equal(files[':root'],undefined);assert.equal(files[':minimal'],'read');
 assert.equal(files[dir+'/.git'],'none');
 assert.equal(cfg.features.multi_agent,false);
 assert.equal(cfg.permissions[cfg.default_permissions].network.enabled,false);
});

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {readerDirectory,verifyDirectory} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('a scoped input directory pins each byte, name and owner and excludes adjacent files',ctx=>{
 const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-ro-')));
 ctx.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const runDir=path.join(cwd,'work','test');fs.mkdirSync(runDir,{recursive:true});
 const actors=['first','second'].map(id=>({id,workspace:'read-only'}));
 const state={cwd,runDir,projectStamp:'x',projectReview:{workflow:{},controls:actors.map(x=>({member:x.id,read:['sub/note'],write:[],checks:[]}))}};
 const rows=[{file:'sub/note',text:'one\r\n二'},{file:'other',text:'omit'}];
 const [a,b]=actors.map(x=>readerDirectory(state,x,rows));
 assert.notEqual(a,b);assert.ok(a.startsWith(runDir+path.sep));
 assert.equal(fs.readFileSync(path.join(a,'sub/note'),'utf8'),rows[0].text);
 assert.equal(fs.existsSync(path.join(a,'other')),false);
 assert.equal(readerDirectory(state,actors[0],rows),a);
 assert.throws(()=>verifyDirectory(state,actors[0],rows,b));
 fs.writeFileSync(path.join(a,'extra'),'unexpected');
 assert.throws(()=>readerDirectory(state,actors[0],rows));
 fs.unlinkSync(path.join(b,'sub/note'));fs.symlinkSync(path.join(a,'sub/note'),path.join(b,'sub/note'));
 assert.throws(()=>verifyDirectory(state,actors[1],rows,b));
 assert.throws(()=>readerDirectory({...state,runDir:cwd},actors[0],rows));
});
