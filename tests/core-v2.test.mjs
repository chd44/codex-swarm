import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {roster,completeRoster} from '../skills/codex-swarm/scripts/planning-core.mjs';
import {lockContract,admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {verifyRun,reviewVersion} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {readSubmission} from '../skills/codex-swarm/scripts/review-submission.mjs';
import {envelope,operationChecks,disclose} from '../skills/codex-swarm/scripts/evidence-core.mjs';

const ask={id:'a',kind:'question',member:'owner',quote:'Report total?'};
const mail={id:'b',kind:'send',member:'check',to:'owner',body:'confirm',quote:'Send confirm.'};
const cmd={id:'c',kind:'replyCommand',member:'owner',replyTo:'check',command:'pwd',quote:'Run pwd before replying.'};
const goal=[ask,mail,cmd].map(r=>r.quote).join('\n');
function fixture(){
  const tasks=['owner','check'].map((id,i)=>({
    id,assignment:i?'verifier':'worker',title:id,model:'mock',effort:'high',role:i?'verifier':'worker',
    instruction:id,workspace:'read-only',dependencies:i?['owner']:[]}));
  return {mode:'read-only',tasks:[],messages:[],version:1,paused:true,connection:'ready',
    models:[{id:'mock',default:true,efforts:['high']}],reviewSend:{check:['owner']},
    taskContract:lockContract(goal,{items:[ask,mail,cmd]}),fixedPlan:{title:'example',review:{needed:true,reason:'required'},tasks}};
}
async function setup(){
  const s=fixture();
  const host=new Swarm(new EventEmitter(),s,()=>{});
  await host.begin(goal);
  assert.equal(s.planner.status,'done',s.planner.error);
  assert.equal(s.turnsUsed,0);
  const [w,t]=s.tasks;
  Object.assign(w,{turn:'one',status:'done',result:'42'});
  host.reviews.prepare(t);
  Object.assign(t,{turn:'two',status:'running'});
  host.reviews.lockQuestions(t,[{member:'owner',ref:'r1',quote:ask.quote}]);
  const m={id:'letter',from:'check',to:'owner',body:'confirm',issuedTurn:'two',turn:'three',dispatchId:'dispatch',started:2,
    deliveredAt:2,ended:5,status:'handled',reply:'checked',chain:'conversation',depth:1,
    replyOperations:[{operationId:'op',command:'pwd',turn:'three',mailId:'letter',dispatchId:'dispatch',start:3,end:4,exitCode:0}]};
  s.messages.push(m);
  return {s,t,w,m,host};
}
const pass={kind:'pass',reason:'independently verified'};
function finish({host,t}){
  t.result=JSON.stringify({report:'measured',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},
    items:[{key:'o1',missingPremise:null,requirement:1,...pass,evidence:'42'}]});
  t.status='done';
  host.reviews.finish(t,true,false);
  return t.verdict;
}
test('signed-off evidence changes after a live disclosure invalidate the decision',async()=>{
  const f=await setup();
  disclose(f.host,f.t,f.m);
  const v=finish(f);
  assert.equal(v.kind,'pass',v.reason);
  f.m.replyOperations[0].exitCode=1;
  f.host.reviews.finishDispatch(f.t);
  assert.equal(f.t.verdict.kind,'blocked');
});
test('visible worker letters and their operations share a single version and respect scope',async()=>{
  const {s,t,host,m}=await setup();
  m.from='owner';
  const version=()=>reviewVersion(s,t,host.mailroom);
  const a=version();
  assert.equal(envelope(m,['other']).operations,undefined);
  delete m.replyOperations;
  assert.notEqual(version(),a);
});
for(const [label,mutate] of Object.entries({
  absent:m=>delete m.replyOperations,
  duplicate:m=>m.replyOperations.push(m.replyOperations[0]),
  failed:m=>m.replyOperations[0].exitCode=2,
  late:m=>{m.ended=3;},
  wrongMail:m=>m.replyOperations[0].mailId='old',
  wrongDispatch:m=>m.dispatchId='old',
  wrongTurn:m=>m.turn='old',
  stopped:m=>m.stopRequested=true,
  inline:m=>m.inline=true,
  noReceipt:m=>m.reply=''
}))test('a model vote cannot override '+label+' operation evidence',async()=>{
  const f=await setup();mutate(f.m);
  assert.equal(operationChecks(f.s,f.t)[0].kind,'blocked');
  assert.notEqual(finish(f).kind,'pass');
});
test('new disclosure cannot rebase a modified source',async()=>{
  const {host,t,w,m}=await setup();
  w.result='changed';
  assert.throws(()=>disclose(host,t,m),/变化/);
});
test('a frozen roster still validates all owners and leaves only unknowns for planning',()=>{
  const s=fixture();
  s.taskContract=lockContract(goal,{items:[{id:'a',kind:'question',quote:ask.quote},mail,cmd]});
  assert.deepEqual(roster(s).missing,['a']);
  assert.throws(()=>completeRoster(s,{a:'someone-else'}));
  assert.throws(()=>completeRoster(s,{a:'owner',b:'owner'}));
  assert.equal(completeRoster(s,{a:'owner'}).acceptance.assignments.length,3);
});
test('cold restore checks authority, evidence, budget, event sequence and source identity',async()=>{
  const {s}=await setup();
  const initial=Ledger.initialize(s);
  const ledger=new Ledger(s),n=s.ledger.events.length;
  ledger.commit();
  assert.equal(initial.state,'waiting');assert.equal(s.ledger.events.length,n);
  s.turnsUsed=4;ledger.commit();
  checkLedger(JSON.parse(JSON.stringify(s)));
  for(const mutate of [
    x=>x.ledger.events.shift(),x=>x.ledger.events.reverse(),x=>x.messages[0].reply='changed',
    x=>x.turnsUsed=0,x=>x.paused=false,x=>x.tasks[0].result='changed',x=>delete x.ledger
  ]){
    const copy=structuredClone(s);mutate(copy);assert.throws(()=>checkLedger(copy));
  }
  assert.throws(()=>verifyRun({...s,coreId:'other'}));
  assert.throws(()=>verifyRun({...s,fixedPlan:{}}));
});
test('format recovery does not repair missing evidence, duplicate keys, or conflicting conclusions',()=>{
  const task={snapshot:{graded:true,revision:'abc'}};
  const valid=JSON.stringify({revision:'abc',report:'ok',decision:pass});
  const parse=result=>readSubmission({...task,result});
  assert.equal(parse(valid).kind,'pass');
  assert.equal(parse(['```json',valid,'```'].join('\n')).kind,'pass');
  for(const bad of [valid+valid,valid.replace('"pass"','"pass","kind":"return"'),valid.replace('abc','old'),
     valid.replace('"reason"','"other"'),'explanation\n'+valid])assert.equal(parse(bad),undefined);
});

