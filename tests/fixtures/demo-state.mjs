// Synthetic run used by the preview server and the panel regression tests.
// It covers every status the panel distinguishes: done, running (with a live
// turn), stalled, waiting on an upstream task, waiting on a reply, failed and
// stopped. Several members share a role so badges/short IDs must disambiguate.
export function demoState(now = Date.now()) {
  const t0 = now - 18 * 60_000;
  let clock = t0;
  const tick = (s = 20) => (clock += s * 1000);
  const snap = t => ({ id: t.id, title: t.title, assignment: t.assignment || 'worker', role: t.role, model: t.model, status: t.status, dependencies: t.dependencies || [] });
  const member = (id, title, role, status, extra = {}) => ({
    id, title, role, status, assignment: role === 'verifier' ? 'verifier' : 'worker', model: 'gpt-demo', effectiveModel: 'gpt-demo', effort: 'medium',
    instruction: extra.instruction || title + '：按总目标完成本项，并在交付里写清依据。', dependencies: [], events: [], result: '', error: '', thread: null, turn: null, ...extra,
  });
  const planner = member('@plan', '协调与分工', 'queen', 'done', { instruction: '拆分目标、分配成员、汇总结果。', result: '已分配 8 名成员。' });
  const scout = member('scout', '调研现有登录流程与会话存储', 'scout', 'done', { result: '登录走 /api/session，token 存在 httpOnly cookie；刷新逻辑在 auth/refresh.ts，第 42 行有竞态。' });
  const api = member('api', '实现会话刷新接口并补单测', 'builder', 'running', { turn: 'turn-api', dependencies: ['scout'], worktree: { path: '/tmp/demo/work/api', pendingFiles: 3 }, result: '正在修改 auth/refresh.ts …' });
  const ui = member('ui', '登录页错误提示与重试按钮', 'builder', 'running', { turn: 'turn-ui', dependencies: ['scout'], stalled: true, lastActivityAt: now - 200_000 });
  const cli = member('cli', '命令行登录同步刷新逻辑', 'builder', 'queued', { dependencies: ['api'] });
  const check = member('check', '独立复核刷新接口的竞态修复', 'verifier', 'queued', { dependencies: ['scout'], waitingMail: ['ui'] });
  const docs = member('docs', '更新 README 的认证章节', 'scribe', 'failed', { error: 'Codex 进程退出：上下文超长' });
  const notes = member('notes', '汇总发布说明', 'scribe', 'queued', { dependencies: ['docs'] });
  const ops = member('ops', '整理部署检查清单，包含一个特别长的标题用来测试窄侧栏里的换行与截断表现是否正常', 'worker', 'stopped');
  const tasks = [scout, api, ui, cli, check, docs, notes, ops];
  const timeline = [];
  const record = (t, kind, message, from = null, extra = {}) => {
    const at = tick();
    timeline.push({ at, kind, message, from, agent: snap(t), ...extra });
    t.events.push({ at, msg: message });
  };
  // Snapshots must carry the status a member had at that moment, so replay frames
  // only show what was true then. Final statuses are restored at the end.
  const everyone = [planner, ...tasks];
  const final = new Map(everyone.map(t => [t.id, t.status]));
  for (const t of everyone) t.status = 'queued';
  planner.status = 'running'; record(planner, 'start', '开始执行'); planner.status = 'done';
  record(planner, 'done', '分工完成：8 名成员');
  for (const t of tasks) record(t, 'assign', t.instruction, '@plan');
  scout.status = 'running'; record(scout, 'start', '开始执行');
  scout.status = 'done'; record(scout, 'done', scout.result);
  record(api, 'handoff', '接收上游结果', 'scout');
  record(ui, 'handoff', '接收上游结果', 'scout');
  api.status = 'running'; record(api, 'start', '开始执行');
  ui.status = 'running'; record(ui, 'start', '开始执行');
  const messages = [];
  const mail = (id, from, to, body, status, extra = {}) => {
    const m = { id, chain: extra.chain || id, depth: 1, from, to, body, status, created: tick(5), ...extra };
    messages.push(m);
    const target = tasks.find(t => t.id === to) || planner;
    record(target, 'mailQueued', body, from, { mailId: id });
    if (['handled', 'delivering', 'failed'].includes(status)) record(target, 'mailRead', body, from, { mailId: id });
    if (status === 'handled') record(target, 'mailReply', m.reply, null, { mailId: id });
    if (status === 'failed') record(target, 'mailFailed', m.error, from, { mailId: id });
    return m;
  };
  mail('m1', '@user', '@plan', '进度怎么样？刷新接口什么时候能交付？', 'handled', { inline: true, reply: '@api 正在实现，预计两轮内交付；@ui 可能停滞，已提醒。' });
  mail('m2', 'api', 'scout', '@scout refresh.ts 第 42 行的竞态，旧 token 何时失效？', 'handled', { reply: '@api 旧 token 在新 token 写入后 30 秒失效，有宽限期。' });
  mail('m3', 'api', 'scout', '@scout 宽限期是配置项还是写死的？', 'handled', { chain: 'm2', reply: '@api 写死在 config/auth.ts，可改为配置。' });
  mail('m4', 'ui', 'api', '@api 刷新失败时返回什么错误码？我需要在页面上区分。', 'delivering', { accepted: true });
  mail('m5', 'scout', 'ui', '@ui 复现竞态的最短步骤：同时打开两个标签页并等 token 过期。', 'queued');
  mail('m6', 'docs', 'api', '@api 接口文档的字段名定了吗？', 'failed', { error: '收件成员上一轮已结束，送达结果未知' });
  docs.status = 'running'; record(docs, 'start', '开始执行'); docs.status = 'failed'; record(docs, 'failed', docs.error);
  ops.status = 'running'; record(ops, 'start', '开始执行'); ops.status = 'stopped'; record(ops, 'stopped', '任务停止');
  record(ui, 'stalled', '可能停滞：已超过 180 秒没有新活动');
  record(api, 'activity', '执行命令');
  for (const t of everyone) t.status = final.get(t.id);
  return {
    cwd: '/workspace/acme-auth', mode: 'workspace-write', title: '修复会话刷新竞态并补齐前后端提示',
    goal: '修复会话刷新竞态并补齐前后端提示\n\n要求：后端接口、登录页、CLI 同步修改；校验蜂独立复核；更新文档。',
    planner, tasks, paused: false, version: 1, connection: 'ready', timeline, messages,
    models: [{ id: 'gpt-demo', default: true, efforts: ['low', 'medium', 'high'] }, { id: 'gpt-demo-mini', efforts: ['low', 'medium'] }],
    defaultModel: 'gpt-demo', queenSettings: { modelSource: 'chat', model: 'gpt-demo', effort: 'high' },
  };
}
