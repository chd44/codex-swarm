// Offline example for v2.3.3. Replies are fixtures. Scheduling and review use the shipped engine.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { Swarm } from '../../skills/codex-swarm/scripts/engine.mjs';
import { lockContract } from '../../skills/codex-swarm/scripts/task-contract.mjs';
import { verifyRun } from '../../skills/codex-swarm/scripts/acceptance.mjs';
import { Ledger, checkLedger } from '../../skills/codex-swarm/scripts/runtime-ledger.mjs';

const items = [
  ['east', 'East has 59 units on hand, report the count, label: stock'],
  ['east', 'East has room for 84 units, report the limit, label: cap'],
  ['west', 'West has 38 units on hand, report the count, label: west'],
  ['total', 'Combine the two stock counts, label: total'],
].map(([member, quote], i) => ({ id: 'q' + (i + 1), kind: 'question', member, quote, proof: 'semantic' }));
const goal = items.map(i => i.quote + '。').join('\n');
const answers = { east: 'cap=84\n\nstock=59', west: 'west=38', total: 'total=97' };
const groups = [{ id: 'east-team', members: ['east', 'east-check'] },
                { id: 'west-team', members: ['west', 'total', 'west-check'] }];
const roles = [
  ['east', '东仓盘点', []], ['east-check', '东仓复核', ['east']],
  ['west', '西仓盘点', []], ['total', '两仓汇总', ['east', 'west']],
  ['west-check', '汇总复核', ['west', 'total']],
];
const pass = { kind: 'pass', reason: 'Checked against the supplied warehouse counts.' };

export async function warehouse(scenario = 'correct') {
  const tasks = roles.map(([id, title, dependencies]) => {
    const role = id.endsWith('-check') ? 'verifier' : 'worker';
    return { id, title, assignment: role, role, dependencies, workspace: 'read-only',
      instruction: items.filter(q => q.member === id).map(q => q.quote).join('\n') || 'Check the assigned counts.',
      model: 'mock', effort: 'high' };
  });
  const state = { cwd: process.cwd(), mode: 'read-only', workspaceOnly: true, paused: true,
    connection: 'ready', version: 1, tasks: [], messages: [], turnBudget: 5, parallelLimit: 2,
    models: [{ id: 'mock', default: true, efforts: ['high'] }],
    taskContract: lockContract(goal, { items }),
    fixedPlan: { title: '两仓盘点', review: { needed: true, reason: 'Check both groups' }, groups, tasks } };
  const api = new EventEmitter(), starts = [];
  const ledger = new Ledger(state);
  const host = new Swarm(api, state, () => {}, () => { ledger.commit(); return true; });
  host.startThread = async t => ({ thread: { id: t.id }, model: 'mock' });
  api.call = async (method, args) => {
    assert.equal(method, 'turn/start');
    starts.push(args.threadId);
    if (args.threadId === 'total') {
      const input = JSON.stringify(args.input);
      for (const value of ['stock=59', 'west=38']) assert.ok(input.includes(value));
    }
    return { turn: { id: 'turn-' + args.threadId } };
  };
  await host.begin(goal);
  assert.equal(state.planner.status, 'done', state.planner.error);
  state.paused = false;
  for (let step = 0; step < tasks.length; step++) {
    host.tick();
    await new Promise(resolve => setImmediate(resolve));
    const running = state.tasks.filter(t => t.status === 'running');
    if (!step) assert.deepEqual(starts, ['east', 'west']);
    assert.ok(running.length && running.length <= 2);
    for (const t of running) {
      assert.ok(t.dependencies.every(id => state.tasks.find(a => a.id === id).status === 'done'));
      if (t.assignment === 'worker') {
        t.result = answers[t.id];
        t.status = 'done';
        continue;
      }
      const questions = state.acceptance.questions.filter(q => t.dependencies.includes(q.member));
      host.reviews.lockQuestions(t, questions.map(q => ({ member: q.member, ref: q.refs[0],
        quote: t.checkEvidence.coverage.find(r => r.id === q.refs[0]).text })));
      const reports = { 1: ['stock=59', 3], 2: ['cap=84', 1], 3: ['west=38'], 4: ['total=97'] };
      if (scenario === 'swapped') [reports[1], reports[2]] = [reports[2], reports[1]];
      if (scenario === 'wrong-line') reports[1][1] = 1;
      if (scenario === 'partial') reports[1][0] = 'stock=5';
      const votes = t.checkEvidence.items.map(({ key, number }) => {
        const [evidence, answerLine] = reports[number];
        return { ...pass, key, evidence, answerLine, missingPremise: null,
          requirement: questions.findIndex(q => q.number === number) + 1 };
      });
      const coverage = Object.fromEntries(t.checkEvidence.coverage.map(({ id }) => [id, pass]));
      t.result = JSON.stringify({ report: 'Checked', decision: pass, items: votes, coverage });
      t.status = 'done';
      host.reviews.finish(t, true, false);
      if (t.id === 'east-check' && scenario !== 'correct') {
        assert.equal(t.verdict.kind, 'blocked', t.verdict.reason);
        return { outcome: 'blocked' };
      }
      assert.equal(t.verdict.kind, 'pass', t.verdict.reason);
      if (t.id === 'east-check') assert.deepEqual(t.verdict.items.map(i => i.proof.line), [3, 1]);
    }
    ledger.commit();
    if (state.tasks.every(t => t.status === 'done')) break;
  }
  verifyRun(state);
  checkLedger(state);
  assert.equal(state.ledger.summary.state, 'passed');
  assert.equal(new Set(starts).size, 5);
  assert.equal(starts.length, 5);
  assert.equal(59 + 38, Number(answers.total.split('=')[1]));
  return { outcome: 'passed', state };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const scenario of ['correct', 'swapped', 'wrong-line', 'partial']) {
    const { outcome } = await warehouse(scenario);
    assert.equal(outcome, scenario === 'correct' ? 'passed' : 'blocked');
    console.log(scenario, outcome);
  }
}
