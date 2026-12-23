import test from 'node:test';
import assert from 'node:assert/strict';
import {interfaceClauses,projectInput} from '../skills/codex-swarm/scripts/project-review.mjs';
import {sourceClauses} from '../skills/codex-swarm/scripts/task-contract.mjs';

function example(){
 const goal='各工位独立工作。采集端输出按秒计算的有效期。展示端按分钟向上取整。独立报告不参与此接口。';
 const writer=id=>({id,assignment:'worker',workspace:'worktree',dependencies:[],result:'hidden-output'});
 const roles=[writer('capture'),writer('ui'),writer('external')];
 const judge={id:'inspect',workspace:'read-only',assignment:'verifier',checkKind:'combined',
  dependencies:['capture','ui','memo'],codeSources:['capture','ui'],reportSources:['memo']};
 const tasks=[...roles,{id:'memo',workspace:'read-only',assignment:'worker',dependencies:[]},judge];
 const controls=tasks.map(t=>({member:t.id,read:[],write:t.workspace==='worktree'?[t.id+'.js']:[],checks:[]}));
 const checks=sourceClauses(goal,{keepLists:true}).map(({id,text},i)=>({
  id:'p'+i,ref:id,type:'explicit',quote:text,source:id,need:'private note',test:'private test',support:[{file:'hidden',quote:'private field'}]}));
 checks.push({...checks[1],id:'q',type:'ambiguity',need:'private question'});
 const rows=checks.map(({id},i)=>({id,status:'covered',owners:[['capture','ui'],['capture'],['ui'],['external'],['capture']][i]}));
 const s={goal,mode:'workspace-write',tasks,projectReview:{workflow:{traceCommands:false,parallel:[['capture','ui']]},controls},
  projectAudit:{alignment:{rows,interfaces:'duration'},reading:{checks,impact:'duration'},answers:{q:'private answer'}}};
 return {s,writer:roles[1],consumer:roles[0],judge};
}
test('joint programmers receive only linked original clauses, never sibling notes or output',()=>{
 const {s,writer,consumer,judge}=example();
 const items=interfaceClauses(s,writer);
 assert.deepEqual(items,[{member:'capture',clauses:[{ref:'r2',text:'采集端输出按秒计算的有效期。'}]}]);
 const packet=projectInput(s,writer);
 assert.deepEqual(packet.data.relatedInterfaces,items);
 assert.doesNotMatch(JSON.stringify(items),/private|hidden|独立报告/);
 assert.deepEqual(interfaceClauses(s,consumer)[0].clauses.map(x=>x.ref),['r3']);
 assert.equal(interfaceClauses(s,judge),undefined);
 assert.equal(interfaceClauses(s,s.tasks[2]),undefined);
 assert.match(packet.text,/中间结果/);
});
test('reader and unrelated author receive no implicit handoff or permission',()=>{
 const {s,writer,judge}=example();
 assert.equal(interfaceClauses(s,s.tasks[3]),undefined);
 judge.codeSources=['ui'];assert.equal(interfaceClauses(s,writer),undefined);
 delete judge.codeSources;
 s.projectReview.workflow.parallel=[];assert.equal(interfaceClauses(s,writer),undefined);
 delete s.projectReview.workflow;assert.equal(interfaceClauses(s,writer),undefined);
});
test('peer declarations are rebuilt from the original goal and cannot be supplied by an annotation',()=>{
 const {s,writer}=example();
 s.projectAudit.reading.checks[1].quote='invented';
 assert.throws(()=>interfaceClauses(s,writer),/原文/);
});
