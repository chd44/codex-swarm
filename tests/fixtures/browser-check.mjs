// Interaction checks in headless Chrome against the preview server.
//   node tests/fixtures/preview-server.mjs 4317 &
//   node tests/fixtures/browser-check.mjs http://127.0.0.1:4317
// Prints one line per check and exits non-zero if any fails. Pass --baseline to run
// only the checks that also make sense against the pre-refactor panel.
import { launch, sleep } from './cdp.mjs';

const base = process.argv[2] || 'http://127.0.0.1:4317';
const baselineOnly = process.argv.includes('--baseline');
const browser = await launch();
const { evaluate } = browser;
const results = [];
async function check(name, fn) {
  try { const detail = await fn(); results.push([true, name, detail]); }
  catch (e) { results.push([false, name, e.message]); }
}
const ok = (cond, msg) => { if (!cond) throw Error(msg); };
const bump = `fetch('/action',{method:'POST',headers:{Authorization:'Bearer demo','Content-Type':'application/json'},body:'{"op":"bump"}'})`;
const click = id => evaluate(`document.getElementById('${id}').click()`);
const pickApi = `(document.querySelector('[data-member="api"] .memberOpen')||[...document.querySelectorAll('#records button')].find(b=>b.textContent.includes('@api')))?.click()`;

if (!baselineOnly) await check('undelivered content and receipt status stay visible without a resend', async () => {
  await browser.open(base + '/#demo', 430);
  const result = await evaluate(`(()=>{
    const save=state;
    try {
      state={...save,unsent:[{from:'api',to:'miss',body:'@miss 核对修订',error:'发件轮次未确认'}],
        pendingProgress:[{from:'api',to:'ui',body:'@ui 暂存测试'}],
        messages:[{id:'test',from:'api',to:'ui',status:'delivered',inline:true,body:'请核对'}]};
      render();
      const view=document.getElementById('overview');
      return [view.textContent.includes('@miss 核对修订'),view.textContent.includes('未回执'),
        document.getElementById('dispatchText').textContent.includes('暂存'),
        [...view.querySelectorAll('button')].some(b=>b.textContent.includes('复制原文'))];
    } finally {state=save;render();}
  })()`);
  ok(result.every(Boolean),JSON.stringify(result));
  return 'review, copy, pending and missing receipt';
});

// Rebuilding a list on every poll used to throw keyboard focus back to <body>.
await check('overview keeps keyboard focus while new activity arrives', async () => {
  await browser.open(base + '/#demo', 430);
  const focused = await evaluate(`(()=>{const b=document.querySelector('#overview .memberOpen, #overview .thread');b.focus();return b.textContent.slice(0,20)})()`);
  await evaluate(bump); await sleep(1500);
  const now = await evaluate(`document.activeElement===document.body?'<body>':document.activeElement.textContent.slice(0,20)`);
  ok(now === focused, 'focus moved from "' + focused + '" to "' + now + '"');
  return 'still on "' + now + '"';
});
await check('member detail keeps focus and open logs across a refresh', async () => {
  await browser.open(base + '/#demo', 430);
  await click('listTab'); await sleep(300); await evaluate(pickApi); await sleep(400);
  await evaluate(`(()=>{const d=[...document.querySelectorAll('#detailBody details')].at(-1);d.open=true;const b=[...document.querySelectorAll('#detailBody .actions button')].find(b=>b.textContent.includes('复制'))||document.querySelector('#detailBody button');b.focus();})()`);
  const before = await evaluate(`document.activeElement.textContent`);
  await evaluate(bump); await sleep(1500);
  const after = await evaluate(`[document.activeElement===document.body?'<body>':document.activeElement.textContent,[...document.querySelectorAll('#detailBody details')].at(-1)?.open]`);
  ok(after[0] === before, 'focus moved from "' + before + '" to "' + after[0] + '"');
  ok(after[1] === true, 'activity log closed itself');
  return 'focus on "' + before + '", log still open';
});

