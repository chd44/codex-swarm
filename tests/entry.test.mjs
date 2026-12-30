// Native boundary suite. IDs identify the old assertions that motivated each
// probe. A focused probe does NOT turn its source test into a pass.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {backend,isolationStatus} from '../skills/codex-swarm/scripts/isolation.mjs';
import {applyGuard,pinChecks} from '../skills/codex-swarm/scripts/guard.mjs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {worktreeDiff} from '../skills/codex-swarm/scripts/worktrees.mjs';
const owner={thread:'parent'};
const task=(id,deps=[],assignment='worker',workspace='read-only')=>({id,title:id,instruction:'work '+id,dependencies:deps,assignment,workspace});
const qa=(deps,id='qa')=>task(id,deps,'verifier');
const make=(tasks,overrides={})=>new Swarm(null,Swarm.create({owner:owner.thread,goal:'native sample',cwd:process.cwd(),runDir:process.cwd(),tasks,...overrides}));
const act=(h,op,id,args={},who=owner)=>h.run({op,id,...args},who);
let seq=0;
function enter(h,id,op='assign',args={}){
  const request=act(h,op,id,args);
  const name=op==='assign'?'/root/'+request.args.task_name:request.args.target;
  const who={path:name,parent:owner.thread,thread:op==='assign'?'th'+(++seq):h.task(id).thread,turn:'t'+(++seq)};
  act(h,'join',id,{nonce:request.nonce},who);
  return {...who,request};
}
const observe=(h,id,who,kind,extra={})=>h.observe(id,{kind,turn:who.turn,thread:who.thread,key:String(++seq),at:Date.now(),...extra});
const submit=(h,id,w,extra={})=>act(h,'deliver',id,{text:'done '+id,...extra},w);
function finish(h,id,w,extra={}){
  submit(h,id,w,extra);observe(h,id,w,'end');
}
function worker(h,id){const w=enter(h,id);finish(h,id,w);return w;}
function mark(ids,title,fn){test(ids+' | '+title,fn)}
function mail(h,a,b,body){
  const request=act(h,'send',b,{text:body},a);
  assert.equal(request.tool,'send_message');
  return JSON.parse(request.args.message);
}
const reply=(h,t,who,m,text='yes')=>act(h,'ack',t,{mailId:m.mailId,body:m.body,text},who);
for(const [i,n] of [1,6,15,20].entries())mark(String(50+i),'能为 '+n+' 个岗位分别签发派工，不等同于宿主同时执行',()=>{
  const h=make(Array.from({length:n},(_,k)=>task('a'+k)));
  assert.equal(act(h,'list').ready.length,n);
  for(let k=0;k<n;k++)assert.equal(act(h,'assign','a'+k).tool,'spawn_agent');
  assert.equal(h.s.turnsUsed,n);
});
mark('54,1633','独立分支可先行，依赖未交付禁止派工，环形依赖拒绝',()=>{
  const h=make([task('a'),task('b',['a']),task('c')]);
  assert.throws(()=>enter(h,'b'),/上游/);worker(h,'c');worker(h,'a');
  const b=enter(h,'b');assert.equal(JSON.parse(b.request.args.message).upstream[0].result,'done a');
  assert.throws(()=>make([task('a',['b']),task('b',['a'])]),/循环/);
});
mark('58,59,64,1608','并发上限、总轮数与暂停互不覆盖，拒绝不多扣轮次',()=>{
  const h=make([task('a'),task('b')],{turnBudget:2,parallelLimit:1});
  const a=enter(h,'a');
  assert.throws(()=>enter(h,'b'),/并发/);
  act(h,'pause',null,{value:true});finish(h,'a',a);
  assert.throws(()=>enter(h,'b'),/暂停/);act(h,'pause',null,{value:false});
  worker(h,'b');assert.throws(()=>enter(h,'a','followup',{text:'?'}),/轮数/);
  assert.equal(h.s.turnsUsed,2);
});
mark('66,714,716','申请原生角色和推理设置，非法档位不通过',()=>{
  const h=make([{...task('bee'),model:'fixture',effort:'high'}]);
  const r=act(h,'assign','bee');
  assert.equal(r.args.model,'fixture');assert.equal(r.args.reasoning_effort,'high');
  assert.equal(r.args.fork_turns,'none');
  assert.throws(()=>make([{...task('bee'),effort:'not-supported'}]),/推理/);
});
mark('69,70,82,1425','达到返工限制后拒绝再派，未多买轮次',()=>{
  const h=make([task('a')],{maxReworks:1});
  const old=worker(h,'a'),r=enter(h,'a','rework',{text:'repair'});
  assert.equal(r.thread,old.thread);finish(h,'a',r);
  assert.throws(()=>enter(h,'a','rework',{text:'again'}),/上限/);assert.equal(h.s.turnsUsed,2);
});
mark('62,295,297,327,1438','正文引用、提及成员、请求增援均不自动投递',()=>{
  const h=make([task('a'),task('b')]);
  finish(h,'a',enter(h,'a'),{text:'@b\n发送 @b test\n@coordinator 请求增援 复核'});
  assert.equal(h.s.messages.length,0);assert.equal(h.s.tasks.length,2);
});
mark('68,80,83,1423,1424','退回后只重做责任岗，清除受影响的两个评审，保留无关工蜂',()=>{
  const h=make([task('a'),task('b'),qa(['a'],'one'),qa(['a'],'two')]);
  const a=worker(h,'a');worker(h,'b');const b=structuredClone(h.task('b'));
  finish(h,'one',enter(h,'one'),{verdict:'return',target:'a'});
  finish(h,'two',enter(h,'two'),{verdict:'pass'});
  assert.throws(()=>act(h,'accept','a'));
  const r=enter(h,'a','rework',{text:'fix'});assert.equal(r.thread,a.thread);
  assert.deepEqual(h.task('b'),b);
  assert.deepEqual(['one','two'].map(id=>h.task(id).status),['queued','queued']);
  finish(h,'a',r,{text:'fixed'});
  assert.equal(enter(h,'one').path,'/root/one_r2');
});
mark('80,84,85,86','复核员不能把无关工蜂列为返工对象',()=>{
  const h=make([task('a'),task('b'),qa(['a'])]);worker(h,'a');worker(h,'b');
  const r=enter(h,'qa');
  assert.throws(()=>submit(h,'qa',r,{verdict:'return',target:'b'}),/退回/);
  assert.equal(h.task('qa').submission,undefined);
});
mark('280,292,302,305,335,341','正式验收清单包含本轮已确认的两张不同回执，不拼接正文',()=>{
  const h=make([task('a'),task('b'),qa(['a','b'])]);
  const a=enter(h,'a'),b=enter(h,'b');
  const first=mail(h,a,'b','one'),second=mail(h,a,'b','two');
  reply(h,'b',b,first);reply(h,'b',b,second);finish(h,'a',a);finish(h,'b',b);
  const row=act(h,'review_log','qa').reports[1];
  assert.equal(row.正文,'done b');
  assert.deepEqual(row.主任务回执.map(m=>m.消息编号),[first.mailId,second.mailId]);
});
mark('269,272,671,672,675,684','拒绝冒名、错编号、正文替换、重复或越轮回执',()=>{
  const h=make([task('a'),task('b')]);
  const a=enter(h,'a');assert.throws(()=>mail(h,a,'b','test'));
  const b=enter(h,'b'),m=mail(h,a,'b','test');
  assert.throws(()=>reply(h,'b',a,m));assert.throws(()=>reply(h,'b',{...b,turn:'stale'},m));
  assert.throws(()=>reply(h,'b',b,{...m,mailId:'invalid'}));assert.throws(()=>reply(h,'b',b,{...m,body:'different'}));
  reply(h,'b',b,m,'@a @b');assert.throws(()=>reply(h,'b',b,m));
  assert.equal(h.s.messages.length,1);
});
mark('271,670,673,677,998','只观察到互动不能认定已送达，重读记录不重发，中断后保留未回执',()=>{
  let h=make([task('a')]);const w=enter(h,'a');mail(h,owner,'a','question');
  observe(h,'a',w,'interaction');
  h=new Swarm(null,JSON.parse(JSON.stringify(h.s)));assert.equal(h.s.messages[0].status,'queued');
  observe(h,'a',w,'abort');assert.equal(h.s.messages[0].status,'failed');assert.equal(h.s.messages.length,1);
});
for(const [i,reason] of ['环境受阻','部分完成','等待协助','执行失败','未完成'].entries())
  mark(i<3?String(281+i):'290','明确不完整的交付不能放行下游 '+reason,()=>{
    const h=make([task('a'),task('b',['a'])]);const a=enter(h,'a');
    finish(h,'a',a,{text:'['+reason+'] missing data'});
    assert.ok(['failed','stopped'].includes(h.task('a').status));
    assert.throws(()=>act(h,'assign','b'));
  });
