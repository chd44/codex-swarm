// Headless, read-only UI smoke test against the real listener. No Codex process.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {launch,sleep} from './cdp.mjs';
import {demoState} from './demo-state.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'swarm-readonly-')),run=path.join(dir,'run');
fs.mkdirSync(run);
const state=demoState(),file=path.join(run,'state.json');
for(const t of state.tasks){t.status='done';delete t.stalled;delete t.worktree;}
state.tasks[0].worktree={pendingFiles:2,path:'fixture'};
for(const m of state.messages)if(m.status!=='handled')m.status='delivered';
const m=state.messages[1];
Object.assign(m,{readyAt:m.created+2200,deliveredAt:m.created+2222,ended:m.created+2452});
Object.assign(state,{cwd:dir,swarmVersion:'1.5.0',idleSeconds:0,turnsUsed:12});
fs.writeFileSync(file,JSON.stringify(state));
const server=spawn(process.execPath,[fileURLToPath(new URL('../../skills/codex-swarm/scripts/server.mjs',import.meta.url)),'--shared',dir],{stdio:'inherit'});
let browser;
try{
  const hub=path.join(dir,'hub.json');
  for(let i=0;i<100&&!fs.existsSync(hub);i++)await sleep(40);
  const {url,token,protocol}=JSON.parse(fs.readFileSync(hub));
  const attach=await fetch(url+'/attach',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({run,browse:true,path:'',protocol})});
  assert.equal(attach.status,200);
  const session=JSON.parse(fs.readFileSync(path.join(run,'session.json')));
  const {watch}=await (await fetch(url+'/ticket',{headers:{Authorization:'Bearer '+session.token}})).json();
  browser=await launch();
  const {evaluate}=browser;
  const click=id=>evaluate('document.getElementById('+JSON.stringify(id)+')?.click()');
  const text=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+')?.innerText||""');
  for(const width of [375,1180]){
    await browser.open(watch,width,820);
    assert.match(await text('#permission'),/只能查看/);
    await click('diagnose');await sleep(200);
    assert.ok(await evaluate("document.querySelector('#diagnosis')?.open"),'diagnosis did not open');
    const details=await text('#diagnosis');
    for(const re of [/休眠/,/2 个文件/,/待合回/,/1\.5\.0/,/12 轮/,/共享看板/])assert.match(details,re);
    await evaluate('performance.clearResourceTimings()');
    await click('refreshDiagnosis');await sleep(1150);
    const paths=await evaluate("performance.getEntriesByType('resource').map(x=>new URL(x.name).pathname)");
    assert.ok(paths.includes('/diagnostics'));assert.ok(!paths.includes('/state')&&!paths.includes('/action'));
    assert.ok(await evaluate("document.querySelector('#diagnosis').scrollWidth<=document.querySelector('#diagnosis').clientWidth"));
    await click('dismissDiagnosis');await click('boardTab');
    await evaluate("document.querySelectorAll('.chainCard>details:not(.mailTiming)').forEach(x=>x.open=true)");
    await sleep(70);
    await evaluate("document.querySelectorAll('#records .mailTiming').forEach(x=>x.open=true)");
    await sleep(70);
    const rows=await text('#records');
    for(const re of [/等收件人/,/2.2 秒/,/22 毫秒/,/230 毫秒/,/2.452 秒/,/未记录/,/未回执/])assert.match(rows,re);
    assert.equal(await evaluate("document.querySelectorAll('#records .mailTiming').length"),state.messages.length,'duplicate or missing timing detail');
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
    state.version++;fs.writeFileSync(file,JSON.stringify(state));await sleep(1200);
    assert.ok(await evaluate("!!document.querySelector('#records .mailTiming[open]')"),'timing collapsed after poll');
    await evaluate("document.getElementById('boardMode').value='time';document.getElementById('boardMode').onchange()");
    assert.equal(await evaluate("document.querySelectorAll('#records .post .mailTiming').length"),state.messages.length);
    await evaluate("openDetail('scout')");
    assert.ok(await evaluate("!!document.querySelector('#detail .mailTiming')"));
    await evaluate("delete state.diagnostics;performance.clearResourceTimings()");
    await click('diagnose');await sleep(150);
    assert.match(await text('#diagnosis'),/旧版|较旧/);
    assert.equal(await evaluate("performance.getEntriesByType('resource').some(x=>x.name.endsWith('/diagnostics'))"),false);
    await evaluate("state.diagnostics=1;window.fetch=async()=>{throw Error('offline')}");
    await click('refreshDiagnosis');await sleep(100);
    assert.match(await text('#diagnosis'),/当前状态未知/);
    assert.doesNotMatch(await text('#diagnosis'),/已休眠/);
    assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(state));
    console.log(width,'px / read-only diagnosis, no renewal, old version, per-letter timing, member detail and refresh passed');
  }
}finally{
  if(server.exitCode==null&&server.signalCode==null){const exit=once(server,'exit');server.kill();await exit;}
  if(browser)await browser.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
