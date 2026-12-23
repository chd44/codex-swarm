import test from 'node:test';
import assert from 'node:assert/strict';
import {citationIndex,resolveCitations,assess} from '../skills/codex-swarm/scripts/project-review.mjs';

const evidence={'runtime/t':JSON.stringify({reads:['a"b'],labels:['[]','标点,|\n']}),
  'result/t':'装载\r\n'+'🧪'.repeat(497)+'\n完成。','result/next':'42','machine':'  \n  '};
const answer=ref=>({overall:'pass',rows:[{id:'p',kind:'pass',citation:ref,reason:'we checked'}],
  consistency:'ok',summary:'reviewed',counterexample:'omission ruled out'});
test('workflow evidence is lossless with a distinct address for each selected nonempty passage',()=>{
 const idx=citationIndex(evidence),refs=new Set();
 for(const [name,text] of Object.entries(evidence)){
  assert.equal(idx[name].map(x=>x[1]).join(''),text);
  for(const [ref,q]of idx[name]){
   assert.equal(Buffer.from(q).toString(),q);
   assert.ok([...q].length<=320);
   if(!q.trim()){assert.equal(ref,null);continue;}
   assert.ok(!refs.has(ref)&&ref);refs.add(ref);
   const v=resolveCitations(evidence,answer(ref));
   assert.equal(v.rows[0].quote,q);assert.equal(v.rows[0].source,name);
   assert.ok(assess([{id:'p'}],evidence,v));
  }
 }
 assert.ok(refs.size>3);
 assert.deepEqual(citationIndex(JSON.parse(JSON.stringify(evidence))),idx);
});
test('workflow final cannot invent a source or quote, pass without evidence or reuse a changed passage',()=>{
 const ref=citationIndex(evidence)['result/next'][0][0];
 const changed={...evidence,'result/next':'43'};
 for(const bad of ['none','wat',false,1,'constructor','__proto__',null,ref+' '])
  assert.throws(()=>resolveCitations(evidence,answer(bad)));
 assert.throws(()=>resolveCitations(changed,answer(ref)));
 for(const k of ['source','quote']){
  const raw=answer(ref);raw.rows[0][k]='injected';assert.throws(()=>resolveCitations(evidence,raw));
 }
 const blocked=answer('none');blocked.rows[0].kind='blocked';
 assert.equal(assess([{id:'p'}],evidence,resolveCitations(evidence,blocked)),false);
});
