import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {Ledger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {hive} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Swarm } from '../skills/codex-swarm/scripts/engine.mjs';
import { applyWorktree, discardWorktree, taskCwd, worktreeDiff } from '../skills/codex-swarm/scripts/worktrees.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCHER = path.join(REPO_ROOT, 'skills', 'codex-swarm', 'scripts', 'swarm.py');
const SERVER = path.join(REPO_ROOT, 'skills', 'codex-swarm', 'scripts', 'server.mjs');
const nextTick = () => new Promise(resolve => setImmediate(resolve));

function withTmpDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function initGitRepo(root) {
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init']);
  git(root, ['config', 'user.email', 'review@example.com']);
  git(root, ['config', 'user.name', 'Review']);
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'v1\n');
  fs.mkdirSync(path.join(root, 'apps', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'apps', 'sub', 'inside.txt'), 'inside-v1\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'c1']);
}

function makeFixture(spec, opts = {}) {
  const api = new EventEmitter();
  const calls = [];
  let seq = 0;
  api.call = async (method, params) => {
    calls.push({ method, params });
    if (opts.onCall) {
      const handled = await opts.onCall(method, params, ++seq);
      if (handled !== undefined) return handled;
    }
    if (method === 'thread/start') return { thread: { id: 'th-' + ++seq }, model: params.model || 'test' };
    if (method === 'turn/start') return { turn: { id: 'turn-' + ++seq } };
    if (method === 'turn/steer') return {};
    if (method === 'turn/interrupt') return {};
    throw Error('unexpected RPC: ' + method);
  };
  const models = opts.models || [{ id: 'test', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', default: true }];
  const state = {
    tasks: [],
    goal: opts.goal ?? '核对目标',
    title: '分工计划',
    cwd: opts.cwd ?? '.',
    runDir: opts.runDir,
    mode: opts.mode ?? 'read-only',
    models,
    defaultModel: opts.defaultModel ?? '',
    chatProfile: opts.chatProfile,
    version: 1,
    connection: opts.connection ?? 'ready',
    timeline: opts.timeline ?? [],
    paused: opts.paused ?? false,
    ...(opts.pausedBeforeClose !== undefined ? { pausedBeforeClose: opts.pausedBeforeClose } : {}),
  };
  let checkpoints = 0;
  const swarm = new Swarm(api, state, () => {}, () => { checkpoints++; });
  const members = {};
  for (const [id, status, dependencies = [], extra = {}] of spec) {
    const t = swarm.task({ id, title: '标题 ' + id, instruction: '职责 ' + id, dependencies, model: extra.model || models[0]?.id || 'test', ...extra });
    t.status = status;
    if (id === '@plan') state.planner = t;
    else state.tasks.push(t);
    members[id] = t;
  }
  const emit = (method, params) => api.emit('notice', method, params);
  const finish = (threadId, text, status = 'completed', turnId) => {
    emit('item/completed', { threadId, item: { type: 'agentMessage', text } });
    emit('turn/completed', { threadId, turn: { ...(turnId ? { id: turnId } : {}), status } });
  };
  return { swarm, state, api, calls, mail: swarm.mailroom, emit, finish, getCheckpoints: () => checkpoints, ...members };
}

function replayMembers(state) {
  const ctx=hive({state,tasks:()=>[state.planner,...state.tasks].filter(Boolean)});
  return vm.runInContext('cursor=entries().length-1; team()',ctx);
}

function runPython(code, args = [], env = {}) {
  const r = spawnSync('python3', ['-c', code, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return r;
}

import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
async function startFakeServer(tmpDir, stateObj) {
  const binDir = path.join(tmpDir, 'bin');
  const runDir = path.join(tmpDir, 'run');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const fakeCodex = path.join(binDir, 'codex');
  fs.writeFileSync(fakeCodex, `#!/usr/bin/env node
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\\n');
  else if (m.method === 'model/list') process.stdout.write(JSON.stringify({ id: m.id, result: { data: [{ id: 'm1', model: 'm1', displayName: 'M1', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium' }] } }) + '\\n');
});
`, { mode: 0o755 });
  const state = {
    cwd: tmpDir, mode: 'read-only', goal: 'g', title: 't',
    planner: { id: '@plan', title: 'q', instruction: 'g', dependencies: [], model: 'm1', status: 'done', events: [], result: '', error: '' },
    tasks: [], paused: true, version: 1, ...stateObj,
  };
  state.runtime=identity; Object.assign(state,admit(state,state.goal));
  Ledger.initialize(state);
  fs.writeFileSync(path.join(runDir, 'state.json'), JSON.stringify(state));
  const proc = spawn(process.execPath, [SERVER, runDir], {
    cwd: tmpDir,
    env: { ...process.env, PATH: binDir + path.delimiter + process.env.PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sessionFile = path.join(runDir, 'session.json');
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(sessionFile)) {
    if (Date.now() > deadline || proc.exitCode !== null) throw Error('server failed to start');
    await new Promise(r => setTimeout(r, 30));
  }
  const session = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  const initialState = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));
  const readyDeadline = Date.now() + 5000;
  while (Date.now() < readyDeadline) {
    const res = await fetch(session.url + '/state', { headers: { Authorization: 'Bearer ' + session.token } });
    const st = await res.json();
    if (st.connection === 'ready') break;
    await new Promise(r => setTimeout(r, 30));
  }
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise(r => { proc.once('exit', r); setTimeout(r, 500); });
    }
  };
  return { proc, runDir, session, stop, initialState };
}

// ============================================================================
// High Priority (#1 - #10)
// ============================================================================

test('[REPRO #1] preserve user changes across HEAD movement', async () => {
  await withTmpDir('agy-repro-1-', root => {
    initGitRepo(root);
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const state = { cwd: root, runDir, mode: 'workspace-write' };
    const t = { id: 'w1', workspace: 'worktree' };
    const wt = taskCwd(state, t);
    fs.writeFileSync(path.join(wt, 'tracked.txt'), 'worker-tracked\n');
    fs.writeFileSync(path.join(wt, 'added.txt'), 'worker-added\n');
    const diff = worktreeDiff(state, t);

    // Main repo advances HEAD to C2 touching tracked.txt and added.txt, then user makes unstaged edits matching C1.
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'main-c2\n');
    fs.writeFileSync(path.join(root, 'added.txt'), 'main-c2-added\n');
    git(root, ['add', 'tracked.txt', 'added.txt']);
    git(root, ['commit', '-m', 'c2']);
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'v1\n');
    fs.rmSync(path.join(root, 'added.txt'));

    assert.throws(()=>applyWorktree(state,t,diff.revision),/冲突/);
    assert.equal(fs.readFileSync(path.join(root,'tracked.txt'),'utf8'),'v1\n');
    assert.equal(fs.existsSync(path.join(root,'added.txt')),false);
  });
});

test('[REPRO #2] only review revisions inside the authorized workspace can be applied',async()=>{
  await withTmpDir('swarm-scope-',root=>{
    initGitRepo(root);
    const cwd=path.join(root,'apps','sub'),runDir=path.join(root,'work','codex-swarm','scope');
    fs.mkdirSync(runDir,{recursive:true});
    const state={cwd,runDir,mode:'workspace-write'};
    const task={id:'writer',workspace:'worktree'};
    const dir=taskCwd(state,task);
    fs.writeFileSync(path.join(dir,'inside.txt'),'approved content');
    applyWorktree(state,task,worktreeDiff(state,task).revision);
    assert.equal(fs.readFileSync(path.join(cwd,'inside.txt'),'utf8'),'approved content');
    state.cwd=path.join(root,'work');
    fs.writeFileSync(path.join(dir,'inside.txt'),'pending review');
    assert.throws(()=>applyWorktree(state,task,worktreeDiff(state,task).revision),/授权工作目录/);
    assert.equal(fs.readFileSync(path.join(cwd,'inside.txt'),'utf8'),'approved content');
  });
});

test('[REPRO #3] decode split UTF-8 request bodies', async () => {
  await withTmpDir('agy-repro-3-', async tmpDir => {
    const srv = await startFakeServer(tmpDir);
    try {
      const url = new URL(srv.session.url);
      const body = Buffer.from(JSON.stringify({ op: 'add', id: 'cn1', title: '中文标题', instruction: '测试内容' }), 'utf8');
      const idx = body.indexOf(Buffer.from('中', 'utf8'));
      const chunk1 = body.subarray(0, idx + 1); // Split inside 3-byte UTF-8 sequence
      const chunk2 = body.subarray(idx + 1);

      const rawResponse = await new Promise((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: Number(url.port) }, () => {
          sock.write(
            `POST /action HTTP/1.1\r\nHost: 127.0.0.1:${url.port}\r\nAuthorization: Bearer ${srv.session.token}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`
          );
          sock.write(chunk1);
          setTimeout(() => sock.write(chunk2), 40);
        });
        const bufs = [];
        sock.on('data', d => bufs.push(d));
        sock.on('end', () => resolve(Buffer.concat(bufs).toString('utf8')));
        sock.on('error', reject);
      });
      assert.match(rawResponse, /^HTTP\/1\.1 200/);
      const st = await (await fetch(srv.session.url + '/state', { headers: { Authorization: 'Bearer ' + srv.session.token } })).json();
      const added = st.tasks.find(t => t.id === 'cn1');
      assert.equal(added.title, '中文标题');
    } finally {
      await srv.stop();
    }
  });
});