mark('290,473,679','未交付的结束事件不可充当结果，空提交不可替代交付',()=>{
  const h=make([task('a')]);const a=enter(h,'a');
  assert.throws(()=>submit(h,'a',a,{text:'  '}));observe(h,'a',a,'end');
  assert.equal(h.task('a').status,'failed');
});
mark('471,482,486,994','未确认的派工在加载后不重复占用，旧登记不能冒领',()=>{
  let h=make([task('a')]);const r=act(h,'assign','a');h=new Swarm(null,structuredClone(h.s));
  assert.throws(()=>act(h,'assign','a'));
  for(const bad of [{parent:'other'},{path:'/root/b'},{thread:null}]){
    assert.throws(()=>act(h,'join','a',{nonce:r.nonce},{parent:'parent',path:'/root/a',turn:'t',thread:'a',...bad}));
  }
  assert.equal(h.s.turnsUsed,1);assert.equal(h.task('a').status,'starting');
});
mark('475,476,481,484','已暂停时不得登记尚未起跑的任务，恢复后只登记一次',()=>{
  const h=make([task('a')]);const r=act(h,'assign','a'),who={parent:'parent',thread:'t',turn:'one',path:'/root/a'};
  act(h,'pause',null,{value:true});
  assert.throws(()=>act(h,'join','a',{nonce:r.nonce},who),/暂停/);
  act(h,'pause',null,{value:false});
  act(h,'join','a',{nonce:r.nonce},who);assert.equal(h.s.turnsUsed,1);
});
mark('490,707,1008,1657','晚到用量归原轮次，中断后核对再继续，不重复投递',()=>{
  let h=make([task('a')]);const a=enter(h,'a');
  assert.equal(act(h,'stop','a').tool,'interrupt_agent');
  observe(h,'a',a,'abort');h=new Swarm(null,structuredClone(h.s));
  assert.throws(()=>enter(h,'a','continue',{text:'go'}));
  const again=enter(h,'a','continue',{text:'go',confirmed:true});
  observe(h,'a',again,'usage',{usage:{total_tokens:7}});
  observe(h,'a',a,'usage',{usage:{total_tokens:11}});
  observe(h,'a',a,'end');assert.equal(h.task('a').status,'running');
  assert.equal(h.view().usage.total.totalTokens,18);assert.equal(h.s.turnsUsed,2);
});
mark('175,699,713,725,1516','权限按线程和岗位核对，普通工蜂不能冒充调度员，非法新增不改变状态',()=>{
  const h=make([task('a')]);const w=enter(h,'a');
  for(const spec of [task('a'),task('all'),task('another',['none']),task('write',[],'worker','worktree')])
    assert.throws(()=>act(h,'add',null,{task:spec}));
  assert.throws(()=>act(h,'pause',null,{value:true},w));
  assert.equal(h.s.tasks.length,1);assert.equal(h.s.paused,false);
});
mark('1531,1647','无验收人、循环、共享写入和未授权写入不会静默通过',()=>{
  for(const spec of [[task('a',[],'worker','worktree')],[task('a',[],'worker','inherit'),qa(['a'])],
    [task('a',['b'],'worker','worktree'),task('b',['a']),qa(['a'])]])
    assert.throws(()=>make(spec,{write:true}));
});

