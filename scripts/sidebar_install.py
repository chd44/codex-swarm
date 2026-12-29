#!/usr/bin/env python3
"""Install or deactivate the desktop viewer without replacing an existing skill."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if sys.version_info < (3, 11):
    raise SystemExit('The sidebar installer needs Python 3.11 or newer.')
import tomllib

VERSION = '3.1.3'
HOME = Path.home()
BASE = HOME / '.local/share/codex-swarm'
RELEASE = BASE / 'releases' / ('v' + VERSION)
LINK = HOME / '.agents/skills/codex-swarm'
MARKET = 'swarm-local-31'
PLUGIN = 'swarm-sidebar'
IDENT = PLUGIN + '@' + MARKET
SERVER = 'swarm_sidebar'
CONFIG = Path(os.getenv('CODEX_HOME') or HOME / '.codex').expanduser().absolute() / 'config.toml'
SOURCE = Path(__file__).resolve().parents[1] / 'skills/codex-swarm'
ENTRY = RELEASE / 'entry/codex-swarm'
MARKET_DIR = RELEASE / 'market'


def check(ok, message):
    if not ok:
        raise ValueError(message)


def desktop_cli():
    explicit = os.getenv('SWARM_CODEX_CLI')
    candidates = [Path(explicit)] if explicit else [
        base / (app + '.app') / 'Contents/Resources' / binary
        for base in (Path('/Applications'), HOME / 'Applications')
        for app in ('ChatGPT', 'Codex')
        for binary in ('codex-cli/bin/codex', 'codex')
    ]
    for path in candidates:
        if path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
            return path
    raise ValueError('Desktop CLI missing. Set SWARM_CODEX_CLI to its absolute path.')


def cli(*args):
    proc = subprocess.run([desktop_cli(), *args], cwd=BASE, timeout=45,
                          env={**os.environ, 'CODEX_HOME': str(CONFIG.parent)},
                          stdin=subprocess.DEVNULL, capture_output=True, text=True)
    check(proc.returncode == 0, 'Codex CLI ' + ' '.join(args[:2]) + ' failed: ' + proc.stderr[:260])
    return proc.stdout


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def hashes(folder):
    check(folder.resolve() == folder and folder.is_dir(), 'Invalid release directory.')
    out = {}
    for path in folder.rglob('*'):
        check(not path.is_symlink(), 'Unexpected symlink in release.')
        if path.is_file() and '__pycache__' not in path.parts and path.name != '.DS_Store' and path != folder / 'manifest.json':
            out[str(path.relative_to(folder))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def settings():
    return tomllib.loads(CONFIG.read_text(encoding='utf-8'))


def owns_market():
    item = settings().get('marketplaces', {}).get(MARKET, {})
    return item.get('source') == str(MARKET_DIR) and item.get('source_type') == 'local'


def linked():
    return LINK.is_symlink() and LINK.resolve() == ENTRY


def verify_release():
    manifest = json.loads((RELEASE / 'manifest.json').read_text(encoding='utf-8'))
    check(manifest.get('config') == str(CONFIG) and hashes(RELEASE) == manifest.get('files'),
          'Different, incomplete or modified local release. Keep it and inspect before proceeding.')


def verify_active():
    verify_release()
    check(linked() and owns_market() and settings().get('plugins', {}).get(IDENT, {}).get('enabled') is True,
          'The skill or sidebar is inactive.')
    server = json.loads(cli('mcp', 'get', SERVER, '--json'))
    expected = json.loads((MARKET_DIR / 'plugins' / PLUGIN / '.mcp.json').read_text())['mcpServers'][SERVER]
    check(server['enabled'] and all(server['transport'].get(k) == v for k, v in expected.items()),
          'Different MCP server registered with this name.')
    check(Path(expected['command']).is_file(), 'Node has moved. Restore the recorded Node installation.')
    print('codex-swarm ' + VERSION + ' · sidebar enabled')


def stage_release():
    node = shutil.which('node')
    check(node and Path(node).is_absolute() and
          subprocess.check_output([node, '-p', 'process.versions.node.split(".")[0]'], text=True).strip() == '22',
          'Select Node.js 22 on PATH first.')
    check(json.loads((SOURCE / 'package.json').read_text())['version'] == VERSION, 'Source version mismatch.')
    check((SOURCE / 'scripts/sidebar.mjs').is_file(), 'Extract the entire desktop package.')
    RELEASE.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=RELEASE.parent, prefix='.install-') as td:
        stage = Path(td) / RELEASE.name
        shutil.copytree(SOURCE, stage / 'entry/codex-swarm', symlinks=True,
                        ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '.DS_Store'))
        stage.chmod(0o700)
        plugin = stage / 'market/plugins' / PLUGIN
        save(plugin / '.codex-plugin/plugin.json', dict(
            name=PLUGIN, version=VERSION, description='Show the current local Swarm board in a read-only tab.',
            interface=dict(displayName='Swarm · 蜂巢', shortDescription='View assignments, messages, replay and usage.')))
        save(plugin / '.mcp.json', dict(mcpServers={
            SERVER: dict(command=node, args=[str(ENTRY / 'scripts/sidebar.mjs')])}))
        save(stage / 'market/.agents/plugins/marketplace.json', dict(
            name=MARKET, interface=dict(displayName='Swarm'),
            plugins=[dict(name=PLUGIN, source=dict(source='local', path='./plugins/' + PLUGIN),
                          policy=dict(installation='AVAILABLE', authentication='ON_INSTALL'), category='Developer Tools')]))
        shutil.copyfile(__file__, stage / 'switch.py')
        save(stage / 'manifest.json', dict(config=str(CONFIG), files=hashes(stage)))
        check(not os.path.lexists(RELEASE), 'Installation directory changed.')
        stage.rename(RELEASE)


def deactivate():
    # Never unregister another source, remove an unrelated skill or touch project files.
    if owns_market():
        if IDENT in settings().get('plugins', {}):
            cli('plugin', 'remove', IDENT, '--json')
        cli('plugin', 'marketplace', 'remove', MARKET, '--json')
    if linked():
        LINK.unlink()


def install():
    if linked() and owns_market():
        verify_active()
        return
    check(not os.path.lexists(LINK), f'Existing skill at {LINK}. Move it outside skill discovery first.')
    cfg = settings()
    for section, name in [('plugins', IDENT), ('marketplaces', MARKET), ('mcp_servers', SERVER)]:
        check(name not in cfg.get(section, {}), 'Existing registration: ' + name)
    if not os.path.lexists(RELEASE):
        stage_release()
    verify_release()
    LINK.parent.mkdir(parents=True, exist_ok=True)
    try:
        cli('plugin', 'marketplace', 'add', str(MARKET_DIR), '--json')
        check(owns_market(), 'Unexpected marketplace source.')
        cli('plugin', 'add', IDENT, '--json')
        LINK.symlink_to(ENTRY, target_is_directory=True)
        verify_active()
    except BaseException:
        deactivate()
        raise
    print('Start a new local project chat and use $codex-swarm.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['install', 'check', 'uninstall'])
    action = parser.parse_args().action
    check(sys.platform == 'darwin', 'The desktop sidebar installer supports macOS.')
    check(CONFIG.is_file() and not CONFIG.is_symlink(), 'Open Codex once to create a regular config.toml.')
    desktop_cli()
    BASE.mkdir(mode=0o700, parents=True, exist_ok=True)
    check(BASE.resolve() == BASE and BASE.stat().st_uid == os.getuid(), 'Unexpected install location.')
    fd = os.open(BASE / 'rollout.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if action == 'install':
            install()
        elif action == 'check':
            verify_active()
        else:
            verify_release()
            check(owns_market() or MARKET not in settings().get('marketplaces', {}), 'Marketplace changed.')
            deactivate()
            print('Swarm deactivated. Version files and project history were retained.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error))
