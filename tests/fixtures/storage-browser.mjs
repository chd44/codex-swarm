// Run with Node 22 and Chrome. Exercises the installed panel against disposable real files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createSample,runId} from './storage-sample.mjs';
import {launch,sleep} from './cdp.mjs';

const sample=createSample();
let browser;
try{
  browser=await launch();
  const {evaluate:e,send}=browser;
  const el=s=>'document.querySelector('+JSON.stringify(s)+')';
  const wait=async expr=>{
    for(let i=0;i<90;i++){
      if(await e(expr))return;
      await sleep(70);
    }
    throw Error('未满足 '+expr+' '+await e("document.querySelector('#storageError')?.innerText||''"));
  };
  const click=async s=>{await wait(el(s)+' && !'+el(s)+'.disabled');await e(el(s)+'.click()');};
  const choose=(s,v)=>e('(()=>{const q='+el(s)+';q.value='+JSON.stringify(v)+';q.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const txt=s=>e(el(s)+'?.innerText||""');
  const item=i=>'[data-storage-id="'+runId(i)+'"]';
  const checked=i=>click(item(i)+' input[type=checkbox]');
  const idle=()=>wait('!document.querySelector("#storageDialog [aria-busy=true]") && !!document.querySelector("[data-storage-id]")');
  async function capture(name,width){
    if(!process.env.SWARM_SHOTS)return;
    const {result}=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(process.env.SWARM_SHOTS,name+'-'+width+'.png'),Buffer.from(result.data,'base64'));
  }
  await browser.open(sample.links.watch,375,810);
  assert.equal(await e('document.querySelector("#openStorage")?.getClientRects().length||0'),0);
  assert.match(await txt('#permission'),/只能查看/);
  console.log('PASS viewer is isolated');
  await browser.open(sample.links.url,1180,880);
  assert.ok(await e('document.querySelector("#openStorage")?.offsetWidth>0'),'manager needs a data entry point');
  for(const width of [1180,375]){
    if(width===375)await send('Emulation.setDeviceMetricsOverride',{width,height:810,deviceScaleFactor:1,mobile:false});
    await click('#openStorage');await idle();
    assert.equal(await e('document.querySelectorAll("[data-storage-id]").length'),11);
    assert.equal(await e('document.querySelector("[data-storage-id]").dataset.storageId'),runId(1));
    assert.match(await txt('#storageDialog'),/工作树/);
    assert.match(await txt(item(5)),/合回/);assert.match(await txt(item(6)),/复核/);
    assert.match(await txt(item(4)),/未知|缺少|未记录/);
    assert.ok(await e('document.querySelector("#storageDialog").scrollWidth<=document.querySelector("#storageDialog").clientWidth+1'));
    assert.ok(await e('[...document.querySelectorAll("[data-storage-id]")].every(x=>x.scrollWidth<=x.clientWidth+1)'));
    assert.ok(await e('document.querySelector("#previewStorage").getBoundingClientRect().bottom<=innerHeight'));
    if(width===375)assert.ok(await e('document.querySelector("#storageAllMode").getBoundingClientRect().width>innerWidth*0.38'),'narrow screen needs two readable mode buttons');
    await capture('data',width);
    assert.match(await txt('.dsReminder'),/7 天内到期 1/);
    await click('#storageAllMode');
    assert.match(await txt(item(2)),/聊天绑定/);
    assert.match(await txt('.dsReminder'),/7 天内到期 0/);
    await choose('#storageFilter','soon');
    assert.equal(await e('document.querySelectorAll("[data-storage-id]").length'),0);
    await click('#storageFilesMode');
    assert.equal(await e('document.querySelectorAll("[data-storage-id]").length'),1);
    await choose('#storageFilter','pinned');
    assert.equal(await e('document.querySelectorAll("[data-storage-id]").length'),1);
    await choose('#storageFilter','all');
    await choose('#storageSort','recent');
    assert.notEqual(await e('document.querySelector("[data-storage-id]").dataset.storageId'),runId(1));
    await choose('#storageSort','size');
    await click(item(1)+' [data-pin]');await wait(el(item(1)+' [data-pin]')+'?.getAttribute("aria-pressed")==="true"');
    await click('#dismissStorage');
    await click('#openStorage');await idle();
    assert.match(await txt(item(1)),/取消保留/);
    await click(item(1)+' [data-pin]');await wait(el(item(1)+' [data-pin]')+'?.getAttribute("aria-pressed")==="false"');
    await click('#storageSettings');
    assert.equal(await e(el('#storageDays')+'.value'),'30');
    await choose('#storageDays','7');await click('#saveStorageDays');await idle();
    await wait(el('#storageSettings')+'.innerText.includes("7 天")');
    await choose('#storageFilter','expired');
    assert.match(await txt('#storageDialog'),/周报摘要/);
    await choose('#storageFilter','all');await click('#storageSettings');
    await choose('#storageDays','30');await click('#saveStorageDays');await idle();
    await wait(el('#storageSettings')+'.innerText.includes("30 天")');
    await checked(1);await checked(2);await checked(5);
    await click('#previewStorage');await wait('!!'+el('#cancelStorage'));
    assert.match(await txt('#storageDialog'),/合回/);
    await capture('preview',width);
    await click('#cancelStorage');await idle();
    assert.ok(fs.existsSync(path.join(sample.run(1),'worktrees','design')));
    if(width===1180)await click('#dismissStorage');
    console.log('PASS '+width+' inventory, filter, pin, retention, preview and cancel');
  }
  await click('#previewStorage');await wait('!!'+el('#confirmStorage'));
  const changed=JSON.parse(fs.readFileSync(sample.record(2)));
  changed.paused=true;fs.writeFileSync(sample.record(2),JSON.stringify(changed));
  await click('#confirmStorage');await wait('!!'+el('#backStorage'));
  assert.match(await txt('#storageDialog'),/跳过/);
  const saved=JSON.parse(fs.readFileSync(sample.record(1)));
  assert.ok(!saved.tasks[0].worktree&&saved.messages[0].reply==='核对完成'&&saved.usage.total.totalTokens===120);
  assert.equal(fs.statSync(path.join(saved.cwd,'preview-1.bin')).size,3*1024*1024);
  assert.ok(fs.existsSync(path.join(sample.run(2),'worktrees','design')));
  await click('#backStorage');await idle();
  await click('#storageAllMode');await checked(3);
  await click('#previewStorage');await wait('!!'+el('#confirmStorage'));
  assert.ok(await e(el('#confirmStorage')+'.disabled'));
  await click('#storageConsent');await click('#confirmStorage');await wait('!!'+el('#backStorage'));
  assert.ok(!fs.existsSync(sample.run(3))&&fs.existsSync(sample.record(4)));
  console.log('PASS real cleanup, post-preview change, explicit consent and only selected history removed');
}finally{
  if(browser)await browser.close();
  await sample.close();
}
