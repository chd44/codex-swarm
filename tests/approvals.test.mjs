import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Approvals} from '../skills/codex-swarm/scripts/approvals.mjs';
import {EventEmitter} from 'node:events';

function setup(){
  const t={id:'build',assignment:'worker',workspace:'inherit',status:'running',thread:'abc',turn:'123'};
  const s={tasks:[t],mode:'workspace-write',connection:'ready'};
  const replies=[],api=new EventEmitter();
  api.write=r=>replies.push(r);
  const a=new Approvals({api,s,log(){},changed(){}});
  let cards;
  api.on('approvalList',list=>{cards=list;});
  const ask=(params={},id=50)=>a.request({id,method:'item/commandExecution/requestApproval',
    params:{threadId:'abc',turnId:'123',itemId:'item',command:'secret-command',cwd:'/tmp',...params}});
  return {t,s,a,replies,ask,list:()=>cards};
}
test('approval keys grant only the displayed command once and never grant session policy',()=>{
  const f=setup();f.ask();f.ask({command:'another'},51);
  assert.ok(!JSON.stringify(f.s).includes('secret-command'));
  const [x,y]=f.list();
  assert.throws(()=>f.a.decide(x.key,'acceptForSession'));
  f.s.paused=true;
  assert.throws(()=>f.a.decide(x.key,'accept'));
  f.a.decide(y.key,'decline');f.s.paused=false;
  f.a.decide(x.key,'accept');
  assert.throws(()=>f.a.decide(x.key,'accept'));
  assert.deepEqual(f.replies,[{id:51,result:{decision:'decline'}},{id:50,result:{decision:'accept'}}]);
  assert.deepEqual(f.list(),[]);
});
test('only live development commands reach the manager',()=>{
  for(const p of [{kind:'writeStdin'},{kind:'humanCommand'},{turnId:'other'},{command:null},{networkApprovalContext:{}}]){
    const f=setup();f.ask(p);assert.equal(f.replies[0].result.decision,'decline');
  }
  for(const delta of [{assignment:'verifier'},{workspace:'read-only'},{phase:'blind'},{status:'done'}]){
    const f=setup();Object.assign(f.t,delta);f.ask();assert.equal(f.replies[0].result.decision,'decline');
  }
});
test('timeout, replacement, host resolution and disconnect make cards unusable',()=>{
  for(const mode of ['expiry','turn','resolved','disconnect']){
    const f=setup();f.ask();const c=f.list()[0];
    if(mode==='expiry')c.expires=0;
    if(mode==='turn')f.t.turn='new';
    if(mode==='resolved')f.a.resolved({threadId:'abc',requestId:50});
    f.a.prune(mode==='disconnect');
    assert.throws(()=>f.a.decide(c.key,'accept'));
    assert.equal(f.replies.length,mode==='resolved'?0:1);
    assert.ok(f.replies.every(x=>x.result.decision==='decline'));
  }
});
test('manager sees the complete reason or the request is declined',()=>{
  const f=setup(),reason='x'.repeat(1500)+'风险尾部';
  f.ask({reason});
  assert.equal(f.list()[0].reason.endsWith('风险尾部'),true);
  assert.equal(f.list()[0].reason,reason);
  assert.ok(!JSON.stringify(f.s).includes('风险尾部'));
  f.ask({reason:'x'.repeat(16385)},51);
  assert.equal(f.list().length,1);
  assert.deepEqual(f.replies,[{id:51,result:{decision:'decline'}}]);
});

test('a pending command shows a wait in member state and replay without exposing the approval card',async()=>{
  const {Swarm}=await import('../skills/codex-swarm/scripts/engine.mjs');
  const {s,t}=setup(),api=new EventEmitter();
  api.write=()=>{};
  Object.assign(s,{timeline:[],version:0,models:[]});
  Object.assign(t,{dependencies:[],events:[]});
  const h=new Swarm(api,s,()=>{});
  h.approvals.request({id:1,method:'item/commandExecution/requestApproval',params:{
    threadId:t.thread,turnId:t.turn,itemId:'a',command:'secret-command',cwd:'/tmp'}});
  assert.equal(t.waiting.kind,'approval');
  assert.equal(s.timeline.at(-1).agent.awaitingApproval,true);
  assert.ok(!JSON.stringify(s).includes('secret-command'));
  h.approvals.prune(true);
  assert.equal(t.waiting.kind,'none');
  assert.ok(!s.timeline.at(-1).agent.awaitingApproval);
});