mark('1494,1501,1513','退回也不能被当成下游的可用交付',()=>{
  const h=make([task('a'),qa(['a']),task('reader',['qa'])]);
  worker(h,'a');finish(h,'qa',enter(h,'qa'),{verdict:'return',target:'a'});
  assert.throws(()=>act(h,'assign','reader'),/上游|验收/);
});
test('saved review in the timeline stays returned after rework',()=>{
  const h=make([task('a'),qa(['a'])]);worker(h,'a');
  finish(h,'qa',enter(h,'qa'),{verdict:'return',target:'a'});
  const v=h.view();
  assert.equal(v.tasks[1].reviewView.ready,false);
  assert.equal(v.tasks[1].reviewView.stage,'returned');
  enter(h,'a','rework',{text:'fix'});
  assert.equal(h.view().timeline.find(e=>e.agent.id==='qa'&&e.kind==='done').agent.reviewView.stage,'returned');
});
import {createHash as hasher} from 'node:crypto';
// Tests for the original Unix fixtures need real OS isolation. Windows
// uses the native integration suite with its own path and ACL assertions.
if(process.platform!=='win32'&&isolationStatus().available){
// Build real throwaway Git repositories. The only stand-ins are child identities
// and Codex notifications. Snapshot export, verification and apply are real.
function fixture(ctx,nested=false,count=2,extra=[]){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'adapt-')));
  ctx.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const cwd=nested?path.join(base,'scope'):base;
  fs.mkdirSync(cwd,{recursive:true});
  const runDir=path.join(cwd,'work/codex-swarm/.native/20261228-000000-123456');
  fs.mkdirSync(runDir,{recursive:true,mode:0o700});
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',base,...args],{encoding:'utf8'});
  git('init','-q');
  fs.writeFileSync(path.join(cwd,'base'),'initial');
  for(const file of ['test.py','check.py'])fs.writeFileSync(path.join(cwd,file),'print(1)\n');
  if(nested)fs.writeFileSync(path.join(base,'other'),'outside');
  git('add','.');git('-c','user.name=local','-c','user.email=local@invalid.local','commit','-qm','base');
  const writers=['first','second'].slice(0,count);
  const h=make([...writers.map(id=>task(id,[],'worker','worktree')),{...qa(writers),checks:['python3 -IB test.py']},...extra],{write:true,cwd,runDir});
  pinChecks(h.s.tasks,cwd);
  const files={};
  for(const id of writers){
    const w=enter(h,id);const f=path.join(w.request.cwd,id);
    fs.writeFileSync(f,'new-'+id);files[id]=f;finish(h,id,w);
  }
  return {h,writers,files,cwd};
}
function evidence(h,q,extra={}){
  // Unit fixture supplies the runner's internal receipt. Public commands are tested separately.
  const t=h.task('qa'),i=Object.hasOwn(extra,'checkIndex')?extra.checkIndex:0;
  observe(h,'qa',q,'command',{exit:0,check:true,checkIndex:i,cwd:q.request.cwd,...extra});
  if(extra.turn&&extra.turn!==q.turn||extra.check===false||extra.exit||!Number.isInteger(i))return;
  const results=t.probe.guard?.results||[];
  results[i]={...t.pins[i],backend,ok:true,restricted:true,exit:0,digest:'fixture-'+i};
  if(results.every(Boolean)&&Object.keys(results).length===results.length)
    applyGuard(t,{backend,snapshot:t.snapshot.digest,revision:t.snapshot.revision,round:t.round,ok:true,results});
}
function approve(h,q){
  evidence(h,q);
  finish(h,'qa',q,{verdict:'pass',revision:h.task('qa').snapshot.revision});
}
for(const nested of [false,true])mark(nested?'1418,1496':'1417,1495','独立联合快照与版本确认合回，子目录='+nested,ctx=>{
  const {h,files,cwd}=fixture(ctx,nested);
  const q=enter(h,'qa');
  assert.equal(JSON.parse(q.request.args.message).upstream.length,0);
  for(const [id,f] of Object.entries(files)){
    assert.notEqual(path.dirname(f),q.request.cwd);
    assert.equal(fs.readFileSync(path.join(q.request.cwd,id),'utf8'),'new-'+id);
    assert.ok(!fs.existsSync(path.join(cwd,id)));
  }
  approve(h,q);
  for(const id of ['second','first']){
    const {revision}=act(h,'accept',id);
    assert.throws(()=>act(h,'apply',id,{revision:'stale'}),/版本/);
    assert.equal(act(h,'apply',id,{revision}).stage,'applied');
    assert.equal(fs.readFileSync(path.join(cwd,id),'utf8'),'new-'+id);
  }
});
const challenges=[
 ['1431,1498','missing'],['1428,1499,1571','wrong-revision'],['1441,1500','failed'],
 ['1501','returned'],['1432,1502','interrupted'],['1436,1503','late-edit'],
 ['1434,1504','tampered'],['1505','during-check'],['1442','wrong-cwd'],
 ['1443','no-command-id'],['1444','after-submission'],['1445','stop-race'],
 ['1433','blocked'],['1498','control-only'],['1500','good-after-failure'],
 ['1579','product-failed'],['1580','product-unknown'],['1581','product-not_applicable'],['1582','product-null']
];
for(const [ids,mode] of challenges)mark(ids,'联合审批不能放行 '+mode,ctx=>{
  const {h,files,cwd}=fixture(ctx);
  const q=enter(h,'qa');
  if(mode==='during-check')fs.appendFileSync(files.first,'x');
  if(!['missing','control-only'].includes(mode)){
    const bad={failed:{exit:1},'good-after-failure':{exit:1},'wrong-cwd':{cwd},'no-command-id':{key:null}}[mode]||{};
    evidence(h,q,bad);
    if(mode==='good-after-failure')evidence(h,q);
  }else if(mode==='control-only')evidence(h,q,{check:false});
  const decision={verdict:'pass',revision:h.task('qa').snapshot.revision};
  if(mode==='returned')Object.assign(decision,{verdict:'return',target:'first'});
  if(mode==='blocked')decision.verdict='blocked';
  if(mode==='wrong-revision')decision.revision='mismatch';
  if(mode.startsWith('product-'))decision.product=mode==='product-null'?null:mode.slice(8);
  let delivered=true;
  try{submit(h,'qa',q,decision)}
  catch(e){assert.match(e.message,/版本|快照|复核|证据|产品|检查|实际|验收|来源|上游/);delivered=false}
  if(mode==='after-submission')evidence(h,q,{exit:3});
  if(mode==='stop-race')act(h,'stop','qa');
  observe(h,'qa',q,mode==='interrupted'?'abort':'end');
  if(mode==='late-edit')fs.appendFileSync(files.second,'x');
  if(mode==='tampered')fs.appendFileSync(path.join(q.request.cwd,'second'),'x');
  // Check the actual gate, not just a missing authorization token.
  assert.throws(()=>act(h,'accept','first'),/复核|版本|快照|证据|检查|验收/);
  for(const id of ['first','second']){
    const {revision}=act(h,'diff',id);
    assert.throws(()=>act(h,'apply',id,{revision}),/复核|版本|快照|检查|验收|证据/);
    assert.ok(!fs.existsSync(path.join(cwd,id)));
  }
  if(!delivered)assert.notEqual(h.task('qa').decision?.kind,'pass');
});
mark('1497','两个工蜂改了同一文件时不构建联合快照',ctx=>{
  const {h,files}=fixture(ctx);
  for(const f of Object.values(files))fs.writeFileSync(path.join(path.dirname(f),'base'),'divergent');
  assert.throws(()=>act(h,'assign','qa'),/冲突|变化/);
});
mark('1421','不会把逃逸工作树的链接交给验收员',ctx=>{
  const {h,files}=fixture(ctx,false,1);
  fs.symlinkSync('../../untrusted',path.join(path.dirname(files.first),'bad'));
  assert.throws(()=>act(h,'assign','qa'),/链接|边界|范围|变化/);
});
mark('1422,1517','子目录之外的改动不能进入验收',ctx=>{
  const {h,files}=fixture(ctx,true,1);
  fs.writeFileSync(path.join(path.dirname(files.first),'../other'),'bad');
  assert.throws(()=>act(h,'assign','qa'),/目录|边界|范围|变化/);
});
mark('1452,1508','两个作者不能互用版本号，按各自的原版本合回',ctx=>{
  const {h,cwd}=fixture(ctx);
  approve(h,enter(h,'qa'));
  const first=act(h,'accept','first'),second=act(h,'accept','second');
  assert.notEqual(first.revision,second.revision);
  assert.throws(()=>act(h,'apply','first',{revision:second.revision}),/版本/);
  for(const [id,v] of [['first',first],['second',second]]){
    act(h,'apply',id,{revision:v.revision});assert.ok(fs.existsSync(path.join(cwd,id)));
  }
});
mark('1423,1494,1506','未验收的写入必须挡住依赖岗位，验收后可读',ctx=>{
  const {h}=fixture(ctx,false,1,[task('reader',['first'])]);
  assert.throws(()=>act(h,'assign','reader'),/上游|验收/);
  approve(h,enter(h,'qa'));const {revision}=act(h,'accept','first');
  act(h,'apply','first',{revision});
  const w=enter(h,'reader');assert.equal(fs.readFileSync(path.join(w.request.cwd,'first'),'utf8'),'new-first');
});
mark('1507','不重跑作者也能给受阻审查签发全新轮次',ctx=>{
  const {h}=fixture(ctx);
  const q=enter(h,'qa');finish(h,'qa',q,{verdict:'blocked'});
  const next=act(h,'recheck','qa');
  assert.equal(next.tool,'spawn_agent');assert.notEqual(next.args.task_name,q.request.args.task_name);
  assert.equal(h.task('first').round,1);
});
mark('1423,1436,719','交付后被改动的工作树禁止直接返工且不消耗返工额度',ctx=>{
  const {h,files}=fixture(ctx,false,1);fs.appendFileSync(files.first,'late');
  const before=JSON.stringify(h.s);
  assert.throws(()=>act(h,'rework','first',{text:'repair'}),/变化/);
  assert.equal(JSON.stringify(h.s)===before,true);
});
mark('1420,1515','没有 Git 基线时拒绝把独立写入退到共享目录',ctx=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'nogit-'));ctx.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  // Avoid inheriting a Git baseline if TMPDIR happens to be inside a checkout.
  const ceiling=process.env.GIT_CEILING_DIRECTORIES;
  try {
    process.env.GIT_CEILING_DIRECTORIES=path.dirname(fs.realpathSync(cwd));
    const h=make([task('a',[],'worker','worktree'),{...qa(['a']),checks:['python3 -IB test.py']}],{write:true,cwd,runDir:cwd});
    assert.throws(()=>act(h,'assign','a'),/共享|Git|git/);
    assert.equal(fs.existsSync(path.join(cwd,'worktrees','a')),false);
  } finally {
    if(ceiling===undefined)delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES=ceiling;
  }
});
mark('989,1451,1573','核验事件不在只读看板泄露线程、启动口令、命令和原始输出',ctx=>{
  const {h}=fixture(ctx,false,1);
  const q=enter(h,'qa');evidence(h,q,{command:'PRIVATE_ARG',output:'SECRET_OUTPUT'});
  const view=h.view(),text=JSON.stringify(view);
  for(const token of [q.request.nonce,q.thread,'PRIVATE_ARG','SECRET_OUTPUT'])assert.ok(!text.includes(token));
  assert.equal(view.viewOnly,true);
});
mark('1443,1498','其他轮次的成功检查不能放行本轮',ctx=>{
  const {h}=fixture(ctx,false,1);
  const q=enter(h,'qa');
  evidence(h,q,{turn:'earlier'});
  assert.throws(()=>submit(h,'qa',q,{verdict:'pass',revision:h.task('qa').snapshot.revision}),/检查|证据/);
});
mark('1443,1500','其他轮次的失败检查不能污染本轮',ctx=>{
  const {h}=fixture(ctx,false,1);
  const q=enter(h,'qa');
  evidence(h,q,{turn:'earlier',exit:1});
  approve(h,q);
  assert.equal(act(h,'accept','first').stage,'passed');
});

