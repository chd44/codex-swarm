import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sourceHits,factPrompt} from '../skills/codex-swarm/scripts/review-facts.mjs';
import {materialInput} from '../skills/codex-swarm/scripts/material-review.mjs';

test('both reviewer inputs distinguish answer and receipt positions from original citations',ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'delivery-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const bytes='header\r\n\r\nvalue=99';
  writeFileSync(join(cwd,'record.txt'),bytes);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const expected=['A','B'],member='reader';
  const hits=sourceHits([{text:'A'},{text:'other\nB',mailId:'letter'}],expected);
  const before=JSON.stringify(hits);
  const facts=factPrompt({materials:[{member,hits,expected}],orders:[]});
  const [input]=materialInput(cwd,hits.map((hit,i)=>({...hit,key:'k'+i,member,path:'record.txt',sha256,observation:'99'})));
  const rows=JSON.parse(input.text.split('\n')[1]);
  const entries=JSON.parse(facts.split('\n')[1]).实际命中;
  for(const list of [entries,rows]){
    assert.deepEqual(list.map(x=>x.delivery),[{document:'answer',deliveryLine:1},{document:'receipt',mailId:'letter',deliveryLine:2}]);
    assert.ok(list.every(x=>!('line' in x)&&!('sha256' in x)));
  }
  assert.match(input.text,/3 value=99/);
  assert.equal(JSON.stringify(hits),before);
});

import {Reviews} from '../skills/codex-swarm/scripts/reviews.mjs';
test('blind draft can correct a partition before exposure and cannot confirm across turns',()=>{
  const reviews=new Reviews({s:{}});
  const text='Which path, in full?';
  const t={turn:'a',dependencies:['owner'],checkEvidence:{coverage:[{id:'x',text},{id:'y',text:'Constraints'}],discovery:{}}};
  const part=quote=>({quote,member:'owner',ref:'x'});
  const draft=[part('Which path'),part(', in full?')];
  const exposed=[];
  reviews.validateInputs=()=>{};
  reviews.lockQuestions=(_,entries)=>exposed.push(entries);
  assert.throws(()=>reviews.registerQuestions(t,draft,['y']),/尚未锁定/);
  t.turn='b';
  assert.throws(()=>reviews.registerQuestions(t,draft,['y']),/尚未锁定/);
  assert.deepEqual(exposed,[]);
  for(const refs of [[],['x'],['x','y'],['y','y'],['z']])
    assert.throws(()=>reviews.registerQuestions(t,[part(text)],refs),/完整分类/);
  reviews.registerQuestions(t,[part(text)],['y']);
  assert.deepEqual(exposed,[[part(text)]]);
});

import {reviewSchema} from '../skills/codex-swarm/scripts/review-submission.mjs';
test('blind transport restricts evidence formats without exposing planned keys or sizes',()=>{
  const schema=(...paths)=>reviewSchema({dependencies:['author'],checkEvidence:{
    discovery:{},items:paths.map((path,i)=>({key:'private'+i,path}))
  }}).properties.items.items;
  assert.deepEqual(schema('x.txt'),schema('a.txt','b.txt'));
  assert.ok(schema('x.txt').properties.lines);
  assert.ok(!schema('x.txt').properties.evidence);
  assert.ok(schema('a.png',undefined).properties.evidence);
  assert.equal(schema(undefined,'x.txt').anyOf.length,2);
  assert.doesNotMatch(JSON.stringify(schema('a.txt')),/private0|a\.txt/);
});

test('a context label cannot hide a missing owner before disclosure',()=>{
  const reviews=new Reviews({s:{}});
  const t={turn:'first',dependencies:['left','right'],checkEvidence:{
    coverage:[{id:'a',text:'Altitude?'},{id:'b',text:'Time?'}],discovery:{}}};
  const entries=[{member:'left',ref:'a',quote:'Altitude?'},{member:'right',ref:'b',quote:'Time?'}];
  reviews.validateInputs=()=>{};
  const exposed=[];
  reviews.lockQuestions=(_,questions)=>exposed.push(questions);
  assert.throws(()=>reviews.registerQuestions(t,entries.slice(0,1),['b']),/未登记主问题的执行岗 right/);
  assert.deepEqual(exposed,[]);
  assert.deepEqual(t.checkEvidence.discovery,{});
  reviews.registerQuestions(t,entries,[]);
  assert.deepEqual(exposed,[entries]);
});