import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';
import {checkLink} from '../skills/codex-swarm/scripts/conversation.mjs';
test('only a reserved, never-submitted read job can be resumed, with pause and budget preserved',async()=>{
  const {s,w,t}=await setup();
  s.turnBudget=5;s.turnsUsed=3;s.messages=[];
  Object.assign(t,{thread:null,turn:null,status:'starting',requestState:'reserved'});
  Ledger.initialize(s);
  for(const state of ['reserved','submitted']){
    const copy=structuredClone(s);
    const l=new Ledger(copy);
    copy.tasks[1].requestState=state;l.commit();
    checkLedger(copy);
    const change=recover(copy);
    assert.equal(change.length,1);
    assert.equal(copy.tasks[1].status,state==='reserved'?'queued':'stopped');
    assert.equal(copy.turnsUsed,state==='reserved'?2:3);
    assert.equal(copy.paused,true);
    assert.equal(copy.tasks[0].result,w.result);
    assert.equal(recover(copy).length,0);
  }
});
test('receipt must correspond to the named current sender turn without duplicates',async()=>{
  const {s,m}=await setup();
  m.from='owner';m.to='check';m.issuedTurn='one';
  assert.equal(checkLink(s,m),undefined);
  assert.ok(checkLink(s,{...m,issuedTurn:'old'}));
  s.messages.push({...m,id:'extra'});
  assert.ok(checkLink(s,m));
});
test('a clean format never authorizes semantic failure',async()=>{
  const {s,t,host,m}=await setup();
  disclose(host,t,m);
  t.status='done';
  t.result=JSON.stringify({report:'rejected',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},
    items:[{key:'o1',missingPremise:null,requirement:1,kind:'return',reason:'wrong answer',evidence:'42'}]});
  host.reviews.finish(t,true,false);
  assert.equal(t.verdict.kind,'return');
});

