"""Create matching source and skill archives from a Git checkout."""
import argparse
import gzip
import io
import json
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import zipfile

# A single ZIP-safe date for both archives, independent of source mtimes,
# timezone, Git checkout time, local username and absolute directory names.
STAMP = (2000, 1, 1, 0, 0, 0)
EPOCH = 946684800
SKILL = 'skills/codex-swarm/'


def package(root, out, release_channel=False, desktop_zip=False):
    if not (root / '.git').exists():
        raise ValueError('Package from the repository root with a Git index')
    indexed = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root)
    tracked = set(indexed.decode().split('\0')) - {''}
    required = {'package.json', 'install.py', 'scripts/swarm.py', 'scripts/package_release.py',
                'tests/install.test.mjs', 'tests/entry.test.mjs', 'tests/fixtures/demo-state.mjs',
                SKILL + 'SKILL.md', SKILL + 'package.json', SKILL + 'LICENSE', SKILL + 'agents/openai.yaml'}
    if desktop_zip:
        required.update(('tests/check.py', 'tests/host-files.py', 'tests/portable-install.py',
                         'tests/portable-flow.py', 'tests/platform.test.mjs', 'scripts/test.mjs',
                         'tests/portable-write.py', 'tests/linux-guard.py','tests/windows-guard.py',
                         'tests/isolation.test.mjs', 'tests/worktrees-portable.test.mjs',
                         'README.md', 'README.zh-CN.md'))
    required.add('scripts/sidebar_install.py')
    required.add('scripts/sidebar-router.mjs')
    required.update(SKILL + 'scripts/' + name for name in (
        'swarm.py', 'host_files.py', 'codex-panel.cjs', 'sidebar.mjs', 'replay.mjs', 'sidebar-client.js', 'restricted.py', 'linux_guard.py', 'windows_guard.py',
        'windows_guard_worker.py', 'case_monitor.py', 'case_worker.py', 'isolation.mjs', 'engine.mjs', 'guard.mjs', 'cases.mjs', 'gates.mjs',
        'core-identity.mjs', 'materials.mjs', 'resume.mjs', 'worktrees.mjs', 'messages.mjs',
        'usage.mjs', 'panel.html', 'panel.css', 'panel.js', 'hive.js', 'flight.js',
        'review-history.cjs', 'review-state.js', 'review-view.js', 'mentions.cjs', 'retry.js',
        'art/queen.png', 'art/meadow.png', 'art/flight.json', 'art/builder.png',
        'art/worker.png', 'art/verifier.png', 'art/scout.png', 'art/scribe.png'))
    if required - tracked:
        raise ValueError('Missing distribution files: ' + ', '.join(sorted(required - tracked)))
    names = sorted(tracked)
    for name in names:
        p = root / name
        if not p.is_file() or p.resolve() != p or not p.is_relative_to(root):
            raise ValueError('Expected a regular project file: ' + name)
    version = json.loads((root / 'package.json').read_text(encoding='utf8'))['version']
    if version != json.loads((root / SKILL / 'package.json').read_text(encoding='utf8'))['version']:
        raise ValueError('Source and skill versions differ')
    prefix = 'codex-swarm-v' + version
    if Path(prefix).name != prefix:
        raise ValueError('Invalid version')
    out.mkdir(parents=True, exist_ok=True)
    source, skill = out / (prefix + '.tar.gz'), out / (prefix + '.zip')
    with source.open('wb') as raw, gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=EPOCH) as gz, \
            tarfile.open(fileobj=gz, mode='w') as tar, zipfile.ZipFile(skill, 'w') as z:
        for name in names:
            p = root / name
            data = p.read_bytes()
            if release_channel and name == SKILL + 'package.json':
                data = (json.dumps(dict(json.loads(data), runtimeChannel='release'), indent=2) + '\n').encode()
            info = tarfile.TarInfo(prefix + '/' + name)
            info.size = len(data)
            info.mtime = EPOCH
            info.mode = 0o755 if p.stat().st_mode & stat.S_IXUSR else 0o644
            tar.addfile(info, io.BytesIO(data))
            if name.startswith(SKILL):
                entry = zipfile.ZipInfo(name[len('skills/'):], STAMP)
                entry.create_system = 3
                entry.external_attr = (stat.S_IFREG | info.mode) << 16
                z.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    if desktop_zip:
        desktop = out / (prefix + '-desktop.zip')
        with tarfile.open(source, 'r:gz') as src, zipfile.ZipFile(desktop, 'w') as archive:
            for item in src:
                entry = zipfile.ZipInfo(item.name, STAMP)
                entry.create_system = 3
                entry.external_attr = (stat.S_IFREG | item.mode) << 16
                archive.writestr(entry, src.extractfile(item).read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        return source, skill, desktop
    return source, skill


if __name__ == '__main__':
    if sys.platform == 'win32':
        # Pipe readers expect UTF-8 even on Windows with a legacy code page.
        sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--release-channel', action='store_true', help='Label both archives for the isolated release runtime')
    parser.add_argument('--desktop-zip', action='store_true', help='Also provide the source and sidebar installer in a cross-platform ZIP')
    args = parser.parse_args()
    for archive in package(Path(__file__).resolve().parents[1], args.output, args.release_channel, args.desktop_zip):
        print(archive)