for(const mode of ['unrelated','one-of-two','duplicate','matched']){
  test('fixed review evidence '+mode,ctx=>{
    const {h}=fixture(ctx,false,1);
    const gate=h.task('qa');
    gate.checks=['python3 -IB check.py','python3 -IB test.py'];
    pinChecks([gate],h.s.cwd);
    const q=enter(h,'qa');
    evidence(h,q,{checkIndex:mode==='unrelated'?undefined:0});
    if(mode==='duplicate')evidence(h,q,{checkIndex:0});
    if(mode==='matched')evidence(h,q,{checkIndex:1});
    const pass=()=>finish(h,'qa',q,{verdict:'pass'});
    if(mode!=='matched')assert.throws(pass,/检查/);
    else{
      pass();
      assert.equal(h.view().tasks.at(-1).reviewView.stage,'passed');
      assert.equal(h.view().tasks.at(-1).verifiedChecks,2);
    }
  });
}
test('only unchanged merged copies can be pruned after an explicit preview',ctx=>{
  const {h,files,cwd}=fixture(ctx,false,1);
  const action=(op,args={})=>act(h,op,'first',args);
  assert.throws(()=>action('prune_preview'));
  approve(h,enter(h,'qa'));const {revision}=action('accept');
  action('apply',{revision});
  const ticket=action('prune_preview').ticket;
  assert.ok(ticket);
  assert.throws(()=>action('prune',{ticket:'guess',confirmed:true}));
  assert.throws(()=>action('prune',{ticket}));
  fs.writeFileSync(path.join(path.dirname(files.first),'personal'),'keep');
  assert.throws(()=>action('prune',{ticket,confirmed:true}));
  assert.ok(fs.existsSync(files.first));
  fs.unlinkSync(path.join(path.dirname(files.first),'personal'));
  action('prune',{ticket,confirmed:true});
  assert.ok(!fs.existsSync(files.first));
  assert.equal(fs.readFileSync(path.join(cwd,'first'),'utf8'),'new-first');
  assert.equal(h.view().tasks[0].acceptance.stage,'applied');
  assert.throws(()=>action('prune',{ticket,confirmed:true}));
});


