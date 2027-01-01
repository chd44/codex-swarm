"""Test-only launcher for the immutable Swarm checkout, using disposable local accounts."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
APP = Path.cwd()
PY = sys.executable
EXPECTED = '7f8d8e9a60b4def3eb33274c69d6589fbd12f01cf4b43317a00c06b6c3e2d764'
SCRIPTS = APP / 'skills/codex-swarm/scripts'


def identity():
    package = SCRIPTS.parent / 'package.json'
    assert json.loads(package.read_bytes())['version'] == '3.5.9'
    h = hashlib.sha256()
    for k in ['../package.json', *sorted(p.name for p in SCRIPTS.iterdir()
                                        if p.suffix in ('.py', '.js', '.mjs', '.cjs'))]:
        h.update(k.encode() + b'\0' + (SCRIPTS / k).read_bytes() + b'\0')
    assert h.hexdigest() == EXPECTED
    code = ("import {identity} from './skills/codex-swarm/scripts/core-identity.mjs';"
            "console.log(JSON.stringify(identity))")
    info = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', code], timeout=30))
    assert info == dict(channel='release', version='3.5.9', coreId=EXPECTED, engineBuild=6, protocol=3)
    print('PASS frozen 3.5.9 coreId', EXPECTED, flush=True)


def probe():
    # Require the first public probe itself to pass. Do not warm it up first.
    start = time.monotonic()
    r = subprocess.run([PY, '-IB', 'scripts/swarm.py', '--check-isolation'],
                       capture_output=True, timeout=75)
    print('Runtime probe elapsed', round(time.monotonic()-start, 2), 'exit', r.returncode, flush=True)
    r.check_returncode()
    status = json.loads(r.stdout)
    # Report the short classification first, even over the bounded guest log.
    reason = status.get('reason', '').rsplit('。',1)[-1][:36]
    print('Runtime probe result', status['available'], status.get('probeRetry','no-retry-reported'),
          'reason', json.dumps(reason, ensure_ascii=True), flush=True)
    if not status['available']:
        # Report a warm control separately. It cannot substitute for the first probe.
        start = time.monotonic()
        warm = subprocess.run([PY, '-IB', 'scripts/swarm.py', '--check-isolation'],
                              capture_output=True, timeout=75)
        print('Runtime second probe', round(time.monotonic()-start, 2), 'exit', warm.returncode,
              'available', json.loads(warm.stdout)['available'] if warm.returncode == 0 else False, flush=True)
    print('Runtime initial isolation', json.dumps(status, ensure_ascii=True), flush=True)
    assert status['backend'] == 'windows-lpac-job' and status['available'] is True
    print('PASS initial Windows isolation', status.get('probeRetry', 'first-attempt'), flush=True)


def console():
    p = subprocess.run([PY, '-IB', 'tests/console/permissions.py'], timeout=120)
    print('Runtime permissions.py exit=' + str(p.returncode), flush=True)
    p.check_returncode()
    checks = json.loads((APP / 'work/evidence/permissions.json').read_bytes())
    assert checks['readAllowed'] and checks['badDigestRefused'] and checks['sourcesIntact']
    assert len(set(checks['denied'])) == 11
    print('PASS Windows permissions.py 11 denials', flush=True)


def permissions():
    assert sys.platform == 'win32'
    with tempfile.TemporaryDirectory(prefix='win-perm-') as temp:
        root = Path(temp).resolve()
        project = root / 'snapshot'
        project.mkdir()
        (project / '.git').mkdir()
        (project / '.git/config').write_bytes(b'private')
        (project / 'sample').write_bytes(b'readable')
        code = b"""from pathlib import Path
assert Path('sample').read_bytes()==b'readable'
assert not Path('.git').exists()
for p in ('new.txt', 'sample'):
    try:
        Path(p).write_bytes(b'not allowed')
    except PermissionError:
        continue
    raise AssertionError('write allowed')
print('read-only')
"""
        (project / 'check.py').write_bytes(code)
        def run(digest):
            return subprocess.run([PY, '-IBS', SCRIPTS / 'restricted.py', 'check.py', digest],
                                  cwd=project, capture_output=True, timeout=55)
        rejected = run('0' * 64)
        assert rejected.returncode != 0 and not rejected.stdout
        checked = run(hashlib.sha256(code).hexdigest())
        assert checked.returncode == 0, checked.stderr[-400:]
        result = json.loads(checked.stdout)
        assert result['restricted'] and result['exit'] == 0, result['stderr'][-400:]
        assert result['stdout'].strip() == 'read-only'
        assert result['meta']['network'] in ('loopback-connect-denied', 'winsock-startup-blocked')
        assert (project / 'sample').read_bytes() == b'readable'
        assert (project / '.git/config').read_bytes() == b'private'
        assert not (project / 'new.txt').exists()
    print('PASS Windows native permissions and source integrity', flush=True)


def upgrades():
    cli = HERE / 'codex.exe'
    assert cli.is_file()
    env = dict(os.environ, SWARM_CODEX_CLI=str(cli))
    version = subprocess.check_output([cli, '--version'], env=env, timeout=40, text=True).strip()
    assert '0.180.0' in version
    print('Runtime real Windows Codex CLI 0.180.0', flush=True)
    paths = sorted((HERE / 'history').glob('*.zip'))
    assert len(paths) == 7
    errors = []
    for path in paths:
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        print('Checking history', path.name, sha, flush=True)
        try:
            r = subprocess.run([PY, '-IBu', 'tests/upgrade-completed.py', path], env=env,
                               capture_output=True, encoding='utf-8', errors='replace', timeout=280)
            markers = ('PASS V355-3', 'PASS V355-X1', 'PASS read_hive v3.5.9',
                       'PASS --replay', 'PASS --board-link', 'PASS --chat-status',
                       'PASS new task, old state unchanged and rollback')
            if r.returncode or r.stdout.count('PASS read_hive') != 2 or not all(v in r.stdout for v in markers):
                errors.append(path.name)
                print('HistoryError:', path.name, 'exit', r.returncode, flush=True)
                for line in (r.stdout + '\n' + r.stderr).splitlines()[-11:]:
                    if not re.search(r'password|credential|secret|token|private.key|@', line, re.I):
                        line = line.replace(os.environ.get('USERNAME', 'fixture'), 'fixture')
                        print('HistoryError:', re.sub(r'[a-zA-Z]:\\[^,;]*', '[path]', line)[:280], flush=True)
            else:
                print('PASS history', path.name, 'routers replay isolation rollback', flush=True)
        except subprocess.TimeoutExpired:
            errors.append(path.name)
            print('HistoryError:', path.name, 'timeout', flush=True)
    if errors:
        raise RuntimeError('Historical upgrades failed: ' + ', '.join(errors))
    print('PASS seven previous desktop upgrades with real CLI', flush=True)


if __name__ == '__main__':
    if not __debug__:
        sys.exit('Assertions required')
    {'identity': identity, 'probe': probe, 'console': console, 'permissions': permissions, 'upgrades': upgrades}[sys.argv[1]]()