test('[REPRO #4] late turn/completed of an older turn cannot finish a letter on a reused thread', async () => {
  // Order A: deliver on a reused thread -> turn/start pending (job.turn === null)
  //   -> late item/completed + turn/completed(old-turn) + id-less turn/completed -> all ignored
  //   -> turn/start returns real-new-turn -> late turn/completed(old-turn) again -> ignored
  //   -> turn/completed(real-new-turn) -> the letter is handled by its own turn.
  let resolveTurnStart;
  const f = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveTurnStart = r; });
    },
  });
  f.b.thread = 'th-reused';
  f.mail.threads.add('th-reused');
  f.mail.route(f.a, '@b 重要核对');
  f.swarm.tick();
  await nextTick();
  const m = f.mail.mail[0];
  assert.equal(m.status, 'delivering');
  assert.equal(f.mail.jobs.get('b').turn, null);

  f.emit('item/completed', { threadId: 'th-reused', item: { type: 'agentMessage', text: '旧轮输出' } });
  f.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'old-turn', status: 'completed' } });
  f.emit('turn/completed', { threadId: 'th-reused', turn: { status: 'completed' } });
  assert.equal(m.status, 'delivering');
  assert.equal(m.reply, undefined);
  assert.equal(f.mail.jobs.get('b').m, m);

  resolveTurnStart({ turn: { id: 'real-new-turn' } });
  await nextTick();
  assert.equal(f.mail.jobs.get('b').turn, 'real-new-turn');
  assert.equal(m.turn, 'real-new-turn');
  f.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'old-turn', status: 'completed' } });
  assert.equal(m.status, 'delivering');
  f.finish('th-reused', '新轮答复', 'completed', 'real-new-turn');
  assert.equal(m.status, 'handled');
  assert.equal(m.reply, '新轮答复');
  assert.equal(f.mail.jobs.size, 0);

  // Order B: the new turn's own item/completed + turn/completed (with its id) arrive before turn/start returns.
  // They are held and settle the letter with its full reply once turn/start confirms the same id.
  let resolveStart2;
  const g = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStart2 = r; });
    },
  });
  g.b.thread = 'th-reused';
  g.mail.threads.add('th-reused');
  g.mail.route(g.a, '@b 快速核对');
  g.swarm.tick();
  await nextTick();
  g.emit('item/completed', { threadId: 'th-reused', turnId: 'fast-turn', item: { type: 'agentMessage', text: '清单共七项' } });
  g.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'fast-turn', status: 'completed' } });
  assert.equal(g.mail.mail[0].status, 'delivering');
  resolveStart2({ turn: { id: 'fast-turn' } });
  await nextTick();
  assert.equal(g.mail.mail[0].status, 'handled');
  assert.equal(g.mail.mail[0].reply, '清单共七项');
  assert.equal(g.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === g.mail.mail[0].id).length, 1);
  assert.equal(g.mail.jobs.size, 0);

  // Order D: segmented deltas + late old/unattributed events + duplicate turn/completed before turn/start returns.
  let resolveStartD;
  let turnIdx = 0;
  const d = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') {
        turnIdx++;
        if (turnIdx === 1) return { turn: { id: 'ended-old-turn' } };
        return new Promise(r => { resolveStartD = r; });
      }
    },
  });
  d.b.thread = 'th-reused';
  d.mail.threads.add('th-reused');
  d.mail.route(d.a, '@b 先前轮次');
  d.swarm.tick();
  await nextTick();
  d.finish('th-reused', '旧轮回信', 'completed', 'ended-old-turn');
  await nextTick();

  d.mail.route(d.a, '@b 核对清单');
  d.swarm.tick();
  await nextTick();
  const mD = d.mail.mail[1];
  assert.equal(d.mail.jobs.get('b').turn, null);

  // Noise in job.turn === null window: ended turnId, other turnId, and unattributed (no turnId) events.
  d.emit('item/started', { threadId: 'th-reused', turnId: 'ended-old-turn', item: { type: 'agentMessage' } });
  d.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'ended-old-turn', delta: '旧轮串台' });
  d.emit('item/completed', { threadId: 'th-reused', turnId: 'ended-old-turn', item: { type: 'agentMessage', text: '旧轮串台' } });
  d.emit('item/completed', { threadId: 'th-reused', turnId: 'other-turn', item: { type: 'agentMessage', text: '他轮串台' } });
  d.emit('item/started', { threadId: 'th-reused', item: { type: 'agentMessage' } });
  d.emit('item/agentMessage/delta', { threadId: 'th-reused', delta: '无归属片段' });
  d.emit('item/completed', { threadId: 'th-reused', item: { type: 'agentMessage', text: '无归属正文' } });
  d.emit('turn/completed', { threadId: 'th-reused', turn: { status: 'completed' } });

  // Current turn's segmented body + duplicate early turn/completed.
  d.emit('item/started', { threadId: 'th-reused', turnId: 'seg-turn', item: { type: 'agentMessage' } });
  d.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'seg-turn', delta: '清单' });
  d.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'seg-turn', delta: '共七项' });
  d.emit('item/completed', { threadId: 'th-reused', turnId: 'seg-turn', item: { type: 'agentMessage', text: '' } });
  d.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'seg-turn', status: 'completed' } });
  d.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'seg-turn', status: 'completed' } });
  assert.equal(mD.status, 'delivering');

  resolveStartD({ turn: { id: 'seg-turn' } });
  await nextTick();
  // Post-settlement duplicate turn/completed must also be ignored.
  d.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'seg-turn', status: 'completed' } });
  assert.equal(mD.status, 'handled');
  assert.equal(mD.reply, '清单共七项');
  assert.equal(d.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === mD.id).length, 1);
  assert.equal(d.mail.jobs.size, 0);

  // Order E: early body arrives before turn/start returns, while turn/completed arrives after turn/start returns.
  let resolveStartE;
  const eFix = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStartE = r; });
    },
  });
  eFix.b.thread = 'th-reused';
  eFix.mail.threads.add('th-reused');
  eFix.mail.route(eFix.a, '@b 分离到达');
  eFix.swarm.tick();
  await nextTick();
  const mE = eFix.mail.mail[0];
  eFix.emit('item/started', { threadId: 'th-reused', turnId: 'split-turn', item: { type: 'agentMessage' } });
  eFix.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'split-turn', delta: '分段' });
  eFix.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'split-turn', delta: '正文' });
  eFix.emit('item/completed', { threadId: 'th-reused', turnId: 'split-turn', item: { type: 'agentMessage', text: '分段正文' } });
  resolveStartE({ turn: { id: 'split-turn' } });
  await nextTick();
  assert.equal(mE.status, 'delivering');
  eFix.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'split-turn', status: 'completed' } });
  eFix.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'split-turn', status: 'completed' } });
  assert.equal(mE.status, 'handled');
  assert.equal(mE.reply, '分段正文');
  assert.equal(eFix.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === mE.id).length, 1);
  assert.equal(eFix.mail.jobs.size, 0);

  // Order F: turn/started arrives before turn/start returns, after early item/* (+ turn/completed) for that turnId.
  let resolveStartF;
  const fEarly = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStartF = r; });
    },
  });
  fEarly.b.thread = 'th-reused';
  fEarly.mail.threads.add('th-reused');
  fEarly.mail.route(fEarly.a, '@b 先到启动通知');
  fEarly.swarm.tick();
  await nextTick();
  const mF = fEarly.mail.mail[0];
  fEarly.emit('item/started', { threadId: 'th-reused', turnId: 'started-first-turn', item: { type: 'agentMessage' } });
  fEarly.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'started-first-turn', delta: '先到正文' });
  fEarly.emit('item/completed', { threadId: 'th-reused', turnId: 'started-first-turn', item: { type: 'agentMessage', text: '' } });
  fEarly.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'started-first-turn', status: 'completed' } });
  fEarly.emit('turn/started', { threadId: 'th-reused', turn: { id: 'started-first-turn' } });
  assert.equal(mF.status, 'handled');
  assert.equal(mF.reply, '先到正文');
  assert.equal(fEarly.state.timeline.filter(e => e.kind === 'mailRead' && e.mailId === mF.id).length, 1);
  assert.equal(fEarly.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === mF.id).length, 1);
  assert.equal(fEarly.mail.jobs.size, 0);
  resolveStartF({ turn: { id: 'started-first-turn' } });
  await nextTick();
  assert.equal(mF.status, 'handled');
  assert.equal(mF.reply, '先到正文');
  assert.equal(fEarly.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === mF.id).length, 1);

  // Order G: turn/started arrives before turn/start returns after early item/* (without turn/completed yet),
  // and turn/completed arrives after turn/start returns; plus stopRequested + early turn/completed does not call turn/interrupt.
  let resolveStartG;
  const gEarly = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStartG = r; });
    },
  });
  gEarly.b.thread = 'th-reused';
  gEarly.mail.threads.add('th-reused');
  gEarly.mail.route(gEarly.a, '@b 衔接通知');
  gEarly.swarm.tick();
  await nextTick();
  const mG = gEarly.mail.mail[0];
  gEarly.emit('item/started', { threadId: 'th-reused', turnId: 'started-bridge-turn', item: { type: 'agentMessage' } });
  gEarly.emit('item/agentMessage/delta', { threadId: 'th-reused', turnId: 'started-bridge-turn', delta: '衔接正文' });
  gEarly.emit('item/completed', { threadId: 'th-reused', turnId: 'started-bridge-turn', item: { type: 'agentMessage', text: '' } });
  gEarly.emit('turn/started', { threadId: 'th-reused', turn: { id: 'started-bridge-turn' } });
  assert.equal(mG.status, 'delivering');
  assert.equal(gEarly.mail.jobs.get('b').result, '衔接正文');
  resolveStartG({ turn: { id: 'started-bridge-turn' } });
  await nextTick();
  assert.equal(mG.status, 'delivering');
  gEarly.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'started-bridge-turn', status: 'completed' } });
  assert.equal(mG.status, 'handled');
  assert.equal(mG.reply, '衔接正文');
  assert.equal(gEarly.state.timeline.filter(e => e.kind === 'mailRead' && e.mailId === mG.id).length, 1);
  assert.equal(gEarly.state.timeline.filter(e => e.kind === 'mailReply' && e.mailId === mG.id).length, 1);

  let resolveStartStop;
  const sEarly = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStartStop = r; });
    },
  });
  sEarly.b.thread = 'th-reused';
  sEarly.mail.threads.add('th-reused');
  sEarly.mail.route(sEarly.a, '@b 停止竞态');
  sEarly.swarm.tick();
  await nextTick();
  const mS = sEarly.mail.mail[0];
  await sEarly.mail.stop(sEarly.b);
  sEarly.emit('item/completed', { threadId: 'th-reused', turnId: 'stop-fast-turn', item: { type: 'agentMessage', text: '被停正文' } });
  sEarly.emit('turn/completed', { threadId: 'th-reused', turn: { id: 'stop-fast-turn', status: 'completed' } });
  resolveStartStop({ turn: { id: 'stop-fast-turn' } });
  await nextTick();
  assert.equal(mS.status, 'failed');
  assert.equal(sEarly.calls.filter(c => c.method === 'turn/interrupt').length, 0);
  assert.equal(sEarly.state.timeline.filter(e => e.kind === 'mailFailed' && e.mailId === mS.id).length, 1);
  assert.equal(sEarly.mail.jobs.size, 0);

  // Order C: turn/start fails (e.g. timeout) on the reused thread -> the thread is dropped,
  // and the next letter restores the saved context on a fresh thread.
  let fail = true;
  const h = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start' && fail) { fail = false; throw Error('turn/start 请求超时'); }
    },
  });
  h.b.thread = 'th-reused';
  h.b.result = '原交付';
  h.mail.threads.add('th-reused');
  h.mail.route(h.a, '@b 第一封');
  h.swarm.tick();
  await nextTick();
  assert.equal(h.mail.mail[0].status, 'failed');
  assert.equal(h.mail.jobs.size, 0);
  assert.equal(h.mail.threads.has('th-reused'), false);
  h.mail.route(h.a, '@b 第二封');
  h.swarm.tick();
  await nextTick();
  const retried = h.calls.filter(c => c.method === 'turn/start').at(-1);
  assert.notEqual(retried.params.threadId, 'th-reused');
  assert.match(retried.params.input[0].text, /从保存的任务记录恢复/);
});

