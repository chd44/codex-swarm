import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

for (const host of ['codex', 'antigravity']) {
  test(host + ' installation resolves the launcher and can be repeated', context => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'skill-install-'));
    context.after(() => rmSync(parent, {recursive: true, force: true}));
    const args = ['install.py', host, '--skills-dir', parent];
    for (let n = 0; n < 2; n++) {
      const run = spawnSync('python3', args, {cwd: root, encoding: 'utf8'});
      assert.equal(run.status, 0, run.stderr);
    }
    const installed = path.join(parent, 'codex-swarm');
    assert.match(readFileSync(path.join(installed, 'SKILL.md'), 'utf8'), /^name: codex-swarm$/m);
    assert.equal(realpathSync(path.join(installed, 'scripts', 'swarm.py')),
                 realpathSync(path.join(root, 'scripts', 'swarm.py')));
  });
}

test('installer preserves an existing user-owned skill', context => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'skill-install-'));
  context.after(() => rmSync(parent, {recursive: true, force: true}));
  const skill = path.join(parent, 'codex-swarm');
  mkdirSync(skill);
  writeFileSync(path.join(skill, 'SKILL.md'), 'my local changes');
  const run = spawnSync('python3', ['install.py', 'codex', '--skills-dir', parent], {cwd: root});
  assert.equal(run.status, 1);
  assert.equal(readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), 'my local changes');
});
