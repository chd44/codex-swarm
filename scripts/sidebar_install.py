#!/usr/bin/env python3
"""Install or deactivate the desktop viewer without replacing an existing skill."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import uuid
import subprocess
import sys
import tempfile
import time

if sys.version_info < (3, 11):
    raise SystemExit('The sidebar installer needs Python 3.11 or newer.')
import tomllib

VERSION = '3.5.9'
WINDOWS = os.name == 'nt'
HOME = Path.home().resolve()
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
FILES_HELPER = SOURCE / 'scripts/host_files.py'
if Path(__file__).resolve() == RELEASE / 'switch.py':
    FILES_HELPER = RELEASE / 'host_files.py'
INDEX = BASE / 'sidebar-v1.json'
LEGACY = '3.1.3'
LEGACY_CORE = 'f5a54669763be6a7d26f019f3e0311795dfa8b009d363a342b124306319fc9f1'


def check(ok, message):
    if not ok:
        raise ValueError(message)


def load_host_files():
    spec = importlib.util.spec_from_file_location('swarm_install_host_files', FILES_HELPER)
    helper = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = helper
    spec.loader.exec_module(helper)
    return helper


host_files = load_host_files() if WINDOWS else None


def is_link(path):
    return host_files.is_link(path) if WINDOWS else path.is_symlink()


def new_private_directory(path):
    if WINDOWS:
        host_files.private_mkdir(path)
    else:
        path.mkdir(mode=0o700, parents=True)


def node_executable():
    if WINDOWS:
        node = next((Path(folder) / 'node.exe' for folder in os.get_exec_path()
                     if Path(folder).is_absolute() and (Path(folder) / 'node.exe').is_file()), None)
    else:
        selected = shutil.which('node')
        node = Path(selected) if selected else None
    check(node and node.is_absolute(), 'Select Node.js 22 on PATH first.')
    return node.resolve(strict=True) if WINDOWS else node


def link_directory(path, destination):
    if WINDOWS:
        server = read(destination.parents[1] / 'market/plugins' / PLUGIN / '.mcp.json')['mcpServers'][SERVER]
        node = Path(server['command'])
        check(node.is_absolute() and node.suffix.lower() == '.exe', 'Missing Node runtime.')
        subprocess.run([node, '-e', "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                        destination, path], cwd=BASE, capture_output=True, check=True, timeout=15)
    else:
        path.symlink_to(destination, target_is_directory=True)


def unlink_directory(path):
    if WINDOWS and not path.is_symlink():
        path.rmdir()
    else:
        path.unlink()


def standalone_hint():
    python = 'python' if WINDOWS else 'python3'
    return ('The sidebar requires a Codex host with local plugin support. '
            f'For the standalone skill, run {python} install.py codex from the extracted release, '
            'or extract the standalone skill ZIP into ~/.agents/skills.')


def desktop_cli():
    explicit = os.getenv('SWARM_CODEX_CLI')
    candidates = [Path(explicit)] if explicit else []
    if not explicit and sys.platform == 'darwin':
        candidates = [
            base / (app + '.app') / 'Contents/Resources' / binary
            for base in (Path('/Applications'), HOME / 'Applications')
            for app in ('ChatGPT', 'Codex')
            for binary in ('codex-cli/bin/codex', 'codex')
        ]
    for path in candidates:
        if (path.is_absolute() and path.is_file() and os.access(path, os.X_OK)
                and (not WINDOWS or path.suffix.lower() == '.exe')):
            return path.resolve(strict=True)
    raise ValueError('Codex CLI missing. Set SWARM_CODEX_CLI to its absolute executable path. ' + standalone_hint())


def cli(*args):
    proc = subprocess.run([desktop_cli(), *args], cwd=BASE, timeout=45,
                          env={**os.environ, 'CODEX_HOME': str(CONFIG.parent)},
                          stdin=subprocess.DEVNULL, capture_output=True, encoding='utf-8')
    check(proc.returncode == 0, 'Codex CLI ' + ' '.join(args[:2]) + ' failed: ' + proc.stderr[:260])
    return proc.stdout


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8') as stream:
        if not WINDOWS:
            os.fchmod(stream.fileno(), 0o600)
        stream.write(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    if WINDOWS:
        host_files.secure_file(path)


def hashes(folder, *, installed=True):
    check(folder.resolve() == folder and folder.is_dir(), 'Invalid release directory.')
    out = {}
    for path in folder.rglob('*'):
        check(not is_link(path), 'Unexpected directory link or symlink in release.')
        if path.is_file() and '__pycache__' not in path.parts and path.name != '.DS_Store' and path != folder / 'manifest.json':
            if WINDOWS and installed:
                host_files.require_private(path, writable_only=True)
            out[path.relative_to(folder).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def settings():
    config = tomllib.loads(CONFIG.read_text(encoding='utf-8'))
    for name, key in (('marketplaces', MARKET), ('plugins', IDENT), ('mcp_servers', SERVER)):
        table = config.get(name, {})
        check(isinstance(table, dict), f'config.toml 中的 {name} 必须是 TOML 表，请检查配置')
        check(isinstance(table.get(key, {}), dict), f'config.toml 中的 {name}.{key} 必须是 TOML 表，请检查配置')
    return config


def stage_release():
    hashes(SOURCE, installed=False)
    node = node_executable()
    check(subprocess.check_output([node, '-p', 'process.versions.node.split(".")[0]'],
                                  cwd=BASE, timeout=15, text=True).strip() == '22',
          'Select Node.js 22 on PATH first.')
    check(json.loads((SOURCE / 'package.json').read_bytes())['version'] == VERSION, 'Source version mismatch.')
    check((SOURCE / 'scripts/sidebar.mjs').is_file(), 'Extract the entire desktop package.')
    if not os.path.lexists(RELEASE.parent):
        new_private_directory(RELEASE.parent)
    if WINDOWS:
        host_files.require_private(RELEASE.parent, directory=True, writable_only=True)
    with tempfile.TemporaryDirectory(dir=RELEASE.parent, prefix='.install-') as td:
        stage = Path(td) / RELEASE.name
        new_private_directory(stage)
        shutil.copytree(SOURCE, stage / 'entry/codex-swarm', symlinks=True,
                        ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '.DS_Store'))
        if WINDOWS:
            for path in (stage / 'entry/codex-swarm').rglob('*'):
                check(not is_link(path), 'Unexpected directory link or symlink in release.')
                if path.is_file():
                    host_files.secure_file(path)
        plugin = stage / 'market/plugins' / PLUGIN
        save(plugin / '.codex-plugin/plugin.json', dict(
            name=PLUGIN, version=VERSION, description='Show the current local Swarm board in a read-only tab.',
            interface=dict(displayName='Swarm · 蜂巢', shortDescription='View assignments, messages, replay and usage.')))
        router = [str(RELEASE / 'sidebar-router.mjs')]
        if WINDOWS:
            python = Path(sys.executable).resolve(strict=True)
            check(python.is_absolute() and python.suffix.lower() == '.exe', 'Use an absolute Python executable.')
            router.extend(['--host-python', str(python)])
        save(plugin / '.mcp.json', dict(mcpServers={SERVER: dict(command=str(node), args=router)}))
        save(stage / 'market/.agents/plugins/marketplace.json', dict(
            name=MARKET, interface=dict(displayName='Swarm'),
            plugins=[dict(name=PLUGIN, source=dict(source='local', path='./plugins/' + PLUGIN),
                          policy=dict(installation='AVAILABLE', authentication='ON_INSTALL'), category='Developer Tools')]))
        sources = {stage / 'switch.py': Path(__file__),
                   stage / 'sidebar-router.mjs': Path(__file__).with_name('sidebar-router.mjs')}
        if WINDOWS:
            sources[stage / 'host_files.py'] = FILES_HELPER
        for destination, original in sources.items():
            shutil.copyfile(original, destination)
            if WINDOWS:
                host_files.secure_file(destination)
        if not WINDOWS:
            # copytree preserves source permissions, including group write.
            for item in stage.rglob('*'):
                check(not item.is_symlink(), 'Unexpected symlink in release.')
                item.chmod(0o700 if item.is_dir() or item.stat().st_mode & 0o100 else 0o600)
        files = hashes(stage)
        runtime = probe(stage)
        save(stage / 'manifest.json', dict(bridge=1, config=str(CONFIG), files=files, runtime=runtime))
        check(not os.path.lexists(RELEASE), 'Installation directory changed.')
        rename_file(stage, RELEASE)


def release(version):
    check(isinstance(version, str) and re.fullmatch(r'3\.\d+\.\d+', version), 'Invalid local version.')
    return BASE / 'releases' / ('v' + version)


def read(file):
    if WINDOWS:
        host_files.require_private(file, writable_only=True)
    else:
        check(file.is_file() and file.resolve() == file and file.stat().st_uid == os.getuid()
              and not file.stat().st_mode & 0o022, 'Untrusted file: '+str(file))
    return json.loads(file.read_bytes())


def probe(root):
    server = read(root/'market/plugins'/PLUGIN/'.mcp.json')['mcpServers'][SERVER]
    node = server['command']
    check(Path(node).is_absolute() and Path(node).is_file(), 'Missing Node runtime.')
    result = subprocess.check_output([node, str(root/'sidebar-router.mjs'), *server['args'][1:], '--probe'],
                                     cwd=BASE, timeout=15, text=True)
    return json.loads(result)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(version, index):
    root = release(version)
    file = root/'manifest.json'
    manifest = read(file)
    known = index['releases'].get(version)
    fingerprint = digest(file)
    check(not known or known['digest'] == fingerprint, 'Installed manifest changed.')
    if version == LEGACY and 'entry' in manifest:
        # Early local 3.1.3 installations had separate skill and marketplace lists.
        check(hashes(root/'entry/codex-swarm') == manifest['entry'] and
              hashes(root/'market') == manifest['market'] and digest(root/'switch.py') == manifest['switch'],
              'Custom 3.1.3 installation changed.')
    else:
        check(manifest.get('config') == str(CONFIG) and hashes(root) == manifest.get('files'),
              'Different, incomplete or modified release.')
        check(version == LEGACY or manifest.get('bridge') == 1, 'Unsupported sidebar protocol.')
    if version == LEGACY:
        skill = root/'entry/codex-swarm'
        h = hashlib.sha256()
        names = sorted(p.name for p in (skill/'scripts').iterdir() if p.suffix in ('.mjs','.cjs','.js','.py'))
        for name in ['../package.json', *names]:
            h.update(name.encode()+b'\0'+(skill/'scripts'/name).read_bytes()+b'\0')
        check(h.hexdigest() == LEGACY_CORE, 'Unrecognized 3.1.3 build.')
        runtime = dict(version=LEGACY,channel='release',engineBuild=6,protocol=3,coreId=LEGACY_CORE)
    else:
        runtime = probe(root)
    check('runtime' not in manifest or manifest['runtime'] == runtime, 'Release manifest identity changed.')
    check(not known or known['runtime']==runtime, 'Runtime identity changed.')
    return dict(digest=fingerprint, runtime=runtime)


def registry():
    if not os.path.lexists(INDEX):
        return dict(format=1, config=str(CONFIG), releases={})
    result = read(INDEX)
    check(isinstance(result, dict) and result.get('format') == 1 and result.get('config') == str(CONFIG)
          and isinstance(result.get('releases'), dict), 'Different or invalid desktop installation.')
    return result


def rename_file(src, dst, *, replace=False):
    move = src.replace if replace else src.rename
    for attempt in range(6):
        try:
            return move(dst)
        except OSError as exc:
            if not WINDOWS or getattr(exc, 'winerror', None) not in (5, 32, 33) or attempt == 5:
                raise
            time.sleep(0.01 * 2**attempt)


def store(index):
    temp=BASE/('.index-'+uuid.uuid4().hex)
    try:
        save(temp,index)
        rename_file(temp, INDEX, replace=True)
    finally:
        temp.unlink(missing_ok=True)


def current():
    if not os.path.lexists(LINK):
        return None
    check(is_link(LINK), 'Existing skill at '+str(LINK)+'. Keep the original files.')
    target=LINK.resolve(strict=True)
    version=target.parent.parent.name[1:]
    check(target==release(version)/'entry/codex-swarm' and (WINDOWS or os.readlink(LINK)==str(target)),
          'Existing skill is not a managed Swarm release.')
    return version


def select(old,new):
    check(current()==old, 'Active skill changed during installation.')
    if new is None:
        unlink_directory(LINK)
        return
    LINK.parent.mkdir(parents=True,exist_ok=True)
    tmp=LINK.with_name('.codex-swarm-'+uuid.uuid4().hex)
    destination=release(new)/'entry/codex-swarm'
    try:
        link_directory(tmp, destination)
        check(is_link(tmp) and tmp.resolve(strict=True)==destination, 'Could not verify new skill link.')
        check(current()==old, 'Active skill changed during installation.')
        if WINDOWS and old:
            # Windows cannot replace an existing directory junction with a rename.
            prior=LINK.with_name('.codex-swarm-'+uuid.uuid4().hex)
            rename_file(LINK, prior)
            try:
                rename_file(tmp, LINK)
            except BaseException:
                rename_file(prior, LINK)
                raise
            unlink_directory(prior)
        else:
            rename_file(tmp, LINK)
    finally:
        if is_link(tmp) and tmp.resolve()==destination:
            unlink_directory(tmp)


def source():
    item=settings().get('marketplaces',{}).get(MARKET)
    if item is None:
        return None
    check(item.get('source_type')=='local', 'Unexpected marketplace type.')
    raw = item.get('source')
    check(isinstance(raw, str) and raw, 'config.toml 中的本机市场路径必须是非空字符串')
    path = Path(raw)
    # Codex can store a local drive path with the Windows extended-length prefix.
    # Keep the exact expected path comparison and reject unrelated registrations.
    if WINDOWS and raw.startswith('\\\\?\\') and re.match(r'^[a-zA-Z]:\\', raw[4:]):
        local = Path(raw[4:])
        if (local.is_relative_to(BASE) and '..' not in local.parts
                and local.is_dir() and local.samefile(path)):
            return local
    return path


def market(anchor):
    return release(anchor)/'market' if anchor else None


def verify_plugin(anchor):
    folder=market(anchor)
    check(source()==folder and settings().get('plugins',{}).get(IDENT,{}).get('enabled') is True,
          'Unexpected marketplace or disabled plugin.')
    expected=read(folder/'plugins'/PLUGIN/'.mcp.json')['mcpServers'][SERVER]
    server=json.loads(cli('mcp','get',SERVER,'--json'))
    check(server['enabled'] and all(server['transport'].get(k)==v for k,v in expected.items()),
          'Different MCP server registered with this name.')


def register(old,new):
    # Official CLI only. Keep the enabled flag and the old release during migration.
    if old==new:
        return
    check(source()==market(old),'Marketplace changed during switch.')
    if old:
        if not new and IDENT in settings().get('plugins',{}):
            cli('plugin','remove',IDENT,'--json')
        cli('plugin','marketplace','remove',MARKET,'--json')
    if new:
        cli('plugin','marketplace','add',str(market(new)),'--json')
        check(source()==market(new),'Unexpected marketplace after activation.')
        cli('plugin','add',IDENT,'--json')
        verify_plugin(new)


def activate(action):
    old=current()
    index=registry()
    original=json.loads(json.dumps(index))
    previous_index=INDEX.exists()
    check(SERVER not in settings().get('mcp_servers',{}), 'Server name is in use.')
    if old:
        check(old==LEGACY or old in index['releases'], 'Unrecognized installed skill.')
        entry=verify(old,index)
        index['releases'].setdefault(old,entry)
        anchor=LEGACY if old==LEGACY else index['anchor']
        if anchor!=old:
            verify(anchor,index)
        verify_plugin(anchor)
    else:
        check(action=='install' and source() is None and IDENT not in settings().get('plugins',{}),
              'Inactive installation or existing plugin registration.')
        anchor=None
    if action=='check' or (action=='install' and old==VERSION):
        check(old==VERSION, 'This release is not active.')
        print('codex-swarm',old,'· verified sidebar via',anchor)
        return
    if action=='uninstall':
        check(old==VERSION,'Only the active release can be deactivated.')
        target=None
    elif action=='rollback':
        check(old==VERSION,'Only the active release can be rolled back.')
        target=index['releases'][old].get('previous')
        check(target and target in index['releases'],'No verified previous release.')
        verify(target,index)
    else:
        target=VERSION
        if not os.path.lexists(RELEASE):
            stage_release()
        info=verify(target,index)
        if SOURCE.is_dir() and SOURCE.resolve()!=ENTRY:
            check(hashes(SOURCE, installed=False)==hashes(ENTRY),'Version already exists with different contents.')
        index['releases'][target]=dict(**info,previous=old)
    new_anchor=None if not target else LEGACY if target==LEGACY else (
        anchor if anchor and anchor!=LEGACY else target)
    index['anchor']=new_anchor
    try:
        store(index)
        register(anchor,new_anchor)
        select(old,target)
        if target:
            verify_plugin(new_anchor)
            check(current()==target,'Activation did not persist.')
            output=subprocess.check_output([sys.executable,'-IB',str(LINK/'scripts/swarm.py'),'--version'],
                                           cwd=BASE,timeout=10,text=True)
            check(output.strip()=='codex-swarm '+target,'CLI version did not switch.')
    except BaseException:
        if current()==target:
            select(target,old)
        if anchor!=new_anchor:
            actual=source()
            check(actual in (None,market(anchor),market(new_anchor)),'Unexpected marketplace. Inspect before retrying.')
            if actual!=market(anchor):
                register(new_anchor if actual else None,anchor)
            elif anchor:
                cli('plugin','add',IDENT,'--json')
        if previous_index:
            store(original)
        else:
            INDEX.unlink(missing_ok=True)
        raise
    print('codex-swarm',old,'->',target,'· sidebar entry',new_anchor,'· no global reload')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['install', 'check', 'uninstall', 'rollback'])
    action = parser.parse_args().action
    check(sys.platform in ('darwin', 'win32', 'linux'), standalone_hint())
    check(CONFIG.is_file() and not is_link(CONFIG),
          'Open Codex once to create a regular config.toml. ' + standalone_hint())
    settings()  # Reject malformed tables before creating a lock or contacting the CLI.
    desktop_cli()
    readonly = action == 'check'
    if not readonly and not os.path.lexists(BASE):
        try:
            new_private_directory(BASE)
        except FileExistsError:
            pass  # A simultaneous fresh install created it. Verify before use.
    if WINDOWS:
        host_files.require_private(BASE, directory=True, writable_only=True)
        with host_files.lock_file(BASE / 'rollout.lock', readonly=readonly, create=not readonly):
            activate(action)
        return
    import fcntl
    check(BASE.resolve() == BASE and BASE.stat().st_uid == os.getuid(), 'Unexpected install location.')
    flags = os.O_RDONLY if readonly else os.O_CREAT | os.O_RDWR
    fd = os.open(BASE / 'rollout.lock', flags | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'rb' if readonly else 'r+') as lock:
        fcntl.flock(lock, fcntl.LOCK_SH if readonly else fcntl.LOCK_EX)
        activate(action)

if __name__ == '__main__':
    if WINDOWS:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        hint = '\n' + standalone_hint() if sys.platform in ('win32', 'linux') and standalone_hint() not in str(error) else ''
        raise SystemExit(str(error) + hint)
