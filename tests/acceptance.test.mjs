import test from 'node:test';
import assert from 'node:assert/strict';
import {planRevision,compileAcceptance,requiredDispatch,settle} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {Mailroom} from '../skills/codex-swarm/scripts/messages.mjs';
import {observations,bindItems} from '../skills/codex-swarm/scripts/material-review.mjs';
import {WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';
import {readSubmission} from '../skills/codex-swarm/scripts/review-submission.mjs';

function fixture(){
  const a={id:'a',turn:'a1',thread:'ta',result:'X#1：5\nX#2：8\nY：可见',status:'done'};
  const b={id:'b',turn:'b1',status:'done'},c={id:'c',turn:'c1',status:'done'};
  const v={id:'v',turn:'v1',checkKind:'independent',dependencies:['a','b','c'],status:'done',checkEvidence:{}};
  const tasks=[a,b,c,v];
  const s={mode:'read-only',acceptanceProtocol:1,mailProtocol:2,tasks,messages:[],
    mailContract:{a:{b:1},b:{c:1},c:{}},reviewSend:{v:['a']},forwardContract:{b:{c:'a'}},
    materialContract:{a:{primary:['X'],files:{X:{path:'X.txt'},Y:{path:'Y.txt'}}}},textContract:[{member:'a',sourceAny:['Y']}]};
  const spec={replies:[],questions:[{member:'a',source:'X',question:'总量'},{member:'a',source:'X',question:'余量'},
    {member:'b',source:null,question:'摘要'},{member:'c',source:null,question:'结论'}],
    sends:[{member:'v',to:'a',body:'请确认'}],copies:[{member:'b',to:'c'}]};
  // Saved protocol 1 already contains numbered rows. No planner reparse.
  s.acceptance={questions:spec.questions.map((q,i)=>({...q,number:i+1})),sends:spec.sends,copies:spec.copies};
  const host={s,all:()=>tasks,record(){},changed(){},checkpoint(){},tick(){},dispatch:{success(){}}};
  const mail=host.mailroom=new Mailroom(host);
  return {s,a,b,c,v,spec,mail,tools:new WorkerTools(host)};
}
test('plan is scoped, cannot add authority or drop coverage',()=>{
  for(const bad of [
    f=>f.s.reviewSend.v=['b'], f=>f.spec.questions.splice(2), f=>delete f.s.forwardContract,
    f=>f.spec.questions.push({...f.spec.questions[0]})
  ]){
    const f=traced();bad(f);
    assert.throws(()=>compileTyped(f));
  }
});
test('two questions on one original require two answers at preflight and review',()=>{
  const {s,a,v,mail,tools}=fixture();
  const draft='X#1：5\nY：可见';
  assert.deepEqual(tools.inspect(a,'ta','a1',null,a.result),[]);
  assert.ok(tools.inspect(a,'ta','a1',null,draft).some(n=>n.detail.includes('余量')));
  a.result=draft;
  assert.throws(()=>bindItems(s,v,mail),/余量/);
  const reply={id:'letter',from:'b',to:'a',status:'handled',inline:true,turn:'a1',thread:'ta',receipt:true,reply:'X#2：8'};
  s.messages.push(reply);
  const items=bindItems(s,v,mail);
  assert.equal(items.find(x=>x.question==='余量').mailId,'letter');
  reply.turn='later';
  assert.throws(()=>bindItems(s,v,mail),/余量/);
  assert.ok(observations(s,'a',[{text:'X#9：5'}],{complete:false}).issues.length);
});
test('reviewer permission is optional, required action is bound to turn and actual dispatch',()=>{
  const {s,v}=fixture();
  v.result='已发信';
  const check=()=>requiredDispatch(s,v)[0].kind;
  assert.equal(check(),'return');
  const m={id:'m',from:'v',to:'a',body:'请确认',status:'queued',issuedTurn:'v1',dispatchId:'d'};
  s.messages.push(m);
  assert.equal(check(),'waiting');
  m.status='delivered';assert.equal(check(),'pass');
  m.body='其他';assert.equal(check(),'return');
  m.body='请确认';m.issuedTurn='old';assert.notEqual(check(),'pass');
  m.issuedTurn='v1';m.status='failed';assert.equal(check(),'blocked');
  s.acceptance.sends=[];assert.deepEqual(requiredDispatch(s,v),[]);
});

import {evaluate} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {Reviews} from '../skills/codex-swarm/scripts/reviews.mjs';
import {deliveryReady,reviewStage} from '../skills/codex-swarm/scripts/review-state.js';
import {auditItems,materialInput} from '../skills/codex-swarm/scripts/material-review.mjs';
import {unpackPlan} from '../skills/codex-swarm/scripts/plan.mjs';
test('exact forward is released once, only when the independent answer is confirmed',()=>{
  const {s,b,v,mail,tools}=fixture();
  const m={id:'p',from:'a',to:'b',chain:'k',depth:1,turn:'r1',status:'delivering',deliveredAt:1};
  s.messages.push(m);
  const job={t:b,m,thread:'tb',turn:'r1',result:'fully quoted'};
  mail.jobs.set('b',job);
  assert.match(tools.send(b,'r1',m,{body:'early',to:['c'],delivery:'after_task'}),/逐字转交/);
  assert.equal(s.messages.length,1);
  mail.finish(job,'handled');
  const f=s.messages[1];
  assert.equal(f.body,m.reply);
  assert.equal(f.parentId,m.id);
  assert.equal(f.issuedTurn,'r1');
  assert.equal(f.to,'c');
  f.status='handled';
  assert.deepEqual(mail.audit(v).differences,[]);
  mail.submitMail(b,'r1',[{to:'c',body:m.reply,immediate:false}],m);
  assert.equal(s.messages.length,2);
  f.body='substitution';
  assert.match(mail.audit(v).differences[0].detail,/逐字转交/);
  assert.equal(evaluate(mail,v,{kind:'pass'}).kind,'return');
});
test('a stopped or incomplete reply cannot cause an automatic forward',()=>{
  for(const status of ['failed','commentary','stopped']){
    const {s,b,mail}=fixture();
    const m={id:'p',from:'a',to:'b',chain:'k',depth:1,turn:'r1',status:'delivering',deliveredAt:1,stopRequested:status==='stopped'};
    s.messages.push(m);
    mail.finish({t:b,m,thread:'tb',turn:'r1',result:'draft',commentary:status==='commentary'},status==='failed'?'failed':'handled');
    assert.equal(s.messages.length,1);
  }
});
test('question-level proof is bound to the owner, not just an existing quote',()=>{
  const {s,b,c,v,mail}=fixture();
  v.dependencies=['b','c'];b.result='alpha';c.result='beta';
  const rows=v.checkEvidence.items=bindItems(s,v,mail);
  assert.equal(materialInput('.',rows).length,2);
  const entry=evidence=>({kind:'pass',reason:'reviewed',evidence});
  const answer={report:'ok',items:{o1:entry('alpha'),o2:entry('beta')},decision:{kind:'pass',reason:'ok'}};
  v.result=JSON.stringify(answer);
  assert.ok(readSubmission(v));
  assert.deepEqual(auditItems(s,v,mail,answer.items).map(x=>x.kind),['pass','pass']);
  answer.items.o2=entry('alpha');
  assert.equal(auditItems(s,v,mail,answer.items)[1].kind,'blocked');
  delete answer.items.o1;
  v.result=JSON.stringify(answer);
  assert.equal(readSubmission(v),undefined);
  c.turn='replaced';
  assert.throws(()=>auditItems(s,v,mail,answer.items),/变化/);
});
test('reviewer dispatch waits without passing, then resolves once with no second model turn',()=>{
  for(const status of ['handled','failed','delivered']){
    const {s,v,mail}=fixture();
    v.dependencies=['a'];delete s.mailContract;delete s.textContract;delete s.materialContract;
    s.acceptance.questions=s.acceptance.questions.slice(0,1);
    s.reviewProtocol=2;
    const reviews=new Reviews(mail.host);
    const events=[];mail.host.record=(_,event)=>events.push(event);
    reviews.prepare(v);
    const msg={from:'v',to:'a',id:'r',issuedTurn:'v1',dispatchId:'x',status:'queued',body:'请确认'};
    s.messages.push(msg);
    v.result=JSON.stringify({report:'ok',decision:{kind:'pass',reason:'valid'},items:{o1:{kind:'pass',evidence:'5',reason:'valid'}}});
    reviews.finish(v,true,false);
    assert.equal(reviewStage(v),'checking');
    assert.equal(deliveryReady(v),false);
    assert.ok(!events.includes('reviewPassed'));
    msg.status=status;reviews.finishDispatch(v);reviews.finishDispatch(v);
    assert.equal(deliveryReady(v),status!=='failed');
    assert.equal(events.filter(e=>e==='reviewPassed').length,status==='failed'?0:1);
  }
});
test('schema is closed, old records are not reinterpreted, missing evidence outranks a rejection',()=>{
  const {s,spec}=fixture();
  assert.throws(()=>unpackPlan({title:'ok',acceptance:spec}),/未知分工字段/);
  assert.throws(()=>unpackPlan({acceptance:{...spec,bogus:true}}));
  assert.throws(()=>unpackPlan({}));
  for(const acceptanceProtocol of [undefined,1,2,3])assert.throws(()=>compileAcceptance({acceptanceProtocol},[],spec),/旧计划/);
  assert.equal(settle([{kind:'return'},{kind:'blocked'}]).kind,'blocked');
  assert.equal(settle([{kind:'pass'},{kind:'waiting'}]).kind,'waiting');
});

test('locked replies use the same rule as the original contract and fail closed on conflict',()=>{
  const f=traced(),{s,spec,mail,tools,c,v}=f;
  const rule=spec.replies[0];
  const setup=()=>compileTyped(f);
  const m={from:'b',to:'c',id:'letter',status:'handled',body:'primary',reply:'primary',turn:'late'};
  s.messages.push(m);
  setup();setup();
  assert.equal(s.textContract.filter(r=>r.replyTo==='b').length,1);
  const inspect=()=>tools.inspect(c,'tc','late',m,m.reply).map(n=>n.kind);
  const audit=()=>mail.auditText({...v,dependencies:['c']}).differences.map(d=>d.check);
  assert.deepEqual(inspect(),['exact']);assert.deepEqual(audit(),['exact']);
  m.reply=rule.exact;assert.deepEqual(inspect(),[]);assert.deepEqual(audit(),[]);
  for(const change of [{exact:'不在原要求中'},{exact:'暂存'},{member:'a'},{replyTo:'v'}]){
    assert.throws(()=>compileTyped({...f,spec:{...spec,replies:[{...rule,...change}]}}));
    assert.equal(s.textContract.at(-1).exact,rule.exact);
  }
});

function compileTyped({s,spec}){
  const clauses=sourceClauses(s.goal);
  const items=Object.entries(spec).flatMap(([group,rows])=>rows.map(({refs,...row},i)=>{
    const ref=refs?.[0];
    return {...row,ref,kind:group.replace(/ies$/,'y').replace(/s$/,''),id:group+i,quote:clauses.find(r=>r.id===ref)?.text};
  }));
  const state={...s,acceptanceProtocol:4,taskContract:lockContract(s.goal,{items})};
  const plan=compileAcceptance(state,state.tasks,{assignments:items.map(({id,member})=>({id,member}))});
  s.textContract=state.textContract;
  return plan;
}

function traced(){
  const f=fixture(),{s,a,b,c,v,spec}=f;
  Object.assign(s,{acceptanceProtocol:2,reviewProtocol:2,goal:'核对总量、余量。整理摘要。给出结论。复核员寄「请确认」。把回复原样转交。收件人答「归档」。只读。'});
  delete s.acceptance;
  for(const t of s.tasks){t.assignment=t===v?'verifier':'worker';t.dependencies??=[];t.instruction='任务 '+t.id;}
  spec.questions.forEach((q,i)=>q.refs=['r'+(i+1)]);
  spec.sends[0].refs=['r5'];spec.copies[0].refs=['r6'];
  spec.replies=[{member:'c',replyTo:'b',exact:'归档',refs:['r7']}];
  spec.conditions=[{member:'a',refs:['r8']}];spec.letters=[];
  return f;
}
test('all original clauses are required, including each subquestion and action',()=>{
  for(const [name,i] of [['questions',1],['copies',0],['sends',0],['replies',0],['conditions',0]]){
    const {s,spec}=traced();
    spec[name].splice(i,1);
    assert.throws(()=>compileTyped({s,spec}),/原文|缺少/);
  }
  const {s,spec}=traced();
  assert.equal(compileTyped({s,spec}).requirements.length,8);
});
test('no empty reviews, unreviewed workers, unrelated original literals or ungrounded reviewer duties',()=>{
  for(const mutate of [
    f=>f.s.tasks.push({id:'extra',assignment:'worker',dependencies:[]}),
    f=>f.s.tasks.push({id:'empty',assignment:'verifier',dependencies:[],checkKind:'independent'}),
    f=>f.spec.sends[0].body='随便寄',
    f=>f.spec.replies[0].exact='余量',
    f=>f.spec.replies.push({...f.spec.replies[0]}),
    f=>f.spec.conditions[0].refs=['r999'],
    f=>f.spec.questions[0].refs=[],
    f=>f.s.textContract.push({member:'c',replyTo:'b',prefix:'冲突'})
  ]){
    const f=traced();mutate(f);
    const snapshot=JSON.stringify(f.s);
    assert.throws(()=>compileTyped(f));
    assert.equal(JSON.stringify(f.s),snapshot);
  }
});
test('deferred approval must recheck the same evidence as immediate approval',()=>{
  for(const change of ['result','turn','instruction','goal','contract','command','none']){
    const {s,v,a,mail}=fixture();
    v.dependencies=['a'];delete s.mailContract;delete s.textContract;delete s.materialContract;
    s.acceptance.questions=s.acceptance.questions.slice(0,1);s.reviewProtocol=2;
    const reviews=new Reviews(mail.host);
    reviews.prepare(v);
    const msg={from:'v',to:'a',id:'r',issuedTurn:'v1',dispatchId:'x',status:'queued',body:'请确认'};
    s.messages.push(msg);
    v.result=JSON.stringify({report:'ok',decision:{kind:'pass',reason:'valid'},items:{o1:{kind:'pass',evidence:'5',reason:'valid'}}});
    reviews.finish(v,true,false);
    assert.equal(v.verdict.kind,'waiting');
    if(change==='goal')s.goal='new';
    if(change==='contract')s.acceptance.questions[0].question='different';
    if(change==='command')v.checkEvidence.invalidCheck=true;
    if(['turn','result','instruction'].includes(change))a[change]='new';
    msg.status='handled';reviews.finishDispatch(v);
    assert.equal(deliveryReady(v),change==='none',change);
  }
});

import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sourceClauses,verifyScope} from '../skills/codex-swarm/scripts/acceptance.mjs';