import {reviewSchema} from '../skills/codex-swarm/scripts/review-submission.mjs';
test('one pinned delivery can use a typed reference, keeping explanation out of the quote',async()=>{
  const {s,t,host,m}=await setup();
  disclose(host,t,m);
  t.status='done';
  assert.ok(reviewSchema(t).properties.items.items.anyOf.some(v=>v.properties.source?.enum[0]==='primary'));
  t.result=JSON.stringify({report:'check against the source',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},
    items:[{key:'o1',missingPremise:null,requirement:1,...pass,source:'primary'}]});
  host.reviews.finish(t,true,false);
  assert.equal(t.verdict.kind,'pass',t.verdict.reason);
  assert.equal(t.verdict.items[0].evidence,'42');
  s.tasks[0].result='changed';
  host.reviews.finishDispatch(t);
  assert.equal(t.verdict.kind,'blocked');
});
for(const ambiguity of ['two questions','two pieces','no source turn','not primary','empty']){
  test('a primary reference cannot cover '+ambiguity,async()=>{
    const {t}=await setup(),items=t.checkEvidence.items,row=items[0];
    if(ambiguity==='two questions')items.push({...row,key:'o2'});
    if(ambiguity==='two pieces')row.pieces.push({text:'yes',mailId:'mail'});
    if(ambiguity==='no source turn')delete row.turn;
    if(ambiguity==='not primary')row.pieces[0].mailId='receipt';
    if(ambiguity==='empty')row.pieces[0].text=' ';
    assert.equal(reviewSchema(t).properties.items.items.properties.source,undefined);
  });
}
test('timed obligations use the command clock; notifications cannot establish duration',async()=>{
  const {s,m,t}=await setup();
  const condition=s.acceptance.conditions.find(x=>x.command);
  condition.minimumMs=300;
  const op=m.replyOperations[0];
  for(const [durationMs,expected] of [[undefined,'blocked'],[-1,'blocked'],[299,'blocked'],[300,'pass'],[301,'pass']]){
    op.durationMs=durationMs;
    assert.equal(operationChecks(s,t)[0].kind,expected);
  }
  delete condition.minimumMs;delete op.durationMs;
  assert.equal(operationChecks(s,t)[0].kind,'pass');
  for(const bad of [0,null,1.25,-2,'30'])assert.throws(()=>lockContract(goal,{items:[ask,mail,{...cmd,minimumMs:bad}]}));
});

import {trackReplyCommand} from '../skills/codex-swarm/scripts/reply-evidence.mjs';
test('native duration is pinned to one command and conflicting duplicate completions fail closed',async()=>{
  const {m,s,t}=await setup();
  const job={m};
  delete m.replyOperations;
  m.started=m.deliveredAt=Date.now();m.status='delivering';
  const item={type:'commandExecution',id:'only',command:'pwd',exitCode:0,status:'completed',durationMs:365};
  const deliver=(method,payload)=>trackReplyCommand(s,job,method,{turnId:m.turn,item:payload});
  deliver('item/started',item);
  deliver('item/completed',item);deliver('item/completed',item);
  m.ended=Date.now();m.status='handled';
  assert.equal(m.replyOperations.length,1);
  assert.equal(operationChecks(s,t)[0].durationMs,365);
  deliver('item/completed',{...item,durationMs:377});
  assert.equal(operationChecks(s,t)[0].kind,'blocked');
});

import {Codex} from '../skills/codex-swarm/scripts/transport.mjs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
test('the production transport invokes the isolation probe before opening a review thread',()=>{
  // Nonexistent workspace: the local preflight must fail without opening a model session.
  assert.throws(()=>Codex.prototype.prepareReview(join(tmpdir(),randomUUID()),[]),/沙箱预检失败/);
});

test('duration belongs to the live receipt and cannot be added after disclosure',async()=>{
  const {host,t,m}=await setup();
  disclose(host,t,m);
  m.replyOperations[0].durationMs=31;
  assert.throws(()=>host.reviews.validateInputs(t),/变化/);
});
test('a free-form claim cannot substitute for a primary binding or quoted answer',async()=>{
  const {host,t,m}=await setup();
  disclose(host,t,m);
  t.result=JSON.stringify({report:'test',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},
    items:[{key:'o1',missingPremise:null,requirement:1,...pass,evidence:'The report says 42.'}]});
  t.status='done';
  host.reviews.finish(t,true,false);
  assert.equal(t.verdict.kind,'blocked');
});

async function claims(answer,quotes,change){
  const s=fixture();
  const goal='Give the owner and the day?';
  s.taskContract=lockContract(goal,{items:[{id:'pair',kind:'question',member:'owner',quote:'Give the owner and the day'}]});
  delete s.reviewSend;
  const host=new Swarm(new EventEmitter(),s,()=>{});
  await host.begin(goal);
  const [w,t]=s.tasks;
  Object.assign(w,{turn:'one',status:'done',result:answer});
  host.reviews.prepare(t);
  Object.assign(t,{turn:'two',status:'running'});
  host.reviews.lockQuestions(t,['Give the owner','and the day?'].map(quote=>({quote,ref:'r1',member:'owner'})));
  assert.deepEqual(t.checkEvidence.items.map(r=>r.claim),[1,2]);
  const items=quotes.map((evidence,i)=>({...pass,key:'o1-'+(i+1),missingPremise:null,requirement:i+1,evidence}));
  change?.(items,w);
  t.result=JSON.stringify({report:'verified',decision:pass,coverage:{r1:pass},items});
  t.status='done';host.reviews.finish(t,true,false);
  return t.verdict;
}
test('independently discovered claims require complete, separate and current evidence',async()=>{
  const body='Ari on Thursday',parts=['Ari','Thursday'];
  const valid=await claims(body,parts);
  assert.equal(valid.kind,'pass',valid.reason);
  assert.equal(valid.evidence.filter(x=>x.source==='semantic').length,2);
  for(const mutate of [
    rows=>rows.pop(),
    rows=>rows[1].evidence='Ari',
    rows=>rows[0].evidence=body,
    rows=>rows[1].requirement=1,
    rows=>rows[1].kind='return',
    rows=>{delete rows[0].evidence;rows[0].source='primary';},
    (_,w)=>w.result='new content'
  ])assert.notEqual((await claims(body,parts,mutate)).kind,'pass');
  assert.notEqual((await claims('Ari and Ari on Thursday',parts)).kind,'pass');
});