test('ordinary successful commands cannot authorize code even with the right check index',ctx=>{
  const {h}=fixture(ctx,false,1);const q=enter(h,'qa');
  observe(h,'qa',q,'command',{exit:0,check:true,checkIndex:0,cwd:q.request.cwd});
  assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}),/检查/);
});
test('a worker cannot supply its own trusted receipt through the command API',ctx=>{
  const {h}=fixture(ctx,false,1);const q=enter(h,'qa');
  assert.throws(()=>act(h,'guard','qa',{verified:true},q));
  assert.throws(()=>act(h,'guard','qa',{command:'custom',verified:true}));
});
test('edited workspace invalidates a confirmed recovery without dispatch',ctx=>{
  const {h,files}=fixture(ctx,false,1);
  const r=enter(h,'first','rework',{text:'change'});
  fs.appendFileSync(files.first,'more');
  observe(h,'first',r,'abort');
  const p=act(h,'resume_preview','first');
  assert.ok(p.files.includes('first'));
  const prior=h.s.turnsUsed;
  fs.appendFileSync(files.first,'newer');
  assert.throws(()=>act(h,'resume_fresh','first',{ticket:p.ticket,text:'read files',confirmed:true}),/过期|变动/);
  assert.equal(h.s.turnsUsed,prior);
});