function checklist(cwd,acceptanceProtocol=2){
  const {s,v,a,mail}=fixture();
  delete s.mailContract;delete s.textContract;delete s.forwardContract;delete s.materialContract;
  const questions=['总人数','出勤人数'];
  Object.assign(s,{cwd,acceptanceProtocol,reviewProtocol:2,tasks:[a,v],goal:'总人数？出勤人数？'+(cwd?'发「请确认」。':'')});
  a.dependencies=[];a.assignment='worker';v.assignment='verifier';v.dependencies=['a'];
  a.result='总人数 5，出勤人数 3';
  if(cwd){
    const data='总人数 5\n出勤人数 3';
    writeFileSync(join(cwd,'X.txt'),data);
    s.materialContract={a:{primary:['X'],files:{X:{path:'X.txt',sha256:createHash('sha256').update(data).digest('hex')}}}};
    a.result='X#1：5\nX#2：3';
  }
  const spec={questions:questions.map((question,i)=>({member:'a',question,source:cwd?'X':null,refs:['r'+(i+1)]})),
    conditions:[],copies:[],letters:[],replies:[],sends:cwd?[{member:'v',to:'a',body:'请确认',refs:['r3']}]:[]};
  // Restored protocol 2/3 state, including the original order of saved keys.
  const requirements=sourceClauses(s.goal).map((r,i)=>({...r,links:[i<2?
    {kind:'questions',member:'a',index:i+1}:{kind:'sends',member:'v',index:1}]}));
  s.acceptance={...spec,questions:spec.questions.map((q,i)=>({...q,number:i+1})),requirements};
  s.acceptance.revision=planRevision(s,s.tasks,s.acceptance);
  const reviews=new Reviews(mail.host);
  reviews.prepare(v);
  const ok={kind:'pass',reason:'已核实'};
  const answer={report:'ok',decision:ok,items:{o1:{...ok,...(cwd?{lines:[1]}:{evidence:'总人数 5'})},
    o2:{...ok,...(cwd?{lines:[2]}:{evidence:'出勤人数 3'})}},coverage:Object.fromEntries(v.checkEvidence.coverage.map(r=>[r.id,{...ok}]))};
  return {s,v,a,mail,reviews,answer};
}