import {trackPrimary} from '../skills/codex-swarm/scripts/operations.mjs';
test('declared primary operations require the same actor, turn, order, duration and exit, without output',()=>{
  const actor={id:'west',status:'done',turn:'A'};
  const rules=[{kind:'primaryCommand',id:'first',member:'west',command:'date',minimumMs:2,quote:'Run date'},
    {kind:'primaryCommand',id:'second',member:'west',command:'pwd',after:'first',quote:'Run pwd'}];
  const goal='Run date. Run pwd. Report?';
  const lock=ops=>lockContract(goal,{items:[...ops,{kind:'question',id:'query',member:'west',quote:'Report?'}]});
  const s={tasks:[actor],acceptance:{conditions:lock(rules).items}};
  assert.throws(()=>lock([{...rules[0],after:'second'},rules[1]]),/成环/);
  assert.throws(()=>lock([rules[0],{...rules[1],member:'other'}]),/同一岗位/);
  const check=()=>operationChecks(s,{dependencies:['west']}).map(x=>x.kind);
  function issue(command,id,start,turnId='A'){
    for(const method of ['item/started','item/completed'])trackPrimary(s,actor,method,
      {turnId,item:{type:'commandExecution',command,id,exitCode:0,status:'completed',durationMs:2,aggregatedOutput:'unrelated'}},
      start+(method==='item/started'?0:2));
  }
  issue('date','old',1,'old');issue('whoami','ignored',1);
  assert.deepEqual(check(),['blocked','blocked']);
  issue('date','a',10);issue('pwd','b',14);
  assert.deepEqual(check(),['pass','pass']);
  assert.doesNotMatch(JSON.stringify(actor),/unrelated|whoami/);
  actor.primaryOperations[1].start=12;
  assert.deepEqual(check(),['pass','blocked']);
  actor.turn='B';
  assert.deepEqual(check(),['blocked','blocked']);
});

import {coverageGuide,reusesOriginal} from '../skills/codex-swarm/scripts/acceptance.mjs';
test('reveal uses same-turn references, keeps every contract and falls back on changed layout',async()=>{
  const {s,t,host}=await setup();
  assert.ok(reusesOriginal(s,t));
  const input=host.turnInput(t,s.cwd)[0].text;
  assert.ok(!input.includes(s.goal));
  assert.ok(input.includes('reportedModel')&&input.includes('confirm'));
  const guide=coverageGuide(s,t),rows=JSON.parse(guide.slice(guide.indexOf('[[')));
  const original=t.checkEvidence.coverage;
  assert.deepEqual(rows.map(r=>r[0]),original.map(r=>r.id));
  for(const [i,[ref,...links]] of rows.entries()){
    assert.equal(links.length,original[i].links.length);
    for(const [j,[kind,data]] of links.entries()){
      const full=s.acceptance[kind][original[i].links[j].index-1];
      data.refs??=[ref];
      data.quote??=original[i].text;
      if(kind==='questions')data.question??=data.quote;
      assert.deepEqual(data,full);
    }
  }
  assert.ok(!reusesOriginal(s,{...t,turn:'other'}));
  for(const goal of [s.goal+' ',s.goal.replace('\n','\n\n'),s.goal.replace('\n','  ')]){
    assert.ok(!reusesOriginal({...s,goal},t));
  }
});
test('single final review has no whole draft route and cannot skip citation or coverage checks',async()=>{
  for(const change of ['none','quote','wrong actor','no coverage','no reason','ambiguous','no source']){
    const {host,t,m}=await setup();
    disclose(host,t,m);
    const names=host.workerTools.available(t).map(x=>x.name);
    assert.ok(names.includes('swarm_requirements')&&!names.includes('swarm_review_check'));
    const row={key:'o1',missingPremise:null,requirement:1,...pass,evidence:'42'};
    const data={report:'explicitly checked',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},items:[row]};
    if(change==='quote')row.evidence='answer is 42';
    if(change==='wrong actor')row.evidence='checked';
    if(change==='no coverage')delete data.coverage.r3;
    if(change==='no reason')delete row.reason;
    if(change==='ambiguous')row.source='primary';
    if(change==='no source')delete row.evidence;
    t.result=JSON.stringify(data);t.status='done';
    host.reviews.finish(t,true,false);
    assert.equal(t.verdict.kind==='pass',change==='none',change);
  }
});
test('review diagnostics exclude text, stale tools and arguments',async()=>{
  const {host,t}=await setup();
  t.thread='review-thread';
  host.notice('turn/started',{threadId:t.thread,turn:{id:t.turn}});
  const p={threadId:t.thread,turnId:t.turn};
  for(const method of ['item/started','item/completed'])
    host.notice(method,{...p,item:{type:'agentMessage',id:'item',text:'private message',phase:'commentary'}});
  host.api.write=()=>{};
  for(const turnId of ['previous',t.turn])host.workerTools.request({method:'item/tool/call',id:5,
    params:{...p,turnId,tool:'swarm_requirements',arguments:{questions:[],contextRefs:['private argument']}}});
  assert.deepEqual(t.reviewTrace.tools.map(row=>row.tool),['swarm_requirements']);
  assert.equal(t.reviewTrace.outputs[0].bytes,15);
  assert.doesNotMatch(JSON.stringify(t.reviewTrace),/private/);
});

