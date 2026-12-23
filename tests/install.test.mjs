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
                 realpathSync(path.join(root, 'skills', 'codex-swarm', 'scripts', 'swarm.py')));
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

test('a standalone skill extracted with the standard ZIP reader runs outside the checkout', context => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'standalone skill '));
  context.after(() => rmSync(temp, {recursive: true, force: true}));
  const source = path.join(root, 'skills', 'codex-swarm');
  // ZIP readers like Python's extractall turn directory symlinks into ordinary files.
  const zip = spawnSync('python3', ['-c', `
import os, pathlib, sys, zipfile
src = pathlib.Path(sys.argv[1])
with zipfile.ZipFile('skill.zip', 'w') as archive:
    for f in src.rglob('*'):
        dest = 'codex-swarm/' + f.relative_to(src).as_posix()
        if f.is_symlink():
            archive.writestr(dest, os.readlink(f))
        elif f.is_file():
            archive.write(f, dest)
with zipfile.ZipFile('skill.zip') as archive:
    archive.extractall('.agents/skills')
`, source], {cwd: temp, encoding: 'utf8'});
  assert.equal(zip.status, 0, zip.stderr);
  const skill = path.join(temp, '.agents', 'skills', 'codex-swarm');
  assert.equal(readFileSync(path.join(skill, 'LICENSE'), 'utf8'), readFileSync(path.join(root, 'LICENSE'), 'utf8'));
  const entry = path.join(skill, 'scripts', 'swarm.py');
  const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  for (const script of [entry, path.join(root, 'scripts', 'swarm.py')]) {
    const run = spawnSync('python3', [script, '--version'], {cwd: temp, encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'codex-swarm ' + version);
  }
  const loader = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import {Swarm} from './scripts/engine.mjs'; if (!Swarm) process.exit(1)"],
    {cwd: skill, encoding: 'utf8'});
  assert.equal(loader.status, 0, loader.stderr);
  for (const name of ['SKILL.md', 'agents/openai.yaml', 'scripts/server.mjs',
    'scripts/panel.html', 'scripts/hive.js', 'scripts/art/queen.png',
    'scripts/storage.mjs', 'scripts/storage-ui.js', 'scripts/storage.css']) {
    assert.ok(readFileSync(path.join(skill, name)).length, name);
  }
});

test('the release tar can be re-zipped with strict timestamps and matches the standalone ZIP',context=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'swarm-release-'));
  context.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=String.raw`
import json, os, shutil, subprocess, sys, tarfile, zipfile
from pathlib import Path
src=Path(sys.argv[1]); project=Path('fixture')
project.mkdir()
for name in ['skills/codex-swarm','scripts','package.json','LICENSE','tests/snapshot.test.mjs','tests/fixtures/archived-turn.mjs','docs/REVIEW.md','install.py']:
    p=project/name
    p.parent.mkdir(parents=True,exist_ok=True)
    if (src/name).is_dir(): shutil.copytree(src/name,p)
    else: shutil.copyfile(src/name,p)
subprocess.run(['git','init','-q'],cwd=project,check=True)
# A local preview can have required first-party files that have yet to be staged.
subprocess.run(['git','add','-f','.',':!scripts/package_release.py',':!skills/codex-swarm/scripts/reviews.mjs'],cwd=project,check=True)
(project/'untracked.txt').write_text('must not ship')
prefix='codex-swarm-v'+json.loads((project/'package.json').read_text())['version']
def build(to,ts):
    for p in (project/'skills').rglob('*'):
        if p.is_file(): os.utime(p,(ts,ts))
    subprocess.run([sys.executable,'scripts/package_release.py',to],cwd=project,check=True)
    return [project/to/(prefix+s) for s in ('.tar.gz','.zip')]
tar,skill=build('out 1',0)
assert [p.read_bytes() for p in [tar,skill]]==[p.read_bytes() for p in build('out 2',1710000000)]
with tarfile.open(tar) as archive, zipfile.ZipFile(skill) as z:
    assert z.testzip() is None
    assert prefix+'/untracked.txt' not in archive.getnames()
    assert {prefix+'/'+n for n in ['scripts/package_release.py','tests/snapshot.test.mjs','tests/fixtures/archived-turn.mjs','docs/REVIEW.md']}<=set(archive.getnames())
    source={m.name[len(prefix+'/skills/'):]:m for m in archive if m.name.startswith(prefix+'/skills/')}
    assert set(source)==set(z.namelist())
    assert 'codex-swarm/scripts/reviews.mjs' in source
    with zipfile.ZipFile('strict.zip','w') as rebuilt:
        for name,m in source.items():
            data=archive.extractfile(m).read()
            assert z.read(name)==data and m.uid==m.gid==0 and not m.uname and not m.gname
            Path('single-file').write_bytes(data)
            os.utime('single-file',(m.mtime,m.mtime))
            rebuilt.write('single-file',name)
(project/'skills/codex-swarm/scripts/reviews.mjs').unlink()
incomplete=subprocess.run([sys.executable,'scripts/package_release.py','missing'],cwd=project,capture_output=True)
assert incomplete.returncode and b'reviews.mjs' in incomplete.stderr and not (project/'missing').exists()
`;
  const run=spawnSync('python3',['-B','-c',script,root],{cwd:dir,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});
