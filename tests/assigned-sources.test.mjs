import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,realpathSync,readdirSync,readFileSync,chmodSync,mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {managedMember,managedContext,validateGrants} from '../skills/codex-swarm/scripts/managed-operations.mjs';
import {verifyScope} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {boundary,verifiedInputCopies} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
function example(c){
 const cwd=realpathSync.native(mkdtempSync(path.join(tmpdir(),'swarm-assigned-')));
 mkdirSync(path.join(cwd,'work','run'),{recursive:true});
 c.after(()=>rmSync(cwd,{force:true,recursive:true}));
 const table={'red.txt':'heading\r\n\r\n03,07,28\n','blue.txt':'other data\n'};
 for(const [f,v]of Object.entries(table))writeFileSync(path.join(cwd,f),v);
 const role=(id,dependencies=[])=>{
   const assignment=dependencies.length?'verifier':'worker';
   return {id,title:id,assignment,model:'mock',effort:'high',role:assignment,workspace:'read-only',dependencies,instruction:'Complete own part.'};
 };
 const tasks=[role('red'),role('blue'),role('check',['red']),role('audit',['blue'])];
 const fixedPlan={title:'Files',common:null,review:{needed:true,reason:'compare'},tasks};
 const specs=['red reads red.txt for first value','blue reads blue.txt for last value','check verifies red','audit verifies blue'];
 const goal=specs.join('\n');
 const taskContract=lockContract(goal,{items:specs.map((quote,i)=>({id:'r'+(i+1),quote,member:tasks[i].id,kind:i<2?'question':'condition'}))});
 const inputs=tasks.map(t=>{const file=(t.dependencies[0]||t.id)+'.txt';return {file,member:t.id,sha256:hash(table[file])};});
 const s={goal,workspaceOnly:true,cwd,runDir:path.join(cwd,'work','run'),mode:'read-only',tasks:[],messages:[],version:1,
   connection:'ready',paused:true,models:[{id:'mock',default:true,efforts:['high']}],
   routing:{selected:'swarm',needsReview:true},fixedPlan,taskContract,operationGrants:{scope:'assigned',commands:[],inputs}};
 return s;
}
test('bound primary text reaches its assigned worker without adding command permission',async c=>{
 const s=example(c);validateGrants(s);
 const goal=s.goal;delete s.goal;
 const host=new Swarm(new EventEmitter(),s,()=>{});await host.begin(goal);
 assert.equal(s.planner.status,'done',s.planner.error);
 const [red,blue,check]=s.tasks;
 assert.equal(managedMember(s,red),false);
 const data=managedContext(s,red);
 assert.ok(data.includes('03,07,28')&&data.includes('heading')&&!data.includes('other data'));
 assert.ok(!data.includes('swarm_operation')&&!managedContext(s,blue).includes('03,07,28'));
 assert.equal(managedContext(s,red,{from:'blue'}),'');
 assert.equal(managedContext(s,s.planner),'');
 assert.throws(()=>managedContext(s,{...red}));
 check.checkEvidence={discovery:{},coverage:[]};
 const initial=host.turnInput(check,s.cwd,'turn/start');
 assert.ok(!JSON.stringify(initial).includes('03,07,28'));
 assert.throws(()=>managedContext(s,check));
 check.checkEvidence.discovery.questions=[{}];
 assert.ok(managedContext(s,check).includes('03,07,28'));
 const dir=host.executionDirectory(check);
 assert.notEqual(dir,s.cwd);
 assert.equal(readFileSync(path.join(dir,'red.txt'),'utf8'),'heading\r\n\r\n03,07,28\n');
 assert.deepEqual(readdirSync(dir),['red.txt']);
 assert.throws(()=>boundary(s,check,s.cwd));
 assert.throws(()=>boundary(s,red,dir));
 const view=boundary(s,check,dir);
 const grants=view.permissions[view.default_permissions].filesystem;
 assert.equal(grants[dir],'read');
 assert.ok(!grants[s.cwd]&&!grants[path.join(s.cwd,'blue.txt')]);
 writeFileSync(path.join(s.cwd,'red.txt'),'replacement');
 assert.throws(()=>verifyScope(s));assert.throws(()=>managedContext(s,red));assert.throws(()=>recover(s));
});
for(const [title,tamper]of Object.entries({
 readWrite:s=>s.mode='workspace-write',missingScope:s=>delete s.workspaceOnly,
 autoPlan:s=>delete s.fixedPlan,empty:s=>s.operationGrants.inputs=[],
 missingCommandList:s=>delete s.operationGrants.commands,unknownScope:s=>s.operationGrants.scope='anything',
 duplicate:s=>s.operationGrants.inputs.push({...s.operationGrants.inputs[0]}),
 fakeCommand:s=>s.operationGrants.commands.push({member:'red'}),
 otherMember:s=>s.operationGrants.inputs[0].member='stranger',
 wrongSource:s=>Object.assign(s.operationGrants.inputs[0],{...s.operationGrants.inputs[1],member:'red'}),
 crossGroup:s=>Object.assign(s.operationGrants.inputs[2],{...s.operationGrants.inputs[1],member:'check'}),
 extra:s=>s.operationGrants.inputs[0].command='cat',
 badRevision:s=>s.operationGrants.inputs[0].sha256='1'.repeat(64),
 symlink:s=>{const p=path.join(s.cwd,'red.txt');rmSync(p);symlinkSync('blue.txt',p);s.operationGrants.inputs[0].sha256=s.operationGrants.inputs[1].sha256;},
 missingSource:s=>rmSync(path.join(s.cwd,'red.txt')),
 ownerNotGranted:s=>s.operationGrants.inputs.shift(),
 injected:s=>s.operationGrants.inputs[0].file='../red.txt',
 unconfirmed:s=>delete s.operationGrants.scope,
 duplicateRole:s=>s.fixedPlan.tasks.push({...s.fixedPlan.tasks[0]}),
})){
 test('explicit file grants reject '+title,c=>{const s=example(c);tamper(s);assert.throws(()=>validateGrants(s));});
}
test('an inspection command before locking independent questions invalidates the review',c=>{
 const s=example(c),host=new Swarm(new EventEmitter(),s,()=>{});
 const t={turn:'v',assignment:'verifier',checkEvidence:{commands:[],discovery:{}}};
 const p={turnId:'v',item:{type:'commandExecution',command:'cat red.txt',id:'cmd'}};
 host.reviews.observe(t,'item/started',p);
 assert.equal(t.checkEvidence.invalidCheck,true);
});
test('changing the approved list after admission cannot redirect a disclosure',async c=>{
 const s=example(c),goal=s.goal;delete s.goal;
 const host=new Swarm(new EventEmitter(),s,()=>{});await host.begin(goal);
 s.operationGrants.inputs[0]={...s.operationGrants.inputs[1],member:'red'};
 assert.throws(()=>managedContext(s,s.tasks[0]));
});
test('strict mixed text with a hidden BOM, CRLF and blank lines is byte faithful',async c=>{
 const s=example(c),goal=s.goal;delete s.goal;
 const text='\ufeffdata\r\n\r\n0042\r\n';
 writeFileSync(path.join(s.cwd,'red.txt'),text);
 for(const f of s.operationGrants.inputs)if(f.file==='red.txt')f.sha256=hash(text);
 const host=new Swarm(new EventEmitter(),s,()=>{});await host.begin(goal);
 const input=managedContext(s,s.tasks[0]);
 assert.equal(JSON.parse(input.split('\n').at(-1))[0].text,text);
});
test('oversized or invalid UTF-8 is refused rather than truncated',c=>{
 const s=example(c);
 for(const v of [Buffer.from([255]),Buffer.alloc(65537,'a'),Buffer.alloc(40000,'\n')]){
  writeFileSync(path.join(s.cwd,'blue.txt'),v);
  for(const f of s.operationGrants.inputs)if(f.file==='blue.txt')f.sha256=hash(v);
  assert.throws(()=>validateGrants(s));
 }
});
for(const type of ['changed','extra','link','missing','absent']){
 test('assigned workspace changes block reuse, review and storage checks: '+type,async c=>{
  const s=example(c),goal=s.goal;delete s.goal;
  const host=new Swarm(new EventEmitter(),s,()=>{});await host.begin(goal);
  const t=s.tasks[0],dir=host.executionDirectory(t),file=path.join(dir,'red.txt');
  s.workspaceReceipts=[{owner:t.id,workspaceId:hash(dir)}];
  assert.equal(verifiedInputCopies(s).length,1);
  if(type==='changed'){chmodSync(file,0o600);writeFileSync(file,'changed');}
  if(type==='extra')writeFileSync(path.join(dir,'unsigned'),'extra');
  if(type==='link'){rmSync(file);symlinkSync(path.join(s.cwd,'red.txt'),file);}
  if(type==='missing')rmSync(file);
  if(type==='absent')rmSync(dir,{recursive:true});
  assert.throws(()=>host.executionDirectory(t));
  assert.throws(()=>verifyScope(s));
  assert.throws(()=>verifiedInputCopies(s));
 });
}
test('a reused directory must match the profile issued for that role',async c=>{
 const s=example(c),goal=s.goal;delete s.goal;
 const host=new Swarm(new EventEmitter(),s,()=>{});await host.begin(goal);
 const t=s.tasks[0];
 const dir=host.executionDirectory(t);const other=host.executionDirectory(s.tasks[1]);
 assert.notEqual(other,dir);
 s.workspaceReceipts=[{owner:t.id,workspaceId:hash(other)}];
 assert.throws(()=>verifyScope(s));
 assert.throws(()=>recover(s));
});
test('an assigned source cannot reuse a differently cased filename in one workspace',c=>{
 const s=example(c);
 const extra={...s.operationGrants.inputs[0],file:'RED.txt'};
 writeFileSync(path.join(s.cwd,extra.file),readFileSync(path.join(s.cwd,'red.txt')));
 s.taskContract.items[0].quote+=' RED.txt';
 s.operationGrants.inputs.push(extra);
 assert.throws(()=>validateGrants(s));
});