import {prepareTrace,traceProject,verifyTransfer} from '../skills/codex-swarm/scripts/project-proof.mjs';
test('registration delivers the upstream payload only after independent questions, on the same review turn',async()=>{
  const s=fixture();
  s.cwd=process.cwd();
  s.routing={needsReview:true,selected:'swarm'};
  s.projectReview={model:'mock',files:['package.json'],
    workflow:{singlePass:true,noMail:false,traceCommands:false,parallel:[],
      actors:s.fixedPlan.tasks.map(({id:member,assignment,dependencies:after})=>({member,assignment,after}))},
    controls:s.fixedPlan.tasks.map(({id:member})=>({member,read:[],write:[],checks:[]}))};
  const api=new EventEmitter(),host=new Swarm(api,s,()=>{});
  await host.begin(goal);
  assert.equal(s.planner.status,'done',s.planner.error);
  const [w,t]=s.tasks;
  Object.assign(w,{turn:'one',thread:'A',status:'done',result:'restricted-answer',
    projectTrace:{turn:'one',start:1,end:3,commands:0,actions:[]}});
  host.reviews.prepare(t);
  Object.assign(t,{turn:'two',thread:'B',status:'running'});
  s.projectAudit={reading:{checks:[]},alignment:{rows:[]},answers:{}};
  prepareTrace(t,'.',[],{});
  assert.doesNotMatch(host.turnInput(t,'.','turn/start')[0].text,/restricted-answer/);
  const p={turnId:t.turn,turn:{id:t.turn,status:'completed'},threadId:t.thread};
  traceProject(s,t,'turn/started',p,4);
  traceProject(s,t,'item/started',{...p,item:{id:'reg',type:'dynamicToolCall',tool:'swarm_requirements'}},5);
  let reply;
  api.write=x=>{reply=x;};
  assert.equal(host.workerTools.request({method:'item/tool/call',id:5,
    params:{...p,tool:'swarm_requirements',arguments:{questions:[{member:w.id,ref:'r1',quote:ask.quote}],contextRefs:['r2','r3']}}}),true);
  assert.ok(reply.result.success,reply.result.contentItems[0].text);
  assert.match(reply.result.contentItems[0].text,/restricted-answer/);
  assert.equal(t.projectTrace.handoff,undefined);
  traceProject(s,t,'turn/completed',p,6);
  verifyTransfer(s,t);
  assert.equal(t.projectTrace.handoff.channel,'swarm_requirements');
  assert.equal(t.projectTrace.handoff.bytes,Buffer.byteLength(reply.result.contentItems[0].text));
  assert.doesNotMatch(JSON.stringify(t.projectTrace),/restricted-answer/);
});

test('a verified quotation cannot override a missing material premise',async()=>{
  for(const mode of ['known','missing','omitted','empty','changed-policy']){
    const {s,t,host,m}=await setup();
    disclose(host,t,m);
    const before=reviewVersion(s,t,host.mailroom);
    const row={key:'o1',requirement:1,...pass,source:'primary'};
    if(mode!=='omitted')row.missingPremise=mode==='missing'?'Which rate applies to this account?':mode==='empty'?' ':null;
    if(mode==='changed-policy')delete t.checkEvidence.requirePremise;
    t.result=JSON.stringify({report:'verified',decision:pass,coverage:{r1:pass,r2:pass,r3:pass},items:[row]});
    t.status='done';host.reviews.finish(t,true,false);
    assert.equal(t.verdict.kind,mode==='known'?'pass':'blocked',mode+' '+t.verdict.reason);
    if(mode==='missing'){
      assert.equal(t.verdict.items[0].evidence,'42');
      assert.match(t.verdict.items[0].reason,/Which rate/);
      assert.equal(t.verdict.items[0].proof.kind,'pass');
      assert.equal(t.verdict.evidence.find(e=>e.source==='semantic').kind,'blocked');
      assert.match(t.verdict.reason,/Which rate/);
      assert.equal(t.verdict.submission.items.o1.kind,'pass');
    }
    if(mode==='changed-policy')assert.notEqual(before,reviewVersion(s,t,host.mailroom));
  }
});
test('a material gap on one independent subquestion blocks the combined answer',async()=>{
  const v=await claims('Lin Thursday',['Lin','Thursday'],rows=>{
    rows[0].missingPremise=null;
    rows[1].missingPremise='The reference week is unspecified';
  });
  assert.equal(v.kind,'blocked');
  assert.deepEqual(v.items.map(x=>x.kind),['pass','blocked']);
});

