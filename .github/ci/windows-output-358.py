"""Collect only lengths and a bounded sample of synthetic output, using the pinned broker unchanged."""
import json
from pathlib import Path
import re
import runpy
import sys
import subprocess
import tempfile

guard = runpy.run_path('tests/windows-guard.py')
invoke, digest = guard['invoke'], guard['digest']
assert sys.platform == 'win32' and __debug__
failures = 0
with tempfile.TemporaryDirectory(prefix='swarm-output-') as td:
    project = Path(td).resolve() / 'project'
    project.mkdir()
    (project / '.git').mkdir()
    (project / '.git/config').write_bytes(b'private')
    (project / 'example.py').write_text('def twice(x): return x * 2\n', encoding='ascii')
    # Inspect the running interpreter's own path only. No paths in CI logs.
    body = b"""import sys, os, json
try:
    os.path.realpath(sys.executable, strict=True)
except OSError as exc:
    result = {'realpath': False, 'winerror': exc.winerror}
else:
    result = {'realpath': True}
print(json.dumps(result))
"""
    (project / 'check.py').write_bytes(body)
    p = invoke(project, 'check.py', digest(body))
    assert p.returncode == 0 and p.stdout
    r = json.loads(p.stdout)
    assert r['restricted'] and r['exit'] == 0
    info = json.loads(r['stdout'])
    print('Runtime isolated executable resolution', info.get('realpath'), info.get('winerror'),
          'startup warning', r['stderr'].startswith('Failed to find real location of '),
          'stderr characters', len(r['stderr']), flush=True)
    legacy = subprocess.run([sys.executable, '-IB', 'tests/console/permissions.py'],
                            capture_output=True, timeout=100)
    print('Runtime POSIX diagnostic exit', legacy.returncode, 'symlink step',
          b'.symlink_to(' in legacy.stderr, 'WinError 1314', b'WinError 1314' in legacy.stderr,
          'launch failed', b'assert result.returncode' in legacy.stderr,
          'protocol assertion', b'assert rows[0]' in legacy.stderr,
          'timeout', b'TimeoutExpired' in legacy.stderr, flush=True)
    for trial in (1, 2):
        for stream in ('stdout', 'stderr'):
            for size in (20001, 65536, 65537):
                body = f'import sys\nsys.{stream}.write("a"*{size})\n'.encode()
                (project / 'check.py').write_bytes(body)
                p = invoke(project, 'check.py', digest(body))
                row = json.loads(p.stdout) if p.stdout else {}
                report = dict(trial=trial, stream=stream, size=size, rc=p.returncode, child=row.get('exit'))
                for name in ('stdout','stderr'):
                    data = row.get(name,'')
                    report[name] = [len(data.encode('utf-8')), data.count('a')]
                    if data and data != 'a'*size:
                        diff = re.sub('a{5,}', '[payload]', data)
                        sample = re.sub(r'[A-Za-z]:\\[^\n"]+', '[fixture]', diff)
                        report[name + '_diff'] = sample[:460]
                if size > 65536:
                    passed = p.returncode != 0 and not p.stdout
                else:
                    passed = p.returncode == 0 and row.get('restricted') is True and row.get('exit') == 0 and row[stream] == 'a'*size
                report['passed'] = passed
                if not passed:
                    failures += 1
                    report['supervisor'] = p.stderr.decode(errors='replace').strip().splitlines()[-1:][0][:200] if p.stderr.strip() else ''
                print('OUTPUT_DIAGNOSTIC', json.dumps(report, ensure_ascii=True), flush=True)
if failures:
    raise SystemExit(f'FAIL {failures} output comparisons')
print('PASS 12 output limit checks')