// A real frozen worktree. No live chat or browser for these checks.
function examiner(ctx){
  const {h,cwd}=fixture(ctx,false,1);
  const t=h.task('qa');
  t.counterexamples=true;
  fs.writeFileSync(path.join(cwd,'test.py'),'print(1)\n');
  t.pins=[{file:'test.py',sha256:hashForTest('print(1)\n')}];
  const q=enter(h,'qa');
  evidence(h,q);
  return {h,q,t};
}
const hashForTest=x=>hasher('sha256').update(x).digest('hex');
const sample=(source='print(2+2)',expected=4)=>({basis:'toy calculation',source,expected});
test('case | review cannot approve without executed evidence',ctx=>{
  const {h,q}=examiner(ctx);
  assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}),/反例/);
});
test('case | no other thread, commands, self-receipts, duplicate, or leaked source',ctx=>{
  const {h,q}=examiner(ctx);
  assert.throws(()=>act(h,'propose','qa',sample()));
  assert.throws(()=>act(h,'propose','qa',sample(),{...q,turn:'alien'}));
  for(const fields of [{command:'different'},{source:''},{source:'x'.repeat(17000)},{expected:undefined},{ok:true}])
    assert.throws(()=>act(h,'propose','qa',{...sample(),...fields},q));
  const r=act(h,'propose','qa',sample(),q);
  assert.equal(r.status,'pending');
  assert.throws(()=>act(h,'propose','qa',sample(),q));
  assert.throws(()=>act(h,'run_case','qa',{key:r.key},q));
  assert.throws(()=>act(h,'run_case','qa',{key:'old'}));
  assert.throws(()=>act(h,'run_case','qa',{key:r.key,source:'x'}));
  assert.equal(JSON.stringify(h.view()).includes('print(2+2)'),false);
  assert.throws(()=>submit(h,'qa',q,{verdict:'return',target:'first'}));
});
test('case | stale snapshot and paused worker cannot run',ctx=>{
 const {h,q,t}=examiner(ctx);
 const r=act(h,'propose','qa',sample(),q);
 act(h,'pause',null,{value:true});
 assert.throws(()=>act(h,'run_case','qa',{key:r.key}));
 act(h,'pause',null,{value:false});
 t.round++;assert.throws(()=>act(h,'run_case','qa',{key:r.key}));t.round--;
 fs.appendFileSync(path.join(q.request.cwd,'first'),'mutated');
 assert.throws(()=>act(h,'run_case','qa',{key:r.key}));
});