test('[REPRO #5] A->B->D keeps one chain across live sends and inline mail, and C reads D\'s actual reply', async () => {
  // Part A: A live-sends to running B; B's final answer hands over to D -> same chain, C waits for D.
  const f1 = makeFixture([['a', 'running'], ['b', 'running'], ['d', 'done'], ['c', 'queued', ['a']]]);
  f1.a.thread = 'th-a'; f1.a.turn = 't-a';
  f1.b.thread = 'th-b'; f1.b.turn = 't-b';
  f1.emit('item/completed', { threadId: 'th-a', item: { type: 'agentMessage', text: '发送 @b 请找 d 确认' } });
  await nextTick();
  const mAB = f1.mail.mail[0];
  assert.equal(mAB.inline, true);
  assert.equal(mAB.accepted, true);
  f1.finish('th-a', 'A 已交付');
  await nextTick();
  assert.equal(f1.c.status, 'queued'); // C waits for B while B is running

  f1.finish('th-b', '@d 请给出最终结论');
  await nextTick();
  const mBD = f1.mail.mail[1];
  assert.equal(mBD.chain, mAB.chain);
  assert.equal(mBD.depth, 2);
  assert.equal(mBD.status, 'delivering');
  assert.equal(f1.c.status, 'queued');
  assert.deepEqual(f1.c.waitingMail, ['d']);
  f1.finish(mBD.thread, 'D 最终结论=7');
  await nextTick();
  assert.equal(mBD.reply, 'D 最终结论=7');
  assert.equal(f1.c.status, 'running');
  const promptC1 = f1.calls.find(c => c.method === 'turn/start' && c.params.threadId === f1.c.thread).params.input[0].text;
  assert.match(promptC1, /D 最终结论=7/);

  // Part A': B forwards with a live send in the same task turn -> inherits the injected letter's chain.
  const f3 = makeFixture([['a', 'running'], ['b', 'running'], ['d', 'done'], ['c', 'queued', ['a']]]);
  f3.a.thread = 'th-a'; f3.a.turn = 't-a';
  f3.b.thread = 'th-b'; f3.b.turn = 't-b';
  f3.emit('item/completed', { threadId: 'th-a', item: { type: 'agentMessage', text: '发送 @b 请找 d 确认' } });
  await nextTick();
  f3.emit('item/completed', { threadId: 'th-b', item: { type: 'agentMessage', text: '发送 @d 请确认数值' } });
  await nextTick();
  assert.equal(f3.mail.mail[1].to, 'd');
  assert.equal(f3.mail.mail[1].chain, f3.mail.mail[0].chain);

  // Part B: B (in a mail turn) live-sends to running D -> C waits for D and sees D's actual reply.
  const f2 = makeFixture([['a', 'done'], ['b', 'done'], ['d', 'running'], ['c', 'queued', ['a']]]);
  f2.d.thread = 'th-d'; f2.d.turn = 't-d';
  f2.mail.route(f2.a, '@b 请问 d 验收值');
  f2.swarm.tick();
  await nextTick();
  const jobB = f2.mail.jobs.get('b');
  f2.emit('item/completed', { threadId: jobB.thread, item: { type: 'agentMessage', text: '发送 @d 验收值是多少' } });
  await nextTick();
  f2.finish(jobB.thread, '已问 d');
  await nextTick();
  assert.equal(f2.c.status, 'queued');
  f2.finish('th-d', '回执 '+f2.mail.mail[1].id+' 真实尾跳结论=42');
  await nextTick();
  const mBD2 = f2.mail.mail[1];
  assert.equal(mBD2.chain, f2.mail.mail[0].chain);
  assert.equal(mBD2.status, 'handled');
  assert.equal(mBD2.reply, '真实尾跳结论=42');
  assert.notEqual(mBD2.reply, '收件人的执行轮次已结束');
  assert.match(f2.mail.history(['a']), /真实尾跳结论=42/);
  assert.equal(f2.c.status, 'running');
  const promptC2 = f2.calls.find(c => c.method === 'turn/start' && c.params.threadId === f2.c.thread).params.input[0].text;
  assert.match(promptC2, /真实尾跳结论=42/);
});

