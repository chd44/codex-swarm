import {test} from 'node:test';
import assert from 'node:assert/strict';
import {proof,prepareTrace,traceProject,stageTransfer,confirmDisclosure,verifyTransfer} from '../skills/codex-swarm/scripts/project-proof.mjs';

function setup(late=false){
 const from={id:'writer',turn:'w',thread:'A',status:'done',result:'private report',projectTrace:{turn:'w',start:1,end:2,commands:0}};
 const t={id:'judge',thread:'R',assignment:'verifier',dependencies:['writer'],status:'starting'};
 if(late)t.checkEvidence={discovery:{}};
 const s={projectStamp:'source',projectReview:{workflow:{singlePass:true},controls:[{member:'judge',read:[],checks:[]}]},tasks:[from,t]};
 prepareTrace(t,'/test',[],{});
 const start=()=>{
  t.turn='r';t.status='running';
  traceProject(s,t,'turn/started',{turn:{id:t.turn}},4);
 };
 const end=()=>traceProject(s,t,'turn/completed',{turn:{id:t.turn,status:'completed'}},8);
 const bind=()=>{
  const reports=[{member:from.id,text:'result '+from.result}];
  const data={upstream:[proof(s,from)]};
  const ctx={text:'intro\n'+JSON.stringify(data),data};
  const text='body\n'+reports[0].text+'\n'+ctx.text;
  stageTransfer(s,t,[{type:'text',text}],ctx,reports,late?'swarm_requirements':'turn/start');
  return [{type:'inputText',text}];
 };
 const register=()=>{
  traceProject(s,t,'item/started',{turnId:'r',item:{id:'Q',type:'dynamicToolCall',tool:'swarm_requirements'}},5);
  t.checkEvidence.discovery.questions=[{}];
 };
 return {s,t,from,start,end,bind,register};
}

for(const late of [true,false])test('handoff binds actual input, recipient, source version and completion '+late,()=>{
 const {s,t,from,start,end,bind,register}=setup(late);
 if(late){start();register();confirmDisclosure(s,t,bind());}
 else{bind();start();}
 assert.throws(()=>verifyTransfer(s,t));
 end();verifyTransfer(s,t);
 const receipt=proof(s,t).handoff;
 assert.equal(receipt.channel,late?'swarm_requirements':'turn/start');
 assert.equal(receipt.recipient,'judge');
 assert.deepEqual(receipt.results,['writer']);
 assert.deepEqual(receipt.receipts,['writer']);
 assert.deepEqual(receipt.steps,[]);
 assert.doesNotMatch(JSON.stringify(t),/private report/);
 const copy=structuredClone(s);verifyTransfer(copy,copy.tasks[1]);
 for(const alter of [x=>x.tasks[0].result='other',x=>x.tasks[0].projectTrace.end=10,
  x=>x.tasks[1].thread='different',x=>delete x.tasks[1].projectTrace.handoff,
  x=>x.tasks[1].projectTrace.handoff.payload='bad',x=>x.projectStamp='another']){
  const x=structuredClone(s);alter(x);assert.throws(()=>verifyTransfer(x,x.tasks[1]));
 }
});
test('an unacknowledged, reordered or undisclosed tool payload does not earn a receipt',()=>{
 const x=setup(true);x.start();
 assert.throws(x.bind);x.register();x.bind();
 assert.throws(()=>confirmDisclosure(x.s,x.t,[{type:'inputText',text:'truncated'}]));
 x.end();assert.throws(()=>verifyTransfer(x.s,x.t));
 const y=setup(true);y.start();y.register();y.bind();y.end();
 assert.throws(()=>verifyTransfer(y.s,y.t));
});
test('a sent report does not substitute for missing execution data',()=>{
 const {s,t}=setup(),body='private report';
 assert.throws(()=>stageTransfer(s,t,[{type:'text',text:body}],body,[{member:'writer',text:body}],'turn/start'));
});

test('response can precede a delayed tool start notice but must be acknowledged by turn completion',()=>{
 for(const notice of [false,true]){
   const {s,t,start,bind,end}=setup(true);
   start();t.checkEvidence.discovery.questions=[{}];
   confirmDisclosure(s,t,bind());
   if(notice)traceProject(s,t,'item/started',{turnId:'r',item:{id:'reg',type:'dynamicToolCall',tool:'swarm_requirements'}},5);
   end();
   if(notice)verifyTransfer(s,t);
   else assert.throws(()=>verifyTransfer(s,t));
 }
});
