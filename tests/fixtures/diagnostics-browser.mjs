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
  const {url,token,protocol,version,engineBuild}=JSON.parse(fs.readFileSync(hub));
  const attach=await fetch(url+'/attach',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({run,browse:true,path:'',protocol,version,engineBuild})});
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
    const count=selector=>evaluate('document.querySelectorAll('+JSON.stringify(selector)+').length');
    const choose=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
    const search=term=>evaluate("{const q=document.getElementById('query');q.value="+JSON.stringify(term)+";q.oninput()}");
    const fits=()=>evaluate("document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('.letterRow')].every(x=>x.scrollWidth<=x.clientWidth)");
    assert.equal(await count('.letterRow'),4,'one page of envelopes');
    assert.equal(await text('#letterCount'),'6');
    assert.ok(await fits());
    await choose('.nextPage');
    assert.equal(await count('.letterRow'),2);
    await choose('.letterRow [data-person="scout"]');
    assert.match(await text('.letterFocus'),/01\s*scout[\s\S]*收 2 · 发 1/);
    assert.equal(await count('.letterRow'),3);
    assert.equal(await count('.letterRow [data-person="scout"]'),0);
    assert.match(await text('#records'),/来自[\s\S]*发给/);
    await choose('.nextPerson');
    assert.match(await text('.letterFocus'),/02\s*api[\s\S]*收 2 · 发 2/);
    await choose('.prevPerson');
    await choose('.letterRow [data-person="api"]');
    assert.equal(await evaluate("document.getElementById('who').value"),'api');
    await choose('.allLetters');
    assert.equal(await count('.letterRow'),2,'return to the same page');
    await search('竞态');
    assert.equal(await count('.letterRow'),2);
    await search('refresh.ts');
    assert.equal(await count('.letterRow'),1);
    await choose('.letterRow summary');
    await sleep(50);
    assert.match(await text('.letterRow'),/2\.452 秒[\s\S]*refresh\.ts[\s\S]*30 秒/);
    assert.ok(await fits());
    await choose('.letterRow [data-person="api"]');
    assert.equal(await count('.letterRow'),4,'clicking a name reveals all direct mail');
    await click('timeMode');
    assert.equal(await count('#records .post'),Number(await text('#postCount')));
    assert.equal(await evaluate("document.getElementById('who').value"),'');
    await click('letterMode');
    await search('#02');
    assert.equal(await count('.letterRow'),4);
    await choose('.letterRow [data-person="api"]');
    await choose('.allLetters');
    assert.equal(await evaluate("document.getElementById('query').value"),'#02');
    await search('');
    await evaluate("document.getElementById('who').value='scout';document.getElementById('who').onchange()");
    assert.equal(await count('.letterRow'),3);
    await choose('.letterRow summary');
    await sleep(50);
    await evaluate("document.querySelector('.letterRow summary').focus();lastScene='';render()");
    assert.ok(await evaluate("document.activeElement.matches('.letterRow details[open] summary')"));
    await choose('.allLetters');
    // Relationship drilldown in a replay must not reveal the future answer.
    await evaluate("graphMode='mention';cursor=entries().findIndex(p=>p.mailId==='m2');inspectEdge('api','scout')");
    assert.equal(await count('#records .letterRow, #records .mailTiming, #records .chainReply'),0);
    assert.equal(await count('#records .chainCard'),1);
    await click('clearEdge');
    assert.equal(await count('.letterRow'),4);
    // Before the first mail the original board remains browsable. A member
    // with no mail must not leave a stale, invisible filter on the new list.
    const initial=await evaluate(`(()=>{
      const current=state;
      state={...state,messages:[],timeline:state.timeline.filter(e=>!e.mailId)};render();
      const initial=[$('letterMode').hidden,$('timeMode').getAttribute('aria-pressed'),$('records').children.length];
      $('who').value='cli';$('who').onchange();
      state=current;render();
      return initial;
    })()`);
    assert.deepEqual(initial.slice(0,2),[true,'true']);
    assert.ok(initial[2]>0);
    assert.equal(await count('.letterRow'),4);
    assert.equal(await evaluate("document.getElementById('who').value"),'');
    await click('chainMode');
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
    await click('timeMode');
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
    console.log(width,'px / read-only diagnosis, no renewal, old version, letters, paging, direct mail, search, timing, chains, timeline, member detail and refresh passed');
  }
}finally{
  if(server.exitCode==null&&server.signalCode==null){const exit=once(server,'exit');server.kill();await exit;}
  if(browser)await browser.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