test('reviewer must cover each original passage independently with distinct primary quotes',()=>{
  for(const [change,expected] of [['missing','blocked'],['extra','blocked'],['repeat','blocked'],['snapshot','blocked'],['return','return'],['none','pass']]){
    const {s,v,answer,reviews,a}=checklist();
    verifyScope(JSON.parse(JSON.stringify(s)));
    if(change==='missing')delete answer.coverage.r2;
    if(change==='extra')answer.coverage.r3=answer.decision;
    if(change==='repeat')answer.items.o2.evidence=answer.items.o1.evidence;
    if(change==='return')answer.coverage.r2.kind='return';
    if(change==='snapshot'){delete answer.coverage;delete v.checkEvidence.coverage;}
    v.result=JSON.stringify(answer);reviews.finish(v,true,false);
    assert.equal(v.verdict.kind,expected,change);
    if(expected==='pass'){
      reviews.finishDispatch(v);assert.equal(deliveryReady(v),true);
      a.result='另一份交付';reviews.finishDispatch(v);assert.equal(deliveryReady(v),false);
    }
  }
});

test('resuming delayed dispatch checks the saved submission, original file and turn exactly once',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'swarm-acceptance-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for(const change of ['file','turn','snapshot','submission','none']){
    const {s,v,mail,reviews,answer}=checklist(cwd);
    s.messages.push({from:'v',to:'a',id:'r',issuedTurn:'v1',dispatchId:'x',status:'queued',body:'请确认'});
    v.result=JSON.stringify(answer);reviews.finish(v,true,false);
    assert.equal(v.verdict.kind,'waiting');
    const saved=mail.host.s=JSON.parse(JSON.stringify(s)),review=saved.tasks[1];
    mail.host.mailroom=new Mailroom(mail.host);
    const resumed=new Reviews(mail.host),events=[];
    mail.host.record=(_,event)=>events.push(event);
    if(change==='file')writeFileSync(join(cwd,'X.txt'),'new');
    if(change==='turn')review.turn='other';
    if(change==='snapshot')delete review.checkEvidence;
    if(change==='submission')delete review.verdict.pending;
    saved.messages[0].status='delivered';
    resumed.finishDispatch(review);resumed.finishDispatch(review);
    assert.equal(review.verdict.kind,change==='none'?'pass':'blocked',change+' '+review.verdict.reason);
    assert.equal(events.length,1);assert.equal(saved.messages.length,1);
  }
});
test('passage boundaries preserve punctuation inside exact literals and decimal numbers',()=>{
  assert.deepEqual(sourceClauses('发送「A、B。」。Read 1.5. Check?').map(x=>x.text),['发送「A、B。」。','Read 1.5.','Check?']);
});