if(process.env.CASE_OS_TEST==='1'){
  for(const [name,source,expected,status] of [
    ['restricted','import json\nprint(json.dumps(open("first").read()))','new-first','match'],
    ['counterexample','print(7)',8,'mismatch'],
    ['disk','open("sentinel","w").close(); print(1)',1,'error'],
    ['outside','open("/etc/hosts").read(); print(1)',1,'error'],
    ['network','import socket\nsocket.socket().connect(("127.0.0.1",1));print(1)',1,'error'],
    ['child','import subprocess\nsubprocess.run(["/usr/bin/true"],check=True); print(1)',1,'error'],
    ['invalid output','print("hello")',1,'error']
  ])test('real policy | '+name,ctx=>{
    const {h,t,q}=examiner(ctx);
    const r=act(h,'propose','qa',sample(source,expected),q);
    const report=act(h,'run_case','qa',{key:r.key});
    assert.equal(report.restricted,true,JSON.stringify(report));
    assert.equal(report.status,status,JSON.stringify(report));
    if(['network','disk','outside','child'].includes(name))assert.match(report.detail,/PermissionError|Operation not permitted/);
    assert.deepEqual(act(h,'case_result','qa',{key:r.key},q),report);
    assert.throws(()=>act(h,'run_case','qa',{key:r.key}));
    assert.equal(fs.existsSync(path.join(q.request.cwd,'sentinel')),false);
    if(status==='match'){
      const saved=t.probe.cases[0].receipt;
      t.probe.cases[0].receipt={...saved,actual:'changed'};
      assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));t.probe.cases[0].receipt=saved;
      assert.throws(()=>submit(h,'qa',q,{verdict:'return',target:'first'}));
      finish(h,'qa',q,{verdict:'pass'});act(h,'accept','first');
    }else{
      assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
      if(status==='mismatch')finish(h,'qa',q,{verdict:'return',target:'first'});
      else {
        assert.throws(()=>submit(h,'qa',q,{verdict:'return',target:'first'}));
        finish(h,'qa',q,{verdict:'blocked'});
      }
      assert.throws(()=>act(h,'accept','first'));
    }
  });
}

