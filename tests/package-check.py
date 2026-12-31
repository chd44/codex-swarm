"""Compare indexed archives and exercise both installed launchers without account access."""
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
version = json.loads((ROOT / 'package.json').read_bytes())['version']
prefix = 'codex-swarm-v' + version


def run(*args):
    return subprocess.check_output([sys.executable, '-IB', *args], cwd=ROOT, encoding='utf-8').strip()


with tempfile.TemporaryDirectory(prefix='swarm package 蜂巢 ') as temp:
    root = Path(temp).resolve()
    run('scripts/package_release.py', root, '--desktop-zip')
    with (tarfile.open(root / (prefix + '.tar.gz')) as source,
          zipfile.ZipFile(root / (prefix + '.zip')) as standalone,
          zipfile.ZipFile(root / (prefix + '-desktop.zip')) as desktop):
        assert set(source.getnames()) == set(desktop.namelist())
        expected = {}
        for item in source:
            data = source.extractfile(item).read()
            assert desktop.read(item.name) == data
            if item.name.startswith(prefix + '/skills/'):
                expected[item.name.split('/', 2)[-1]] = data
        assert set(standalone.namelist()) == set(expected)
        assert all(standalone.read(name) == data for name, data in expected.items())
        desktop.extractall(root / 'desktop')
        standalone.extractall(root / 'standalone')
    package = root / 'desktop' / prefix
    run(package / 'install.py', 'codex', '--skills-dir', root / 'installed')
    for parent in ('standalone', 'installed'):
        command = root / parent / 'codex-swarm/scripts/swarm.py'
        assert run(command, '--version') == 'codex-swarm ' + version
        assert '--command-file' in run(command, '--help')
    print('PASS source, desktop and skill files agree. Both installed entry points load.')