test('independent mappings survive delayed delivery and reject altered originals or locked entries',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'swarm-discovery-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for(const change of ['none','file','entry','wrong-ref','missing-lock','before-lock']){
    const {s,v,a,mail,reviews,answer}=checklist(cwd,3);
    const entries=['总人数？','出勤人数？'].map((quote,i)=>({member:'a',ref:'r'+(i+1),quote}));
    if(change==='before-lock'){
      a.result='changed';
      assert.throws(()=>reviews.lockQuestions(v,entries),/变化/);
      assert.equal(v.checkEvidence.discovery.questions,undefined);
      continue;
    }
    if(change!=='missing-lock')reviews.lockQuestions(v,entries);
    s.messages.push({from:'v',to:'a',id:'r',issuedTurn:'v1',dispatchId:'x',status:'queued',body:'请确认'});
    answer.items=Object.entries(answer.items).map(([key,value],i)=>({key,...value,requirement:change==='wrong-ref'?2-i:i+1}));
    v.result=JSON.stringify(answer);reviews.finish(v,true,false);
    if(['wrong-ref','missing-lock'].includes(change)){
      assert.equal(v.verdict.kind,'blocked');continue;
    }
    assert.equal(v.verdict.kind,'waiting',v.verdict.reason);
    const saved=mail.host.s=JSON.parse(JSON.stringify(s)),review=saved.tasks[1];
    mail.host.mailroom=new Mailroom(mail.host);
    const resumed=new Reviews(mail.host);
    if(change==='file')writeFileSync(join(cwd,'X.txt'),'new');
    if(change==='entry')review.checkEvidence.discovery.questions.pop();
    saved.messages[0].status='delivered';
    resumed.finishDispatch(review);resumed.finishDispatch(review);
    assert.equal(review.verdict.kind,change==='none'?'pass':'blocked',change+' '+review.verdict.reason);
    assert.equal(saved.messages.length,1);
  }
});

