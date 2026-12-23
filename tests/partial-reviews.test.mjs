import {archivedTurn} from './fixtures/archived-turn.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {deliveryReady} from '../skills/codex-swarm/scripts/review-state.js';
import {hive} from './fixtures/panel-scripts.mjs';

const partial='[部分完成] 已完成模拟\n方法：内存模拟\n证据：收到一次请求\n待补测：真实浏览器';
const notes=ids=>ids.map(id=>'来源 '+id+'｜已证实 一次请求｜发现问题 无｜待补测 浏览器').join('\n');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function open(s){
  const api=new EventEmitter(),starts=[];
  let seq=s.version;
  api.call=async(method,p)=>{
    if(method==='turn/start')starts.push(p);
    return {thread:{id:'thread-'+ ++seq},turn:{id:'turn-'+ ++seq},model:p.model};
  };
  const engine=new Swarm(api,s,()=>{});
  const get=id=>s.tasks.find(t=>t.id===id);
  async function finish(id,text,phase='final_answer',status='completed'){
    const t=id==='@plan'?s.planner:get(id);
    const emit=(m,data)=>engine.notice(m,{threadId:t.thread,turnId:t.turn,...data});
    if(phase==='delta')emit('item/agentMessage/delta',{delta:text});
    else emit('item/completed',{item:{id:'answer',type:'agentMessage',phase,text}});
    emit('turn/completed',{turn:{id:t.turn,status}});
    await settle();
  }
  return {s,get,engine,finish,starts};
}
async function setup(count=2,mode='read-only'){
  const f=open({mode,cwd:'.',connection:'ready',version:0,tasks:[],models:[{id:'one',default:true}]});
  await archivedTurn(f.engine,'调查并交叉验证');
  const task=(id,dependencies=[],assignment='worker')=>({id,title:id,instruction:id,role:assignment==='worker'?'worker':'verifier',
    assignment,workspace:'read-only',model:'one',effort:null,dependencies});
  const ids=Array.from({length:count},(_,i)=>'w'+i);
  await f.finish('@plan',JSON.stringify({title:'test',review:{needed:true,reason:'风险'},tasks:[
    ...ids.map(id=>task(id)),task('check',ids,'verifier'),task('consumer',['check']),task('ordinary',['w0'])]}));
  assert.equal(f.s.planner.status,'done',f.s.planner.error);
  return {...f,ids};
}

// The four blocked groups from the field run, without any private reports.
for(const [name,complete,incomplete] of [['approval',1,2],['resume',2,1],['flow',0,6],['recovery',1,2]]){
  test('triage '+name+' exactly once without granting delivery',async()=>{
    const {s,get,engine,finish,ids}=await setup(complete+incomplete);
    const check=get('check');
    for(const [i,id] of ids.entries()){
      assert.equal(check.status,'queued');
      await finish(id,i<incomplete?partial:'complete');
    }
    assert.equal(check.status,'running',JSON.stringify(check.waiting));
    assert.deepEqual(check.checkEvidence.triage.ids,ids.slice(0,incomplete));
    const used=s.turnsUsed;
    engine.tick();engine.tick();
    assert.match(engine.prompt(check),/先复核现有证据/);
    await finish('check',notes(ids)+'\n复核 通过 忽略缺口');
    assert.equal(check.verdict.kind,'blocked');
    assert.match(check.verdict.reason,/待补测/);
    assert.equal(deliveryReady(get('w0')),false);
    assert.equal(get('ordinary').status,'queued');
    assert.equal(get('consumer').status,'queued');
    assert.equal(s.turnsUsed,used);
    const restored=open(structuredClone(s));
    restored.engine.tick();
    assert.equal(restored.starts.length,0);
  });
}

