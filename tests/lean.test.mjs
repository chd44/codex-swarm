import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
const root={thread:'parent'};
const job=(id,deps=[],extra={})=>({id,title:id,instruction:'do '+id,dependencies:deps,...extra});
const reader=job('view',['a'],{assignment:'verifier'});
const author=job('a');
const requirement={id:'R1',owner:'a',text:'Check boundary conditions'};
const make=(options={})=>new Swarm(null,Swarm.create({cwd:process.cwd(),runDir:process.cwd(),owner:'parent',goal:'test',tasks:[author,reader],...options}));
const call=(h,op,id,fields={},who=root)=>h.run({op,id,...fields},who);
function join(h,id){
  const r=call(h,'assign',id);
  const w={thread:'thread-'+id,turn:'turn-'+id,path:'/root/'+r.args.task_name,parent:'parent'};
  call(h,'join',id,{nonce:r.nonce},w);
  return {w,p:JSON.parse(r.args.message)};
}
function end(h,id,w){h.observe(id,{...w,kind:'end',key:'end',at:333})}
for(const key of ['mailContract','textContract','orderContract','privateScratch','projectReview','operationGrants','reviewSend','forwardContract','materialContract','taskContract','unknownAuthority'])
  test('explicitly refuse unsupported '+key,()=>assert.throws(()=>make({[key]:{}})));
for(const [title,items] of Object.entries({empty:[],repeated:[requirement,requirement],undefinedOwner:[{...requirement,owner:'missing'}],wrongOwner:[{...requirement,owner:'view'}],blank:[{...requirement,text:' '}]})){
  test('invalid requirement '+title,()=>assert.throws(()=>make({requirements:items})));
}
test('each requirement needs an assigned owner and exact coverage from the worker and reviewer',()=>{
  const h=make({requirements:[requirement]});
  const {w,p}=join(h,'a');
  assert.deepEqual(p.requirements,[requirement]);
  for(const covers of [undefined,[],['R1','R2'],['R1','R1']])
    assert.throws(()=>call(h,'deliver','a',{text:'secret author draft',covers},w));
  call(h,'deliver','a',{text:'secret author draft',covers:['R1']},w);
  end(h,'a',w);
  const {w:v,p:q}=join(h,'view');
  assert.ok(!JSON.stringify(q).includes('secret author draft'));
  assert.deepEqual(q.requirements,[requirement]);
  assert.throws(()=>call(h,'deliver','view',{text:'ok',verdict:'pass'},v));
  call(h,'deliver','view',{text:'independent answer',verdict:'pass',covers:['R1']},v);
  end(h,'view',v);
  assert.equal(call(h,'accept','a').stage,'passed');
});
test('refuse review of mutable files when no fixed regression is provided',()=>{
  assert.throws(()=>make({write:true,tasks:[{...author,workspace:'worktree'},reader]}),/检查/);
});
test('reject duplicate dependencies and automatic message escalation',()=>{
  assert.throws(()=>make({tasks:[author,job('b',['a','a'])]}));
  const h=make(),{w}=join(h,'a');
  assert.throws(()=>call(h,'send','a',{text:'self'},w));
});
test('pending mail cannot be delivered twice and failed attempts are retained',()=>{
  const h=make(),{w}=join(h,'a');
  call(h,'send','a',{text:'one'});
  assert.throws(()=>call(h,'send','a',{text:'one'}));
  end(h,'a',w);assert.equal(h.s.messages[0].status,'failed');
});
test('replaying the same or older usage snapshot never decrements totals',()=>{
  const h=make(),{w}=join(h,'a');
  for(const [i,total] of [9,9,3].entries())h.observe('a',{...w,kind:'usage',key:i,usage:{total_tokens:total}});
  assert.equal(h.view().usage.total.totalTokens,9);
});
test('known observed models priced using cached subset without counting reasoning twice',()=>{
  const h=make(),{w}=join(h,'a');
  h.observe('a',{...w,kind:'usage',key:1,model:'gpt-6.2-sol',usage:{input_tokens:1000,cached_input_tokens:400,output_tokens:200,reasoning_output_tokens:90,total_tokens:1200}});
  assert.equal(h.view().usage.total.credits,.081);
  assert.equal(h.view().usage.total.unpricedTokens,0);
});
test('requested model alone never turns estimates into known credits',()=>{
  const h=make({tasks:[{...author,model:'gpt-6.2-sol'}]}),{w}=join(h,'a');
  h.observe('a',{...w,kind:'usage',key:1,usage:{total_tokens:600}});
  assert.equal(h.view().usage.total.unpricedTokens,600);
});
test('reviewer may not be messaged while blindly reviewing',()=>{
  const h=make(),{w}=join(h,'a');call(h,'deliver','a',{text:'a'},w);end(h,'a',w);
  join(h,'view');assert.throws(()=>call(h,'send','view',{text:'hint'}));
});
test('read-only client has no dispatch or storage controller',()=>{
  for(const file of ['panel.html','panel.js','hive.js']){
    const bytes=fs.readFileSync(new URL('../skills/codex-swarm/scripts/'+file,import.meta.url),'utf8');
    assert.equal(/\/action\b|\/storage\b|openTask\(|memberChat|openRetry\(|stopMailButton\(|openReview\(/.test(bytes),false,file);
  }
});
test('no old server, transport or multi-stage planning dependencies',()=>{
  for(const name of ['transport.mjs','server.mjs','storage-ui.js','dispatch.mjs','project-review.mjs','groups.mjs','outbox.mjs','worker-tools.mjs','plan.mjs','reviews.mjs'])
    assert.equal(fs.existsSync(new URL('../skills/codex-swarm/scripts/'+name,import.meta.url)),false,name);
});
