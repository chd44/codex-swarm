// Front-end regressions: the pure derivation in hive.js and the contracts between
// panel.html, the scripts and server.mjs. Browser-level checks live in
// tests/fixtures/browser-check.mjs (needs Chrome, so it is not part of node --test).
import {hive,script} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { demoState } from './fixtures/demo-state.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
const member = (id, status, extra = {}) => ({ id, status, title: id, dependencies: [], ...extra });

test('storage preview respects the exact seven-day and expiration boundaries, unknown dates and pins',()=>{
  const context=vm.createContext({});
  vm.runInContext(script('storage-ui.js'),context);
  const {due,size}=context.SwarmStorage;
  const day=86400000,at=Date.UTC(2026,9,1,10);
  assert.equal(due({at},30,at+23*day-1).key,'later');
  assert.equal(due({at},30,at+23*day).key,'soon');
  assert.equal(due({at},30,at+30*day-1).key,'soon');
  assert.equal(due({at},30,at+30*day).key,'expired');
  assert.equal(due({at},7,at+12*day).key,'expired');
  assert.equal(due({at:null},7,at+12*day).key,'unknown');
  assert.equal(due({at,pinned:true},7,at+100*day).key,'pinned');
  assert.equal(size(1048576),'1 MB');
});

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
  const {waitInfo,memberView}=hive();
  const members = [member('a', 'running'), member('b', 'done'), member('f', 'failed'),
    member('onTask', 'queued', { dependencies: ['a'] }),
    member('onMail', 'queued', { dependencies: ['b'], waitingMail: ['c'] }),
    member('onBroken', 'queued', { dependencies: ['f', 'a'] }),
    member('free', 'queued')];
  const kind = (id, paused = false) => waitInfo(members.find(t => t.id === id), memberView(members), paused);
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
  assert.equal(waitInfo(members[0], memberView(members), false), null);
});

test('shared upstreams are visited once per view and a new view sees the latest verdict',()=>{
  const {waitInfo,memberView}=hive(),members=[];
  let reads=0;
  for(let i=0;i<14;i++){
    const deps=members.map(t=>t.id);
    members.push({...member('t'+i,'queued'),get dependencies(){reads++;return deps;}});
  }
  const last=members.at(-1);
  assert.equal(waitInfo(last,memberView(members),false).kind,'task');
  assert.ok(reads<=3*members.length,'dependency reads: '+reads);
  Object.assign(members[0],{status:'done',checkKind:'independent',verdict:{kind:'return'}});
  assert.deepEqual(plain(waitInfo(last,memberView(members),false).reasons[0].ids),members.slice(0,-1).map(t=>t.id));
  members[0].verdict.kind='pass';
  assert.equal(waitInfo(last,memberView(members),false).kind,'task');
});

test('a cycle in an old plan propagates real blockers and leaves missing inputs pending',()=>{
  const {waitInfo,memberView}=hive();
  const members=[member('a','queued',{dependencies:['b','missing']}),
    member('b','queued',{dependencies:['a','c']}),member('c','running')];
  assert.equal(waitInfo(members[0],memberView(members),false).kind,'task');
  members[2].status='failed';
  assert.deepEqual(plain(waitInfo(members[0],memberView(members),false).reasons.map(r=>[r.kind,r.ids])),
    [['blocked',['b']],['task',['missing']]]);
});