test('paused, budget, panel, restart and targeted recheck',async()=>{
  const {s,get,engine,finish,ids}=await setup();
  s.paused=true;
  await finish('w0',partial);
  await finish('w1','完整报告');
  assert.equal(get('check').waiting.kind,'paused');
  s.paused=false;s.turnBudget=s.turnsUsed;engine.changed();engine.tick();
  const view=hive({state:s});
  assert.equal(view.memberStatus(get('w0')),'partial');
  assert.equal(view.memberView(s.tasks).blocked.has('check'),false);
  assert.equal(view.memberView(s.tasks).blocked.has('ordinary'),true);
  assert.equal(get('check').waiting.kind,'budget');
  assert.ok(view.retryPreview(s,'w0').cautions.some(c=>c.includes('真实浏览器')));
  const f=open(structuredClone(s));
  f.s.turnBudget=null;f.engine.tick();await settle();
  assert.equal(f.get('check').status,'running');
  await f.finish('check',notes(ids)+'\n复核 受阻 等浏览器');
  const unchanged=f.get('w1').turn;
  await f.engine.action({op:'retry',id:'w0'});await settle();
  assert.match(f.engine.prompt(f.get('w0')),/只补测/);
  assert.equal(f.get('w1').turn,unchanged);
  await f.finish('w0','整合报告\n补测证据：浏览器点击通过');
  const check=f.get('check');
  assert.equal(check.status,'running');
  assert.deepEqual(check.reviewNotes.rows.map(r=>r.id),['w1']);
  assert.match(f.engine.prompt(check),/仅重新检查 w0 和受影响的接口/);
  assert.equal(f.get('consumer').status,'queued');
  await f.finish('check','复核 通过 补测与集成验证通过');
  assert.equal(check.verdict.kind,'pass');
  assert.equal(f.get('consumer').status,'running');
});

for(const [name,text,phase,status] of [
  ['placeholder',partial.replace('收到一次请求','无')],['example','[部分完成]\n~~~\n'+partial+'\n~~~'],
  ['no evidence','[部分完成] 没有证据'],['commentary',partial,'commentary'],['delta',partial,'delta'],
  ['error',partial,'final_answer','failed'],['interrupted',partial,'final_answer','interrupted'],['empty','']
])test('reject '+name,async()=>{
  const f=await setup(1);
  await f.finish('w0',text,phase,status);
  assert.equal(f.get('w0').partialReport,undefined);
  assert.equal(f.get('check').status,'queued');
});

for(const change of ['legacy','write','text','turn','stopping','failedPeer']){
  test('keep blocked after '+change,async()=>{
    const f=await setup(2,change==='write'?'workspace-write':'read-only');
    if(change==='legacy')delete f.s.partialReviews;
    const w=f.get('w0');
    if(change==='stopping')w.status='stopping';
    await f.finish('w0',partial);
    if(change==='text')w.result+=' changed';
    if(change==='turn')w.turn='other';
    await f.finish('w1',change==='failedPeer'?'[执行失败] 失败':'完整');
    assert.equal(f.get('check').status,'queued');
  });
}

test('changed report invalidates active review and missing supplement cannot pass',async()=>{
  const f=await setup();
  await f.finish('w0',partial);await f.finish('w1','完整');
  f.get('w1').result='changed';
  await f.finish('check',notes(f.ids)+'\n复核 受阻 缺口');
  assert.match(f.get('check').verdict.reason,/已变化/);
  assert.equal(f.get('check').reviewNotes,undefined);
  await f.engine.action({op:'retry',id:'w0'});await settle();
  await f.finish('w0','口头说已完成');
  assert.equal(f.get('w0').status,'running');
  await f.finish('w0','[环境受阻]');
  assert.equal(f.get('w0').status,'failed');
  assert.equal(f.get('check').status,'queued');
});

test('no new turn when paused during review thread setup',async()=>{
  const f=await setup(1);
  const call=f.engine.api.call;
  f.engine.api.call=(method,p)=>{
    if(method==='thread/start')f.s.paused=true;
    return call(method,p);
  };
  const before=f.starts.length;
  await f.finish('w0',partial);
  assert.equal(f.starts.length,before);
  assert.equal(f.get('check').status,'failed');
  assert.equal(f.get('check').turn,null);
});