test('[REPRO #6] in-flight inline turn/steer blocks remove, retry and worktree actions; removed member stays removed in replay', async () => {
  // Part A: remove / worktree actions during in-flight turn/steer
  let resolveSteer;
  const f1 = makeFixture([['a', 'done'], ['b', 'running']], {
    onCall: (method) => {
      if (method === 'turn/steer') return new Promise(r => { resolveSteer = r; });
    },
  });
  f1.b.thread = 'th-b'; f1.b.turn = 't-b';
  f1.mail.followup(f1.b, '补充说明');
  f1.finish('th-b', '原输出'); // b is now 'done', but turn/steer is still in-flight!
  assert.equal(f1.b.status, 'done');
  assert.equal(f1.mail.injections.has('b'), true);
  assert.equal(f1.swarm.busy(f1.b), true);

  await assert.rejects(f1.swarm.action({ op: 'remove', id: 'b' }), /正在执行任务或处理来信/);
  await assert.rejects(f1.swarm.action({ op: 'worktree_apply', id: 'b' }), /正在执行任务或处理来信/);
  await assert.rejects(f1.swarm.action({ op: 'worktree_discard', id: 'b' }), /正在执行任务或处理来信/);
  assert.equal(f1.state.timeline.some(e => e.kind === 'removed'), false);
  resolveSteer({});
  await nextTick();
  assert.equal(f1.mail.mail[0].status, 'delivered');
  assert.equal(f1.mail.mail[0].reply, undefined);
  assert.equal(f1.swarm.busy(f1.b), false);
  await f1.swarm.action({ op: 'remove', id: 'b' });
  const removedAt = f1.state.timeline.findIndex(e => e.kind === 'removed');
  assert.equal(f1.state.timeline.slice(removedAt + 1).some(e => e.agent?.id === 'b'), false);
  assert.equal(replayMembers(f1.state).map(x => x.id).includes('b'), false);

  // Part B: retry during in-flight turn/steer
  let resolveSteer2;
  const f2 = makeFixture([['b', 'running']], {
    onCall: (method) => {
      if (method === 'turn/steer') return new Promise(r => { resolveSteer2 = r; });
    },
  });
  f2.b.thread = 'th-b2'; f2.b.turn = 't-b2';
  f2.mail.followup(f2.b, '旧轮追问');
  f2.finish('th-b2', '旧轮完成');
  await assert.rejects(f2.swarm.action({ op: 'retry', id: 'b' }), /当前留言/);
  assert.equal(f2.b.status, 'done');
  resolveSteer2({});
  await nextTick();
  assert.equal(f2.mail.mail[0].status, 'delivered');
  assert.equal(f2.mail.mail[0].reply, undefined);
  await f2.swarm.action({ op: 'retry', id: 'b' });
  assert.equal(f2.mail.mail[0].status, 'superseded');
});

test('[REPRO #7] retry isolates old chains (failed mail, in-flight remote hop, queued return) but keeps external queued mail', async () => {
  // Part A: failed mail on old chain no longer pulls old B->D into retried C's history
  const f1 = makeFixture([['a', 'done'], ['b', 'done'], ['d', 'done'], ['x', 'done'], ['c', 'done', ['a']]]);
  f1.mail.mail.push(
    { id: 'm1', chain: 'old-c', depth: 1, from: 'a', to: 'x', body: 'q1', status: 'failed' },
    { id: 'm2', chain: 'old-c', depth: 1, from: 'a', to: 'b', body: 'q2', status: 'handled', reply: 'ok' },
    { id: 'm3', chain: 'old-c', depth: 2, from: 'b', to: 'd', body: 'q3', status: 'handled', reply: 'OLD_TAIL_SECRET' },
  );
  await f1.swarm.action({ op: 'retry', id: 'a' });
  assert.deepEqual(f1.mail.mail.map(m => m.status), ['superseded', 'superseded', 'superseded']);
  assert.doesNotMatch(f1.mail.history(['a']), /OLD_TAIL_SECRET/);

  // Part B: in-flight remote hop B->D on A's chain blocks retry; its later reply to A is superseded.
  const f2 = makeFixture([['a', 'done'], ['b', 'done'], ['d', 'done'], ['c', 'done', ['a']]]);
  f2.mail.route(f2.a, '@b 请问 d');
  f2.swarm.tick();
  await nextTick();
  f2.finish(f2.mail.mail[0].thread, '@d 请核对');
  await nextTick();
  const hop = f2.mail.mail[1];
  assert.equal(hop.status, 'delivering');
  assert.equal(hop.chain, f2.mail.mail[0].chain);
  await assert.rejects(f2.swarm.action({ op: 'retry', id: 'a' }), /当前留言/);
  f2.state.paused = true;
  f2.finish(hop.thread, '@a 远端旧结论');
  await nextTick();
  const back = f2.mail.mail[2];
  assert.equal(back.to, 'a');
  assert.equal(back.status, 'queued');
  await f2.swarm.action({ op: 'retry', id: 'a' });
  assert.deepEqual(f2.mail.mail.map(m => m.status), ['superseded', 'superseded', 'superseded']);
  assert.equal(f2.mail.history(['a']), '');
  await f2.swarm.action({ op: 'pause', value: false });
  await nextTick();
  assert.equal(back.status, 'superseded');
  assert.equal(f2.mail.jobs.has('a'), false);

  // Part C: queued inbound reply on the superseded chain is superseded too
  const f3 = makeFixture([['a', 'done'], ['c', 'done'], ['b', 'queued', ['a']]]);
  f3.state.paused = true;
  f3.mail.mail.push(
    { id: 'k1', chain: 'c-old', depth: 1, from: 'a', to: 'c', body: 'ask', status: 'handled', reply: '@a old-ans' },
    { id: 'k2', chain: 'c-old', depth: 2, from: 'c', to: 'a', body: 'old-ans', status: 'queued' },
  );
  await f3.swarm.action({ op: 'retry', id: 'a' });
  assert.equal(f3.mail.mail[0].status, 'superseded');
  assert.equal(f3.mail.mail[1].status, 'superseded');

  // Part D (control): an external member's independent queued letter is still delivered after the rerun.
  const f4 = makeFixture([['a', 'failed'], ['x', 'done'], ['c', 'done']]);
  f4.mail.mail.push(
    { id: 'o1', chain: 'old', depth: 1, from: 'a', to: 'c', body: '旧问', status: 'handled', reply: '@a 旧答' },
    { id: 'o2', chain: 'old', depth: 2, from: 'c', to: 'a', body: '旧答', status: 'queued' },
  );
  f4.mail.route(f4.x, '@a 外部新问题');
  const ext = f4.mail.mail.at(-1);
  assert.equal(ext.status, 'queued');
  await f4.swarm.action({ op: 'retry', id: 'a' });
  assert.equal(f4.mail.mail[1].status, 'superseded');
  assert.equal(ext.status, 'queued');
  await nextTick();
  f4.finish(f4.a.thread, '重跑完成');
  await nextTick();
  assert.equal(ext.status, 'delivering');
  assert.equal(f4.mail.mail[1].status, 'superseded');
  f4.finish(ext.thread, '外部问题已答');
  assert.equal(ext.status, 'handled');
  assert.equal(ext.reply, '外部问题已答');
});

for (const outcome of ['failed', 'interrupted']) test('[REPRO #8] restored turn that ends ' + outcome + ' after turn/start makes the next letter restore context again', async () => {
  const f = makeFixture([['a', 'done'], ['b', 'done'], ['x', 'done']]);
  f.b.result = '原始交付-123';
  f.mail.mail.push({ id: 'h1', chain: 'h', depth: 1, from: 'x', to: 'b', body: '早先问题', status: 'handled', reply: '早先答复-456' });
  f.mail.route(f.a, '@b 第一封信');
  f.swarm.tick();
  await nextTick();
  const first = f.mail.jobs.get('b');
  const firstThread = first.thread;
  assert.ok(first.turn); // thread/start and turn/start both succeeded
  assert.match(f.calls.filter(c => c.method === 'turn/start').at(-1).params.input[0].text, /从保存的任务记录恢复/);
  f.emit('turn/completed', { threadId: firstThread, turn: { id: first.turn, status: outcome, error: { message: 'rate limit' } } });
  await nextTick();
  assert.equal(f.mail.mail[1].status, 'failed');
  assert.equal(f.mail.threads.has(firstThread), false);
  assert.equal(f.b.mailThread, null);

  f.mail.route(f.a, '@b 第二封信');
  f.swarm.tick();
  assert.equal(f.mail.mail[2].status, 'queued');
  assert.ok(f.swarm.s.cooldownUntil > Date.now());
  f.swarm.s.cooldownUntil=Date.now()-1;
  f.swarm.tick();
  await nextTick();
  const second = f.calls.filter(c => c.method === 'turn/start').at(-1);
  assert.notEqual(second.params.threadId, firstThread);
  const text = second.params.input[0].text;
  assert.match(text, /从保存的任务记录恢复/);
  assert.match(text, /原分工：职责 b/);
  assert.match(text, /此前交付：原始交付-123/);
  assert.match(text, /早先答复-456/);
  f.finish(second.params.threadId, '第二封已处理');
  assert.equal(f.mail.mail[2].status, 'handled');
  assert.equal(f.b.mailThread, second.params.threadId);
});