import {inspectMaterials} from '../skills/codex-swarm/scripts/material-review.mjs';
test('draft provenance warnings distinguish copied lines, common lines and free observations',ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'draft-origin-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const files={};
  for(const [id,text] of Object.entries({left:'shared\nTitle=Amber\n',right:'shared\nTitle=Slate\n'})){
    writeFileSync(join(cwd,id+'.txt'),text);
    files[id]={path:id+'.txt',sha256:createHash('sha256').update(text).digest('hex')};
  }
  const s={cwd,materialContract:{reader:{primary:['left'],files}}};
  const inspect=(value,options={draft:true})=>inspectMaterials(s,'reader',[{text:'left: shared\nright: '+value}],options);
  const wrong=inspect('Title=Amber');
  assert.equal(wrong.warnings.length,1);
  assert.match(wrong.warnings[0],/right.*left/);
  assert.deepEqual(wrong.issues,[]);
  for(const v of ['shared','Title=Slate','the second title is Slate'])assert.equal(inspect(v).warnings,undefined);
  assert.equal(inspect('Title=Amber',{complete:false}).warnings,undefined);
  writeFileSync(join(cwd,'left.txt'),'changed');
  assert.match(inspect('Title=Amber').warnings[0],/版本/);
});

import {readSubmission} from '../skills/codex-swarm/scripts/review-submission.mjs';
test('itemized rejections belong to items, without losing mail or other members',()=>{
  const task={dependencies:['a','b'],checkEvidence:{facts:{},items:[{member:'a',key:'k',path:'input.txt'}]}};
  const schema=()=>reviewSchema(task).properties.decision.anyOf[1].properties.finding;
  const [mail,main]=schema().anyOf;
  assert.deepEqual(mail.properties.scope.enum,['后续回信','通信']);
  assert.deepEqual(main.properties.member.enum,['b']);
  assert.deepEqual(main.properties.scope.enum,['主任务']);
  const finding={member:'a',scope:'主任务',type:'事实错误',quote:'x',expected:'y',actual:'x'};
  const submit=()=>readSubmission({...task,result:JSON.stringify({report:'r',decision:{kind:'return',finding},
    items:{k:{kind:'return',reason:'wrong',lines:[1]}}})});
  assert.equal(submit(),undefined);
  finding.member='b';
  assert.equal(submit().kind,'return');
  task.dependencies=['a'];
  assert.deepEqual(schema().properties.scope.enum,['后续回信','通信']);
  finding.member='a';finding.scope='通信';
  assert.equal(submit().kind,'return');
});

import {materialGuide} from '../skills/codex-swarm/scripts/material-review.mjs';
test('worker read manifest counts pinned nonblank lines for this assignee only',ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'manifest-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const file=(path,data)=>{
    writeFileSync(join(cwd,path),data);
    return {path,sha256:createHash('sha256').update(data).digest('hex')};
  };
  const a=file('a.txt','privateText\r\n  \rnext'),b=file('b.txt',' \n');
  const s={cwd,materialContract:{w:{primary:['a'],files:{a,b}},z:{primary:['c'],files:{c:file('c.txt','secret')}}}};
  const guide=materialGuide(s,'w');
  assert.match(guide,/"a":2,"b":0/);
  assert.doesNotMatch(guide,/privateText|secret|c\.txt/);
  writeFileSync(join(cwd,'b.txt'),'replaced');
  assert.match(materialGuide(s,'w'),/无法核实/);
  delete b.sha256;
  assert.doesNotMatch(materialGuide(s,'w'),/"b":1/);
});