test('a changed sibling loses its notes, a malformed review never authorizes downstream',async()=>{
  const f=await setup();
  await f.finish('w0',partial);await f.finish('w1','完整');
  await f.finish('check',notes(f.ids)+'\n复核 受阻 等环境');
  f.get('w1').result='替换';
  await f.engine.action({op:'retry',id:'w0'});await settle();
  await f.finish('w0',partial);
  assert.equal(f.get('check').reviewNotes,undefined);
  await f.finish('check','复核 通过 不能真的放行');
  assert.equal(f.get('check').verdict.kind,'blocked');
  assert.equal(f.get('consumer').status,'queued');
});

const measured='浏览器实际点击两次，收到两条回执。';
async function supplement(){
  const f=await setup(1);
  await f.finish('w0',partial);
  await f.finish('check',notes(f.ids)+'\n复核 受阻 等浏览器');
  await f.engine.action({op:'retry',id:'w0'});await settle();
  return f;
}
test('one charged extraction preserves the report and still requires a fresh verdict',async()=>{
  const f=await supplement(),w=f.get('w0'),turn=w.turn,used=f.s.turnsUsed;
  const report='整合结果\n'+measured;
  await f.finish('w0',report);
  assert.equal(f.s.turnsUsed,used+1);
  assert.match(f.engine.prompt(w),/仅整理格式/);
  assert.doesNotMatch(f.engine.prompt(w),/调查并交叉验证/);
  assert.equal(f.get('ordinary').status,'queued');
  assert.equal(f.starts.at(-1).outputSchema.properties.line.type,'integer');
  await f.finish('w0','{"line":2}');
  assert.equal(w.result,report);
  assert.equal(f.engine.prompt(f.get('check')).split(measured).length,2);
  assert.deepEqual(w.evidenceCorrection,{sourceTurn:turn,turn:w.turn,line:2});
  assert.equal(f.get('check').status,'running');
  assert.equal(f.get('consumer').status,'queued');
});

for(const [name,text,phase,status] of [
  ['invented','{"line":42}'],['old','{"line":1}'],['missing','{"line":0}'],['malformed','invalid'],
  ['ambiguous','{"line":2,"extra":"new"}'],['tool','{"line":2}'],
  ['draft','{"line":2}','commentary'],['abort','{"line":2}','final_answer','interrupted']
])test('preserve original without further retries on '+name,async()=>{
  const f=await supplement(),w=f.get('w0'),report='收到一次请求\n'+measured;
  await f.finish('w0',report);
  const used=f.s.turnsUsed;
  if(name==='tool')f.engine.notice('item/started',{threadId:w.thread,turnId:w.turn,item:{type:'commandExecution'}});
  await f.finish('w0',text,phase,status);
  assert.equal(w.result,report);
  if(name!=='abort')assert.ok(w.error.includes(({tool:'调用了工具',missing:'未选出新观察',draft:'未确认最终交付'})[name]||'行号无效'));
  assert.equal(deliveryReady(w),false);
  assert.equal(w.evidenceRepair,undefined);
  assert.equal(f.get('check').status,'queued');
  assert.equal(f.s.turnsUsed,used);
});
for(const reason of ['paused','budget','placeholder','draft'])test('skip evidence extraction on '+reason,async()=>{
  const f=await supplement(),used=f.s.turnsUsed;
  if(reason==='paused')f.s.paused=true;
  if(reason==='budget')f.s.turnBudget=used;
  await f.finish('w0',reason==='placeholder'?'补测证据：无':measured,reason==='draft'?'commentary':'final_answer');
  assert.equal(f.get('w0').status,'failed');
  assert.equal(f.s.turnsUsed,used);
});