test('a repeated cell needs an exact, unique row from the same original answer',async()=>{
  const body='| 1 | Ari | north |\n| 2 | Ari | south |\n| 3 | Thursday |';
  const check=line=>claims(body,['Ari','Thursday'],items=>{items[0].answerLine=line;});
  assert.equal((await check(2)).kind,'pass');
  for(const line of [0,3,8,1.1,'2'])assert.notEqual((await check(line)).kind,'pass');
  assert.notEqual((await claims(body,['Ari','Thursday'])).kind,'pass');
  for(const text of ['Ari Ari\nAri\nThursday','Ari\nAri\nThursday'])
    assert.notEqual((await claims(text,['Ari','Thursday'],items=>{items[0].answerLine=1;})).kind,'pass');
  assert.notEqual((await claims('Ari Thursday\nAri',['Ari','Thursday'],items=>{items[0].answerLine=1;})).kind,'pass');
});

test('the original repeated table text can be pinned by physical line without replacing the vote',async()=>{
  const body='合计=726\r\n\r\n| 4 | 13 | 奇数，计入 | 13 |\r\n| 5 | 43 | 奇数，计入 | 56 |\r\n| 42 | 11 | 奇数，计入 | 683 |\r\n| 43 | 12 | 偶数，排除 | 683 |';
  const excerpts=['奇数，计入','| 683 |'];
  const bind=rows=>{rows[0].answerLine=3;rows[1].answerLine=6;};
  const good=await claims(body,excerpts,bind);
  assert.equal(good.kind,'pass',good.reason);
  assert.equal(good.items[0].evidence,'| 4 | 13 | 奇数，计入 | 13 |');
  assert.equal(good.items[1].evidence,'| 43 | 12 | 偶数，排除 | 683 |');
  assert.notEqual((await claims(body,excerpts,rows=>{bind(rows);rows[0].answerLine=2;})).kind,'pass');
  assert.notEqual((await claims(body,excerpts,rows=>{bind(rows);rows[1].kind='return';})).kind,'pass');
  assert.notEqual((await claims(body,excerpts,(rows,w)=>{bind(rows);w.result=body+'changed';})).kind,'pass');
});

test('one ordered record binds each split vote to a complete value at its position',async()=>{
  for(const [body,a,b] of [['54#RQFMTA','54','RQFMTA'],['036|AC-900','036','AC-900'],
      ['-17.25;XY9','-17.25','XY9'],['+3,450.60% / ZX_12','+3,450.60%','ZX_12']]){
    const ok=await claims(body,[a,b]);
    assert.equal(ok.kind,'pass',ok.reason);
    for(const excerpts of [[b,a],[a.slice(0,1),b],[a,b.slice(-1)],[a.slice(1),b]]){
      assert.equal((await claims(body,excerpts)).kind,'blocked',JSON.stringify(excerpts));
    }
  }
  for(const pair of [['54#','RQFMTA'],['54','#RQFMTA'],['54','RQFMTA']]){
    assert.equal((await claims('54#RQFMTA',pair)).kind,'pass');
    assert.equal((await claims('54#hidden#RQFMTA',pair)).kind,'blocked');
  }
});

test('a partial word cannot be laundered through a line number or prose',async()=>{
  for(const text of ['Ari on Thursday','Ari\nThursday']){
    for(const half of [['Ar','Thursday'],['Ari','day']]){
      assert.notEqual((await claims(text,half)).kind,'pass');
      if(text.includes('\n'))assert.notEqual((await claims(text,half,items=>{
        items[0].answerLine=1;items[1].answerLine=2;
      })).kind,'pass');
    }
  }
  assert.equal((await claims('Ari on Thursday',['Thursday','Ari'])).kind,'blocked');
});

test('a single registration and either lossless split refer to the same original work',async()=>{
  for(const split of [null,' format',' #']){
    const s=fixture(),goal='Give total format # code?';
    s.taskContract=lockContract(goal,{items:[{id:'pair',kind:'question',member:'owner',quote:goal}]});
    delete s.reviewSend;
    const host=new Swarm(new EventEmitter(),s,()=>{});
    await host.begin(goal);
    const [w,t]=s.tasks;
    Object.assign(w,{turn:'one',status:'done',result:'54#ABCDEF'});
    host.reviews.prepare(t);
    Object.assign(t,{turn:'two',status:'running'});
    const at=split?goal.indexOf(split):0;
    const quotes=split?[goal.slice(0,at),goal.slice(at).trim()]:[goal];
    host.reviews.lockQuestions(t,quotes.map(quote=>({member:w.id,ref:'r1',quote})));
    const items=t.checkEvidence.items.map(({key},i)=>({...pass,key,missingPremise:null,requirement:i+1,
      ...(split?{evidence:['54','ABCDEF'][i]}:{source:'primary'})}));
    t.result=JSON.stringify({report:'checked',decision:pass,coverage:{r1:pass},items});
    t.status='done';host.reviews.finish(t,true,false);
    assert.equal(t.verdict.kind,'pass',t.verdict.reason);
    assert.deepEqual([...new Set(t.verdict.items.map(x=>x.contractId))],['pair']);
  }
});

