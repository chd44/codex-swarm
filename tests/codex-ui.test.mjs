import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const load=()=>createRequire(import.meta.url)('../skills/codex-swarm/scripts/codex-panel.cjs');
const workspace='/tmp/bee test',cli=workspace+'/scripts/swarm.py',run=workspace+'/run';
const url='http://127.0.0.1:40312/#view-'+'a'.repeat(64);
function fixture({mode='normal',watch=url}={}){
  const calls=[],opened=[];
  const tools={
    exec_command:async a=>{
      calls.push(a);
      if(a.cmd.includes('--plan'))return {exit_code:0,output:JSON.stringify({run,panel:mode==='off'?null:'codex'})};
      if(a.cmd.includes('--panel-status'))return {exit_code:0,output:'{"rendered":5,"port":40312}'};
      if(mode==='denied')return {exit_code:1,output:'denied'};
      if(mode==='reuse')return {exit_code:0,output:'{"reused":true,"rendered":6,"port":40312}'};
      return {session_id:21,output:JSON.stringify({watch})};
    },
    mcp__codex_app__open_in_codex:async a=>{opened.push(a);return {isError:mode==='error'};}
  };
  if(mode==='unavailable')delete tools.mcp__codex_app__open_in_codex;
  return {calls,opened,tools};
}
test('plan requests Codex by default, can opt out, status never triggers a panel',ctx=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'swarm-ui-'));
  ctx.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const file=path.join(d,'plan.json');
  fs.writeFileSync(file,JSON.stringify({goal:'demo',tasks:[{id:'a',title:'A',instruction:'inspect',dependencies:[]}]}));
  function invoke(...args){
    const p=spawnSync('python3',['-IB','scripts/swarm.py','--workspace',d,...args],{encoding:'utf8',env:{...process.env,CODEX_HOME:d,CODEX_THREAD_ID:'isolated-chief'}});
    assert.equal(p.status,0,p.stderr);
    return JSON.parse(p.stdout);
  }
  const plan=invoke('--plan',file);
  assert.equal(plan.panel,'sidebar');
  assert.equal(invoke('--plan',file,'--browser-panel').panel,'codex');
  assert.ok(!JSON.stringify(plan).includes('http'));
  assert.ok(!invoke('--plan',file,'--no-panel').panel);
  assert.ok(!invoke('--history').panel);
  assert.ok(!invoke('--status',plan.run).panel);
});
test('one start opens Codex on the right and checks actual rendering, without disclosing a link',async()=>{
  const {tools,calls,opened}=fixture();
  const r=await load()(tools,{workspace,cli,plan:'steps.json'});
  assert.equal(r.run,run);
  assert.equal(r.ui.status,'rendered');
  assert.equal(r.ui.rendered,5);
  assert.equal(r.ui.session,21);
  assert.ok(!JSON.stringify(r).includes('view-'));
  assert.deepEqual(opened,[{target:{type:'browser',url},placement:'right'}]);
  assert.equal(calls.filter(x=>x.cmd.includes('--plan')).length,1);
});
for(const mode of ['reuse','off','denied','error','unavailable'])test('panel behavior '+mode,async()=>{
  const {tools,opened,calls}=fixture({mode});
  const res=await load()(tools,{workspace,cli,...(mode==='reuse'?{run}:{plan:'steps.json'})});
  assert.equal(res.run,run);
  assert.equal(res.ui.status,({reuse:'reused',off:'disabled',denied:'unavailable',error:'unavailable',unavailable:'unavailable'})[mode]);
  assert.equal(opened.length,mode==='error'?1:0);
  if(mode==='off'||mode==='unavailable')assert.equal(calls.length,1);
  assert.ok(calls.every(x=>!/(?:xdg-open|webbrowser|open -a|chrome)/i.test(x.cmd)));
});
for(const watch of [url.replace('127.0.0.1','localhost.example'),url.replace('/#','/other#'),url.replace('http:','file:')])test('reject foreign or malformed viewer target',async()=>{
  const {tools,opened}=fixture({watch});
  assert.equal((await load()(tools,{cli,workspace,run})).ui.status,'unavailable');
  assert.equal(opened.length,0);
});
