"""Exercise the Linux kernel policy in a disposable process and directory."""
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import tempfile


GUARD = Path(__file__).resolve().parents[1] / 'skills/codex-swarm/scripts/linux_guard.py'
CHECK = """
import os
from pathlib import Path
import runpy
import sys

root = Path.cwd()
runpy.run_path(sys.argv[1])['confine'](root)
sys.path.insert(0, str(root))
import json
import ssl, sqlite3, collections, urllib.parse, logging, unittest
assert ssl.OPENSSL_VERSION and sqlite3.sqlite_version
assert urllib.parse.urlsplit('https://example.test/x').path == '/x'
assert os.readlink('alias') == '../private'
import local_module
import mmap
import signal
import socket
import subprocess

assert json.loads(Path('nested/data.json').read_text()) == {'value': local_module.VALUE}
assert [entry.name for entry in Path('nested').iterdir()] == ['data.json']

def denied(action):
    try:
        action()
    except PermissionError:
        return
    raise AssertionError('kernel permitted ' + repr(action))

for name in (sys.argv[2], '../private', 'alias', 'hardlink', '.GIT/data', '/etc/passwd', '/proc/self/cmdline'):
    denied(lambda: Path(name).read_bytes())
if sys.argv[2] != '.git':
    denied(lambda: os.listdir('.git'))
denied(lambda: Path('nested/data.json').write_text('change'))
denied(lambda: Path('nested/new').touch())
denied(lambda: os.chmod('nested/data.json', 0o777))
denied(lambda: os.unlink('nested/data.json'))
with open('nested/data.json', 'rb') as file:
    denied(lambda: mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_WRITE))
denied(socket.socket)
denied(os.fork)
denied(lambda: os.execv('/bin/true', ['true']))
denied(lambda: subprocess.run(['/bin/true'], check=True))
denied(lambda: os.kill(os.getpid(), signal.SIGTERM))
try:
    os.read(int(sys.argv[3]), 1)
except OSError as error:
    import errno
    assert error.errno == errno.EBADF
else:
    raise AssertionError('inherited descriptor survived confinement')
print('linux guard passed')
"""


if __name__ == '__main__':
    for git_file in (False, True):
        with tempfile.TemporaryDirectory(prefix='swarm-linux-guard-') as temporary:
            base = Path(temporary)
            root = base / 'snapshot'
            (root / 'nested').mkdir(parents=True)
            private = base / 'private'
            private.write_text('private data')
            git_path = root / '.git'
            if not git_file:
                git_path.mkdir()
                git_path /= 'config'
            git_path.write_text('private Git metadata')
            (root / '.GIT').mkdir()
            (root / '.GIT/data').write_text('private')
            (root / 'alias').symlink_to('../private')
            (root / 'hardlink').hardlink_to(private)
            (root / 'local_module.py').write_text('VALUE = 42\n')
            (root / 'nested/data.json').write_text('{"value": 42}')
            with private.open('rb') as outside:
                fd = fcntl.fcntl(outside.fileno(), fcntl.F_DUPFD, 100)
                try:
                    subprocess.run([sys.executable, '-IBS', '-c', CHECK, str(GUARD),
                                    str(git_path.relative_to(root)), str(fd)], cwd=root,
                                   check=True, pass_fds=(fd,))
                finally:
                    os.close(fd)
            assert private.read_text() == 'private data'
            assert (root / 'nested/data.json').read_text() == '{"value": 42}'
