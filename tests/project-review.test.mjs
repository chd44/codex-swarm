import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {lockProject,projectSources,discover,align,assess,ProjectReview,authorizeProject} from '../skills/codex-swarm/scripts/project-review.mjs';
import {Ledger,checkLedger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {recover} from '../skills/codex-swarm/scripts/recovery.mjs';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {coreId} from '../skills/codex-swarm/scripts/core-identity.mjs';

const goal=[{id:'r1',text:'Compare both cases.'}],files=[{file:'policy.txt',text:'A before B'}];
const clause={ref:'r1',type:'explicit',need:'compare',source:'r1',quote:'Compare',test:'compare source'};
const reading={checks:[clause],impact:'policy'};
const link={id:'p1',owners:['a'],status:'covered',reason:'assigned'};
const row={id:'p1',kind:'pass',source:'result/a',quote:'before',reason:'observed'};
const verdict={overall:'pass',rows:[row],summary:'checked',consistency:'matches',counterexample:'B first excluded'};
const plan={rows:[link],interfaces:'none'};
function fixture(ctx){
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'project-case-')));
  ctx.after(()=>fs.rmSync(cwd,{force:true,recursive:true}));
  fs.writeFileSync(path.join(cwd,'policy.txt'),files[0].text);
  const s={cwd,goal:goal[0].text,coreId,mode:'workspace-write',tasks:[],messages:[],turnsUsed:0,
    connection:'ready',projectReview:{files:['policy.txt'],model:'test'},routing:{selected:'swarm',needsReview:true}};
  Object.assign(s,admit(s,s.goal));
  s.planner={id:'@plan',status:'done'};
  s.tasks=['a','b','c'].map(id=>({id,assignment:'worker',status:'done',turn:id,dependencies:id==='b'?['a']:[],result:'A before B'}));
  return s;
}
test('review cannot omit a clause, invent a premise or upgrade a preference',ctx=>{
  const s=fixture(ctx);
  assert.throws(()=>discover([...goal,{id:'r2',text:'No change.'}],files,reading));
  assert.throws(()=>discover(goal,files,{...reading,checks:[clause,{...clause,type:'necessary',source:'policy.txt',quote:'not here'}]}));
  assert.throws(()=>align(s,[{...clause,id:'p1',type:'suggestion'}],{},plan));
  assert.throws(()=>assess([{id:'p1'}],{'result/a':'wrong'},verdict));
  assert.throws(()=>assess([{id:'p1'}],{'result/a':'before'},{...verdict,rows:[row,row]}));
  assert.equal(assess([{id:'p1'}],{'result/a':'before'},{...verdict,rows:[{...row,kind:'return'}]}),false);
});
test('hold only affected lanes; an unresolved key cannot be silently answered',ctx=>{
  const s=fixture(ctx),checks=[{...clause,type:'ambiguity',id:'p1'}];
  assert.throws(()=>align(s,checks,{},plan));
  assert.deepEqual(align(s,checks,{}, {...plan,rows:[{...link,status:'ask'}]}).hold,['a','b']);
  assert.deepEqual(align(s,checks,{p1:'confirmed'},plan).hold,[]);
  assert.throws(()=>align(s,checks,{p1:'confirmed'},{...plan,rows:[{...link,status:'ask'}]}));
  s.mailContract={b:{c:1}};
  assert.deepEqual(align(s,checks,{}, {...plan,rows:[{...link,status:'ask'}]}).hold,['a','b','c']);
});
test('input stamp and authority fail closed',ctx=>{
  const s=fixture(ctx);
  for(const file of ['../outside','.git/config','work/state.json','/etc/hosts']){
    assert.throws(()=>lockProject({...s,projectReview:{model:'test',files:[file]}}));
  }
  fs.writeFileSync(path.join(s.cwd,'policy.txt'),'new version');
  assert.throws(()=>projectSources(s));
});
test('three distinct threads, blind input, verified final, freshness and journal checks',async ctx=>{
  const s=fixture(ctx),api=new EventEmitter(),calls=[];
  for(const t of s.tasks)t.projectTrace={turn:t.turn,start:2,end:4,reads:[],commands:0,other:0};
  Ledger.initialize(s);const ledger=new Ledger(s);
  const h={s,api,checkpoint:()=>{ledger.commit();return true;},tick:()=>{},changed:()=>{},model:x=>x,effort:()=>'high',
    mailroom:{jobs:new Map()},dispatch:{available:()=>8-s.turnsUsed},usage:{start(){}}};
  api.call=async(m,p)=>{
    if(m==='thread/start'){
      assert.equal(p.config.features.shell_tool,false);
      assert.equal(p.config.skills.include_instructions,false);
      assert.equal(p.config.features.apps,false);assert.equal(p.config.web_search,"disabled");
      return {thread:{id:'thread'+calls.length},model:'test'};
    }
    const value=[{...reading,checks:[{ref:'r1',source:'r1',type:'explicit',first:1,last:1,need:'compare',test:'compare source'}]},plan,verdict][calls.length];
    calls.push(JSON.parse(p.input[0].text.split('\n').at(-1)));
    const turn={id:'turn'+calls.length,status:'completed'},threadId=p.threadId;
    api.emit('notice','item/completed',{threadId,turnId:turn.id,item:{type:'agentMessage',phase:'final_answer',text:JSON.stringify(value)}});
    api.emit('notice','turn/completed',{threadId,turn});
    return {turn};
  };
  const pr=new ProjectReview(h);
  for(let i=0;i<3;i++){pr.advance();await pr.inflight;}
  assert.equal(s.projectAudit.state,'passed',s.projectAudit.error);
  assert.equal(calls[0].tasks,undefined);
  assert.equal(calls[0].execution,undefined);
  assert.deepEqual(calls[0].files[0].lines,[[1,'A before B']]);
  assert.equal(calls[1].checks[0].quote,s.goal);
  assert.equal(calls[1].execution.mode,s.mode);
  assert.equal(calls[1].evidence,undefined);
  assert.equal(JSON.parse(calls[2].evidence['runtime/a']).incomplete,false);
  assert.equal(calls[2].evidence['result/a'],'A before B');
  assert.equal(s.turnsUsed,3);assert.equal(api.listenerCount('notice'),0);
  assert.equal(s.ledger.summary.state,'passed');
  checkLedger(s);assert.ok(authorizeProject(s));
  s.tasks[0].projectTrace.end=5;
  assert.throws(()=>authorizeProject(s));
  assert.throws(()=>checkLedger(s));
  s.tasks[0].projectTrace.end=4;
  s.tasks[0].result='changed';
  assert.throws(()=>authorizeProject(s));
  assert.throws(()=>checkLedger(s));
});
test('interrupted audit never auto-replays, modified continuation never resumes',ctx=>{
  const s=fixture(ctx);
  s.projectAudit={active:{stage:'discover'},state:'discover'};
  recover(s);
  assert.equal(s.projectAudit.state,'blocked');
  s.tasks[0].continuation={files:['x']};
  Ledger.initialize(s);s.tasks[0].continuation.files.push('tamper');
  assert.throws(()=>checkLedger(s));
});