test('a complete quantity can touch Chinese prose but cannot lose its digits or unit',async()=>{
  const full='累计54公斤，标签为AB12';
  assert.equal((await claims(full,['54公斤','AB12'])).kind,'pass');
  for(const pair of [['54','AB12'],['4公斤','AB12'],['54公斤','AB']])
    assert.equal((await claims(full,pair)).kind,'blocked');
  assert.equal((await claims('54\nAB12',['AB12','54'])).kind,'blocked');
  assert.equal((await claims('54#AB12\nnote',['AB12','54'])).kind,'blocked');
  assert.equal((await claims('1/2 on Thursday',['1','Thursday'])).kind,'blocked');
  assert.equal((await claims('54kg on Thursday',['54','Thursday'])).kind,'blocked');
});

test('complete split citations may include their actual separator on either side',async()=>{
  for(const sep of ['#','＃','|','｜',';','；',' / ','  |  ']){
    const text='−57.5%'+sep+'MQTVKR';
    for(const pair of [['−57.5%','MQTVKR'],['−57.5%',sep.trimStart()+'MQTVKR'],['−57.5%'+sep.trimEnd(),'MQTVKR']]){
      const result=await claims(text,pair);
      assert.equal(result.kind,'pass',text+' '+result.reason);
      assert.deepEqual(result.items.map(x=>x.evidence),pair);
    }
  }
  for(const code of ['57','183'])
    assert.equal((await claims(code+'#MQTVKR',[code,'#MQTVKR'])).kind,'pass');
});

test('delimiter context never excuses overlap, missing signs, units, truncation or reversal',async()=>{
  for(const pair of [['57kg','#MQTVKR'],['−57','#MQTVKR'],['−57kg','#MQT'],['−57kg#','#MQTVKR'],
                     ['−57kg','|MQTVKR'],['−57kg','#'],['#MQTVKR','−57kg'],['−57kg#M','QTVKR']])
    assert.equal((await claims('−57kg#MQTVKR',pair)).kind,'blocked',JSON.stringify(pair));
  assert.equal((await claims('1/2#A',['2','A'])).kind,'blocked');
  assert.equal((await claims('57##CODE',['57','#CODE'])).kind,'blocked');
});

async function separateQuestions(body,quotes,{titles=['First count, label: cat','第二个数量，标签为 cats'],change}={}){
  const s=fixture(),goal=titles.map(x=>x+'。').join('\n');
  s.taskContract=lockContract(goal,{items:titles.map((quote,i)=>({
    id:'task'+i,kind:'question',member:'owner',quote,proof:'semantic'
  }))});
  delete s.reviewSend;
  const host=new Swarm(new EventEmitter(),s,()=>{});
  await host.begin(goal);
  const [w,t]=s.tasks;
  Object.assign(w,{turn:'one',status:'done',result:body});
  host.reviews.prepare(t);Object.assign(t,{turn:'two',status:'running'});
  const offer=JSON.stringify(reviewSchema(t)).includes('"answerLine"');
  host.reviews.lockQuestions(t,titles.map((quote,i)=>({member:w.id,ref:'r'+(i+1),quote:quote+'。'})));
  const items=quotes.map(([evidence,answerLine],i)=>({...pass,key:'o'+(i+1),missingPremise:null,requirement:i+1,evidence,answerLine}));
  change?.(items,w,t);
  t.result=JSON.stringify({report:'checked',decision:pass,coverage:{r1:pass,r2:pass},items});
  t.status='done';host.reviews.finish(t,true,false);
  return {...t.verdict,offer};
}

test('different obligations accept exact labelled lines in either order, including physical blank lines',async()=>{
  for(const numbered of [true,false]){
    const v=await separateQuestions('cats=5\r\n\r\ncat=5',[['cat=5',numbered?3:undefined],['cats=5',numbered?1:undefined]],{change:items=>items.reverse()});
    assert.equal(v.offer,true);assert.equal(v.kind,'pass',v.reason);
    assert.deepEqual(v.items.map(x=>x.evidence),['cat=5','cats=5']);
    assert.deepEqual(v.items.map(x=>x.proof.line),[3,1]);
  }
});