test('retry preview separates preliminary review from ordinary dependencies',async()=>{
  const f=await setup(),view=hive({state:f.s});
  await f.finish('w0',partial);await f.finish('w1',partial);
  await f.finish('check',notes(f.ids)+'\n复核 受阻 等浏览器');
  const preview=()=>view.retryPreview(f.s,'w0');
  assert.equal(preview().target.status,'partial');
  assert.equal(preview().direct.find(x=>x.id==='check').status,'reviewBlocked');
  assert.match(preview().cautions.join(' '),/@w1.*可先复核.*补测后才能通过/);
  assert.doesNotMatch(preview().cautions.join(' '),/还要等/);
  f.get('ordinary').dependencies.push('w1');
  assert.match(preview().cautions.join(' '),/还要等.*@w1/);
  delete f.s.partialReviews;
  assert.doesNotMatch(preview().cautions.join(' '),/可先复核/);
});

test('source notes tolerate omitted label and full-width punctuation but never open the gate',async()=>{
  const f=await setup();
  await f.finish('w0',partial);await f.finish('w1','完整');
  await f.finish('check',notes(f.ids).replaceAll('来源 ','').replaceAll('问题 ','问题：').replaceAll('补测 ','补测：')+'\n复核 通过');
  assert.deepEqual(f.get('check').reviewNotes.rows.map(row=>row.id),f.ids);
  assert.equal(f.get('check').verdict.kind,'blocked');
});

test('single-line supplement stays one line for the reviewer',async()=>{
  const f=await supplement(),w=f.get('w0');
  await f.finish('w0',measured);
  await f.finish('w0','{"line":1}');
  assert.equal(w.evidenceCorrection.line,1);
  assert.equal(w.result,measured);
  assert.equal(f.get('check').status,'running');
  await f.finish('check','复核 通过 单行交付没有重复');
  assert.equal(f.get('consumer').status,'running');
});

test('current read-only partial can receive independent mail, never releases ordinary delivery',async()=>{
  const {s,engine,get,finish}=await setup();
  const w=get('w0');
  engine.mailroom.route(get('w1'),'@w0 交叉询问');
  await finish('w0',partial);
  const m=s.messages[0];
  assert.equal(m.status,'delivering');
  assert.ok(m.turn);
  await finish('w1','报告');
  assert.equal(get('check').status,'queued');
  engine.notice('item/completed',{threadId:m.thread,turnId:m.turn,item:{type:'agentMessage',phase:'final_answer',text:'独立答案'}});
  engine.notice('turn/completed',{threadId:m.thread,turn:{id:m.turn,status:'completed'}});
  await settle();
  assert.equal(m.reply,'独立答案');
  assert.equal(w.result,partial);
  assert.equal(deliveryReady(w),false);
  assert.equal(get('ordinary').status,'queued');
  assert.deepEqual(get('check').checkEvidence.triage.ids,['w0']);
});

test('a blocked mailbox retains its queue without holding execution awake',async()=>{
  const {needsExecution,needsPanel,hasPendingWork}=await import('../skills/codex-swarm/scripts/run-state.mjs');
  const {s,get,finish,engine}=await setup();
  await finish('w0',partial);
  const w=get('w0');
  s.tasks=[w];s.messages.push({id:'q',to:'w0',from:'w1',status:'queued'});
  assert.equal(needsExecution(s),true);
  w.result+='tampered';
  assert.equal(engine.mailroom.ready(s.messages[0]),false);
  assert.equal(needsExecution(s),false);
  assert.equal(hasPendingWork(s),true);
  assert.equal(needsPanel(s),true);
  assert.equal(s.messages[0].status,'queued');
  w.status='stopped';assert.equal(needsExecution(s),false);
});

test('structured partial triage keeps notes without granting delivery',async()=>{
  const f=await setup();
  f.s.reviewProtocol=2;
  await f.finish('w0',partial);await f.finish('w1','complete');
  const check=f.get('check');
  await f.finish('check',JSON.stringify({report:notes(f.ids),decision:{kind:'blocked',category:'待确认',reason:'缺口'}}));
  assert.equal(check.verdict.kind,'blocked');
  assert.equal(check.reviewNotes?.rows.length,2);
  assert.equal(f.get('consumer').status,'queued');
});
