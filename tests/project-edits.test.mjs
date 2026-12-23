import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareTrace,traceProject,proof} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {confirmSteps} from '../skills/codex-swarm/scripts/project-policy.mjs';
function fake(reader=false){
 const cwd='/worktree/own';
 const t={id:'build',turn:'task',assignment:reader?'verifier':'worker',workspace:reader?'read-only':'worktree'};
 const s={mode:'workspace-write',tasks:[t],projectStamp:'v',projectReview:{workflow:{traceCommands:true,singlePass:true},
  controls:[{member:t.id,read:[],write:reader?[]:['src/app.js','readme'],checks:[]}]}};
 prepareTrace(t,cwd,[]);
 let at=0;
 const event=(method,item,turnId=t.turn)=>traceProject(s,t,method,{turnId,turn:{status:'completed'},item},++at);
 event('turn/started');
 const file=(p='src/app.js',op={type:'update',move_path:null})=>({path:p,kind:op,diff:'private content'});
 const edit=(id='patch',files=[file()],status='inProgress')=>({type:'fileChange',id,changes:files,status});
 const start=(...args)=>event('item/started',edit(...args));
 const done=(status='completed',id='patch',files=[file()])=>event('item/completed',edit(id,files,status));
 const end=()=>{
  const cmd={type:'commandExecution',id:'test',cwd,command:'python3 -B verify.py'};
  event('item/started',cmd);
  event('item/completed',{...cmd,status:'completed',exitCode:0,aggregatedOutput:'passed'});
  event('turn/completed');
  return ()=>confirmSteps(s,t);
 };
 return {s,t,start,done,file,end,event,edit};
}
test('each native edit is bound to the actual role, operation and ordinal without recording contents',()=>{
 const {s,t,start,done,end,file}=fake();
 start();done('completed','patch',[file('/worktree/own/src/app.js')]);
 const more=[file('readme',{type:'add'})];start('second',more);done('completed','second',more);
 const verify=end();verify();
 const r=proof(s,t);assert.equal(r.actions[0].edit.status,'completed');
 assert.deepEqual(r.actions[0].edit.targets,[{op:'update',slot:0}]);
 assert.deepEqual(r.actions[1].edit.targets,[{op:'add',slot:1}]);
 assert.doesNotMatch(JSON.stringify(r),/private content|app\.js|readme|worktree\/own/);
 const restored=JSON.parse(JSON.stringify(t));confirmSteps(s,restored);
 for(const edit of [e=>delete e.edit,e=>e.edit.status='failed',e=>e.edit.targets[0].slot=4,e=>e.edit.end=e.edit.start-1]){
  const trial=structuredClone(t);edit(trial.projectTrace.actions[0]);assert.throws(()=>confirmSteps(s,trial),/编辑/);
 }
});
for(const kind of ['failed','declined','unfinished','swapped path','missing start','duplicate start','duplicate end','cross turn','wrong id','move out','escape','read-only','no changes']){
 test('a successful command cannot replace an invalid file operation: '+kind,()=>{
  const {start,done,end,file,edit,event}=fake(kind==='read-only');
  const files=kind==='escape'?[file('../peer/config')]:kind==='move out'?[file('src/app.js',{type:'update',move_path:'../other'})]:kind==='no changes'?[]:[file()];
  if(kind!=='missing start')start('patch',files);
  if(kind==='duplicate start')start();
  if(kind==='cross turn')event('item/completed',edit('patch',files,'completed'),'old');
  else if(kind!=='unfinished')done(['failed','declined'].includes(kind)?kind:'completed',kind==='wrong id'?'replacement':'patch',
    kind==='swapped path'?[file('readme')]:files);
  if(kind==='duplicate end')done();
  assert.throws(end());
 });
}
test('a delayed file list can report a move between two owned outputs',()=>{
 const {start,done,end,file,t}=fake();
 start('move',[]);done('completed','move',[file('src/app.js',{type:'update',move_path:'readme'})]);
 end()();
 assert.deepEqual(t.projectTrace.actions[0].edit.targets,[{op:'update',slot:0,to:1}]);
});
for(const id of [undefined,'','   ',24]){
 test('unidentified file events block the turn even when the command succeeded '+String(id),()=>{
  const {event,edit,end}=fake();
  event('item/started',{...edit(),id});
  event('item/completed',{...edit(),id,status:'completed'});
  assert.throws(end());
 });
}
test('an edit and command cannot claim the same operation',()=>{
 const {start,done,end}=fake();
 start('test');done('completed','test');assert.throws(end());
});
test('a receipt belongs only to its actual authorized writer',()=>{
 const {start,done,end,t,s}=fake();
 start();done();end()();
 assert.throws(()=>confirmSteps(s,{...t,assignment:'verifier'}),/编辑/);
 assert.throws(()=>confirmSteps(s,{...t,id:'other'}),/编辑/);
});
