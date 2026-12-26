import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {admit,lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {discoveryPrompt,acceptanceGuide,verifyQuestions} from '../skills/codex-swarm/scripts/acceptance.mjs';
function fixture(){
 const texts=['期末库存','最低数量','借出总量','低于阈值的次数'];
 const goal=texts.join('。')+'。';
 const items=texts.map((quote,i)=>({id:'q'+i,kind:'question',quote,proof:'semantic'}));
 const tasks=['stock','totals','check'].map((id,i)=>({id,assignment:i===2?'verifier':'worker',title:id,model:'mock',effort:'high',role:i===2?'verifier':'worker',
  instruction:'private-instruction',workspace:'read-only',dependencies:i===2?['stock','totals']:[]}));
 const plan={title:'audit',review:{needed:true,reason:'test'},tasks,
   acceptance:{assignments:items.map(({id},i)=>({id,member:i%2?'stock':'totals'}))}};
 const s={mode:'read-only',cwd:process.cwd(),messages:[],tasks:[],models:[{id:'mock',efforts:['high']}],version:1,connection:'ready',goal,
  planner:{id:'@plan',dependencies:[],status:'done',model:'mock',effectiveModel:'mock',effort:'low',turn:'q',events:[],result:JSON.stringify(plan)},
  taskContract:lockContract(goal,{items})};
 Object.assign(s,admit(s,goal));
 const h=new Swarm(new EventEmitter(),s,()=>{},()=>true);
 h.commitPlan(s.planner);
 for(const w of s.tasks.slice(0,2))Object.assign(w,{turn:'turn-'+w.id,thread:'thread-'+w.id,status:'done',result:'secret-'+w.id});
 const t=s.tasks[2];h.reviews.prepare(t);Object.assign(t,{turn:'rev',thread:'review',status:'running'});
 const rows=texts.map((x,i)=>({ref:'r'+(i+1),quote:x+'。'}));
 return {s,t,h,rows};
}
test('free independent discovery never has to guess owners and discloses no answers',()=>{
 const {s,t,h,rows}=fixture();
 const schema=h.workerTools.available(t).find(x=>x.name==='swarm_requirements').inputSchema;
 assert.equal(schema.properties.questions.type,'array');
 assert.deepEqual(schema.properties.questions.items.required,['ref','quote']);
 const prompt=discoveryPrompt(s,t);
 assert.doesNotMatch(prompt,/secret-|private-instruction|stock|totals|q0/);
 h.reviews.registerQuestions(t,rows,[]);
 assert.deepEqual(t.checkEvidence.discovery.questions.map(q=>q.member),['totals','stock','totals','stock']);
 const answers=Object.fromEntries(t.checkEvidence.items.map(item=>[item.key,{requirement:item.number}]));
 verifyQuestions(s,t,answers);
 assert.match(acceptanceGuide(s,t),/规划岗.*low/);
 answers[t.checkEvidence.items[0].key].requirement=1;
 assert.throws(()=>verifyQuestions(s,t,answers));
 assert.throws(()=>h.reviews.registerQuestions(t,rows.slice().reverse(),[]));
});
for(const [label,mutate]of Object.entries({
 guess:q=>q[0].member='stock',extra:q=>q[0].hint='guess',partial:q=>q[2].quote='借出',
 omitted:q=>q.pop(),duplicate:q=>q.push({...q[0]}),swap:q=>q[1].quote=q[2].quote
}))test('no disclosure on '+label,()=>{
 const {t,h,rows}=fixture();mutate(rows);
 assert.throws(()=>h.reviews.registerQuestions(t,rows,[]));
 assert.equal(t.checkEvidence.discovery.questions,undefined);
});
test('changing a question to context cannot erase a required answer',()=>{
 const {t,h,rows}=fixture();
 assert.throws(()=>h.reviews.registerQuestions(t,rows.slice(1),['r1']));
 assert.equal(t.checkEvidence.discovery.questions,undefined);
});

import {reviewVersion,bindPassages} from '../skills/codex-swarm/scripts/acceptance.mjs';
test('actual planner facts are bound once the review sees them',()=>{
 const {s,t,h,rows}=fixture();
 h.reviews.registerQuestions(t,rows,[]);
 const digest=reviewVersion(s,t,h.mailroom);
 s.planner.effort='high';assert.notEqual(reviewVersion(s,t,h.mailroom),digest);
});
test('ambiguous owner is not selected by task order',()=>{
 const {s,t,rows}=fixture();
 s.acceptance.questions.push({...s.acceptance.questions[0],id:'ambiguous',member:'stock'});
 assert.throws(()=>bindPassages(s,t,rows),/唯一/);
});
test('actual tool call closes the blind step before disclosing any upstream result',()=>{
 const {s,t,h,rows}=fixture();
 let last;
 h.api.write=({result})=>last=result;
 const send=questions=>h.workerTools.request({method:'item/tool/call',id:'q',params:{
   tool:'swarm_requirements',turnId:t.turn,threadId:t.thread,arguments:{questions,contextRefs:[],communicationRefs:[]}}});
 assert.doesNotMatch(h.turnInput(t,s.cwd,'turn/start')[0].text,/secret-|private-instruction/);
 send(rows.slice(1));assert.equal(last.success,false);assert.doesNotMatch(JSON.stringify(last),/secret-/);
 send(rows);assert.equal(last.success,true,JSON.stringify(last));assert.match(JSON.stringify(last),/secret-totals/);
 assert.deepEqual(t.checkEvidence.discovery.questions.map(x=>x.member),['totals','stock','totals','stock']);
});

test('planning defaults are disclosed only after registration and bound to the verdict',()=>{
 const {s,t,h,rows}=fixture(),q=s.planner;
 q.planningBaseline={defaultModel:'mock',defaultEffort:'low',selectedModel:'mock',selectedEffort:'low',modelSource:'default',effortSource:'default'};
 assert.doesNotMatch(discoveryPrompt(s,t),/defaultEffort|effortSource/);
 h.reviews.registerQuestions(t,rows,[]);
 const guide=()=>acceptanceGuide(s,t),version=()=>reviewVersion(s,t,h.mailroom);
 assert.match(guide(),/"usesDefaults":true/);
 const before=version(),copy=structuredClone(q.planningBaseline);
 s.models[0].defaultEffort='high';
 assert.equal(version(),before);
 for(const [key,value] of Object.entries({modelSource:'chat',effortSource:'manual',defaultEffort:'medium',defaultModel:'alternate',selectedModel:'other',selectedEffort:'high'})){
  q.planningBaseline={...copy,[key]:value};
  assert.notEqual(version(),before);
  assert.match(guide(),/"usesDefaults":false/);
 }
 q.planningBaseline=copy;
 q.effectiveModel='other';
 assert.match(guide(),/"usesDefaults":false/);
 q.effectiveModel='mock';
 q.turn='new-turn';assert.notEqual(version(),before);
 q.turn=null;assert.match(guide(),/"usesDefaults":null/);
});
test('unrecorded historical defaults stay unknown',()=>{
 const {s,t,h,rows}=fixture();
 s.models[0].defaultEffort='low';
 h.reviews.registerQuestions(t,rows,[]);
 assert.match(acceptanceGuide(s,t),/"usesDefaults":null/);
});