test('independent questions block swapped labels even if line, claim, reason or vote order is changed too',async()=>{
  for(const change of [undefined,rows=>rows.reverse(),rows=>{rows[0].requirement=2;rows[1].requirement=1;},
     rows=>{rows[0].reason='cats=54';rows[1].reason='cat=5';}]){
    for(const withLines of [false,true]){
      const v=await separateQuestions('cat=5\ncats=54',[['cats=54',withLines?2:undefined],['cat=5',withLines?1:undefined]],{change});
      assert.equal(v.kind,'blocked',v.reason);
    }
  }
});

test('no laundering a partial value or duplicate label through an answer line',async()=>{
  for(const [body,a,line] of [['cat=54\ncats=1','cat=5',1],['cat=54\ncats=1','cat',1],
    ['cat=54\ncats=1','cat=54',2],['cat=54\ncats=1','cat=54',0],['cat=54\ncats=1','cat=54',3],
    ['cat=54\ncats=1\ncat=3','cat=54',1],['cat=54\ncats=1\ncat=3','cat=54'],
    ['cat=54\ncats=1\ncat=54','cat=54',1],['cat=54\ncats=1','54'],
    ['cat=54\ncats=1','cat=54\ncats=1'],['cat=\ncats=1','cat=']]){
    const v=await separateQuestions(body,[[a,line],['cats=1']]);
    assert.equal(v.kind,'blocked',body+' '+a+' '+line);
  }
});

test('a free answer needs a unique link to the locked question, never just a guessed position',async()=>{
  const titles=['First count','Second count'];
  assert.equal((await separateQuestions('40\n23',[['40',1],['23',2]],{titles})).kind,'blocked');
  assert.equal((await separateQuestions('40\n23',[['23'],['40']],{titles})).kind,'blocked');
  assert.equal((await separateQuestions('task1=23\ntask0=40',[['task0=40'],['task1=23']],{titles})).kind,'pass');
  assert.equal((await separateQuestions('Second count: 23\nFirst count: 40',[['First count: 40',2],['Second count: 23',1]],{titles})).kind,'pass');
});

test('multi-question source identity and premise checks survive valid line numbers',async()=>{
  for(const change of [(a,w)=>w.turn='later',(a,w)=>w.result='cat=2\ncats=1',
     a=>a[0].missingPremise='unknown',a=>a[0].kind='return',a=>a[0].key='o2']){
    const v=await separateQuestions('cat=54\ncats=1',[['cat=54',1],['cats=1',2]],{change});
    assert.notEqual(v.kind,'pass');
  }
});

test('a suffix in an earlier label cannot shadow the correct physical row',async()=>{
  const titles=['总量，标签为 cat','最大值，标签为 bobcat'];
  for(const n of [undefined,2]){
    const v=await separateQuestions('bobcat=5\ncat=5',[['cat=5',n],['bobcat=5']],{titles});
    assert.equal(v.kind,'pass',v.reason);
  }
  const dup=['问题一，标签为 cat','问题二，标签为 cat'];
  assert.equal((await separateQuestions('cat=5\nbobcat=5',[['cat=5'],['bobcat=5']],{titles:dup})).kind,'blocked');
});

test('line numbers cannot replace or mix in a primary receipt',async()=>{
  const {t}=await setup();
  const item=t.checkEvidence.items[0];
  item.pieces=[{text:'a\nb'},{text:'c',mailId:'receipt'}];
  assert.ok(!JSON.stringify(reviewSchema(t)).includes('answerLine'));
  item.pieces=[{text:'a\nb'}];
  assert.ok(!JSON.stringify(reviewSchema(t)).includes('answerLine'));
});

test('same-line question citations split at a named neighbour, not at a numeric comma',async()=>{
  const body='cat=1,234，cats=9';
  const ok=await separateQuestions(body,[['cat=1,234'],['cats=9']]);
  assert.equal(ok.kind,'pass',ok.reason);
  for(const parts of [[['cat=1'],['cats=9']],[['cats=9'],['cat=1,234']],[['cat=1,234，cats=9'],['cats=9']]])
    assert.equal((await separateQuestions(body,parts)).kind,'blocked');
  assert.equal((await separateQuestions('cat=1；cat=7；cats=9',[['cat=1'],['cats=9']])).kind,'blocked');
});

test('an explicit label cannot be replaced with a different identifier',async()=>{
  const titles=['East, label: east.net.','西边，标签为「西区」'];
  const ok=await separateQuestions('西区：7\neast.net=8',[['east.net=8',2],['西区：7',1]],{titles});
  assert.equal(ok.kind,'pass',ok.reason);
  const v=await separateQuestions('task0=8\n西区：7',[['task0=8'],['西区：7']],{titles});
  assert.equal(v.kind,'blocked');
});

test('a numbered multi-answer uses the locked number, not submission position',async()=>{
  const titles=['First count','Second count'];
  const body='#2=23\n#1=40';
  assert.equal((await separateQuestions(body,[['#1=40'],['#2=23']],{titles})).kind,'pass');
  assert.equal((await separateQuestions(body,[['#2=23'],['#1=40']],{titles})).kind,'blocked');
});
