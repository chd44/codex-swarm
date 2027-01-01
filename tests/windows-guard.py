"""Native Windows isolated Python acceptance, with portable copy-boundary checks."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


SCRIPTS = Path(__file__).resolve().parents[1] / 'skills' / 'codex-swarm' / 'scripts'
BROKER = SCRIPTS / 'windows_guard.py'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def invoke(cwd, *args, input=None):
    return subprocess.run(
        [sys.executable, '-IBS', str(BROKER), *args], cwd=cwd,
        input=input, capture_output=True, timeout=105 if args == ('--probe',) else 45,
    )


def result(process):
    assert process.returncode == 0, process.stderr.decode(errors='replace')
    row = json.loads(process.stdout)
    assert row['restricted'] is True, row
    return row


def reject(process):
    assert process.returncode != 0 and not process.stdout, process


def check_metadata_denial(root):
    worker = runpy.run_path(str(SCRIPTS / 'windows_guard_worker.py'))
    verify = worker['read_git_metadata']
    probe = root / '.git'
    verify(probe)  # non-existent
    for kind in ('file', 'directory'):
        if kind == 'directory':
            probe.mkdir()
        else:
            probe.write_bytes(b'gitdir: example')
        try:
            verify(probe)
        except RuntimeError as exc:
            assert 'readable' in str(exc)
        else:
            raise AssertionError(f'readable Git {kind} passed the denial check')
        finally:
            probe.rmdir() if kind == 'directory' else probe.unlink()


def copy_boundary(root):
    helpers = runpy.run_path(str(BROKER))
    copy_budget = helpers['CopyBudget']
    source = root / 'source'
    source.mkdir()
    (source / '.GIT').write_bytes(b'private')
    (source / 'x.py').write_bytes(b'print(1)')
    copied = root / 'copied'
    copy_budget(128, 4, time.monotonic() + 5).copy(source, copied, {'.git'})
    assert sorted(item.name for item in copied.iterdir()) == ['x.py']
    assert (copied / 'x.py').read_bytes() == b'print(1)'
    for max_bytes, max_files in ((2, 4), (128, 1)):
        try:
            copy_budget(max_bytes, max_files, time.monotonic() + 5).copy(
                source, root / f'limited-{max_bytes}', {'.git'},
            )
        except RuntimeError:
            continue
        raise AssertionError('copy budget did not block input')


def changed_tree(root):
    # Simulate a concurrent filesystem edit after the first file is copied.
    helpers = runpy.run_path(str(BROKER))
    copy_budget = helpers['CopyBudget']
    original = helpers['copy_file']
    for change in ('add', 'replace'):
        tree = root / ('drift-' + change)
        tree.mkdir()
        (tree / 'one.py').write_bytes(b'pass')
        def mutate(source, dest, limit, **kwargs):
            count = original(source, dest, limit, **kwargs)
            if change == 'add':
                (tree / 'two.py').write_bytes(b'pass')
            else:
                source.write_bytes(b'changed')
            return count
        copy_budget.copy.__globals__['copy_file'] = mutate
        try:
            copy_budget(128, 4, time.monotonic() + 5).copy(tree, root / ('staged-' + change), set())
        except RuntimeError as exc:
            assert 'directory changed' in str(exc), exc
        else:
            raise AssertionError('concurrent ' + change + ' went undetected')


def reject_ordinary_container(cwd):
    # Test-only control. Create a normal AppContainer with the opt-out
    # disabled. The broker must reject it before ANY instruction can run.
    control = """
import ctypes as C
import runpy
import sys
helpers = runpy.run_path(sys.argv[1])
windows = helpers['Windows']
class OrdinaryContainer(windows):
    def __init__(self):
        super().__init__()
        attribute = self.attribute
        def update(attrs, flags, key, value, length, previous, count):
            if key == helpers['ALL_APPLICATION_PACKAGES_POLICY']:
                value = C.byref(helpers['DWORD'](0))
            return attribute(attrs, flags, key, value, length, previous, count)
        self.attribute = update
        self.resume = lambda *_: sys.exit('ordinary container reached ResumeThread')