test('[REPRO #9] an idle reopened hive can start new work', async () => {
  const f = makeFixture([], { goal: '', paused: true, pausedBeforeClose: false });
  await f.swarm.action({ op: 'begin', goal: '拆分任务' });
  const plan = JSON.stringify({
    title: '新计划',
    tasks: [{ id: 'w1', title: '任务一', assignment: 'worker', role: 'worker', instruction: '执行', model: 'test', effort: 'medium', workspace: 'inherit', dependencies: [] }],
  });
  f.finish(f.state.planner.thread, plan);
  await nextTick();
  assert.equal(f.state.paused, false);
  assert.equal(f.state.tasks[0].status,'running');
});

test('[REPRO #10] mail and task settings reflect routed model capabilities', async () => {
  const models = [
    { id: 'planner', efforts: ['medium', 'high'], defaultEffort: 'high', default: true },
    { id: 'basic', efforts: ['low', 'medium'], defaultEffort: 'medium' },
  ];
  // Part A: mail thread rerouted from planner -> basic
  const f1 = makeFixture([['a', 'done'], ['b', 'done', [], { model: 'planner', effort: 'high' }]], {
    models,
    onCall: (method) => {
      if (method === 'thread/start') return { thread: { id: 'th-rerouted' }, model: 'basic' };
    },
  });
  f1.mail.route(f1.a, '@b 第一次');
  f1.swarm.tick();
  await nextTick();
  f1.finish('th-rerouted', 'ok1');
  await nextTick();
  f1.mail.route(f1.a, '@b 第二次');
  f1.swarm.tick();
  await nextTick();
  const starts = f1.calls.filter(c => c.method === 'turn/start');
  assert.equal(starts[0].params.effort, 'medium');
  assert.equal(starts[1].params.effort, 'medium');
  assert.equal(f1.mail.mail[1].effectiveModel,'basic');
  f1.emit('model/rerouted',{threadId:'th-rerouted',toModel:'planner'});
  assert.equal(f1.mail.mail[1].effectiveModel,'planner');
  assert.equal(f1.b.mailThreadEffectiveModel,'planner');

  // Part B: unlisted snapshot r.model wipes effort to null while queenSettings stays 'high'
  const f2 = makeFixture([], {
    models,
    goal: '',
    chatProfile: { model: 'planner', effort: 'high' },
    onCall: (method) => {
      if (method === 'thread/start') return { thread: { id: 'th-q' }, model: 'planner-2026-01-snapshot' };
    },
  });
  await f2.swarm.action({ op: 'begin', goal: '规划' });
  const qStart = f2.calls.find(c => c.method === 'turn/start');
  assert.equal(f2.state.planner.effort, 'high');
  assert.equal(qStart.params.effort, 'high');
  assert.equal(f2.state.queenSettings.effort, 'high');
});

// ============================================================================
// Medium Priority (#11 - #23)
// ============================================================================

test('[REPRO #11] turn/completed before rejected turn/steer marks the followup failed with its reason and no reply', async () => {
  // Order: turn/steer sent -> old turn ends first (item/completed + turn/completed) -> turn/steer rejected.
  let rejectSteer;
  const f = makeFixture([['a', 'running']], {
    onCall: (method) => {
      if (method === 'turn/steer') return new Promise((_, rej) => { rejectSteer = rej; });
    },
  });
  f.a.thread = 'th-a'; f.a.turn = 't-a';
  const receipt = f.mail.followup(f.a, '追问内容');
  const m = f.mail.mail.find(x => x.id === receipt.id);
  assert.equal(m.status, 'delivering');
  assert.equal(m.inline, true);
  f.finish('th-a', '原任务无关输出', 'completed', 't-a');
  assert.equal(f.a.status, 'done');
  assert.equal(m.status, 'delivering');
  assert.equal(m.reply, undefined);
  rejectSteer(new Error('expectedTurnId mismatch'));
  await nextTick();
  await nextTick();
  assert.equal(m.status, 'failed');
  assert.equal(m.reply, undefined);
  assert.equal(m.turnResult, undefined);
  assert.match(m.error, /本轮未确认送达：expectedTurnId mismatch/);
  const events = f.state.timeline.filter(e => e.mailId === m.id).map(e => e.kind);
  assert.ok(events.includes('mailFailed'));
  assert.equal(events.includes('mailReply'), false);
  // No automatic resend: one steer, no new turn, and no new letter.
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 1);
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 0);
  assert.equal(f.mail.mail.length, 1);
});

test('[REPRO #12] stop_mail closes the reply turn to new input and fails the letters inside it', async () => {
  // Part A: after stop_mail, activeTurn() is null: steer is refused and a new followup waits instead
  // of entering the doomed turn; the completion racing ahead of turn/interrupt still ends as stopped.
  let resolveInterrupt;
  const f = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/interrupt') return new Promise(r => { resolveInterrupt = r; });
    },
  });
  f.mail.route(f.a, '@b 初始信');
  f.swarm.tick();
  await nextTick();
  const job = f.mail.jobs.get('b');
  assert.ok(job.turn);
  const stopPromise = f.mail.stop(f.b);
  assert.equal(f.mail.activeTurn(f.b), null);
  await assert.rejects(f.swarm.action({ op: 'steer', id: 'b', text: '追加' }), /已经结束/);

  const r2 = f.mail.followup(f.b, '停止后追问');
  await nextTick();
  const mAfter = f.mail.mail.find(x => x.id === r2.id);
  assert.equal(mAfter.status, 'queued');
  assert.equal(mAfter.inline, undefined);
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 0);
  f.emit('turn/completed', { threadId: job.thread, turn: { id: job.turn, status: 'completed' } });
  resolveInterrupt({});
  await stopPromise;
  await nextTick();
  const mOuter = f.mail.mail[0];
  assert.equal(mOuter.status, 'failed');
  assert.equal(mOuter.error, '用户手动停止本次通信');
  assert.equal(mOuter.reply, undefined);
  // The queued followup is a new request; it gets its own turn on a fresh session.
  assert.equal(mAfter.status, 'delivering');
  assert.notEqual(mAfter.thread, job.thread);

  // Part B: a letter already injected and accepted before stop_mail fails with the stopped turn,
  // even when turn/completed(completed) arrives before turn/interrupt returns.
  let resolveInterrupt2;
  const g = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/interrupt') return new Promise(r => { resolveInterrupt2 = r; });
    },
  });
  g.mail.route(g.a, '@b 初始信');
  g.swarm.tick();
  await nextTick();
  const job2 = g.mail.jobs.get('b');
  const r3 = g.mail.followup(g.b, '停止前追问');
  await nextTick();
  const mInline = g.mail.mail.find(x => x.id === r3.id);
  assert.equal(mInline.inline, true);
  assert.equal(mInline.accepted, true);
  assert.equal(mInline.turn, job2.turn);
  const stop2 = g.mail.stop(g.b);
  g.finish(job2.thread, '本轮输出', 'completed', job2.turn);
  resolveInterrupt2({});
  await stop2;
  assert.equal(g.mail.mail[0].status, 'failed');
  assert.equal(mInline.status, 'failed');
  assert.equal(mInline.reply, undefined);
  assert.match(mInline.error, /中断或失败/);
});