if (!baselineOnly) {
  await check('sending to a running member shows progress, then clears the draft', async () => {
    await browser.open(base + '/#demo', 370);
    await click('listTab'); await sleep(300); await evaluate(pickApi); await sleep(400);
    ok(!(await evaluate(`document.getElementById('memberChat').hidden`)), 'chat form hidden for a running member');
    await evaluate(`(t=>{t.value='先跑一遍单测';t.dispatchEvent(new Event('input'))})(document.getElementById('memberMessage'))`);
    await evaluate(`document.getElementById('sendMember').click()`); await sleep(200);
    const during = await evaluate(`[document.getElementById('sendState').textContent,document.getElementById('sendMember').disabled,document.getElementById('sendMember').textContent]`);
    ok(during[0].includes('正在送入') && during[1] && during[2] === '发送中…', 'no sending feedback: ' + during);
    await sleep(1600);
    const done = await evaluate(`[document.getElementById('sendState').textContent,document.getElementById('memberMessage').value]`);
    ok(done[0] === '已送入当前轮次' && done[1] === '', 'after send: ' + done);
    await click('boardTab'); await sleep(400);
    await evaluate("document.querySelector('.letterRow.fromUser summary')?.click()");
    ok(await evaluate("[...document.querySelectorAll('.letterRow.fromUser .message')].some(p=>p.innerText==='先跑一遍单测')"),'message missing from compact board');
    await click('timeMode');
    const posted = await evaluate(`[...document.querySelectorAll('.post.fromUser .message')].some(p=>p.textContent==='先跑一遍单测')`);
    ok(posted, 'message missing from the board');
    return 'feedback "' + during[0] + '" → "' + done[0] + '", shown on board as yours';
  });
  await check('a failed send keeps the draft and says why next to the box', async () => {
    await browser.open(base + '/#demo', 370);
    await click('listTab'); await sleep(300); await evaluate(pickApi); await sleep(400);
    await evaluate(`(t=>{t.value='这条会失败';t.dispatchEvent(new Event('input'))})(document.getElementById('memberMessage'))`);
    await evaluate(`document.getElementById('memberChat').requestSubmit()`); await sleep(1800);
    const state = await evaluate(`[document.getElementById('sendState').textContent,document.getElementById('memberMessage').value]`);
    ok(state[0].startsWith('没有送达') && state[1] === '这条会失败', String(state));
    return state[0];
  });
  await check('drafts stay with their member when switching', async () => {
    await browser.open(base + '/#demo', 430);
    await click('listTab'); await sleep(300); await evaluate(pickApi); await sleep(300);
    await evaluate(`(t=>{t.value='给 api 的草稿';t.dispatchEvent(new Event('input'))})(document.getElementById('memberMessage'))`);
    await evaluate(`document.querySelector('[data-member="ui"] .memberOpen').click()`); await sleep(300);
    const other = await evaluate(`document.getElementById('memberMessage').value`);
    await evaluate(pickApi); await sleep(300);
    const back = await evaluate(`document.getElementById('memberMessage').value`);
    ok(other === '' && back === '给 api 的草稿', other + ' / ' + back);
    return 'restored';
  });
  await check('clicking a relationship edge filters the board to that pair', async () => {
    await browser.open(base + '/#demo', 430);
    await click('mapTab'); await click('flowMode'); await sleep(500);
    const title = await evaluate(`(()=>{const h=document.querySelector('.edgeHit');h.click();return h.title})()`); await sleep(400);
    const shown = await evaluate(`[document.getElementById('browse').hidden,document.getElementById('clearEdge').hidden,document.getElementById('clearEdge').textContent,document.querySelectorAll('#records .post,#records .chainCard').length]`);
    ok(!shown[0] && !shown[1] && shown[3] > 0, String(shown));
    await click('clearEdge'); await sleep(300);
    ok(await evaluate(`document.getElementById('clearEdge').hidden`), 'filter not cleared');
    return title + ' → ' + shown[3] + ' 条';
  });
  await check('history frames show only that moment and offer no management', async () => {
    await browser.open(base + '/#demo', 430);
    await click('mapTab'); await sleep(300); await click('hiveMode'); await sleep(300);
    await click('first'); await click('next'); await click('next'); await click('next'); await sleep(300);
    const head = await evaluate(`[document.getElementById('liveState').textContent,document.getElementById('graph').classList.contains('history'),document.getElementById('queenSettings').hidden,document.getElementById('pause').hidden,document.getElementById('postCount').textContent]`);
    ok(head[0] === '历史画面' && head[1] && head[2] && head[3], String(head));
    await evaluate(`document.querySelector('.beeHit[data-id="api"]').click()`); await sleep(300);
    ok(await evaluate(`document.getElementById('follow').value==='api'`),'tracking did not start');
    await click('inspect'); await sleep(300);
    const d = await evaluate(`[document.querySelector('.historyNote')?.textContent,document.querySelectorAll('#detailBody .actions').length,document.getElementById('memberChat').hidden,document.querySelector('#detailBody .pill').textContent]`);
    ok(d[0] && d[1] === 0 && d[2] && d[3] === '等待调度', String(d));
    await evaluate(`document.getElementById('view').focus();document.getElementById('view').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`); await sleep(200);
    const stamp = await evaluate(`document.getElementById('stamp').textContent`);
    await click('live'); await sleep(300);
    const live = await evaluate(`[document.getElementById('liveState').textContent,document.getElementById('graph').classList.contains('history')]`);
    ok(live[0] === '实时' && !live[1], String(live));
    return 'board count then ' + head[4] + ', api ' + d[3] + ', → key to "' + stamp + '"';
  });
  await check('dragging the scrubber opens that history step', async () => {
    await browser.open(base + '/#demo', 370);
    await click('mapTab'); await sleep(300);
    await evaluate(`(s=>{s.value=3;s.dispatchEvent(new Event('input'))})(document.getElementById('scrub'))`); await sleep(300);
    const r = await evaluate(`[document.getElementById('liveState').textContent,document.getElementById('stamp').textContent]`);
    ok(r[0] === '历史画面' && r[1].startsWith('第 4 /'), String(r));
    return r[1];
  });
  for (const [tab, target] of [['overviewTab', '#overview [data-member="ui"] .memberOpen'], ['listTab', '#records [data-member="ui"] .memberOpen'], ['mapTab', '.beeHit[data-id="ui"]']])
    await check('closing the detail returns focus to the card that opened it (' + tab + ')', async () => {
      await browser.open(base + '/#demo', 430);
      await click(tab); await sleep(300);
      if (tab === 'mapTab') { await click('hiveMode'); await sleep(300); }
      await evaluate(`(b=>{b.focus();b.click()})(document.querySelector('${target}'))`); await sleep(300);
      if (tab === 'mapTab') { await click('inspect'); await sleep(300); }
      ok(await evaluate(`document.activeElement.id==='detailTitle'`), 'focus did not move to the detail');
      await evaluate(`document.getElementById('detailTitle').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(300);
      const back = await evaluate(`[document.getElementById('detail').hidden,document.activeElement===document.querySelector('${target}'),document.activeElement.checkVisibility()]`);
      ok(back[0] && back[1] && back[2], String(back));
      return 'back on @ui';
    });
  await check('playback speed changes the step interval', async () => {
    await browser.open(base + '/#demo', 430);
    await click('mapTab'); await sleep(300);
    const steps = {};
    for (const speed of ['0.5×', '4×']) {
      await evaluate(`(s=>{s.value='${speed}';s.dispatchEvent(new Event('change'))})(document.getElementById('speed'))`);
      await click('first'); await click('play'); await sleep(1800); await click('play');
      steps[speed] = await evaluate(`+document.getElementById('scrub').value`);
    }
    ok(steps['4×'] > steps['0.5×'] * 4, JSON.stringify(steps));
    return JSON.stringify(steps) + ' steps in 1.8 s';
  });
  await check('view link shows state but no management controls', async () => {
    await browser.open(base + '/#view-demo', 430);
    const o = await evaluate(`[document.getElementById('pause').hidden,document.getElementById('close').hidden,document.querySelectorAll('#overview div.step .stepGo').length,document.querySelector('#overview .sectionHead')?.textContent]`);
    ok(o[0] && o[1] && o[2] === 0, String(o));
    await click('listTab'); await sleep(300);
    ok(!(await evaluate(`[...document.querySelectorAll('#records button:not(.memberOpen)')].some(b=>b.textContent.includes('停止当前回信'))`)), 'stop button in view mode');
    await evaluate(pickApi); await sleep(300);
    const acts = await evaluate(`[document.getElementById('memberChat').hidden,[...document.querySelectorAll('#detailBody .actions button')].map(b=>b.textContent)]`);
    ok(acts[0] && acts[1].every(t => t === '复制结果'), String(acts));
    return o[3] + '; detail actions ' + JSON.stringify(acts[1]);
  });
  await check('GIF export samples 200 steps, keeps the last step and freezes the selected speed', async () => {
    await browser.open(base + '/#demo', 430);
    await click('mapTab'); await click('hiveMode');
    const info = await evaluate(`(async () => {
      const agent = {id:'@plan', title:'Review', role:'queen', status:'done', dependencies:[]};
      const timeline = Array.from({length:200}, (_, i) => ({
        kind:'done', agent, at:1000 * i, message:'sample#' + (i + 1)
      }));
      state = {...state, planner:agent, tasks:[], messages:[], timeline};
      const speed = document.getElementById('speed');
      speed.value = '4×';
      let blob;
      URL.createObjectURL = file => { blob = file; return 'blob:test'; };
      HTMLAnchorElement.prototype.click = function () {};
      const pending = exportReplay();
      speed.value = '0.5×';
      speed.dispatchEvent(new Event('change'));
      await pending;
      const decoder = new ImageDecoder({data:await blob.arrayBuffer(), type:'image/gif'});
      await decoder.tracks.ready;
      const frames = decoder.tracks.selectedTrack.frameCount;
      const {image} = await decoder.decode({frameIndex:frames - 1});
      const durationMs = (image.timestamp + image.duration) / 1000;
      image.close();
      decoder.close();
      return {frames,durationMs};
    })()`);
    // 100 odd steps plus step 200. At 4×, each has 3 frames and lasts 212.5 ms
    // before rounding the accumulated GIF time to the nearest 10 ms.
    ok(info.frames === 303 && info.durationMs === 21460, JSON.stringify(info));
    return info.frames + ' decoded frames, ' + info.durationMs + ' ms';
  });
  for (const mode of ['flowMode', 'hiveMode']) await check('GIF export produces a well-formed file (' + mode + ')', async () => {
    await browser.open(base + '/#demo', 430);
    await click('mapTab'); await sleep(300); await click(mode); await sleep(300);
    await evaluate(`window.__gif=null;URL.createObjectURL=b=>{window.__gif=b;return 'blob:x'};HTMLAnchorElement.prototype.click=function(){}`);
    await click('export');
    for (let i = 0; i < 60 && !(await evaluate('!!window.__gif')); i++) await sleep(250);
    const info = await evaluate(`window.__gif.arrayBuffer().then(buf=>{const b=new Uint8Array(buf);let frames=0;for(let i=0;i<b.length-2;i++)if(b[i]===0x21&&b[i+1]===0xF9&&b[i+2]===4)frames++;return {head:String.fromCharCode(...b.slice(0,6)),w:b[6]|b[7]<<8,h:b[8]|b[9]<<8,tail:b.at(-1),frames,size:b.length}})`);
    ok(info.head === 'GIF89a' && info.tail === 0x3B && info.w === (mode === 'hiveMode' ? 420 : 580) && info.frames > 5, JSON.stringify(info));
    return info.frames + ' frames, ' + info.w + '×' + info.h + ', ' + Math.round(info.size / 1024) + ' KB';
  });
}
for (const width of [370, 430, 1100]) await check('no horizontal overflow at ' + width + 'px', async () => {
  await browser.open(base + '/#demo', width);
  const bad = [];
  for (const tab of ['overviewTab', 'boardTab', 'listTab', 'mapTab', ...(baselineOnly?[]:['usageTab'])]) {
    await click(tab); await sleep(400);
    const over = await evaluate(`document.documentElement.scrollWidth-innerWidth`);
    if (over > 0) bad.push(tab + ' +' + over + 'px');
  }
  ok(!bad.length, bad.join(', '));
  return 'all views fit';
});

if(!baselineOnly)await check('review outcome survives mail, recheck and historical navigation',async()=>{
  await browser.open(base+'/#demo',368);
  const labels=await evaluate(`(()=>{
    const save=state;
    const t={...state.tasks[4],id:'qa',checkKind:'workspace',dependencies:[],status:'failed',
      verdict:{kind:'return',reason:'需要修改'},error:'退回修改'};
    const agent={id:t.id,title:t.title,role:t.role,dependencies:[],status:t.status,checkKind:t.checkKind,verdictKind:'return'};
    const timeline=[{at:1,kind:'failed',agent,message:'退回修改'},
      {at:2,kind:'mailReply',agent:state.planner,message:'复核 通过 修复说明'}];
    try{
      state={...save,tasks:[t],timeline,messages:[],viewOnly:true};
      render();
      const card=()=>document.querySelector('[data-member="qa"] .pill')?.textContent;
      const detail=()=>{openDetail('qa');const label=$('detailBody').querySelector('.pill').textContent;closeDetail();return label;};
      const out=[card(),detail()];
      t.status='done';t.verdict={kind:'pass',recheck:true,execution:'done'};t.error='';
      timeline.push({at:3,kind:'done',agent:{...agent,status:'done',verdictKind:'pass',reviewRecheck:true},message:'复验通过'});
      render();out.push(card(),detail());
      jump(1);out.push(detail());
      return out;
    }finally{cursor=null;state=save;closeDetail();render();}
  })()`);
  ok(labels.join('/')==='退回修改/退回修改/复验通过/复验通过/退回修改',JSON.stringify(labels));
  return labels.join(' / ');
});

if(!baselineOnly)await check('editing instructions preserves the original joint source order',async()=>{
  await browser.open(base+'/#demo',430);
  const result=await evaluate(`(async()=>{
    const save=state,oldAction=action,sent=[];
    const t={...state.tasks[0],id:'joint',assignment:'verifier',role:'verifier',workspace:'read-only',
      checkKind:'combined',dependencies:['b','a'],instruction:'original',status:'queued'};
    try{
      state={...save,mode:'workspace-write',tasks:[{id:'a'},{id:'b'},t]};
      action=async data=>sent.push(data);
      for(const remove of [false,true]){
        openTask(t);
        const form=$('dialogForm');
        form.elements.instruction.value='edited';
        if(remove)form.querySelector('[value="a"][name="dependency"]').checked=false;
        await form.onsubmit({preventDefault(){},target:form});
      }
      return sent.map(m=>[m.instruction,m.dependencies??t.dependencies]);
    }finally{state=save;action=oldAction;$('dialog').close();}
  })()`);
  ok(JSON.stringify(result)===JSON.stringify([['edited',['b','a']],['edited',['b']]]),JSON.stringify(result));
  return 'original order retained, real removal submitted for validation';
});

if(!baselineOnly)await check('review cards, Diff and limits respect holds, zero and viewer permissions',async()=>{
  await browser.open(base+'/#demo',368);
  const result=await evaluate(`(async()=>{
    const save=state,oldApi=api;
    const build={...state.tasks[0],id:'build',dependencies:[],status:'done',worktree:{path:'local',pendingFiles:1},
      acceptance:{stage:'blocked',reason:'缺少依赖',revision:'abcdef1234567890'},reworkCount:1};
    const qa={...state.tasks[1],id:'qa',status:'done',dependencies:['build'],reviewOf:'build',
      snapshot:{revision:build.acceptance.revision,files:['one'],commands:[{exitCode:1}]},verdict:{kind:'blocked',reason:'缺少依赖'}};
    try{
      state={...save,mode:'workspace-write',tasks:[build,qa],messages:[],maxReworks:0};
      render();
      const card=$('overview').querySelector('.reviewCard');
      const flags=[card?.textContent.includes('abcdef123456'),card?.textContent.includes('@qa'),card?.textContent.includes('受阻'),
        document.documentElement.scrollWidth<=innerWidth+1];
      openDetail('build');
      flags.push(!!document.querySelector('[data-key="act:recheck"]'));
      api=async()=>({files:['one'],diff:'one',revision:build.acceptance.revision,canApply:false});
      await openReview(build);flags.push($('submit').textContent==='关闭',$('fields').textContent.includes('验收'));$('dialog').close();
      $('limits').click();flags.push($('f-maxReworks')?.value==='0');$('dialog').close();
      state.viewOnly=true;render();
      flags.push(!document.querySelector('[data-key="act:recheck"]'),$('limits').hidden);
      state={...state,turnBudget:4,turnsUsed:3,tasks:[{...build,status:'running',acceptance:{stage:'reworking'}},
        {...qa,status:'queued',recheckReserved:true,verdict:null,snapshot:null}]};
      render();
      flags.push($('dispatchText').textContent.includes('复验预留 1 轮'),$('dispatchText').textContent.includes('已派 3 / 4 轮'),
        document.documentElement.scrollWidth<=innerWidth+1);
      state.tasks[0]={...build,reviewStage:'reworking',acceptance:null};
      render();
      flags.push($('overview').querySelector('.reviewCard')?.textContent.includes('等待复验'));
      return flags;
    }finally{api=oldApi;state=save;closeDetail();render();}
  })()`);
  ok(result.every(Boolean),JSON.stringify(result));
  return '368px, code revision, gated Diff, zero rework cap, no viewer writes';
});

if(!baselineOnly)await check('review recovery requires confirmation and budget suggestions leave the limit untouched',async()=>{
  await browser.open(base+'/#demo',368);
  const result=await evaluate(`(async()=>{
    const save=state,oldApi=api,oldAction=action,flags=[],sent=[];
    const build={...state.tasks[0],id:'build',dependencies:[],status:'stopped',worktree:{path:'local',pendingFiles:1},
      acceptance:{stage:'blocked',reason:'返工未完成'},reworkCount:1,reviewRequired:true};
    const qa={...state.tasks[1],id:'qa',status:'stopped',dependencies:['build'],reviewOf:'build'};
    const revision='abcdef1234567890';
    try{
      state={...save,mode:'workspace-write',tasks:[build,qa],messages:[],turnBudget:16,turnsUsed:10,
        mailBudget:{pending:2,reserved:6,needed:2,minimum:18,recipients:['a','b']}};
      api=async()=>({files:['example.txt'],diff:'+ manual edits',revision,canApply:false});
      action=async data=>sent.push(data);
      render();openDetail('build');
      flags.push($('dispatchText').textContent.includes('回信还差 2 轮'),document.documentElement.scrollWidth<=innerWidth+1);
      $('limits').click();
      const suggest=$('fields').querySelector('button');
      flags.push(!!suggest,$('f-turnBudget').value==='16');suggest?.click();await Promise.resolve();
      flags.push($('f-turnBudget').value==='18',sent.length===0,state.turnBudget===16);$('cancel').click();
      const recover=document.querySelector('[data-key="act:recheck"]');
      flags.push(!!recover,recover?.textContent.includes('保留'));
      if(recover){
        await recover.onclick();
        flags.push($('fields').textContent.includes('manual edits'),$('fields').textContent.includes('abcdef123456'),sent.length===0);
        $('submit').click();await Promise.resolve();await Promise.resolve();
        flags.push(sent.length===1,sent[0]?.op==='recheck',sent[0]?.revision===revision);
      }
      state.viewOnly=true;render();
      flags.push(!document.querySelector('[data-key="act:recheck"]'),$('limits').hidden);
      return flags;
    }finally{if($('dialog').open)$('dialog').close();action=oldAction;api=oldApi;state=save;closeDetail();render();}
  })()`);
  ok(result.every(Boolean),JSON.stringify(result));
  return 'manual Diff and revision, explicit +2, no automatic writes';
});

if(!baselineOnly)await check('usage refreshes totals, keeps member details and isolates history',async()=>{
  await browser.open(base+'/#demo',370);
  const checks=await evaluate(`(async()=>{
    const old=state,oldApi=api,flags=[];
    try{
      state={...old};
      changeView('usage');
      flags.push($('usageReport').textContent.includes('暂无用量'));
      const metric={inputTokens:1000,cachedInputTokens:500,outputTokens:200,reasoningOutputTokens:100,totalTokens:1200,credits:.305,unpricedTokens:0};
      state.usage={total:metric,members:[{id:'api',...metric,models:[{model:'gpt-6.3-astra',rates:[200,10,1000],...metric}]}]};
      render();
      flags.push($('usageReport').textContent.includes('1,200'),$('usageReport').textContent.includes('0.305 积分'),
        $('usageReport').textContent.includes('其中推理100'),$('usageReport').textContent.includes('其中缓存命中500'),
        document.documentElement.scrollWidth<=innerWidth);
      const report=$('usageReport');
      const toggle=()=>report.querySelectorAll('.usageToggle button');
      const row=()=>report.querySelector('[data-key="member:api"]');
      row().querySelector('summary').click();
      report.querySelector('.usageExplain summary').click();
      flags.push(row().open,row().querySelectorAll('tbody tr').length===3,
        row().querySelector('tbody tr:nth-child(2) td:last-child').textContent==='0.005');
      toggle()[1].focus();toggle()[1].click();await Promise.resolve();
      flags.push(toggle()[1].getAttribute('aria-pressed')==='true',row().open,
        report.querySelector('.usageExplain').open,document.activeElement===toggle()[1],
        report.querySelector('.usageColumns').textContent.includes('Token 占比'));
      toggle()[0].click();await Promise.resolve();
      flags.push(report.dataset.metric==='credits',row().open);
      api=async()=>[{name:'20261213-160000-aabbcc',title:'previous',total:metric}];
      $('usageHistory').open=true;await $('usageHistory').ontoggle();
      flags.push($('pastUsage').textContent.includes('previous'));
      state.viewOnly=true;render();flags.push($('usageHistory').hidden);
      changeView('list');
      flags.push(document.querySelector('[data-member="api"] .usageLine').textContent.includes('1,200'));
      choose(tasks().find(t=>t.id==='api'));
      flags.push($('detailBody').textContent.includes('0.305 积分'));
      return flags;
    }finally{state=old;api=oldApi;changeView('overview');}
  })()`);
  ok(checks.every(Boolean),JSON.stringify(checks));
  return 'usage, cache, reasoning, credits and viewer isolation';
});

await browser.close();
for (const [pass, name, detail] of results) console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  — ' + detail : ''));
process.exit(results.every(r => r[0]) ? 0 : 1);