test('final review does not spend a turn or certify a missing execution record',ctx=>{
  const s=fixture(ctx);
  s.projectAudit={state:'working',answers:{},history:[],reading};
  const pr=new ProjectReview({s,checkpoint:()=>true,changed(){},mailroom:{jobs:new Map()},dispatch:{available:()=>3}});
  pr.advance();
  assert.equal(s.projectAudit.state,'blocked');
  assert.match(s.projectAudit.error,/操作记录不完整/);
  assert.equal(s.turnsUsed,0);
});

for(const kind of ['budget','cooldown','source']){
  test('no project model request if '+kind+' changes during the thread handshake',async ctx=>{
    const s=fixture(ctx),api=new EventEmitter(),calls=[];s.turnBudget=3;s.turnsUsed=1;
    api.call=async method=>{
      calls.push(method);
      if(method!=='thread/start')throw Error('model request should not have been sent');
      if(kind==='budget')s.turnBudget=1;
      if(kind==='cooldown')s.cooldownUntil=Date.now()+60000;
      if(kind==='source')fs.writeFileSync(path.join(s.cwd,'policy.txt'),'changed');
      return {thread:{id:'opening'},model:'test'};
    };
    const pr=new ProjectReview({s,api,model:x=>x,effort:()=>'high',dispatch:{available:()=>s.turnBudget-s.turnsUsed},
      usage:{start(){}},mailroom:{jobs:new Map()},changed(){},tick(){},checkpoint:()=>true});
    pr.advance();await pr.inflight;
    assert.deepEqual(calls,['thread/start']);
    assert.ok(!s.projectAudit.active&&!s.projectAudit.final);
  });
}