test('[REPRO #13] pendingFor() keeps waiting while the recipient is stopping and re-decides at a terminal state', async () => {
  // Part A: stopping -> C waits; interrupt fails -> B back to running -> C still waits until B reads the mail.
  let rejectInterrupt;
  const f = makeFixture([['a', 'done'], ['b', 'running'], ['c', 'queued', ['a']]], {
    onCall: (method) => {
      if (method === 'turn/interrupt') return new Promise((_, rej) => { rejectInterrupt = rej; });
    },
  });
  f.b.thread = 'th-b'; f.b.turn = 't-b';
  f.mail.route(f.a, '@b 请核对');
  f.swarm.tick();
  assert.equal(f.c.status, 'queued');

  const stopP = f.swarm.action({ op: 'stop', id: 'b' }).catch(e => e);
  assert.equal(f.b.status, 'stopping');
  f.swarm.tick();
  assert.equal(f.c.status, 'queued');
  assert.deepEqual(f.c.waitingMail, ['b']);
  rejectInterrupt(new Error('interrupt failed'));
  assert.match((await stopP).message, /interrupt failed/);
  assert.equal(f.b.status, 'running');
  f.swarm.tick();
  assert.equal(f.c.status, 'queued');
  f.finish('th-b', 'B 原任务完成');
  await nextTick();
  const letter = f.mail.mail[0];
  assert.equal(letter.status, 'delivering');
  assert.equal(f.c.status, 'queued');
  f.finish(letter.thread, '核对完毕');
  await nextTick();
  assert.equal(letter.status, 'handled');
  assert.equal(f.c.status, 'running');

  // Part B: interrupt succeeds -> B stays stopping until turn/completed(interrupted) -> stopped releases C.
  const g = makeFixture([['a', 'done'], ['b', 'running'], ['c', 'queued', ['a']]]);
  g.b.thread = 'th-b'; g.b.turn = 't-b';
  g.mail.route(g.a, '@b 请核对');
  g.swarm.tick();
  const stopG = g.swarm.action({ op: 'stop', id: 'b' });
  assert.equal(g.b.status, 'stopping');
  g.swarm.tick();
  assert.equal(g.c.status, 'queued');
  await stopG;
  g.swarm.tick();
  assert.equal(g.c.status, 'queued');
  g.emit('turn/completed', { threadId: 'th-b', turn: { id: 't-b', status: 'interrupted' } });
  await nextTick();
  assert.equal(g.b.status, 'stopped');
  assert.equal(g.c.status, 'running');
  assert.equal(g.mail.mail[0].status, 'queued');
});

test('[REPRO #14] a letter queued while the reply turn starts joins it as soon as the turn id is known', async () => {
  // Order A: deliver(m1) -> thread/start pending -> followup m2 queued -> thread/start resolves
  //   -> turn/start returns (job.turn known) -> deliver() calls tick() -> m2 steered into the turn.
  // No other notice or action wakes the scheduler.
  let resolveThread;
  const f = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'thread/start') return new Promise(r => { resolveThread = r; });
    },
  });
  f.mail.route(f.a, '@b 第一封');
  f.swarm.tick();
  await nextTick();
  const r2 = f.mail.followup(f.b, '起步期追问');
  const m2 = f.mail.mail.find(x => x.id === r2.id);
  assert.equal(m2.status, 'queued');
  resolveThread({ thread: { id: 'th-b' }, model: 'test' });
  await nextTick();
  await nextTick();
  const job = f.mail.jobs.get('b');
  assert.ok(job.turn);
  assert.equal(m2.status, 'delivering');
  assert.equal(m2.inline, true);
  assert.equal(m2.turn, job.turn);
  const steers = f.calls.filter(c => c.method === 'turn/steer');
  assert.equal(steers.length, 1);
  assert.equal(steers[0].params.expectedTurnId, job.turn);
  f.finish('th-b', '第一封答复\n回执 '+m2.id+' 第二封答复', 'completed', job.turn);
  assert.equal(f.mail.mail[0].status, 'handled');
  assert.equal(m2.status, 'handled');
  assert.equal(m2.reply, '第二封答复');
  assert.equal(f.mail.mail[0].reply,'第一封答复');

  // Order B: turn/start still pending -> followup queued -> turn/started notice sets job.turn
  //   -> tick() -> followup steered; the later turn/start response does not steer it again.
  let resolveStart;
  const g = makeFixture([['a', 'done'], ['b', 'done']], {
    onCall: (method) => {
      if (method === 'turn/start') return new Promise(r => { resolveStart = r; });
    },
  });
  g.mail.route(g.a, '@b 第一封');
  g.swarm.tick();
  await nextTick();
  const jobG = g.mail.jobs.get('b');
  assert.equal(jobG.turn, null);
  const r3 = g.mail.followup(g.b, '起步期追问');
  const m3 = g.mail.mail.find(x => x.id === r3.id);
  assert.equal(m3.status, 'queued');
  g.emit('turn/started', { threadId: jobG.thread, turn: { id: 'mail-turn' } });
  await nextTick();
  assert.equal(m3.status, 'delivering');
  assert.equal(m3.turn, 'mail-turn');
  resolveStart({ turn: { id: 'mail-turn' } });
  await nextTick();
  const steersG = g.calls.filter(c => c.method === 'turn/steer');
  assert.equal(steersG.length, 1);
  assert.equal(steersG[0].params.expectedTurnId, 'mail-turn');
  g.finish(jobG.thread, '已回答\n回执 '+m3.id+' 单独回答', 'completed', 'mail-turn');
  assert.equal(m3.status, 'handled');
});

test('[REPRO #15] report a moved workspace consistently', async () => {
  await withTmpDir('agy-repro-15-', dir => {
    const code = `
import json, os, pathlib, runpy, shutil, sys
from unittest.mock import patch
mod = runpy.run_path(sys.argv[1])
root = pathlib.Path(sys.argv[2])
orig = root / 'ws_orig'
moved = root / 'ws_moved'
run = orig / 'work' / 'codex-swarm' / '.development' / 'r1'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps(dict(cwd=str(orig), mode='read-only', goal='g1', tasks=[])))
os.environ['CODEX_THREAD_ID'] = 'chat-mv'
mod['bind_run'](mod['chat_link'](orig), run)
shutil.move(str(orig), str(moved))
with patch.object(sys, 'argv', ['swarm', '--workspace', str(moved), '--chat-status']):
    mod['main']()
try:
    with patch.object(sys, 'argv', ['swarm', '--workspace', str(moved), '--resume-chat', '--no-open']):
        mod['main']()
except SystemExit as exc:
    print('REJECTED:' + str(exc.code))
`;
    const r = runPython(code, [LAUNCHER, dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout.split('\n')[0]).run,null);
    assert.match(r.stdout,/REJECTED:2/);
  });
});

test('[REPRO #16] reject write flags on a resumed run', async () => {
  await withTmpDir('agy-repro-16-', dir => {
    const code = `
import json, os, pathlib, runpy, sys
from unittest.mock import patch
mod = runpy.run_path(sys.argv[1])
ws = pathlib.Path(sys.argv[2])
run = ws / 'work' / 'codex-swarm' / '.development' / 'r1'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps(dict(runtime=mod['IDENTITY'],cwd=str(ws), mode='read-only', goal='g', tasks=[])))
(run / 'session.json').write_text(json.dumps(dict(url='http://127.0.0.1:9', token='t', pid=1)))
os.environ['CODEX_THREAD_ID'] = 'chat-w'
mod['bind_run'](mod['chat_link'](ws), run)
rpc = lambda s, route, body=None: dict(panelIdentity=mod['IDENTITY'],connection='ready', messages=[], paused=False)
with patch.object(sys, 'argv', ['swarm', '--workspace', str(ws), '--resume-chat', '--write', '--no-open']), patch.dict(mod['main'].__globals__, request=rpc):
    mod['main']()
print('MODE:' + json.loads((run / 'state.json').read_text())['mode'])
`;
    const r = runPython(code, [LAUNCHER, dir]);
    assert.equal(r.status,2);assert.match(r.stderr,/--write/);
  });
});

test('[REPRO #17] keep the source of an automatic pause until resume', () => {
  const f = makeFixture([['@plan', 'done'], ['a', 'queued']], { paused: true, pausedBeforeClose: false });
  const receipt = f.mail.followup(f.state.planner, '追问');
  assert.equal(receipt.paused, true);
  assert.equal(f.state.pausedBeforeClose,false);
});

test('[REPRO #18] preserve saved chat settings when discovery is unavailable', async () => {
  await withTmpDir('agy-repro-18-', dir => {
    const code = `
import json, os, pathlib, runpy, sys
from unittest.mock import patch
mod = runpy.run_path(sys.argv[1])
ws = pathlib.Path(sys.argv[2])
run = ws / 'work' / 'codex-swarm' / '.development' / 'r1'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps(dict(runtime=mod['IDENTITY'],cwd=str(ws), mode='read-only', goal='', tasks=[], chatProfile={'model':'planner','effort':'high'})))
(run / 'session.json').write_text(json.dumps(dict(url='http://127.0.0.1:9', token='t', pid=1)))
os.environ['CODEX_THREAD_ID'] = 't1'
os.environ['CODEX_HOME'] = str(ws)
mod['bind_run'](mod['chat_link'](ws), run)
bf = ws / 'b.txt'; bf.write_text('new goal')
sent = []
rpc = lambda s, route, body=None: dict(panelIdentity=mod['IDENTITY'],connection='ready', messages=[], paused=False) if route=='/state' else (sent.append(body) or dict(ok=True))
with patch.object(sys, 'argv', ['swarm', '--workspace', str(ws), '--resume-chat', '--begin-file', str(bf), '--no-open']), patch.dict(mod['main'].__globals__, request=rpc):
    mod['main']()
print(json.dumps(sent))
`;
    const r = runPython(code, [LAUNCHER, dir]);
    assert.equal(r.status, 0, r.stderr);
    const sent = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.equal('chatProfile' in sent[0],false);
  });
});

