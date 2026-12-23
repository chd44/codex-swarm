import test from 'node:test';
import assert from 'node:assert/strict';
import {measure,trial} from './fixtures/obligation-trials.mjs';
import {admit,lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {compileAcceptance} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {Mailroom} from '../skills/codex-swarm/scripts/messages.mjs';
import {Reviews} from '../skills/codex-swarm/scripts/reviews.mjs';
import {reviewSchema} from '../skills/codex-swarm/scripts/review-submission.mjs';
import {inspectMaterials} from '../skills/codex-swarm/scripts/material-review.mjs';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

// Public development fixture, distinct from the out-of-tree evaluation data.
const sample={first:'转速峰值',second:'采样时刻',prefix:'转速',value:'42 rpm',code:'12:30',other:'44 rpm',
  letter:'核对采样',role:'rotor',packet:'F',domain:'test',separators:[': ',' = '],reverse:true};
test('score valid, corrupt, omitted and jointly missed obligations independently',()=>{
  const results=measure([sample]);
  assert.deepEqual(results.filter(row=>row.error||row.missing.length),[]);
  assert.equal(results.length,35);
  assert.match(trial(sample,'joint-question').reason,/采样时刻/);
  assert.match(trial(sample,'joint-action').reason,/核对信/);
  assert.match(trial(sample,'wrong-label').reason,/指定字段/);
});

function routeReview(scope,mutate){
  const a={id:'field',turn:'w',status:'done',dependencies:[],result:'open now'};
  const v={id:'verify',turn:'r',status:'done',checkKind:'independent',dependencies:[a.id]};
  const goal='Status?\nYou may contact the owner if necessary.';
  const items=[{kind:'question',id:'A',member:a.id,quote:'Status'},
    {kind:'condition',id:'B',member:v.id,quote:'You may contact the owner if necessary.'}];
  const s={goal,mode:'read-only',tasks:[a,v],messages:[],reviewSend:{verify:['field']},taskContract:lockContract(goal,{items})};
  Object.assign(s,admit(s,goal));
  s.acceptance=compileAcceptance(s,s.tasks,{assignments:items.map(({id,member})=>({id,member}))});
  const host={s,all:()=>s.tasks,record(){},changed(){},checkpoint(){}};
  host.mailroom=new Mailroom(host);
  const r=new Reviews(host);
  r.prepare(v);
  assert.deepEqual(reviewSchema(v).properties.routes.required,['field']);
  r.lockQuestions(v,[{member:a.id,ref:'r1',quote:'Status?'}]);
  const pass={kind:'pass',reason:'primary report'};
  v.result=JSON.stringify({report:'ok',decision:pass,coverage:{r1:pass,r2:pass},
    items:[{...pass,key:'o1',missingPremise:null,requirement:1,evidence:a.result}],
    routes:{field:{scope,reason:'You may contact the owner if necessary.'}}});
  mutate?.(v);
  r.finish(v,true,false);
  assert.equal(s.messages.length,0);
  return v.verdict;
}
for(const scope of ['optional','required','unclear'])test('permission without a contracted send: '+scope,()=>{
  const verdict=routeReview(scope);
  assert.equal(verdict.kind,scope==='optional'?'pass':'blocked',verdict.reason);
  assert.equal(verdict.evidence.find(e=>e.source==='scope').scope,scope);
});
test('unbound route inventory cannot change after independent registration',()=>{
  assert.equal(routeReview('optional',v=>delete v.checkEvidence.unassignedRoutes).kind,'blocked');
});

function preview(ctx,{goal,fields,lines,claim}){
  const cwd=mkdtempSync(join(tmpdir(),'field-test-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  writeFileSync(join(cwd,'M.txt'),lines);
  const file={path:'M.txt',sha256:createHash('sha256').update(lines).digest('hex')};
  const items=fields.map((q,i)=>({id:'r'+i,member:'a',...q}));
  const s={goal,cwd,mode:'read-only',materialContract:{a:{primary:['M'],files:{M:file}}},
    taskContract:lockContract(goal,{items})};
  Object.assign(s,admit(s,goal));
  s.acceptance=compileAcceptance(s,[{id:'a'},{id:'v',checkKind:'independent',dependencies:['a']}],
    {assignments:items.map(({id,member})=>({id,member}))});
  return inspectMaterials(s,'a',[{text:'M#1：'+claim}],{complete:false}).issues;
}
const ask={kind:'question',quote:'Length',source:'M',proof:'field',label:'Length'};
test('a background reference is explicitly accounted for, not a new deliverable',ctx=>{
  const data={goal:'Length (exclude Width)?',fields:[ask],lines:'Length: 77\nWidth: 23',claim:'77'};
  assert.match(preview(ctx,data).join(),/Width/);
  data.fields.push({kind:'condition',quote:'exclude Width'});
  assert.deepEqual(preview(ctx,data),[]);
});
test('a renamed key must not supersede a literal but can express an alias',ctx=>{
  const data={goal:'Length?',fields:[{...ask,label:'Depth'}],lines:'Length: 77\nDepth: 22',claim:'22'};
  assert.match(preview(ctx,data).join(),/指定字段/);
  data.lines='Depth: 22';
  assert.deepEqual(preview(ctx,data),[]);
});
test('a duplicated full key never degrades to a shorter prefix',ctx=>{
  assert.match(preview(ctx,{goal:'累计产量？',fields:[{kind:'question',quote:'累计产量',source:'M'}],
    lines:'累计: 3\n累计产量: 4\n累计产量: 4',claim:'3'}).join(),/唯一/);
});
