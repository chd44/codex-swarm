"""Build a disposable test payload. Use only git objects from the reviewed commit."""
import argparse
import ast
import base64
import hashlib
import os
import pathlib
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

Path = pathlib.Path
FROZEN = '844684ddfdd73c47c261370e04ad76e1e8c9d6a4'
TREE = '6e54090e6a56d84cd4d832e19093a9b254549969'
CLI = {
    'x64': ('x86_64', 'd2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q=='),
    'arm64': ('aarch64', 'Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw=='),
}
CI = Path(__file__).resolve().parent
ROOT = CI.parents[1]


def git(*args):
    return subprocess.check_output(['git', '-C', ROOT, *args])


def stage(target, arch):
    if not __debug__:
        raise RuntimeError('Assertions required')
    assert git('rev-parse', FROZEN + '^{tree}').decode().strip() == TREE
    assert git('rev-parse', 'HEAD:' + '.github/workflows/test.yml').strip()
    target.mkdir(exist_ok=True, parents=True)
    source = target / 'source.zip'
    git('archive', '--format=zip', '-o', source, FROZEN)
    with zipfile.ZipFile(source) as archive:
        names = [name for name in archive.namelist() if not name.endswith('/')]
        assert len(names) == 105
        assert archive.testzip() is None
        tree = ast.parse(archive.read('tests/upgrade-completed.py'))
    expected = ast.literal_eval(next(n.value for n in tree.body if isinstance(n, ast.Assign)
                                     and any(getattr(k, 'id', '') == 'PREVIOUS' for k in n.targets)))
    previous = target / 'history'
    previous.mkdir()
    seen = set()
    for p in sorted((CI / 'history').glob('*.zip')):
        sha = hashlib.sha256(p.read_bytes()).hexdigest()
        assert sha in expected and sha not in seen
        seen.add(sha)
        shutil.copyfile(p, previous / p.name)
    assert seen == set(expected) and len(seen) == 6
    print('PASS frozen source', FROZEN, TREE, len(names), 'files and 6 pinned ZIPs', flush=True)
    if arch == 'source':
        return
    for name in ('windows-tests.ps1', 'windows-gates.py'):
        shutil.copyfile(CI / name, target / name)
    machine, digest = CLI[arch]
    with tempfile.TemporaryDirectory() as temp:
        tar = Path(temp) / 'cli.tgz'
        url = 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-' + arch + '.tgz'
        subprocess.run(['curl.exe' if os.name == 'nt' else 'curl',
                        '-fsSL', '--proto', '=https', '--proto-redir', '=https', '--retry', '3',
                        '--max-time', '360', url, '-o', tar], check=True)
        with tar.open('rb') as stream:
            assert hashlib.file_digest(stream, 'sha512').digest() == base64.b64decode(digest)
        with tarfile.open(tar, 'r:gz') as bundle:
            member = bundle.getmember('package/vendor/' + machine + '-pc-windows-msvc/bin/codex.exe')
            assert member.isfile()
            with bundle.extractfile(member) as inp, (target / 'codex.exe').open('xb') as out:
                shutil.copyfileobj(inp, out)
    print('PASS pinned Codex CLI 0.180.0', arch, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('dest', type=Path)
    parser.add_argument('arch', choices=(*CLI, 'source'))
    args = parser.parse_args()
    stage(args.dest.resolve(), args.arch)