import {lockContract,contractGuide} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {verifyQuestions} from '../skills/codex-swarm/scripts/acceptance.mjs';

const stock='库存及上限各是多少？';
const fields=[{id:'R1',kind:'question',quote:'库存'},{id:'R2',kind:'question',quote:'上限'}];
test('contract preflight is independent of the roster and separates hints from obligations',()=>{
  const input={items:fields,hints:['可能需要图表']};
  const taskContract=lockContract(stock,input);
  const s={goal:stock,taskContract:JSON.parse(JSON.stringify(taskContract))};
  assert.match(contractGuide(s),/推断仅供参考/);
  assert.equal(s.taskContract.items.length,2);
  for(const bad of [{...input,unresolved:['给谁发？']},{items:[]},{items:[...fields,fields[0]]},
    {items:[{...fields[0],kind:'inference'}]},{items:[{...fields[0],quote:'缺货'}]},
    {items:[{...fields[0],optional:true}]},{items:[{...fields[0],kind:['question']}]},
    {items:[{...fields[0],kind:'send',member:'v',to:'a',body:'假原文'}]}])
    assert.throws(()=>lockContract(stock,bad));
  assert.throws(()=>lockContract(stock+'只读。',input),/未覆盖/);
  assert.throws(()=>lockContract(stock+stock,input),/不唯一/);
  assert.throws(()=>contractGuide({...s,goal:'新目标'}),/变化/);
  s.taskContract.items.pop();
  assert.throws(()=>contractGuide(s),/变化/);
});

