import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {Ledger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {taskCwd} from '../skills/codex-swarm/scripts/worktrees.mjs';
import {hive} from './fixtures/panel-scripts.mjs';

function setup(ctx){
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-recovery-')));
  ctx.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',cwd,'-c','core.hooksPath=/dev/null',...args]);
  git('init','-q');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  const runDir=path.join(cwd,'work','run');
  fs.mkdirSync(runDir,{recursive:true});
  const task=(id,dependencies=[])=>({id,title:id,instruction:'finish',model:'demo',status:'done',result:'saved '+id,
    workspace:'read-only',events:[],dependencies});
  const a={...task('a'),workspace:'worktree',status:'stopped',thread:'old',turn:'old-turn'};
  const s={cwd,runDir,goal:'goal',tasks:[a,task('b',['a']),task('c')],timeline:[],mode:'workspace-write',
    models:[{id:'demo'}],paused:true,connection:'ready',version:2,turnBudget:2,turnsUsed:1};
  const file=path.join(taskCwd(s,a),'partial');
  fs.writeFileSync(file,'first');
  const calls=[],api=new EventEmitter();
  api.call=async(method,data)=>{calls.push({method,data});return {thread:{id:'new'},turn:{id:'turn'},model:'demo'};};
  const h=new Swarm(api,s,()=>{});
  const preview=(keep=true)=>h.action({op:'retry_preview',id:'a',keep,version:s.version});
  const retry=(p,keep=true)=>h.action({op:'retry',id:'a',keep,confirmation:p.confirmation});
  return {a,s,h,api,file,calls,preview,retry};
}

test('preview is read-only, pins files and state, and continuation survives a restart',async ctx=>{
  const {a,s,file,api,calls,preview,retry}=setup(ctx);
  const before=structuredClone(s),p=await preview();
  assert.match(p.diff,/first/);
  assert.deepEqual(s,before);
  fs.writeFileSync(file,'other');
  await assert.rejects(retry(p),/重新确认/);
  assert.deepEqual(s,before);
  const next=await preview();
  s.tasks[1].result='updated';
  await assert.rejects(retry(next),/重新确认/);
  const fresh=await preview();
  await retry(fresh);
  await assert.rejects(retry(fresh));
  assert.equal(s.paused,true);
  assert.equal(s.tasks[1].result,'');
  assert.equal(s.tasks[2].result,'saved c');
  assert.equal(calls.length,0);
  const saved=JSON.parse(JSON.stringify(s));
  const engine=new Swarm(api,saved,()=>{});
  await engine.action({op:'pause',value:false});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.map(c=>c.method),['thread/start','turn/start']);
  assert.equal(calls[0].data.cwd,a.worktree.path);
  assert.match(JSON.stringify(calls[1].data.input),/saved a/);
  assert.equal(saved.turnsUsed,2);
  assert.equal(fs.readFileSync(file,'utf8'),'other');
});

test('changed files after queueing block dispatch without consuming a turn',async ctx=>{
  const {s,file,h,preview,retry,calls}=setup(ctx);
  await retry(await preview());
  fs.writeFileSync(file,'changed');
  await h.action({op:'pause',value:false});
  assert.equal(calls.length,0);
  assert.equal(s.turnsUsed,1);
  assert.match(s.tasks[0].error,/重新确认/);
});

test('reject missing proof, invalid paths, and continuing an isolated check',async ctx=>{
  const {a,h,preview}=setup(ctx);
  await assert.rejects(h.action({op:'retry',id:'a',keep:true}),/确认/);
  a.phase='blind';
  await assert.rejects(preview(),/验收/);
  delete a.phase;
  a.worktree.path+='-missing';
  await assert.rejects(preview(),/工作树/);
});

test('normal retry pins clean worktrees and downstream state',async ctx=>{
  const {s,file,preview,retry}=setup(ctx);
  fs.unlinkSync(file);
  const p=await preview(false);
  s.paused=false;
  await assert.rejects(retry(p,false),/重新确认/);
  s.paused=true;
  fs.writeFileSync(file,'unexpected');
  await assert.rejects(retry(p,false),/重新确认/);
  assert.equal(s.tasks[0].status,'stopped');
});

test('panel distinguishes waiting, silence and failure',()=>{
  const page=hive();
  assert.match(page.recoveryAdvice?.({status:'queued'},{kind:'paused',text:'调度已暂停'})||'',/正常等待.*暂停/);
  assert.match(page.recoveryAdvice({status:'running',stalled:true}),/疑似停滞.*停止/);
  assert.match(page.recoveryAdvice({status:'failed',stalled:true,error:'IO'}),/执行失败.*重跑/);
});

import vm from 'node:vm';
import {script} from './fixtures/panel-scripts.mjs';
import {Panel} from '../skills/codex-swarm/scripts/panel-session.mjs';