// Original and corrected attempts must remain independently recoverable.
function fixtureReceipt(t,c,status,meta={}){
  const row=t.probe.cases.find(x=>x.key===c.key);
  const r={backend,key:c.key,round:t.round,revision:t.snapshot.revision,restricted:true,status,
    ...status==='error'?{exit:1,fixture:{type:'ValueError',line:2}}:{exit:0,actual:status==='match'?row.expected:-42},
    calls:['demo.py:compute'],...meta};
  row.receipt={...r,digest:hashForTest(JSON.stringify(r))};
}
function originalCase(ctx,status='error',meta={}){
  const e=examiner(ctx),{h,q,t}=e;
  const a=act(h,'propose','qa',sample('a,b=[1]\nprint(compute(a,b))'),q);
  fixtureReceipt(t,a,status,meta);
  return {...e,a};
}
function repaired(ctx,status='match',meta={}){
  const e=originalCase(ctx),{h,q,t,a}=e;
  const b=act(h,'propose','qa',{...sample('a,b=[1,3]\nprint(compute(a,b))'),replaces:a.key},q);
  fixtureReceipt(t,b,status,meta);
  return {...e,b};
}
function preview({h,b},who=owner){return act(h,'review_replacement','qa',{key:b.key},who)}
function confirmReplacement({h,b},ticket,extra={},who=owner){
  return act(h,'confirm_replacement','qa',{key:b.key,ticket,confirmed:true,reason:'Only one input was provided for a two item unpack. Added the missing item.',...extra},who);
}
test('replacement | explicit owner, preserved pair, frozen expectation and no premature approval',ctx=>{
  const e=repaired(ctx),{h,q,t,b}=e;
  const saved=JSON.stringify(t.probe.cases);
  assert.throws(()=>preview(e,q));assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
  const r=preview(e);
  assert.throws(()=>confirmReplacement(e,r.ticket,{},q));
  assert.throws(()=>confirmReplacement(e,r.ticket,{confirmed:false}));
  assert.throws(()=>confirmReplacement(e,r.ticket,{reason:' '}));
  assert.throws(()=>confirmReplacement(e,'foreign'));
  assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
  confirmReplacement(e,r.ticket);
  assert.equal(JSON.stringify(t.probe.cases),saved);
  assert.equal(act(h,'case_result','qa',{key:b.key},q).confirmed,true);
  assert.throws(()=>confirmReplacement(e,r.ticket));
  assert.equal(h.view().tasks.find(x=>x.id==='qa').cases[0].superseded,true);
  finish(h,'qa',q,{verdict:'pass'});act(h,'accept','first');
  assert.equal(t.turns[0].caseHistory.cases.length,2);
  assert.equal(JSON.stringify(t.turns[0].caseHistory.cases),saved);
});
test('replacement | corrected mismatch cannot be dropped or approved',ctx=>{
  const e=repaired(ctx,'mismatch'),{h,q,b}=e;
  confirmReplacement(e,preview(e).ticket);
  assert.throws(()=>act(h,'propose','qa',{...sample('new'),replaces:b.key},q));
  assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
  finish(h,'qa',q,{verdict:'return',target:'first'});assert.throws(()=>act(h,'accept','first'));
});
for(const [kind,meta]of [['match',{}],['mismatch',{}],['error',{fixture:null}],['error',{signal:'SIGKILL'}],
  ['error',{restricted:false}],['error',{fixture:{type:'AssertionError',line:2}}]]){
 test('replacement | non-fixture is never eligible '+kind+JSON.stringify(meta),ctx=>{
   const {h,q,a}=originalCase(ctx,kind,meta);
   assert.throws(()=>act(h,'propose','qa',{...sample('other'),replaces:a.key},q));
 });
}
test('replacement | cannot alter expected result or use a constant-only replacement',ctx=>{
 const {h,q,t,a}=originalCase(ctx);
 assert.throws(()=>act(h,'propose','qa',{...sample('x',5),replaces:a.key},q));
 const b=act(h,'propose','qa',{...sample('print(4)'),replaces:a.key},q);
 fixtureReceipt(t,b,'match',{calls:[]});
 assert.throws(()=>preview({h,b}));
});
for(const reason of ['pause','edited','receipt','expired','source','other attempt','foreign turn','upstream']){
 test('replacement | invalidate preview on '+reason,ctx=>{
  const e=repaired(ctx),{h,q,t}=e;const p=preview(e);
  if(reason==='pause')act(h,'pause',null,{value:true});
  if(reason==='edited')fs.appendFileSync(path.join(q.request.cwd,'first'),'change');
  if(reason==='receipt')t.probe.cases[0].receipt.exit=0;
  if(reason==='expired')t.probe.review.until=0;
  if(reason==='source')t.probe.cases[1].source+=' ';
  if(reason==='other attempt')act(h,'propose','qa',sample('new'),q);
  if(reason==='foreign turn')t.turn='other';
  if(reason==='upstream')fs.appendFileSync(h.task('first').worktree.path+'/first','change');
  assert.throws(()=>confirmReplacement(e,p.ticket));
 });
}
test('replacement | another discrepancy still counts and evidence survives a new round',ctx=>{
 const e=repaired(ctx),{h,q,t}=e;
 const c=act(h,'propose','qa',sample('another'),q);fixtureReceipt(t,c,'mismatch');
 confirmReplacement(e,preview(e).ticket);
 assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
 finish(h,'qa',q,{verdict:'return',target:'first'});
 const prior=JSON.stringify(t.turns[0].caseHistory);
 const again=enter(h,'first','rework',{text:'repair'});
 assert.equal(t.probe,undefined);assert.equal(JSON.stringify(t.turns[0].caseHistory),prior);
 assert.ok(t.turns[0].caseHistory.replacements.length);
});


if(process.env.CASE_OS_TEST==='1'){
 for(const fault of ['unpack','assertion','invalid','permission','mismatch','constant']){
  test('real correction | '+fault,ctx=>{
   const {h,q,t}=examiner(ctx);
   const run=(source,sub={})=>{
    const a=act(h,'propose','qa',{...sample(source),...sub},q);
    return act(h,'run_case','qa',{key:a.key});
   };
   const original=run(({assertion:'assert 1==2',invalid:'print("invalid")',
     permission:'open("not-allowed","w")',mismatch:'print(5)'})[fault]||'a,b=[1]\nprint(a+b)');
   const replacement='print(1+3)';
   if(['assertion','invalid','permission','mismatch'].includes(fault)){
    assert.equal(original.fixture,undefined);
    assert.throws(()=>run(replacement,{replaces:original.key}));
    return;
   }
   assert.equal(original.fixture?.type,'ValueError',JSON.stringify(original));
   assert.equal(original.fixture.line,1);
   const b=run(fault==='constant'?'print(4)':replacement,{replaces:original.key});
   assert.throws(()=>submit(h,'qa',q,{verdict:'pass'}));
   // A replacement that never called the project is ineligible.
   assert.throws(()=>preview({h,b}));
  });
 }
}
 }else if(process.platform!=='win32'){
  test('write tests need a working system isolation backend',t=>{
    if(process.env.CASE_OS_TEST==='1')assert.fail(isolationStatus().reason);
    t.skip(isolationStatus().reason);
  });
}