test('[REPRO #19] discarded workspace requires explicit restart', async () => {
  await withTmpDir('agy-repro-19-', async root => {
    initGitRepo(root);
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const f = makeFixture([['w1', 'done', [], { workspace: 'worktree' }]], { cwd: root, runDir, mode: 'workspace-write' });
    const wt = taskCwd(f.state, f.w1);
    fs.writeFileSync(path.join(wt, 'tracked.txt'), 'applied-v1\n');
    const diff = worktreeDiff(f.state, f.w1);
    applyWorktree(f.state, f.w1, diff.revision);
    assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'applied-v1\n');

    await f.swarm.action({ op: 'worktree_discard', id: 'w1' });
    assert.equal(f.w1.worktree, undefined);

    assert.throws(()=>f.mail.followup(f.w1,'继续核对'),/已丢弃/);
    assert.equal(f.w1.worktree,undefined);
    assert.equal(fs.readFileSync(path.join(root,'tracked.txt'),'utf8'),'applied-v1\n');
  });
});

test('[REPRO #20] refresh wait states after disconnect and stop', () => {
  const f = makeFixture([['a', 'done'], ['b', 'running'], ['c', 'queued', ['a']]]);
  f.b.thread = 'th-b';
  f.mail.route(f.a, '@b 核对');
  f.swarm.tick();
  assert.deepEqual(f.c.waitingMail, ['b']);

  f.api.emit('disconnect','连接断开');
  assert.deepEqual(f.c.waitingMail,[]);
  assert.equal(f.c.waiting.kind,'disconnected');
  f.swarm.action({op:'stop',id:'c'});
  assert.deepEqual(f.c.waitingMail,[]);
  assert.equal(f.c.waiting.kind,'none');
});

test('[REPRO #21] record communication outcomes in timeline order', async () => {
  // Part A: inline disconnect omits mailFailed; mailLimited lacks chain/to
  const f = makeFixture([['a', 'running'], ['b', 'done']]);
  f.a.thread = 'th-a'; f.a.turn = 't-a';
  f.mail.followup(f.a, '在线追问');
  f.mail.route(f.b, '@a 重复');
  f.mail.route(f.b, '@a 重复', f.mail.mail.at(-1)); // triggers mailLimited
  const limited = f.state.timeline.find(e => e.kind === 'mailLimited');
  assert.equal(limited.chain,f.mail.mail.at(-1).chain);
  assert.equal(limited.to,'a');

  f.api.emit('disconnect', '断线');
  assert.equal(f.state.timeline.some(e => e.kind === 'mailFailed'), true);

  // Part B: inline mailReply recorded before done with agent.status === 'running'
  const f2 = makeFixture([['a', 'running']]);
  f2.a.thread = 'th-a2'; f2.a.turn = 't-a2';
  f2.mail.followup(f2.a, '追问');
  await nextTick();
  f2.finish('th-a2', '回执 '+f2.mail.mail[0].id+' 已回答');
  const idxReply = f2.state.timeline.findIndex(e => e.kind === 'mailReply');
  const idxDone = f2.state.timeline.findIndex(e => e.kind === 'done');
  assert.ok(idxDone>=0 && idxReply>idxDone);
  assert.equal(f2.state.timeline[idxReply].agent.status,'done');
});

test('[REPRO #22] refresh worktree counts on review and after transient errors', async () => {
  await withTmpDir('agy-repro-22-', async root => {
    initGitRepo(root);
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const f = makeFixture([['w1', 'done', [], { workspace: 'worktree' }]], { cwd: root, runDir, mode: 'workspace-write' });
    const wt = taskCwd(f.state, f.w1);
    f.swarm.changed();
    assert.equal(f.w1.worktree.pendingFiles, 0);

    // Late edit happens after changed() cached (tree, base); worktree_diff sees 1 file, yet pendingFiles stays 0.
    fs.writeFileSync(path.join(wt, 'late.txt'), 'late\n');
    const diff = await f.swarm.action({ op: 'worktree_diff', id: 'w1' });
    assert.equal(diff.files.length, 1);
    assert.equal(f.w1.worktree.pendingFiles, 1);

    // Transient error pins pendingFiles = null forever
    const f2 = makeFixture([['w2', 'done', [], { workspace: 'worktree' }]], { cwd: root, runDir, mode: 'workspace-write' });
    const wt2 = taskCwd(f2.state, f2.w2);
    const backup = wt2 + '.bak';
    fs.renameSync(wt2, backup);
    f2.swarm.changed();
    assert.equal(f2.w2.worktree.pendingFiles, null);
    fs.renameSync(backup, wt2);
    f2.swarm.changed();
    assert.equal(f2.w2.worktree.pendingFiles, 0);
  });
});

test('[REPRO #23] recover worktree state after failed creation or batch retry', async () => {
  // Part A: subdir is a regular file at HEAD -> taskCwd creates git worktree then throws
  await withTmpDir('agy-repro-23a-', root => {
    initGitRepo(root);
    fs.writeFileSync(path.join(root, 'subfile'), 'not-a-dir\n');
    git(root, ['add', 'subfile']);
    git(root, ['commit', '-m', 'add subfile']);
    fs.rmSync(path.join(root, 'subfile'));
    fs.mkdirSync(path.join(root, 'subfile'));
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const state = { cwd: path.join(root, 'subfile'), runDir, mode: 'workspace-write' };
    const t = { id: 'b1', workspace: 'worktree' };
    assert.throws(() => taskCwd(state, t), /不是目录/);
    assert.equal(t.worktree,undefined);
    assert.equal(fs.existsSync(path.join(runDir,'worktrees','b1')),false);
  });

  // Part B: multi-worktree retry removes A's worktree before failing on B
  await withTmpDir('agy-repro-23b-', async root => {
    initGitRepo(root);
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const f = makeFixture([
      ['a', 'done', [], { workspace: 'worktree' }],
      ['b', 'done', ['a'], { workspace: 'worktree' }],
    ], { cwd: root, runDir, mode: 'workspace-write' });
    const wtA = taskCwd(f.state, f.a);
    const wtB = taskCwd(f.state, f.b);
    const origReset = f.swarm.resetWorkspace.bind(f.swarm);
    let count = 0;
    f.swarm.resetWorkspace = (t, force) => {
      if (++count === 2) fs.writeFileSync(path.join(wtB, 'dirty.txt'), 'race\n');
      return origReset(t, force);
    };
    await assert.rejects(f.swarm.action({ op: 'retry', id: 'a' }), /有改动或提交/);
    assert.equal(f.a.status, 'done');
    assert.ok(f.a.worktree);
    assert.equal(fs.existsSync(wtA), true);
    assert.ok(f.b.worktree);
  });
});

// ============================================================================
// Low Priority (#24 - #29)
// ============================================================================

test('[REPRO #24] duplicate turn/started is recorded once and delta-only output still delivers a live send exactly once', async () => {
  // Part A: regular task turn (delta-only item/completed + duplicate item/completed + turn/completed)
  const f = makeFixture([['a', 'done'], ['b', 'running', ['a']]]);
  f.b.thread = 'th-b'; f.b.turn = 't-b';
  f.emit('turn/started', { threadId: 'th-b', turn: { id: 't-b' } });
  f.emit('turn/started', { threadId: 'th-b', turn: { id: 't-b' } });
  assert.equal(f.state.timeline.filter(e => e.kind === 'start').length, 1);
  assert.equal(f.state.timeline.filter(e => e.kind === 'handoff').length, 1);

  f.emit('item/started', { threadId: 'th-b', item: { type: 'agentMessage' } });
  f.emit('item/agentMessage/delta', { threadId: 'th-b', delta: '发送 @a ' });
  f.emit('item/agentMessage/delta', { threadId: 'th-b', delta: '进度同步' });
  f.emit('item/completed', { threadId: 'th-b', item: { type: 'agentMessage', text: '' } });
  assert.equal(f.b.result, '发送 @a 进度同步');
  assert.equal(f.mail.mail.length, 1);
  assert.equal(f.mail.mail[0].to, 'a');
  assert.equal(f.mail.mail[0].sourceTurn, 't-b');
  f.emit('item/completed', { threadId: 'th-b', item: { type: 'agentMessage', text: '发送 @a 进度同步' } });
  f.finish('th-b', '', 'completed', 't-b');
  await nextTick();
  assert.equal(f.b.status, 'done');
  assert.equal(f.mail.mail.length, 1);

  // Part B: reply (mail) turn (duplicate turn/started + delta-only item/completed)
  const g = makeFixture([['a', 'done'], ['b', 'done'], ['d', 'done']]);
  g.mail.route(g.a, '@b 请转问 d');
  g.swarm.tick();
  await nextTick();
  const job = g.mail.jobs.get('b');
  const outer = g.mail.mail[0];
  g.emit('turn/started', { threadId: job.thread, turn: { id: job.turn } });
  g.emit('turn/started', { threadId: job.thread, turn: { id: job.turn } });
  assert.equal(g.state.timeline.filter(e => e.kind === 'mailRead' && e.mailId === outer.id).length, 1);
  g.emit('item/started', { threadId: job.thread, item: { type: 'agentMessage' } });
  g.emit('item/agentMessage/delta', { threadId: job.thread, delta: '发送 @d 请复核' });
  g.emit('item/completed', { threadId: job.thread, item: { type: 'agentMessage', text: '' } });
  g.emit('item/completed', { threadId: job.thread, item: { type: 'agentMessage', text: '发送 @d 请复核' } });
  const toD = () => g.mail.mail.filter(m => m.from === 'b' && m.to === 'd');
  assert.equal(toD().length, 1);
  assert.equal(toD()[0].chain, outer.chain);
  g.finish(job.thread, '', 'completed', job.turn);
  await nextTick();
  assert.equal(outer.status, 'handled');
  assert.equal(toD().length, 1);
});