test('a dependency chain behind a failed task is blocked, not queued', () => {
  const { memberView } = hive();
  const members = [member('f', 'stopped'), member('x', 'queued', { dependencies: ['f'] }), member('y', 'queued', { dependencies: ['x'] }), member('z', 'queued')];
  assert.equal(memberView(members,false).status.get('y'),'queued');
  assert.deepEqual([...memberView(members).status.values()], ['stopped', 'blocked', 'blocked', 'queued']);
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

test('a mailbox keeps every envelope in a chain once, sorted by latest activity without changing the timeline',()=>{
  const state=demoState(),{posts,mailbox,rosterIds,boardGroups}=hive({state});
  const letters=new Map(state.messages.map(m=>[m.id,m]));
  const rows=posts(state.timeline),ids=rosterIds(state.timeline,state.tasks);
  // A late response to m2 must not become a separate letter or absorb m3.
  const late=state.timeline.find(e=>e.kind==='mailReply'&&e.mailId==='m2');
  const events=[...state.timeline.filter(e=>e!==late),late];
  const history=posts(events),before=JSON.stringify([history,state]);
  const all=mailbox(history,letters,ids);
  assert.deepEqual(plain(all.items.map(x=>x.mail.id)),['m2','m6','m5','m4','m3','m1']);
  assert.equal(all.items[0].reply.e,late);
  assert.deepEqual(plain(all.people),['@plan','scout','api','ui','docs','@user']);
  assert.equal(JSON.stringify([history,state]),before);
  assert.deepEqual(plain(history.map(x=>x.no)),Array.from({length:rows.length},(_,i)=>i+1));
  assert.equal(boardGroups(history,letters).find(g=>g.chain==='m2').posts.length,4);
});

test('member mail counts only direct endpoints, searches replies and stable numbers, and keeps both directions',()=>{
  const state=demoState(),{posts,mailbox,rosterIds}=hive({state});
  const letters=new Map(state.messages.map(m=>[m.id,m]));
  const args=[posts(state.timeline),letters,rosterIds(state.timeline,state.tasks)];
  const api=mailbox(...args,'api');
  assert.deepEqual([api.received,api.sent],[2,2]);
  // m1 mentions @api in its answer but was addressed to the planner.
  assert.deepEqual(plain(api.items.map(x=>x.mail.id)),['m6','m4','m3','m2']);
  assert.deepEqual(plain(mailbox(...args,'api','AUTH.TS').items.map(x=>x.mail.id)),['m3']);
  assert.deepEqual(plain(mailbox(...args,'','#01').items.map(x=>x.mail.id)),['m5','m3','m2']);
  assert.equal(mailbox(...args,'@user').sent,1);
  assert.equal(mailbox(...args,'cli').items.length,0);
});

test('a board with old direct messages keeps the user text and does not manufacture a receipt',()=>{
  const {posts,mailbox,postText}=hive();
  const agent=member('api','done');
  const rows=posts([{kind:'assign',agent,from:'@plan'},{kind:'mailQueued',agent,from:'docs',message:'旧记录'},
    {kind:'userMessage',agent,message:'你 → api · 请先核对'},{kind:'done',agent,message:'@docs 收到'}]);
  const {items,received,sent}=mailbox(rows,new Map(),['@plan','api'],'api');
  assert.deepEqual([received,sent],[2,0]);
  assert.equal(postText(items[0].post.e),'请先核对');
  assert.equal(items[0].from,'@user');
  assert.equal(items[1].from,'docs');
  assert.ok(items.every(x=>!x.mail&&!x.reply));
  assert.deepEqual(plain(mailbox(rows.slice(0,1),new Map(),['@plan','api']).items),[]);
});

test('a 15-worker ring keeps fixed numbers even when the text contains other numbers or mentions',()=>{
  const {mailbox,posts,rosterIds}=hive();
  const team=Array.from({length:15},(_,i)=>member('worker-'+(i+1),'done'));
  const timeline=team.map(agent=>({kind:'assign',from:'@plan',agent}));
  const letters=new Map();
  for(const [i,agent] of team.entries()){
    const to=team[(i+1)%team.length],id='letter-'+i;
    letters.set(id,{id,from:agent.id,to:to.id});
    timeline.push({kind:'mailQueued',agent:to,from:agent.id,mailId:id,message:'检查 15 项，参考 #15'});
    timeline.push({kind:'mailReply',agent:to,mailId:id,message:'@worker-15 收到'});
    timeline.push({kind:'done',agent,message:'完成'});
  }
  const args=[posts(timeline),letters,rosterIds(timeline,team)];
  assert.equal(args[0].length,60);
  assert.equal(mailbox(...args).total,15);
  for(const query of ['15','#15']){
    const filtered=mailbox(...args,'',query);
    assert.deepEqual(plain(filtered.items.map(x=>x.from)),['worker-15','worker-14']);
    assert.equal(filtered.total,15);
  }
  const mine=mailbox(...args,'worker-15');
  assert.deepEqual([mine.received,mine.sent],[1,1]);
  assert.deepEqual(plain(mine.items.map(x=>x.from)),['worker-14','worker-15']);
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
  const served = new Set(['/panel.css', '/panel.js', '/storage.css', '/storage-ui.js', '/retry.js', '/review-state.js', '/flight.js', '/hive.js', '/mentions.js', '/flight.json',
    ...['queen', 'scout', 'builder', 'verifier', 'scribe', 'worker', 'meadow'].map(r => '/art/' + r + '.png')]);
  const server = script('server.mjs');
  for (const path of served) assert.ok(server.includes("'" + path + "'") || path.startsWith('/art/'), path);
  const html = script('panel.html'), css = script('panel.css') + script('storage.css'),
    js = script('flight.js') + script('hive.js') + script('storage-ui.js') + script('panel.js');
  const wanted = [...html.matchAll(/(?:src|href)="(\/[^"]*)"/g), ...css.matchAll(/url\('?(\/[^')]+)'?\)/g), ...js.matchAll(/'(\/art\/[^']+)'/g)].map(m => m[1]);
  for (const path of wanted) if (!path.endsWith("/'+role+'.png")) assert.ok(served.has(path), path);
  // Scripts stay external (CSP script-src 'self') and in dependency order.
  assert.deepEqual([...html.matchAll(/<script defer src="\/([^"]+)"><\/script>/g)].map(m => m[1]), ['mentions.js', 'retry.js', 'review-state.js', 'flight.js', 'hive.js', 'storage-ui.js', 'panel.js']);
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
  const {waitInfo,memberView}=hive();
  const t=member('qa','queued',{dependencies:['b'],waitingMail:['b'],waiting:{kind:'budget',mailTurns:2,targets:['b']}});
  const b=member('b','done'),members=[b,t];
  assert.equal(waitInfo(t,memberView(members),false).kind,'budget');
  assert.match(waitInfo(t,memberView(members),false).text,/回信.*2 轮/);
  assert.equal(waitInfo(t,memberView(members),true).kind,'paused');
  t.waitingMail=[];t.waiting={kind:'discarded',targets:['b']};b.worktreeDiscarded=true;
  assert.match(waitInfo(t,memberView(members),false).text,/丢弃.*重跑/);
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

test('review card keeps approval and command results after clearing a verified copy',()=>{
  const labels=[];
  const ui=hive({state:{},button:()=>({dataset:{}}),pill:(_,label)=>labels.push(label),
    element:(_tag,_class,label)=>{if(label)labels.push(label);return {append(){}};}});
  const writer=member('writer','done',{worktreeDiscarded:true,acceptance:{stage:'applied',revision:'abc'}});
  const check=member('qa','done',{reviewOf:'writer',turn:'t',verdict:{kind:'pass',turn:'t',revision:'abc'},
    checkEvidence:{revision:'abc',commands:[{status:'completed',exitCode:0}]}});
  ui.reviewCard(writer,[check]);
  assert.match(labels.join(' '),/已合回.*复核通过.*1 项检查.*退出码 0/);
});

test('a replay without a recorded wait keeps the upstream blocker ahead of a pause',()=>{
  const {waitInfo,memberView}=hive();
  const t=member('next','queued',{dependencies:['a']});
  const wait=waitInfo(t,memberView([member('a','failed'),t]),true);
  assert.deepEqual(plain(wait.reasons.map(r=>r.kind)),['blocked','paused']);
});