test('assignments can move between teams without changing meaning, numbering or permissions',()=>{
  const goal=stock+'核对信「请确认」。';
  const items=[...fields,{id:'M',kind:'send',member:'v',to:'a',body:'请确认',quote:'核对信「请确认」。'}];
  const taskContract=lockContract(goal,{items});
  const {revision}=taskContract;
  const v={id:'v',checkKind:'independent',dependencies:['a','b']};
  const s={mode:'read-only',acceptanceProtocol:4,mailProtocol:2,goal,taskContract,tasks:[{id:'a'},{id:'b'},v]};
  const pairs=[{id:'M',member:'v'},{id:'R2',member:'b'},{id:'R1',member:'a'}];
  const compile=assignments=>compileAcceptance(s,s.tasks,unpackPlan({acceptance:{assignments}},4).spec);
  assert.throws(()=>compile(pairs),/授权/);
  s.reviewSend={v:['a']};
  for(const bad of [pairs.slice(1),pairs.slice(0,2),pairs.concat(pairs[0]),pairs.concat({id:'fake',member:'a'}),
    [{...pairs[0],member:'a'},...pairs.slice(1)],[{...pairs[0],kind:'condition'},...pairs.slice(1)]])
    assert.throws(()=>compile(bad));
  assert.throws(()=>unpackPlan({acceptance:{assignments:pairs,conditions:[]}},4));
  assert.equal(s.textContract,undefined);
  const first=compile(pairs);
  assert.deepEqual(first.questions.map(q=>[q.id,q.member,q.number]),[['R1','a',1],['R2','b',2]]);
  s.acceptance=compile([pairs[0],{id:'R2',member:'a'},{id:'R1',member:'b'}]);
  assert.equal(taskContract.revision,revision);
  assert.notEqual(first.revision,s.acceptance.revision);
  assert.equal(s.acceptance.sends[0].body,'请确认');
  verifyScope(JSON.parse(JSON.stringify(s)));
  s.taskContract.items[1].quote='其他';
  assert.throws(()=>verifyScope(s),/变化/);
});