import {unpackQuestions,WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';
import {extractQuestions as extractRoster} from '../skills/codex-swarm/scripts/acceptance.mjs';
test('blind registration covers all owners and preserves cross-owner passage order',()=>{
  const t={dependencies:['b','a'],checkEvidence:{discovery:{},coverage:[{id:'r1',text:'first second'}]}};
  const tool=new WorkerTools({s:{},mailroom:{}}).available(t)[0];
  assert.deepEqual(tool.inputSchema.properties.questions.required,['b','a']);
  const a=[{ref:'r1',quote:'first '}],b=[{ref:'r1',quote:'second'}];
  assert.throws(()=>unpackQuestions(t,{a}));
  assert.throws(()=>unpackQuestions(t,{a,b:[]}));
  assert.throws(()=>unpackQuestions(t,{a,b,c:a}));
  assert.throws(()=>unpackQuestions(t,{a,b:[{...b[0],member:'a'}]}));
  assert.deepEqual(extractRoster(t,unpackQuestions(t,{a,b})).map(x=>x.member),['a','b']);
  assert.throws(()=>extractRoster(t,unpackQuestions(t,{a,b:[{ref:'r1',quote:'ond'}]})));
});

import {replyContext} from '../skills/codex-swarm/scripts/messages.mjs';
test('follow-up recovers only recipient conditions on the original contracted route',()=>{
  const s={taskContract:{items:[{group:'sends',member:'x',to:'y',body:'query'},
    {group:'conditions',member:'y',quote:'own constraint'},
    {group:'conditions',member:'z',quote:'private'},
    {group:'questions',member:'y',quote:'other work'}]}};
  const m={from:'x',body:'query'};
  const context=replyContext(s,'y',m);
  assert.match(context,/own constraint/);
  assert.doesNotMatch(context,/private|other work/);
  assert.equal(replyContext(s,'z',m),'');
  assert.equal(replyContext(s,'y',{...m,body:'another query'}),'');
  assert.equal(replyContext(s,'y',{...m,from:'z'}),'');
  assert.equal(replyContext({},'y',m),'');
});

test('item roles are explicit after disclosure without preselecting independent question numbers',ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'disclosed-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  writeFileSync(join(cwd,'data.txt'),'note');
  const base={path:'data.txt',member:'a',id:'d',sha256:createHash('sha256').update('note').digest('hex'),observation:'note',line:1};
  const items=[{...base,key:'o1',number:88},{...base,key:'o2'}];
  const rows=visible=>JSON.parse(materialInput(cwd,items,visible)[0].text.split('\n')[1]);
  assert.ok(rows(false).every(r=>!('role' in r)&&!('requirement' in r)));
  const [main,aux]=rows(true);
  assert.equal(main.role,'主答');
  assert.ok(!('requirement' in main)&&!('number' in main));
  assert.equal(aux.role,'补充观察');
  assert.equal(aux.requirement,null);
});

test('a literal line from the correct file can belong to another turn; hint only for an unambiguous shared key',ctx=>{
  const cwd=mkdtempSync(join(tmpdir(),'scope-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const files={};
  for(const [id,text] of Object.entries({a:'tag=red',b:'zone=east\nrank=high'})){
    writeFileSync(join(cwd,id+'.txt'),text);
    files[id]={path:id+'.txt',sha256:createHash('sha256').update(text).digest('hex')};
  }
  const s={cwd,materialContract:{writer:{primary:['a'],files}},acceptance:{questions:[{number:1,source:'a',member:'writer'}]},
    taskContract:{items:[{group:'conditions',quote:'provide rank'},{group:'conditions',member:'writer',quote:'later use zone'}]}};
  const check=(line,options={draft:true})=>inspectMaterials(s,'writer',[{text:'a#1: tag=red\nb: '+line}],options);
  assert.match(check('zone=east').warnings[0],/zone.*rank/);
  assert.equal(check('rank=high').warnings,undefined);
  assert.equal(check('zone=east',{complete:false}).warnings,undefined);
  s.taskContract.items[0].quote='zone and rank';
  assert.equal(check('zone=east').warnings,undefined);
});

test('shared passages get a blind second look without suppressing genuine shared questions',()=>{
  for(const confirm of [true,false]){
    const reviews=new Reviews({s:{}});
    const coverage=[{id:'a',text:'Common text'},{id:'b',text:'Height?'},{id:'c',text:'Weight?'}];
    const t={turn:'first',dependencies:['left','right'],checkEvidence:{coverage,discovery:{}}};
    const row=(member,i)=>({member,ref:coverage[i].id,quote:coverage[i].text});
    const rows=[row('left',0),row('right',0),row('left',1),row('right',2)];
    reviews.validateInputs=()=>{};
    const exposed=[];
    reviews.lockQuestions=(_,entries)=>exposed.push(entries);
    assert.throws(()=>reviews.registerQuestions(t,rows,[]),/尚未锁定/);
    assert.deepEqual(exposed,[]);
    const revised=confirm?rows:rows.slice(2);
    reviews.registerQuestions(t,revised,confirm?[]:['a']);
    assert.deepEqual(exposed,[revised]);
  }
});

test('blind partition errors identify conflicting and absent public refs without disclosing items',()=>{
  const reviews=new Reviews({s:{}});
  const t={checkEvidence:{coverage:[{id:'a'},{id:'b'},{id:'c'}],items:[{key:'hidden'}]}};
  assert.throws(()=>reviews.registerQuestions(t,[{ref:'a'}],['a','b']),e=>
    e.message.includes('未覆盖 ["c"]')&&e.message.includes('越组 ["a"]')&&!e.message.includes('hidden'));
});
