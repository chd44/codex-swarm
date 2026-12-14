// Front-end regressions: the pure derivation in hive.js and the contracts between
// panel.html, the scripts and server.mjs. Browser-level checks live in
// tests/fixtures/browser-check.mjs (needs Chrome, so it is not part of node --test).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { demoState } from './fixtures/demo-state.mjs';

const script = name => readFileSync(new URL('../skills/codex-swarm/scripts/' + name, import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function hive(globals = {}) {
  const context = vm.createContext({ ...globals });
  vm.runInContext(script('mentions.cjs'), context);
  vm.runInContext(script('hive.js'), context);
  return context;
}
const member = (id, status, extra = {}) => ({ id, status, title: id, dependencies: [], ...extra });

test('a background tab does not keep an otherwise idle service alive and polls when visible again',()=>{
  let next;
  const requests=[];
  const document={hidden:true,getElementById:()=>({}),addEventListener:(type,fn)=>{
    if(type==='visibilitychange')next=fn;
  }};
  const context={document,window:{addEventListener(){}},sessionStorage:{getItem:()=>''},location:{hash:''},
    setTimeout:fn=>{next=fn;},fetch:route=>{requests.push(route);return new Promise(()=>{});}};
  vm.runInContext(script('panel.js'),hive(context));
  assert.deepEqual(requests,[]);
  document.hidden=false;
  next();
  assert.deepEqual(requests,['/state']);
});

test('waiting reasons tell a task, a reply, a pause and a broken upstream apart', () => {
  const { waitInfo } = hive();
  const members = [member('a', 'running'), member('b', 'done'), member('f', 'failed'),
    member('onTask', 'queued', { dependencies: ['a'] }),
    member('onMail', 'queued', { dependencies: ['b'], waitingMail: ['c'] }),
    member('onBroken', 'queued', { dependencies: ['f', 'a'] }),
    member('free', 'queued')];
  const kind = (id, paused = false) => waitInfo(members.find(t => t.id === id), members, paused);
  assert.equal(kind('onTask').kind, 'task');
  assert.match(kind('onTask').text, /等 @a 的任务完成/);
  assert.equal(kind('onMail').kind, 'mail');
  assert.match(kind('onMail').text, /等 @c 回信/);
  assert.equal(kind('free').kind, 'schedule');
  // Pausing is named first, but the task a member will still wait for stays visible.
  assert.deepEqual(plain(kind('onTask', true).reasons.map(r => r.kind)), ['paused', 'task']);
  assert.equal(kind('free', true).kind, 'paused');
  // The scheduler does not hold mail waits while paused, so they are not claimed then.
  assert.deepEqual(plain(kind('onMail', true).reasons.map(r => r.kind)), ['paused']);
  // A failed upstream is not "waiting for a task": it needs a rerun.
  const broken = kind('onBroken');
  assert.equal(broken.kind, 'blocked');
  assert.deepEqual(plain(broken.reasons[0].ids), ['f']);
  assert.equal(waitInfo(members[0], members, false), null);
});

test('a dependency chain behind a failed task is blocked, not queued', () => {
  const { effectiveStatus } = hive();
  const members = [member('f', 'stopped'), member('x', 'queued', { dependencies: ['f'] }), member('y', 'queued', { dependencies: ['x'] }), member('z', 'queued')];
  assert.deepEqual(members.map(t => effectiveStatus(t, members)), ['stopped', 'blocked', 'blocked', 'queued']);
});

test('latest delivery counts a member\'s own results and replies only', () => {
  const { posts, latestDelivery } = hive();
  const rows = posts([
    { kind: 'assign', from: '@plan', agent: { id: 'api' }, message: '任务' },
    { kind: 'done', agent: { id: 'api' }, message: '第一版' },
    { kind: 'mailReply', agent: { id: 'api' }, message: '回信', mailId: 'm' },
    // Recorded against the recipient, but written by the system about someone else's letter.
    { kind: 'mailFailed', from: 'docs', agent: { id: 'api' }, message: '收件失败', mailId: 'n' },
  ]);
  assert.equal(plain(latestDelivery('api', rows)).text, '回信');
  assert.equal(latestDelivery('docs', rows), null);
});

test('messages typed into a running turn appear on the board as yours, without the log prefix', () => {
  const { posts, postText, edges } = hive();
  const e = { kind: 'userMessage', from: null, message: '你 → 接口 · 先跑单测', agent: { id: 'api', title: '接口' } };
  const [row] = posts([e]);
  assert.equal(row.sender, '@user');
  assert.equal(row.to, 'api');
  assert.equal(postText(e), '先跑单测');
  assert.deepEqual(plain(edges([row], 'flow')), []);
});

test('next steps only offer what the link may do', () => {
  const { nextSteps } = hive();
  const workers = [member('a', 'done', { worktree: { pendingFiles: 2 } }), member('b', 'failed', { error: 'boom' }), member('c', 'queued')];
  const manage = plain(nextSteps({ workers, paused: true, manage: true }));
  assert.deepEqual(manage.map(s => [s.id, s.action]), [[null, 'resume'], ['a', 'review'], ['b', 'open']]);
  assert.match(manage[0].text, /1 项任务在排队/);
  assert.equal(manage[2].label, '查看并重跑');
  const watch = plain(nextSteps({ workers, paused: true, manage: false }));
  // A view link cannot resume, review a diff (401) or rerun; it can still look.
  assert.deepEqual(watch.map(s => [s.id, s.action]), [['a', null], ['b', 'open']]);
  assert.equal(watch[1].label, '查看');
});

test('next steps point at the final delivery once every letter has settled', () => {
  const { nextSteps } = hive();
  const workers = [member('a', 'done', { result: 'A' }), member('b', 'done', { result: 'B', dependencies: ['a'] })];
  assert.deepEqual(plain(nextSteps({ workers, messages: [{ status: 'delivering' }], manage: true })), []);
  assert.deepEqual(plain(nextSteps({ workers, messages: [], manage: true })).map(s => s.id), ['b']);
});

test('letters in flight are phrased from the recipient\'s side', () => {
  const { mailActivity } = hive();
  const members = [member('ui', 'running'), member('ops', 'stopped')];
  const text = plain(mailActivity([
    { id: 1, from: 'ui', to: 'api', status: 'delivering' },
    { id: 2, from: '@user', to: '@plan', status: 'delivering', inline: true, accepted:true },
    { id: 6, from:'@user',to:'ui',status:'delivering',inline:true },
    { id: 3, from: 'scout', to: 'ui', status: 'queued' },
    { id: 4, from: 'api', to: 'ops', status: 'queued' },
    { id: 5, from: 'api', to: 'ui', status: 'handled' },
  ], members)).map(m => [m.id, m.tone, m.text]);
  assert.deepEqual(text, [
    ['api', 'busy', '正在处理 @ui 的来信'],
    ['@plan', 'busy', '你的消息已送入当前轮次'],
    ['ui','busy','你的消息正在送达'],
    ['ui', 'wait', '@scout 的来信待投递'],
    ['ops', 'bad', '有 @api 的来信，需先重跑才能收到'],
  ]);
});

test('a history frame is rebuilt from the timeline, not from live members', () => {
  const state = demoState(Date.UTC(2026, 11, 9));
  const context = hive({ state, tasks: () => [state.planner, ...state.tasks] });
  const at = state.timeline.findIndex(e => e.kind === 'handoff');
  vm.runInContext('cursor=' + at, context);
  const then = plain(vm.runInContext('team()', context));
  // At the first handoff the scout has delivered and nobody else has started.
  assert.equal(then.find(t => t.id === 'scout').status, 'done');
  assert.equal(then.find(t => t.id === 'api').status, 'queued');
  assert.equal(then.find(t => t.id === 'docs').status, 'queued');
  assert.ok(then.every(t => !('worktree' in t) && !('stalled' in t) && !('result' in t)));
  // Numbers stay with their owners whichever frame is shown.
  const live = plain(vm.runInContext('cursor=null;team().map(t=>[t.id,memberMark(t.id)?.number])', context));
  const past = plain(vm.runInContext('cursor=' + at + ';team().map(t=>[t.id,memberMark(t.id)?.number])', context));
  for (const [id, number] of past) assert.equal(number, Object.fromEntries(live)[id]);
});

test('every element the scripts look up exists in panel.html exactly once', () => {
  const html = script('panel.html');
  const ids = new Set();
  for (const name of ['flight.js', 'hive.js', 'panel.js']) for (const [, id] of script(name).matchAll(/\$\('([^']+)'\)/g)) ids.add(id);
  for (const id of ids) assert.equal(html.split('id="' + id + '"').length - 1, 1, '#' + id);
});

test('the page only asks for files server.mjs serves', () => {
  const served = new Set(['/panel.css', '/panel.js', '/flight.js', '/hive.js', '/mentions.js', '/flight.json',
    ...['queen', 'scout', 'builder', 'verifier', 'scribe', 'worker', 'meadow'].map(r => '/art/' + r + '.png')]);
  const server = script('server.mjs');
  for (const path of served) assert.ok(server.includes("'" + path + "'") || path.startsWith('/art/'), path);
  const html = script('panel.html'), css = script('panel.css'), js = script('flight.js') + script('hive.js') + script('panel.js');
  const wanted = [...html.matchAll(/(?:src|href)="(\/[^"]*)"/g), ...css.matchAll(/url\('?(\/[^')]+)'?\)/g), ...js.matchAll(/'(\/art\/[^']+)'/g)].map(m => m[1]);
  for (const path of wanted) if (!path.endsWith("/'+role+'.png")) assert.ok(served.has(path), path);
  // Scripts stay external (CSP script-src 'self') and in dependency order.
  assert.deepEqual([...html.matchAll(/<script defer src="\/([^"]+)"><\/script>/g)].map(m => m[1]), ['mentions.js', 'flight.js', 'hive.js', 'panel.js']);
  assert.doesNotMatch(html, /<script>|\son[a-z]+="/);
});
test('partial deliveries while the queen is drafting are not shown as final results',()=>{
  const {nextSteps}=hive();
  const workers=[member('a','done',{result:'early'})];
  assert.deepEqual(plain(nextSteps({workers,planner:{status:'running',streaming:true}})),[]);
  assert.equal(nextSteps({workers,planner:{id:'@plan',status:'stopped',streaming:true},manage:true})[0].id,'@plan');
  assert.equal(nextSteps({workers,planner:{status:'done'}})[0].id,'a');
});

test('only a confirmed pre-commit delivery carries the early label, separate from its receipt',()=>{
  const messages=[
    {id:'pending',inline:true,sentDuringPlanning:true,status:'delivering'},
    {id:'late',inline:true,sentDuringPlanning:true,acceptedDuringPlanning:false,status:'delivered'},
    {id:'early',inline:true,sentDuringPlanning:true,accepted:true,acceptedDuringPlanning:true,status:'delivering'},
    {id:'answered',inline:true,accepted:true,acceptedDuringPlanning:true,receipt:true,status:'handled'}
  ];
  const {mailStatus}=hive({state:{messages}});
  assert.doesNotMatch(mailStatus('pending'),/定稿前/);
  assert.doesNotMatch(mailStatus('late'),/定稿前/);
  assert.match(mailStatus('early'),/定稿前.*送达/);
  assert.doesNotMatch(mailStatus('early'),/已回执/);
  assert.match(mailStatus('answered'),/定稿前.*已回执/);
});

test('status and overview distinguish a missing receipt from an explicit answer and older turn summaries',()=>{
  const messages=[
    {id:'m',from:'a',to:'b',inline:true,status:'delivered'},
    {id:'yes',from:'a',to:'b',inline:true,status:'handled',receipt:true},
    {id:'old',from:'a',to:'b',inline:true,status:'handled'}
  ];
  const {mailStatus,nextSteps}=hive({state:{messages}});
  assert.match(mailStatus('m'),/未回执/);
  assert.match(mailStatus('yes'),/已回执/);
  assert.match(mailStatus('old'),/旧版|未逐信确认/);
  const steps=nextSteps({workers:[member('b','done')],messages,manage:true});
  assert.ok(steps.some(s=>s.id==='b'&&s.action==='open'&&s.text.includes('未回执')));
});

test('recorded snapshot routes appear in the handoff board without inventing any mail',()=>{
  const {posts,edges,describe}=hive({state:{messages:[]}});
  const b=member('b','done'),v=member('v','done',{reviewOf:'b'});
  const timeline=[{kind:'snapshotSent',agent:v,from:'b',message:'快照 A'},
    {kind:'reviewReturned',agent:b,from:'v',message:'退回'},
    {kind:'reviewBlocked',agent:b,from:'v',message:'受阻'},
    {kind:'reviewPassed',agent:b,from:'v',message:'通过'}];
  const rows=posts(timeline);
  assert.deepEqual(plain(edges(rows,'flow')),[{from:'b',to:'v',count:1},{from:'v',to:'b',count:3}]);
  assert.deepEqual(plain(edges(rows,'mention')),[]);
  assert.match(describe(timeline[1],[b,v]),/@v.*→.*@b.*退回/);
});
test('unaccepted work does not offer a merge or claim final delivery in overview',()=>{
  const {nextSteps}=hive();
  const writer=member('b','done',{worktree:{pendingFiles:1},acceptance:{stage:'blocked',reason:'缺少检查'}});
  const verifier=member('v','done',{reviewOf:'b',dependencies:['b'],result:'uncertain',verdict:{kind:'blocked'}});
  const before=nextSteps({workers:[writer,verifier],manage:true});
  assert.ok(before.some(s=>s.text.includes('缺少检查')));
  assert.ok(!before.some(s=>s.text.includes('合回')||s.text.includes('最终交付')));
  writer.acceptance.stage='passed';verifier.verdict.kind='pass';
  const after=nextSteps({workers:[writer,verifier],manage:true});
  assert.ok(after.some(s=>s.action==='review'&&s.text.includes('合回')));
});

test('review waits distinguish a discarded delivery and a budget-blocked reply from ordinary mail',()=>{
  const {waitInfo}=hive();
  const t=member('qa','queued',{dependencies:['b'],waitingMail:['b'],waiting:{kind:'budget',mailTurns:2,targets:['b']}});
  const b=member('b','done'),members=[b,t];
  assert.equal(waitInfo(t,members,false).kind,'budget');
  assert.match(waitInfo(t,members,false).text,/回信.*2 轮/);
  assert.equal(waitInfo(t,members,true).kind,'paused');
  t.waitingMail=[];t.waiting={kind:'discarded',targets:['b']};b.worktreeDiscarded=true;
  assert.match(waitInfo(t,members,false).text,/丢弃.*重跑/);
});

test('usage display separates unknown prices, tiny shares and rounded balances',()=>{
  const {creditLabel,shareLabel,formatCredits}=hive();
  assert.equal(formatCredits(6.6768075),'6.68');
  assert.equal(formatCredits(.0748725),'0.0749');
  assert.equal(formatCredits(.000001),'<0.0001');
  assert.equal(shareLabel(6.527,6.6768075),'97.8%');
  assert.equal(shareLabel(32047,91678),'35.0%');
  assert.equal(shareLabel(0,0),'—');
  assert.equal(shareLabel(1,10000),'<0.1%');
  assert.equal(shareLabel(9999,10000),'>99.9%');
  assert.equal(creditLabel({totalTokens:10,unpricedTokens:10,credits:0}),'暂无单价');
  assert.match(creditLabel({totalTokens:20,unpricedTokens:10,credits:.5}),/已计价部分/);
});

test('mail timing partitions elapsed time and never counts a missing receipt as an answer',()=>{
  const {mailTiming}=hive();
  const m={status:'handled',created:1000,readyAt:11349,deliveredAt:11365,ended:13185,reply:'核对通过'};
  assert.deepEqual(plain(mailTiming?.(m)??null),{recipient:10349,delivery:16,reply:1820,total:12185});
  for(const other of [{...m,status:'delivered'},{...m,inline:true,receipt:false},{...m,status:'failed'},{...m,reply:''}]){
    assert.deepEqual(plain(mailTiming(other)),{recipient:10349,delivery:16,reply:null,total:null});
  }
  assert.deepEqual(plain(mailTiming({...m,readyAt:1000,deliveredAt:1000})),{recipient:0,delivery:0,reply:12185,total:12185});
});

test('mail timing does not infer missing milestones from legacy started, failed or out-of-order timestamps',()=>{
  const {mailTiming}=hive();
  const m={status:'handled',created:1000,started:1100,ended:1200,reply:'完成'};
  assert.deepEqual(plain(mailTiming?.(m)??null),{recipient:null,delivery:null,reply:null,total:200});
  assert.deepEqual(plain(mailTiming({...m,readyAt:null,deliveredAt:1120})),{recipient:null,delivery:null,reply:80,total:200});
  for(const changes of [{readyAt:1050,deliveredAt:1040},{readyAt:900},{ended:950},{deliveredAt:1500}]){
    assert.deepEqual(plain(mailTiming({...m,...changes})),{recipient:null,delivery:null,reply:null,total:null});
  }
});