test('same passage and owner do not allow swapping independently extracted questions',()=>{
  const s={goal:stock,mode:'read-only',acceptanceProtocol:4,mailProtocol:2,taskContract:lockContract(stock,{items:fields})};
  const v={id:'v',turn:'t',checkKind:'independent',dependencies:['a']};
  s.acceptance=compileAcceptance(s,[{id:'a'},v],{assignments:fields.map(({id})=>({id,member:'a'}))});
  v.checkEvidence={items:[1,2].map(number=>({number,member:'a',key:'o'+number})),
    discovery:{turn:'t',questions:['库存','及上限各是多少？'].map(quote=>({quote,member:'a',ref:'r1'}))}};
  verifyQuestions(s,v,{o1:{requirement:1},o2:{requirement:2}});
  assert.throws(()=>verifyQuestions(s,v,{o1:{requirement:2},o2:{requirement:1}}),/不符/);
});

test('task contracts cannot fall back to a planner-authored checklist after storage drift',()=>{
  const taskContract=lockContract(stock,{items:fields});
  for(const state of [{taskContract,acceptanceProtocol:3},{taskContract},{acceptanceProtocol:4}]){
    assert.throws(()=>verifyScope(state),/契约/);
  }
});

function fieldReview(ctx,{original='Mass: 5 kg\r\nVolume: 5 kg',value='5 kg',lines=[1],proof='field',label='Mass',judgment='pass'}={}){
  const cwd=mkdtempSync(join(tmpdir(),'swarm-field-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const {s,a,v,mail,tools}=fixture();
  const goal='Mass?';
  const item={id:'R7',kind:'question',source:'X',quote:'Mass',proof,...(proof==='field'?{label}:{})};
  const path=join(cwd,'X.txt');
  writeFileSync(path,original);
  const sha256=createHash('sha256').update(original).digest('hex');
  Object.assign(s,{cwd,goal,reviewProtocol:2,acceptanceProtocol:4,tasks:[a,v],
    taskContract:lockContract(goal,{items:[item]}),materialContract:{a:{primary:['X'],files:{X:{path:'X.txt',sha256}}}}});
  for(const name of ['textContract','mailContract','forwardContract','reviewSend'])delete s[name];
  v.dependencies=['a'];a.dependencies=[];a.result='X#1：'+value;
  s.acceptance=compileAcceptance(s,s.tasks,{assignments:[{id:'R7',member:'a'}]});
  const notes=tools.inspect(a,'ta','a1',null,a.result);
  const reviews=new Reviews(mail.host);
  reviews.prepare(v);
  reviews.lockQuestions(v,[{member:'a',ref:'r1',quote:goal}]);
  const pass={kind:'pass',reason:'reviewed'};
  v.result=JSON.stringify({report:'ok',decision:pass,coverage:{r1:pass},
    items:[{key:'o1',missingPremise:null,requirement:1,kind:judgment,reason:'independent reasoning',lines}]});
  reviews.finish(v,true,false);
  return {s,v,notes,path,reviews,sha256};
}

for(const [name,opts,expected,self] of [
  ['correct literal',{},'pass',true],
  ['whole line',{value:'Mass: 5 kg'},'pass',true],
  ['wrong unit',{value:'5 g'},'return',false],
  ['nearby number',{value:'15 kg'},'return',false],
  ['unsupported extra claim',{value:'5 kg or 15 kg'},'return',false],
  ['same number from another field',{lines:[2]},'blocked',true],
  ['citation padding',{lines:[1,2]},'blocked',true],
  ['ambiguous label',{original:'Mass: 5 kg\nMass: 7 kg'},'blocked',false],
  ['missing field',{original:'Volume: 5 kg'},'blocked',false],
  ['distinct multiword key',{original:'Mass: 5 kg\nMass index: 10'},'pass',true],
  ['partial key',{original:'Mass index: 10',value:'Mass index: 10'},'blocked',false],
  ['empty duplicate',{original:'Mass: 5 kg\nMass: '},'blocked',false],
  ['explicit multiword key',{label:'Dry mass',original:'Dry mass = 5 kg'},'pass',true],
  ['semantic conversion',{proof:'semantic',value:'5000 g'},'pass',true],
  ['semantic objection',{proof:'semantic',value:'5000 g',judgment:'return'},'return',true],
  ['model veto',{judgment:'blocked'},'blocked',true]
])test('independent field evidence: '+name,ctx=>{
  const {v,notes,sha256}=fieldReview(ctx,opts);
  assert.equal(v.verdict.kind,expected,v.verdict.reason);
  assert.equal(notes.length===0,self,JSON.stringify(notes));
  const records=v.verdict.evidence.filter(e=>e.requirement==='R7');
  assert.equal(records.length,2);
  assert.ok(records.every(e=>e.version===v.verdict.inputVersion&&e.sha256===sha256&&e.sourceTurn==='a1'));
  assert.equal(records[1].source,'semantic');
  assert.match(records[1].reason,/independent reasoning/);
  assert.equal(records[1].kind,opts.judgment||'pass');
  assert.equal(settle(v.verdict.evidence).kind,expected);
});

test('edited material invalidates a previously released decision even without a pending letter',ctx=>{
  const {v,reviews,path}=fieldReview(ctx);
  assert.equal(v.verdict.kind,'pass');
  writeFileSync(path,'Mass: 6 kg');
  reviews.finishDispatch(v);
  assert.equal(v.verdict.kind,'blocked');
  assert.ok(v.verdict.evidence.some(e=>e.source==='inputs'&&e.kind==='blocked'));
  assert.equal(deliveryReady(v),false);
});
test('field policy is locked by the caller, never the planner or worker',()=>{
  for(const overrides of [{proof:'field'},{source:'X',proof:'guess'},{source:'X',label:'X',proof:'semantic'}])
    assert.throws(()=>lockContract(stock,{items:[{...fields[0],...overrides}]}));
  const assignments=[{id:'R7',member:'a',proof:'semantic'}];
  assert.throws(()=>unpackPlan({acceptance:{assignments}},4));
  assert.equal(settle([]).kind,'blocked');
  assert.equal(settle([{kind:'pass'},{kind:'unknown'}]).kind,'blocked');
});