run = helpers['run']
run.__globals__['Windows'] = OrdinaryContainer
sys.argv = [sys.argv[1], '--probe']
try:
    run()
except RuntimeError as exc:
    if str(exc) not in ('unexpected package access mask 0x1', 'unexpected package access mask 0x3'):
        raise
    print('PASS rejected ordinary AppContainer before resume')
else:
    raise AssertionError('ordinary container was accepted')
"""
    subprocess.run([sys.executable, '-IBS', '-c', control, str(BROKER)], cwd=cwd,
                   timeout=45, check=True)


def native(root):
    blank = root / 'blank'
    blank.mkdir()
    reject_ordinary_container(blank)
    runtime = Path(sys.base_prefix)
    binaries = [runtime/'python.exe', runtime/f'python3{sys.version_info.minor}.dll',
                *runtime.glob('*.pyd'), *(runtime/'DLLs').glob('*.pyd')]
    broker = runpy.run_path(str(BROKER))
    companion = (os.environ.get('SWARM_ARM64_PYTHON')
                 if broker['emulated_x64'](broker['Windows']()) else None)
    if companion:
        other = Path(companion).parent
        binaries += [other/'python.exe', other/f'python3{sys.version_info.minor}.dll',
                     *other.glob('*.pyd'), *(other/'DLLs').glob('*.pyd')]
    before = {path:digest(path.read_bytes()) for path in binaries}
    probe = result(invoke(blank, '--probe'))
    assert probe['stdout'] == 'ok\n' and probe['stderr'] == '', probe
    assert probe['meta']['network'] in ('loopback-connect-denied', 'winsock-startup-blocked'), probe
    import sysconfig
    expected = 'win-arm64' if companion else sysconfig.get_platform()
    assert probe['meta']['runtime'] == expected, probe
    print('PASS Windows guard runtime', sysconfig.get_platform(), '->', expected, flush=True)
    print('PASS native Windows network isolation', probe['meta']['network'], flush=True)
    project = root / 'project'
    project.mkdir()
    (project / '.git').write_text('gitdir: unshared\n', encoding='ascii')
    (project / 'example.py').write_text('def twice(x): return x * 2\n', encoding='ascii')
    source = b'from example import twice\nimport os\nassert not os.path.exists(".git")\nprint(twice(3))\n'
    (project / 'check.py').write_bytes(source)
    row = result(invoke(project, 'check.py', digest(source)))
    assert row['exit'] == 0 and row['stdout'] == '6\n', row
    reject(invoke(project, 'check.py', '0' * 64))
    (project / '.git').unlink()
    (project / '.git').mkdir()
    (project / '.git/config').write_bytes(b'private')
    assert result(invoke(project, 'check.py', digest(source)))['stdout'] == '6\n'
    case = b'from example import twice\nprint(twice(4))\n'
    row = result(invoke(project, '--case', digest(case), input=case))
    assert row['exit'] == 0 and row['meta']['calls'] == ['example.py:twice'], row
    bad_fixture = b'raise ValueError("fixture")\n'
    row = result(invoke(project, '--case', digest(bad_fixture), input=bad_fixture))
    assert row['exit'] == 1 and row['meta']['fixture'] == {'type': 'ValueError', 'line': 1}, row
    for stream in ('stdout', 'stderr'):
        for size in (20001, 65536, 65537):
            check = f'import sys\nsys.{stream}.write("a"*{size})\n'.encode()
            (project / 'check.py').write_bytes(check)
            r = invoke(project, 'check.py', digest(check))
            if size <= 65536:
                row = result(r)
                other = 'stderr' if stream == 'stdout' else 'stdout'
                assert row['exit'] == 0 and row[stream] == 'a'*size and not row[other], (
                    stream, size, len(row['stdout']), len(row['stderr']))
            else:
                reject(r)
    # A script can print the same text as a startup warning. It is still output.
    prefix = b'Failed to find real location of python.exe\n'
    check = f'import os, sys\nos.write(2, {prefix!r})\nsys.stderr.write("z"*{65536-len(prefix)})\n'.encode()
    (project / 'check.py').write_bytes(check)
    report = result(invoke(project, 'check.py', digest(check)))
    assert report['exit'] == 0 and report['stderr'].encode() == prefix + b'z'*(65536-len(prefix))
    check += b'os.write(2, b"!")\n'
    (project / 'check.py').write_bytes(check)
    reject(invoke(project, 'check.py', digest(check)))
    print('PASS V358-1 startup, script stderr and exact stream limits', flush=True)
    check = b'while True: pass\n'
    (project / 'check.py').write_bytes(check)
    reject(invoke(project, 'check.py', digest(check)))
    assert all(digest(path.read_bytes()) == value for path, value in before.items())
    print('PASS installed CPython binaries unchanged', flush=True)
    assert sorted(item.name for item in project.iterdir()) == ['.git', 'check.py', 'example.py']


def worker_architecture(root):
    verify = runpy.run_path(str(BROKER))['assert_arm64_image']
    image = root / 'fixture.bin'
    for data in (b'', b'MZ', b'PE\0\0\x64\x86', b'PE\0\0\x64\xaa'):
        image.write_bytes(b'MZ'.ljust(60, b'\0') + (64).to_bytes(4, 'little') + data)
        if data == b'PE\0\0\x64\xaa':
            verify(image)
        else:
            try:
                verify(image)
            except RuntimeError:
                continue
            raise AssertionError('Invalid worker image accepted')


def cold_start():
    # Simulate slow interpreter initialization and pipe reads without sleeping.
    from unittest.mock import patch
    broker = runpy.run_path(str(BROKER))
    ready = broker['READY']

    class TimedPipes:
        def __init__(self, events):
            self.events = list(events)
            self.now = 0

        def wait(self, process, timeout):
            self.now, self.data = self.events.pop(0)
            return 258 if self.events else 0

        def peek(self, handle, _buffer, _size, _read, available, _left):
            available._obj.value = len(self.data) if handle == 'receipt' else 0
            return True

        def read(self, handle, block, size, count, unused):
            block.raw = self.data
            count._obj.value = len(self.data)
            self.data = b''
            return True

        def exit_code(self, process, code):
            code._obj.value = 0
            return True

    def simulate(*events, mode='check.py'):
        pipes = TimedPipes(events)
        with patch.object(time, 'monotonic', lambda: pipes.now), patch.object(time, 'sleep', lambda _: None):
            return broker['read_output'](pipes, None, ('out','err','receipt','startup'),
                                         broker['run_deadline'](0, mode))

    assert simulate((0,b''),(12,ready),(19,b'{}'))[3] == ready + b'{}'
    assert simulate((0,b''),(40,ready),(45,b'{}'),mode='--probe')[3] == ready + b'{}'
    for phase, mode, events in (
        ('startup', 'check.py', [(0,b''),(33,b'')]),
        ('startup', '--case', [(0,b''),(33,b'')]),
        ('startup', '--probe', [(0,b''),(91,b'')]),
        ('execution', '--probe', [(40,ready),(49,b'')]),
        ('execution', 'check.py', [(0,ready),(7,ready),(9,b'')]),
        ('execution', 'check.py', [(30,ready),(33,b'')]),
    ):
        try:
            simulate(*events,mode=mode)
        except broker['IsolationDeadline'] as exc:
            assert exc.args == (phase,)
        else:
            raise AssertionError('missing ' + phase + ' timeout')
    print('PASS V358-2 cold probe, one execution clock and hard deadlines', flush=True)


def main():
    with TemporaryDirectory(prefix='swarm-win-acceptance-') as directory:
        root = Path(directory).resolve(strict=True)
        assert runpy.run_path(str(BROKER))['OUTPUT_LIMITS'] == (65536, 65536, 262144, 8192)
        check_metadata_denial(root)
        copy_boundary(root)
        changed_tree(root)
        worker_architecture(root)
        cold_start()
        if sys.platform == 'win32':
            native(root)
            print('Windows AppContainer native acceptance passed')
        else:
            reject(invoke(root, '--probe'))
            print('Portable isolation checks passed; Windows native acceptance requires Windows')


if __name__ == '__main__':
    main()