test('sleeping panel preview leaves saved state unchanged and rejects unconfirmed requests',async ctx=>{
  const {s}=setup(ctx);
  s.idleSeconds=3600; s.runtime=identity; Object.assign(s,admit(s,s.goal)); Ledger.initialize(s);
  const file=path.join(s.runDir,'state.json'),original=JSON.stringify(s);
  fs.writeFileSync(file,original);
  const panel=new Panel(s.runDir,'http://localhost',true,{path:process.env.PATH});
  try{
    assert.equal(panel.state().retryConfirmation,true);
    await assert.rejects(panel.action({op:'retry',id:'a'}),/确认/);
    const p=await panel.action({op:'retry_preview',id:'a',keep:true,version:s.version});
    assert.match(p.diff,/first/);
    await panel.runner?.exit;
    assert.equal(fs.readFileSync(file,'utf8'),original);
    assert.equal(panel.state().connection,'idle');
  }finally{await panel.close();}
});

test('actual panel dialog renders diff, cancel does not retry, stale refresh and double submit are blocked',async ctx=>{
  const {s,h}=setup(ctx);
  class Node{
    dataset={};children=[];
    append(...items){this.children.push(...items);}
    add(item){this.append(item);}
    replaceChildren(...items){this.children=items;}
    showModal(){this.open=true;}
    close(){this.open=false;}
    get text(){return [this.textContent,...this.children.map(c=>c.text)].join(' ');}
  }
  const elements={},get=id=>elements[id]??=new Node(),writes=[];
  const page=hive({document:{getElementById:get,createElement:()=>new Node(),createDocumentFragment:()=>new Node()},
    Option:class{},state:{...structuredClone(s),retryConfirmation:true},$:get,
    api:(_,body)=>h.action(body),action:async body=>{writes.push(body);await h.action(body);}});
  const source=script('panel.js');
  vm.runInContext('let modalAction;'+source.slice(source.indexOf('const element='),source.indexOf('const reducedMotion='))+
    source.slice(source.indexOf('function field('),source.indexOf('function openTask('))+
    source.match(/\$\('cancel'\)\.onclick=.*?;/)[0],page);
  const open=async()=>{
    page.openRetry(page.state.tasks[0],true);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const submit=()=>vm.runInContext("modalAction({model:'demo',effort:''})",page);
  await open();
  assert.match(get('retryPreview').text,/first/);
  assert.match(get('retryPreview').text,/直接依赖/);
  get('cancel').onclick();
  assert.equal(get('dialog').open,false);
  assert.equal(writes.length,0);
  await open();
  page.state.version++;
  page.renderRetry(get('retryPreview'));
  assert.throws(submit,/重新确认/);
  page.state.version--;
  await open();
  await submit();
  assert.throws(submit,/已提交/);
  assert.equal(writes.length,1);
  assert.equal(s.tasks[0].status,'queued');
});

test('saved continuation rejects changed goal before dispatch and leaves review gates closed',async ctx=>{
  const {s,h,preview,retry,calls}=setup(ctx);
  Object.assign(s.tasks[1],{reviewOf:'a',verdict:{kind:'pass'},phase:'blind'});
  s.tasks[0].acceptance={stage:'passed'};
  await retry(await preview());
  assert.equal(s.tasks[1].verdict,undefined);
  assert.equal(s.tasks[1].continuation,undefined);
  assert.equal(s.tasks[0].acceptance,undefined);
  s.goal='changed goal';
  await h.action({op:'pause',value:false});
  assert.equal(calls.length,0);
  assert.equal(s.tasks[0].status,'failed');
});

test('sleeping panel starts exactly one new session on confirmation with the original pause preserved',async ctx=>{
  const {s}=setup(ctx);
  s.idleSeconds=3600; s.runtime=identity; Object.assign(s,admit(s,s.goal)); Ledger.initialize(s);
  fs.writeFileSync(path.join(s.runDir,'state.json'),JSON.stringify(s));
  fs.writeFileSync(path.join(s.cwd,'codex'),`#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  require('node:fs').appendFileSync(${JSON.stringify(path.join(s.runDir,'calls'))},method+'\\n');
  const replies={'model/list':{data:[{id:'demo'}]},'thread/start':{thread:{id:'new'}},'turn/start':{turn:{id:'live'}}};
  if(id)console.log(JSON.stringify({id,result:replies[method]||{}}));
});`,{mode:0o755});
  const panel=new Panel(s.runDir,'http://localhost',true,{path:s.cwd+path.delimiter+process.env.PATH});
  try{
    const {confirmation}=await panel.action({op:'retry_preview',id:'a',keep:true,version:s.version});
    const action={op:'retry',id:'a',keep:true,confirmation};
    await panel.action(action);
    await assert.rejects(panel.action(action));
    assert.equal(panel.state().paused,true);
    assert.equal(panel.state().tasks[0].status,'queued');
    await panel.action({op:'pause',value:false});
    for(let i=0;i<80&&panel.state().tasks[0].status==='starting';i++)await new Promise(r=>setTimeout(r,25));
    assert.equal(panel.state().tasks[0].status,'running');
    const calls=fs.readFileSync(path.join(s.runDir,'calls'),'utf8');
    assert.equal(calls.match(/turn\/start/g)?.length,1);
  }finally{await panel.close();}
});

test('read-only continuation uses saved activity and does not replay an uncertain message',async ctx=>{
  const {s,api,file,calls}=setup(ctx);
  const a=s.tasks[0];
  delete a.worktree;
  a.workspace='read-only';a.result='';a.events=[{msg:'checked headers'}];
  s.mode='read-only';
  s.messages=[{id:'unknown',from:'c',to:'a',body:'do not resend',status:'delivering'}];
  const h=new Swarm(api,s,()=>{});
  assert.equal(s.messages[0].status,'failed');
  const preview=()=>h.action({op:'retry_preview',id:'a',keep:true,version:s.version});
  const retry=p=>h.action({op:'retry',id:'a',keep:true,confirmation:p.confirmation});
  const p=await preview();
  fs.writeFileSync(path.join(s.cwd,'report'),'edit');
  await assert.rejects(retry(p),/重新确认/);
  await retry(await preview());
  await h.action({op:'pause',value:false});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls.map(c=>c.method),['thread/start','turn/start']);
  assert.match(JSON.stringify(calls[1].data.input),/checked headers/);
  assert.doesNotMatch(JSON.stringify(calls[1].data.input),/do not resend/);
  assert.equal(fs.readFileSync(file,'utf8'),'first');
});

