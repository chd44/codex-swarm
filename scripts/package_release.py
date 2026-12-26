"""Create matching source and skill archives from a Git checkout."""
import argparse
import gzip
import io
import json
from pathlib import Path
import stat
import subprocess
import tarfile
import zipfile

# A single ZIP-safe date for both archives, independent of source mtimes,
# timezone, Git checkout time, local username and absolute directory names.
STAMP = (2000, 1, 1, 0, 0, 0)
EPOCH = 946684800
SKILL = 'skills/codex-swarm/'


def package(root, out, release_channel=False):
    if not (root / '.git').exists():
        raise ValueError('Package from the repository root with a Git index')
    indexed = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root)
    tracked = set(indexed.decode().split('\0')) - {''}
    # Include explicitly named distribution files in a local preview. Never
    # sweep other untracked project files or prior output into an archive.
    required = {'package.json', 'install.py', 'scripts/swarm.py', 'scripts/package_release.py',
                'docs/REVIEW.md', 'tests/snapshot.test.mjs', 'tests/fixtures/archived-turn.mjs', SKILL + 'SKILL.md',
                SKILL + 'package.json', SKILL + 'scripts/reviews.mjs', SKILL + 'scripts/acceptance.mjs', SKILL + 'scripts/task-contract.mjs', SKILL + 'scripts/review-evidence.mjs', SKILL + 'scripts/review-submission.mjs', SKILL + 'scripts/review-facts.mjs', SKILL + 'scripts/material-review.mjs', SKILL + 'scripts/field-index.mjs', SKILL + 'scripts/review-environment.mjs',
                SKILL + 'scripts/outbox.mjs', SKILL + 'scripts/worker-tools.mjs', SKILL + 'scripts/partial-reviews.mjs', SKILL + 'scripts/approvals.mjs', SKILL + 'scripts/resume-check.mjs', SKILL + 'scripts/engine.mjs',
                SKILL + 'scripts/server.mjs', SKILL + 'scripts/run-state.mjs',
                SKILL + 'scripts/usage.mjs', SKILL + 'scripts/panel-session.mjs', SKILL + 'scripts/execution.mjs',
                SKILL + 'scripts/storage.mjs', SKILL + 'scripts/storage-ui.js', SKILL + 'scripts/storage.css'}
    required.update(SKILL+'scripts/'+name+'.mjs' for name in (
        'project-review', 'project-policy', 'project-proof', 'project-coordination', 'd10-recovery', 'core-identity', 'evidence-core', 'transport', 'planning-core', 'ownership', 'groups', 'runtime-ledger',
        'recovery', 'review-decision', 'review-protocol', 'conversation', 'reply-evidence', 'operations', 'managed-operations'))
    names = sorted(tracked | required)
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
    return source, skill


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--release-channel', action='store_true', help='Label both archives for the isolated release runtime')
    args = parser.parse_args()
    for archive in package(Path(__file__).resolve().parents[1], args.output, args.release_channel):
        print(archive)