test('[REPRO #25] coordinator alias and initial status are available', async () => {
  await withTmpDir('agy-repro-25-', dir => {
    const code = `
import json, os, pathlib, runpy, sys
from unittest.mock import patch
mod = runpy.run_path(sys.argv[1])
ws = pathlib.Path(sys.argv[2])
run = ws / 'work' / 'codex-swarm' / '.development' / 'r1'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps(dict(runtime=mod['IDENTITY'],cwd=str(ws), mode='read-only', goal='g', tasks=[], planner=None, paused=False)))
(run / 'session.json').write_text(json.dumps(dict(url='http://127.0.0.1:9', token='t', pid=1)))
os.environ['CODEX_THREAD_ID'] = 'chat-25'
mod['bind_run'](mod['chat_link'](ws), run)
f = ws / 'f.txt'; f.write_text('hi')
sent = []
rpc = lambda s, route, body=None: dict(panelIdentity=mod['IDENTITY'],connection='ready', messages=[], paused=False) if route=='/state' else (sent.append(body) or dict(id='m1', status='queued', paused=False))
with patch.object(sys, 'argv', ['swarm', '--workspace', str(ws), '--resume-chat', '--continue-file', str(f), '--to', '@plan', '--no-open']), patch.dict(mod['main'].__globals__, request=rpc):
    mod['main']()
print('SENT_ID:' + sent[0]['id'])
try:
    with patch.object(sys, 'argv', ['swarm', '--status', str(run)]):
        mod['main']()
except KeyError as exc:
    print('STATUS_ERR:' + str(exc))
`;
    const r = runPython(code, [LAUNCHER, dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /SENT_ID:@plan/);
    assert.match(r.stdout,/正在连接/);
    assert.doesNotMatch(r.stdout,/STATUS_ERR/);
  });
});

test('[REPRO #26] validate assignments and normalize read-only workspace policy', async () => {
  const f = makeFixture([['@plan', 'done'], ['w1', 'done']], { mode: 'read-only' });
  await assert.rejects(f.swarm.action({op:'mail_model',id:'w1',model:''}),/模型/);
  for(const invalid of [{role:'queen'},{assignment:'bogus'}]){
    await assert.rejects(f.swarm.action({op:'add',id:'bad',title:'t',instruction:'i',...invalid}),/未知/);
  }
  await f.swarm.action({op:'add',id:'reader',title:'研究',instruction:'只读',workspace:'worktree'});
  assert.equal(f.state.tasks.at(-1).workspace,'inherit');
  const empty=makeFixture([['@plan','done']],{models:[]});
  await assert.rejects(empty.swarm.action({op:'add',id:'u1',title:'t',instruction:'i'}),/模型/);
});

test('[REPRO #27] track independent model and effort sources on retry', async () => {
  const models = [{ id: 'planner', efforts: ['medium', 'high'], defaultEffort: 'medium', default: true }];
  const f = makeFixture([], { models, goal: '', chatProfile: { model: 'planner', effort: 'high' } });
  await f.swarm.action({ op: 'begin', goal: '计划' });
  f.emit('turn/completed', { threadId: f.state.planner.thread, turn: { status: 'failed', error: { message: 'err' } } });
  await f.swarm.action({ op: 'retry', id: '@plan', model: 'planner', effort: '' });
  assert.equal(f.state.queenSettings.modelSource, 'chat');
  assert.equal(f.state.queenSettings.effortSource, 'default');
});

test('[REPRO #28] persist incremental review base across Git maintenance', async () => {
  await withTmpDir('agy-repro-28-', root => {
    initGitRepo(root);
    const runDir = path.join(root, 'work', 'codex-swarm', 'r1');
    fs.mkdirSync(runDir, { recursive: true });
    const state = { cwd: root, runDir, mode: 'workspace-write' };
    const t = { id: 'wgc', workspace: 'worktree' };
    const wt = taskCwd(state, t);
    fs.writeFileSync(path.join(wt, 'tracked.txt'), 'step1\n');
    const diff1 = worktreeDiff(state, t);
    applyWorktree(state, t, diff1.revision);
    fs.writeFileSync(path.join(wt, 'tracked.txt'), 'step2\n');
    git(root, ['gc', '--prune=now']);
    const next=worktreeDiff(state,t);assert.deepEqual(next.files,['tracked.txt']);
    applyWorktree(state,t,next.revision);assert.equal(fs.readFileSync(path.join(root,'tracked.txt'),'utf8'),'step2\n');
  });
});

test('[REPRO #29] independent single-use management tickets', async () => {
  await withTmpDir('agy-repro-29-', async tmpDir => {
    const srv = await startFakeServer(tmpDir);
    try {
      const auth = { Authorization: 'Bearer ' + srv.session.token };
      const t1 = await (await fetch(srv.session.url + '/ticket', { headers: auth })).json();
      const t2 = await (await fetch(srv.session.url + '/ticket', { headers: auth })).json();
      const r1 = await fetch(t1.url, { redirect: 'manual' });
      const r2 = await fetch(t2.url, { redirect: 'manual' });
      assert.equal(r1.status,302);
      assert.equal((await fetch(t1.url,{redirect:'manual'})).status,410);
      assert.equal(r2.status, 302);
    } finally {
      await srv.stop();
    }
  });
});

test('server reopening an interrupted plan retains staged mail for review, never replaying it on a new roster',async()=>{
  await withTmpDir('swarm-recovery-',async dir=>{
    const job=(id,status)=>({id,title:id,status,dependencies:[],events:[],instruction:'审核',result:'',model:'m1'});
    const f=await startFakeServer(dir,{
      planner:{...job('@plan','running'),streaming:true},
      tasks:[{...job('a','running'),turn:'t-a'},job('b','queued')],
      pendingProgress:[{from:'a',to:'b',sourceTurn:'t-a',body:'@b 待确认'}],messages:[]
    });
    try{
      const res=await fetch(f.session.url+'/state',{headers:{Authorization:'Bearer '+f.session.token}});
      const s=await res.json();
      assert.equal(s.planner.status,'stopped');
      assert.deepEqual(s.tasks.map(t=>t.status),['stopped','stopped']);
      assert.deepEqual(s.pendingProgress,[]);assert.deepEqual(s.messages,[]);
      assert.equal(s.unsent.length,1);assert.equal(s.unsent[0].body,'@b 待确认');
      assert.equal(s.turnsUsed,0);
    }finally{await f.stop();}
    const saved=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json'),'utf8'));
    assert.equal(saved.unsent.length,1);
    assert.equal(saved.timeline.filter(e=>e.kind==='mailFailed').length,1);
  });
});

test('status on disk identifies the loaded version as soon as a panel session exists', async () => {
  await withTmpDir('swarm-version-', async dir => {
    const server = await startFakeServer(dir, {});
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
      assert.equal(server.initialState.swarmVersion, pkg.version);
    } finally {
      await server.stop();
    }
  });
});

test('an inconsistent recorded version cannot be overwritten by the loaded engine',async()=>{
  await withTmpDir('swarm-mixed-',async dir=>{
    await assert.rejects(startFakeServer(dir,{swarmVersion:'0.0.0'}),/server failed/);
    const run=path.join(dir,'run');
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'state.json'))).swarmVersion,'0.0.0');
    assert.equal(fs.existsSync(path.join(run,'session.json')),false);
  });
});
