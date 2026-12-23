import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ProjectReview,projectContext} from '../skills/codex-swarm/scripts/project-review.mjs';

function setup(){
  const tasks=['left','right','judge'].map((id,i)=>({id,dependencies:i===2?['left','right']:[],assignment:i===2?'verifier':'worker',workspace:'read-only'}));
  const question={id:'p3',status:'ask',question:'which metric?'};
  const s={cwd:process.cwd(),version:24,goal:'compute the metric',projectStamp:'',contractVersion:'frozen',tasks,
    projectReview:{files:['README.md'],workflow:{singlePass:true},controls:tasks.map(({id:member})=>({member,read:[],write:[],checks:[]}))},
    projectAudit:{state:'clarify',history:[{stage:'align',turn:'a1',outcome:'clarify',responseHash:'r1'}],
      answers:{},questions:[question],reading:{checks:[{id:'p3',ref:'r1',type:'ambiguity',need:question.question}]},
      alignment:{hold:['left','judge'],issues:[question],rows:[{id:'p3',owners:['left'],status:'ask'}]}}};
  return s;
}
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
function confirm(){
  const s=setup();
  s.projectStamp=createHash('sha256').update(JSON.stringify([{file:'README.md',text:readFileSync('README.md','utf8')}])).digest('hex');
  const pr=new ProjectReview({s,changed(){},tick(){},checkpoint(){return true;}});
  pr.answer({version:24,answers:{p3:'approved A'}});
  s.version=25;
  s.projectAudit.alignment={...s.projectAudit.alignment,issues:[],hold:[]};
  return s;
}
test('the decision originates at project_answer and survives delivery to its dependent reviewer',()=>{
 const s=confirm();
 for(const t of [s.tasks[0],s.tasks[2]]){
   const view=projectContext(s,t);
   assert.match(view,/project_answer/);assert.match(view,/approved A/);assert.match(view,/"version":24/);
   assert.match(view,/which metric/);
 }
 assert.doesNotMatch(projectContext(s,s.tasks[1]),/approved A|which metric/);
});
test('reassigned answers, stale versions and substituted sources never reach the reviewer',()=>{
 for(const mutate of [
  (s,a)=>{a.answers.p3='B';a.confirmation.answers.p3='B';},
  (s,a)=>{a.confirmation.version++;},
  (s,a)=>{a.confirmation.held.push('right');},
  (s,a)=>{a.history[0].turn='different';},
  (s,a)=>{a.reading.checks[0].need='changed';},
  (s,a)=>{s.contractVersion='other';},
  (s,a)=>{s.projectStamp='different';},
  (s,a)=>{delete a.confirmation;}
 ]){
   const s=structuredClone(confirm());mutate(s,s.projectAudit);
   assert.throws(()=>projectContext(s,s.tasks[2]),/确认/);
 }
});

test('later reassignment cannot disclose the answer to an unrelated job',()=>{
 const s=confirm();
 s.projectAudit.alignment.rows[0].owners.push('right');
 assert.throws(()=>projectContext(s,s.tasks[1]),/确认/);
});