test('confirmation is bound to the chosen operation, and a fresh normal retry still works',async ctx=>{
  const {s,file,preview,retry}=setup(ctx);
  fs.unlinkSync(file);
  const p=await preview(false);
  await assert.rejects(retry(p,true),/重新确认/);
  await retry(p,false);
  assert.equal(s.tasks[0].status,'queued');
  assert.equal(s.tasks[0].worktree,undefined);
  assert.equal(s.tasks[0].continuation,undefined);
});

test('cannot inherit an empty task or a shared write, or silently ignore a partial file',async ctx=>{
  const {s,a,preview,file}=setup(ctx);
  fs.writeFileSync(path.join(path.dirname(file),'.gitignore'),'partial\n');
  await assert.rejects(preview(),/忽略/);
  delete a.worktree;
  a.workspace='inherit';
  await assert.rejects(preview(),/共享写入/);
  s.mode='read-only';
  a.events=[{msg:'已停止'}];a.result='';a.thread=null;a.turn=null;
  await assert.rejects(preview(),/进度/);
});

function appliedReview(ctx){
  const {s,a,h,calls,file}=setup(ctx);
  const [,review,other]=s.tasks;
  Object.assign(a,{status:'done',acceptance:{stage:'applied',revision:'approved'}});
  a.worktree.appliedTree=execFileSync('git',['-C',s.cwd,'rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim();
  Object.assign(review,{reviewOf:a.id,status:'failed'});
  Object.assign(other,{reviewOf:a.id,dependencies:[a.id],status:'queued',recheckReserved:true});
  const writes=[];
  h.save=()=>writes.push('save');
  h.checkpoint=()=>writes.push('checkpoint');
  const preview=()=>h.action({op:'retry_preview',id:review.id,version:s.version});
  const retry=confirmation=>h.action({op:'retry',id:review.id,confirmation});
  const unchanged=()=>{
    const before=structuredClone(s);
    return ()=>{
      assert.deepEqual(s,before);
      assert.deepEqual(writes,[]);
      assert.deepEqual(calls,[]);
    };
  };
  return {s,h,a,file,preview,retry,unchanged};
}

for(const op of ['preview','stale confirmation']){
  test(op+' with a missing applied source preserves approval, reserved sibling, version and persistence',async ctx=>{
    const {a,preview,retry,unchanged}=appliedReview(ctx);
    const verify=unchanged();
    const saved=op==='preview'?null:await preview();
    fs.renameSync(a.worktree.path,a.worktree.path+'-offline');
    await assert.rejects(saved?retry(saved.confirmation):preview(),saved?/重新确认/:/ENOENT|工作树/);
    verify();
  });
}

test('applied source preview and expired confirmation leave Git objects and review queue untouched',async ctx=>{
  const {s,file,preview,retry,unchanged}=appliedReview(ctx);
  const verify=unchanged();
  const objects=()=>fs.readdirSync(path.join(s.cwd,'.git','objects'),{recursive:true}).sort();
  const before=objects();
  const p=await preview();
  fs.writeFileSync(file,'second');
  await assert.rejects(retry(p.confirmation),/重新确认/);
  assert.deepEqual(objects(),before);
  verify();
  await retry((await preview()).confirmation);
  assert.equal(s.tasks[0].acceptance.stage,'checking');
  assert.equal(s.tasks[1].status,'queued');
  assert.equal(s.tasks[2].status,'stopped');
});

test('clean applied trees, discarded trees and consumed results still forbid reviewer retry',async ctx=>{
  const {s,a,file,preview,retry,unchanged}=appliedReview(ctx);
  fs.unlinkSync(file);
  for(const reason of ['clean','discarded','consumed']){
    if(reason==='discarded')a.worktreeDiscarded=true;
    if(reason==='consumed'){
      delete a.worktreeDiscarded;
      delete a.acceptance;
      s.tasks.push({id:'used',dependencies:['b'],status:'done'});
    }
    const verify=unchanged();
    await assert.rejects(preview(),/已处理|下游/);
    await assert.rejects(retry(),/已处理|下游/);
    verify();
  }
});

test('sleeping panel rejects an expired confirmation without waking Codex or rewriting state',async ctx=>{
  const {s,file}=setup(ctx);
  s.idleSeconds=3600; s.runtime=identity; Object.assign(s,admit(s,s.goal)); Ledger.initialize(s);
  const state=path.join(s.runDir,'state.json'),marker=path.join(s.runDir,'started');
  fs.writeFileSync(state,JSON.stringify(s));
  fs.writeFileSync(path.join(s.cwd,'codex'),'#!/bin/sh\ntouch "'+marker+'"\nexit 1\n',{mode:0o755});
  const panel=new Panel(s.runDir,'http://localhost',true,{path:s.cwd+path.delimiter+process.env.PATH});
  const before=fs.statSync(state,{bigint:true});
  try{
    const {confirmation}=await panel.action({op:'retry_preview',id:'a',keep:true,version:s.version});
    fs.writeFileSync(file,'changed');
    await assert.rejects(panel.action({op:'retry',id:'a',keep:true,confirmation}),/重新确认/);
  }finally{await panel.close();}
  assert.equal(fs.existsSync(marker),false);
  assert.equal(fs.statSync(state,{bigint:true}).ino,before.ino);
  assert.equal(fs.readFileSync(state,'utf8'),JSON.stringify(s));
});

test('read-only or downgraded access cannot use a saved approval to retry',async ctx=>{
  const {s,preview,retry,unchanged}=appliedReview(ctx);
  const {confirmation}=await preview();
  for(const restriction of [{viewOnly:true},{viewOnly:false,mode:'read-only'}]){
    Object.assign(s,restriction);
    const verify=unchanged();
    await assert.rejects(preview());
    await assert.rejects(retry(confirmation));
    verify();
  }
});

test('a changed file during cold initialization cannot cause a state write on shutdown',async ctx=>{
  const {s,file}=setup(ctx);
  s.idleSeconds=3600; s.runtime=identity; Object.assign(s,admit(s,s.goal)); Ledger.initialize(s);
  const state=path.join(s.runDir,'state.json');
  fs.writeFileSync(state,JSON.stringify(s));
  fs.writeFileSync(path.join(s.cwd,'codex'),`#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  if(method==='model/list')require('node:fs').writeFileSync(${JSON.stringify(file)},'during startup');
  if(id)console.log(JSON.stringify({id,result:method==='model/list'?{data:[{id:'demo'}]}:{}}));
});`,{mode:0o755});
  const panel=new Panel(s.runDir,'http://localhost',true,{path:s.cwd+path.delimiter+process.env.PATH});
  try{
    const {confirmation}=await panel.action({op:'retry_preview',id:'a',keep:true,version:s.version});
    await assert.rejects(panel.action({op:'retry',id:'a',keep:true,confirmation}),/重新确认/);
  }finally{await panel.close();}
  assert.equal(fs.readFileSync(file,'utf8'),'during startup');
  assert.equal(fs.readFileSync(state,'utf8'),JSON.stringify(s));
});

test('preview does not touch run directory metadata or clear a previous panel error',async ctx=>{
  const {s,preview}=setup(ctx);
  const before=fs.statSync(s.runDir,{bigint:true}).mtimeNs;
  await preview();
  assert.equal(fs.statSync(s.runDir,{bigint:true}).mtimeNs,before);
  s.idleSeconds=3600; s.runtime=identity; Object.assign(s,admit(s,s.goal)); Ledger.initialize(s);
  fs.writeFileSync(path.join(s.runDir,'state.json'),JSON.stringify(s));
  const panel=new Panel(s.runDir,'http://localhost',true,{path:process.env.PATH});
  try{
    panel.error='offline';
    await panel.action({op:'retry_preview',id:'a',keep:true,version:s.version});
    assert.equal(panel.error,'offline');
  }finally{await panel.close();}
});
