import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Reviews,reviewPrompt} from '../skills/codex-swarm/scripts/reviews.mjs';
import {reviewSchema,readSubmission} from '../skills/codex-swarm/scripts/review-submission.mjs';

function prepare(singlePass){
 const s={gradedReviews:true,projectReview:{workflow:{singlePass}}};
 const reviews=new Reviews({s});
 const task={checkKind:'combined',dependencies:['first','second'],snapshot:{revision:'a'.repeat(64),files:['out'],commands:[]}};
 reviews.pinRetry(task);
 return {task,reviews};
}

test('locked review never offers or accepts a corrected script in either format',()=>{
 const {task:t,reviews}=prepare(true);
 assert.doesNotMatch(JSON.stringify(reviewSchema(t)),/correction/);
 for(const rich of [false,true]){
   const text=reviewPrompt(t,rich);
   assert.doesNotMatch(text,/先执行修正|复验命令|correction/);
   assert.match(text,/保留首次失败/);
   assert.match(text,/输入范围/);
 }
 const decision={kind:'blocked',reason:'unexpected empty result',category:'测试脚本'};
 t.result=JSON.stringify({report:'missing proof',revision:t.snapshot.revision,decision});
 assert.ok(readSubmission(t));
 t.result=JSON.stringify({report:'missing proof',revision:t.snapshot.revision,decision:{...decision,correction:'node next.cjs'}});
 assert.equal(readSubmission(t),undefined);
 t.scriptRetry={revision:t.snapshot.revision,command:'node next.cjs'};
 assert.throws(()=>reviews.pinRetry(t),/首轮/);
});

test('normal review retains its original same-version script correction path',()=>{
 const {task:t}=prepare(false);
 assert.match(JSON.stringify(reviewSchema(t)),/correction/);
 assert.match(reviewPrompt(t,true),/先执行修正/);
});

test('strict defect reports must justify the origin of a claimed counterexample',()=>{
 const decision={kind:'return',basis:'input is a producer result',expected:'three items',actual:'two items'};
 for(const strict of [false,true]){
  const {task:t}=prepare(strict);
  t.snapshot.graded=true;
  const read=d=>{
   t.result=JSON.stringify({report:'checked',revision:t.snapshot.revision,decision:d});
   return readSubmission(t);
  };
  if(!strict){assert.equal(read(decision).kind,'return');continue;}
  assert.equal(read(decision),undefined);
  assert.match(reviewPrompt(t,true),/上游.*可达/);
  assert.match(reviewPrompt(t,true),/origin/);
  for(const origin of ['contract','producer','observed','safety']){
   const d=read({...decision,origin,justification:'minimal example'});
   assert.equal(d.kind,'return');assert.match(d.reason,/minimal example/);
   assert.equal(read({...decision,origin,justification:' '}),undefined);
  }
  assert.equal(read({...decision,origin:'speculation',justification:'possible'}),undefined);
  assert.equal(read({kind:'pass',reason:'validated',advice:'optional robustness'}).kind,'pass');
 }
});

test('a scoped code return can select original clauses, never a planning gloss',()=>{
 const s={gradedReviews:true,workspaceOnly:true,goal:'保存两份副本。每一份保留原始顺序。'};
 const reviews=new Reviews({s});
 const t={checkKind:'combined',dependencies:['a','b'],snapshot:{revision:'v1',files:['out'],commands:[]}};
 reviews.pinRetry(t);
 const base={kind:'return',basis:'r2',origin:'producer',justification:'a produces these values',expected:'same order',actual:'reversed'};
 const submit=changes=>readSubmission({...t,result:JSON.stringify({report:'test',revision:'v1',decision:{...base,...changes}})});
 assert.deepEqual(t.snapshot.sourceTerms,[{id:'r1',text:'保存两份副本。'},{id:'r2',text:'每一份保留原始顺序。'}]);
 assert.match(reviewPrompt(t,true),/每一份保留原始顺序/);
 const good=submit({});
 assert.deepEqual(good.basis,{source:'user',ref:'r2',quote:'每一份保留原始顺序。',origin:'producer',justification:base.justification});
 assert.match(good.reason,/每一份保留原始顺序/);
 assert.equal(submit({basis:'planner-added limitation'}),undefined);
 assert.equal(submit({basis:'r9'}),undefined);
 assert.equal(submit({basis:'safety'}),undefined);
 assert.equal(submit({basis:'safety',origin:'safety'}).basis.source,'safety');
 assert.equal(submit({basis:'interface',origin:'contract'}).basis.source,'interface');
 s.goal='改变的目标。';assert.throws(()=>reviews.validateInputs(t),/原文/);
});
