import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mapped,mappedPlan,mappingPrompt,mappingSchema} from '../skills/codex-swarm/scripts/planning-core.mjs';
import {capabilities,indexSources} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {excerptIndex} from '../skills/codex-swarm/scripts/project-review.mjs';
import {expandPlan} from '../skills/codex-swarm/scripts/plan.mjs';

function setup(){
  const actors=['writer','check'].map((member,i)=>({member,assignment:i?'verifier':'worker',after:i?['writer']:[]}));
  const controls=actors.map((a,i)=>({member:a.member,read:[],write:i?[]:['answer.txt'],checks:[]}));
  const s={mode:'workspace-write',goal:'Compute the row totals.\nAudit independently.',models:[{id:'m',efforts:['high']}],
    projectReview:{workflow:{actors,parallel:[]},controls}};
  const plan={assignments:actors.map(({member},i)=>({member,refs:['r'+(i+1)],model:'m',effort:'high'}))};
  return {s,plan};
}
test('locked project planning assigns user clauses without adding assumed formulas',()=>{
 const {s,plan}=setup();
 assert.equal(mapped(s),true);assert.equal(mapped({...s,fixedPlan:{}}),false);
 assert.deepEqual(mappingSchema(s).properties.assignments.items.properties.refs.items.enum,['r1','r2']);
 assert.ok(mappingPrompt(s).includes('row totals'));
 assert.equal('controls' in JSON.parse(mappingPrompt(s).split('\n').at(-1)),false);
 const [writer,review]=expandPlan(mappedPlan(s,JSON.stringify(plan)),false,s.goal);
 assert.match(writer.instruction,/Compute the row totals\./);
 assert.equal(writer.workspace,'worktree');assert.equal(review.workspace,'read-only');
 assert.deepEqual(review.dependencies,['writer']);assert.equal(review.assignment,'verifier');
});
test('a missing clause, fabricated instruction, changed grant, unsupported setting or conflict blocks planning',()=>{
 for(const edit of [p=>p.assignments.pop(),p=>p.assignments[0].refs=['r2'],p=>p.assignments[0].refs=['r3'],
   p=>p.assignments[0].instruction='change the formula',p=>p.assignments[1].workspace='worktree',
   p=>p.assignments[1].member='writer',p=>p.conflict='incompatible',p=>p.assignments[0].effort='bad']){
   const {s,plan}=setup();edit(plan);assert.throws(()=>mappedPlan(s,JSON.stringify(plan)));
 }
});
test('only valid immutable spans are exposed to discovery',()=>{
 const file={file:'a.txt',text:'x'.repeat(4097)+'\n'+'a\n'.repeat(16)+'b\r\n'};
 const excerpts=excerptIndex(indexSources([],[file,{file:'b.txt',text:'\n \n'}]));
 assert.deepEqual(excerpts,[{id:'e1',source:'f1',first:2,last:17},{id:'e2',source:'f1',first:18,last:19}]);
});
test('only an actual combined handoff advertises the isolated snapshot operation',()=>{
 const s={mode:'workspace-write',tasks:[{id:'check',workspace:'read-only',checkKind:'combined',dependencies:['a','b']}]};
 assert.match(capabilities(s).jointSnapshot.construction,/独立 Git 索引/);
 s.tasks[0].checkKind='independent';assert.equal(capabilities(s).jointSnapshot,undefined);
});

import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {EventEmitter} from 'node:events';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {currentDuty} from '../skills/codex-swarm/scripts/project-coordination.mjs';
test('the actual planner entry binds the same addresses as dispatch, with no speculative launch',()=>{
 const {s,plan}=setup();
 Object.assign(s,{cwd:process.cwd(),tasks:[],paused:true,messages:[],version:1,
  planner:{id:'@plan',dependencies:[],result:JSON.stringify(plan),events:[]},routing:{selected:'swarm',needsReview:true}});
 Object.assign(s.projectReview,{files:['package.json'],model:'m'});
 Object.assign(s.projectReview.workflow,{traceCommands:true,noMail:true,singlePass:true});
 Object.assign(s,admit(s,s.goal));
 const engine=new Swarm(new EventEmitter(),s,()=>{},()=>true);
 assert.match(engine.prompt(s.planner),/按完整原文/);
 engine.previewPlan(s.planner);
 assert.equal(s.tasks.length,0);
 engine.commitPlan(s.planner);
 const [writer,review]=s.tasks;
 assert.equal(writer.status,'queued');
 assert.equal(review.reviewOf,'writer');
 assert.match(currentDuty(s,writer),/Compute the row totals/);
 assert.match(currentDuty(s,review),/独立逐项核对/);
 assert.match(currentDuty(s,review),/Audit independently/);
});
import {dutyMaterials} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('a new output is never requested as an original, and no unrelated role gets it',()=>{
  const {s,plan}=setup();
  s.tasks=expandPlan(mappedPlan(s,JSON.stringify(plan)),false,s.goal);
  const [writer,review]=s.tasks;
  s.projectReview.controls[1].read=['input'];
  review.reviewOf='writer';
  const info=dutyMaterials(s,review);
  assert.deepEqual(info.requiredOriginals,['input']);
  assert.deepEqual(info.ownOutputs,[]);
  assert.deepEqual(info.snapshotInputs,[{from:'writer',outputs:['answer.txt']}]);
  assert.deepEqual(capabilities(s).materials[1],info);
  assert.deepEqual(dutyMaterials(s,writer).snapshotInputs,[]);
  review.dependencies=[];assert.throws(()=>dutyMaterials(s,review));
  delete review.reviewOf;assert.deepEqual(dutyMaterials(s,review).snapshotInputs,[]);
});
test('a combined review sees the verified set of upstream outputs, excluding report-only peers',()=>{
 const {s,plan}=setup();
 const [writer,check]=expandPlan(mappedPlan(s,JSON.stringify(plan)),false,s.goal);
 const doc={id:'report',workspace:'read-only',assignment:'worker',dependencies:[]};
 const other={...writer,id:'extra'};
 s.tasks=[writer,doc,other,check];
 s.projectReview.controls.push({member:doc.id,read:[],write:[],checks:[]},{member:other.id,read:[],write:['elsewhere'],checks:[]});
 Object.assign(check,{checkKind:'combined',dependencies:[writer.id,doc.id],codeSources:[writer.id],reportSources:[doc.id]});
 assert.deepEqual(dutyMaterials(s,check).snapshotInputs,[{from:'writer',outputs:['answer.txt']}]);
 assert.doesNotMatch(currentDuty(s,check),/elsewhere/);
 check.codeSources.push(doc.id);assert.throws(()=>dutyMaterials(s,check));
});
