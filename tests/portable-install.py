"""Run with Python 3.11+ and Node.js 22 on PATH. No real Codex CLI or account."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]


class PortableInstall(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='蜂巢 portable ')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()

    def test_standalone_repeat_and_protect_existing_skill(self):
        def install(folder):
            return subprocess.run([sys.executable, '-IB', ROOT / 'install.py', 'codex', '--skills-dir', folder],
                                  capture_output=True, encoding='utf-8', timeout=30)

        parent = self.root / 'local skills'
        for _ in range(2):
            result = install(parent)
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((parent / 'codex-swarm').resolve(), ROOT / 'skills/codex-swarm')

        other = self.root / 'existing skills'
        entry = other / 'codex-swarm'
        entry.mkdir(parents=True)
        notes = entry / 'SKILL.md'
        notes.write_text('local skill', encoding='utf-8')
        result = install(other)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(notes.read_text(encoding='utf-8'), 'local skill')

    def test_v355_sharing_violation_retries_same_file_only(self):
        from unittest.mock import Mock
        move = runpy.run_path(str(ROOT/'scripts/sidebar_install.py'))['rename_file']
        move.__globals__['WINDOWS'] = True
        source, target = Mock(), self.root/'index.json'
        error = PermissionError('locked')
        error.winerror = 32
        with patch('time.sleep'):
            source.replace.side_effect = [error, None]
            move(source, target, replace=True)
            self.assertEqual(source.replace.call_count, 2)
            source.rename.side_effect = error
            with self.assertRaises(PermissionError):
                move(source, target)
            self.assertEqual(source.rename.call_count, 6)
            error.winerror = 2
            with self.assertRaises(PermissionError):
                move(source, target)
            self.assertEqual(source.rename.call_count, 7)

    def test_sidebar_registration_failure_recovery_and_rollback(self):
        if os.name == 'posix':
            self.addCleanup(os.umask, os.umask(0o002))
        home = self.root / 'fake user'
        config = home / '.codex/config.toml'
        config.parent.mkdir(parents=True)
        env = dict(HOME=str(home), USERPROFILE=str(home), CODEX_HOME=str(config.parent))
        installer = ROOT / 'scripts/sidebar_install.py'
        anchor = None
        enabled = False
        reject_add = True

        def write_config():
            text = '[analytics]\nenabled=false\n'
            if anchor is not None:
                # Exercise the extended paths written by Codex on Windows.
                source = ('\\\\?\\' if os.name == 'nt' and not enabled else '') + str(anchor)
                text += ('[marketplaces.swarm-local-31]\nsource_type="local"\n'
                         f'source={json.dumps(source)}\n')
            if enabled:
                text += '[plugins."swarm-sidebar@swarm-local-31"]\nenabled=true\n'
            config.write_text(text, encoding='utf-8')

        def fake_cli(*args):
            nonlocal anchor, enabled, reject_add
            match args[:2]:
                case ('plugin', 'marketplace'):
                    anchor = Path(args[3]) if args[2] == 'add' else None
                case ('plugin', 'add'):
                    if reject_add:
                        reject_add = False
                        raise ValueError('simulated plugin rejection')
                    enabled = True
                case ('plugin', 'remove'):
                    enabled = False
                case ('mcp', 'get'):
                    spec = json.loads((anchor / 'plugins/swarm-sidebar/.mcp.json').read_bytes())
                    return json.dumps(dict(enabled=enabled, transport=spec['mcpServers']['swarm_sidebar']))
                case _:
                    self.fail(str(args))
            write_config()
            return '{}'

        def run(path, action):
            with patch.dict(os.environ, env), patch.object(sys, 'argv', [str(path), action]):
                module = runpy.run_path(str(path))
                main = module['main']
                with patch.dict(main.__globals__, {'cli': fake_cli, 'desktop_cli': lambda: sys.executable}):
                    main()
                return module

        write_config()
        with self.assertRaisesRegex(ValueError, 'simulated plugin rejection'):
            run(installer, 'install')
        self.assertIsNone(anchor)
        self.assertFalse((home / '.agents/skills/codex-swarm').exists())
        self.assertEqual(config.read_text(encoding='utf-8'), '[analytics]\nenabled=false\n')

        frozen = run(installer, 'install')
        run(installer, 'check')
        installed = frozen['RELEASE']
        runtime = json.loads((installed/'manifest.json').read_bytes())['runtime']
        self.assertEqual(runtime, json.loads(frozen['INDEX'].read_bytes())['releases'][frozen['VERSION']]['runtime'])
        if os.name == 'posix':
            self.assertEqual(frozen['INDEX'].stat().st_mode & 0o777, 0o600)
            for item in installed.rglob('*'):
                self.assertFalse(item.stat().st_mode & 0o022, item)
        saved = config.read_bytes()
        registry_before = frozen['INDEX'].read_bytes()
        try:
            for name, key in [('marketplaces','swarm-local-31'), ('plugins','swarm-sidebar@swarm-local-31'),
                              ('mcp_servers','swarm_sidebar')]:
                for invalid in (f'{name}=42', f'{name}="oops"', f'[{name}]\n"{key}"=[]'):
                    config.write_text(invalid+'\n', encoding='utf-8')
                    result = subprocess.run([sys.executable, '-IB', installed/'switch.py', 'check'],
                        cwd=self.root, env={**os.environ,**env,'SWARM_CODEX_CLI':sys.executable},
                        capture_output=True, encoding='utf-8', timeout=20)
                    self.assertEqual(result.returncode, 1, result)
                    self.assertIn(name, result.stderr)
                    self.assertIn('TOML 表', result.stderr)
                    self.assertNotRegex(result.stderr, 'AttributeError|TypeError|Traceback')
                    self.assertEqual(registry_before, frozen['INDEX'].read_bytes())
                    self.assertEqual(frozen['LINK'].resolve(), installed/'entry/codex-swarm')
        finally:
            config.write_bytes(saved)
        if os.name == 'nt':
            saved = config.read_bytes()
            try:
                unrelated = self.root / 'other marketplace'
                unrelated.mkdir()
                config.write_text(config.read_text(encoding='utf-8').replace(
                    json.dumps(str(anchor)), json.dumps('\\\\?\\' + str(unrelated))
                ), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'Unexpected marketplace'):
                    run(installer, 'check')
            finally:
                config.write_bytes(saved)
        route = json.loads((anchor / 'plugins/swarm-sidebar/.mcp.json').read_bytes())['mcpServers']['swarm_sidebar']
        if os.name == 'nt':
            self.assertEqual(route['args'][1:], ['--host-python', str(Path(sys.executable).resolve())])

        def assert_route(version):
            request = dict(jsonrpc='2.0', id=1, method='resources/read',
                           params=dict(uri='ui://codex-swarm/board-3-1-3.html'))
            result = subprocess.run([route['command'], *route['args']], cwd=self.root,
                                    input=json.dumps(request) + '\n', encoding='utf-8',
                                    capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            resource = json.loads(result.stdout)['result']['contents'][0]
            self.assertIn(f'data-swarm-release="{version}"', resource['text'])

        assert_route(frozen['VERSION'])

        for command in ([route['command'], *route['args']],
                        [route['command'], str(installed/'entry/codex-swarm/scripts/sidebar.mjs')]):
            req = '{"jsonrpc":"2.0","id":9,"method":"tools/list","params":null}'
            raw = subprocess.check_output(command, input='{\n'+req+'\n', cwd=self.root,
                                          encoding='utf-8', timeout=30)
            self.assertEqual([json.loads(line)['error']['code'] for line in raw.splitlines()],
                             [-32700, -32602])
        index = frozen['INDEX']
        saved = index.read_bytes()
        try:
            index.write_bytes(b'[]')
            with self.assertRaises(ValueError):
                run(installer, 'check')
        finally:
            index.write_bytes(saved)
        if os.name == 'posix':
            link = frozen['LINK']
            original_target = link.readlink()
            link.unlink()
            try:
                link.symlink_to('/')
                with self.assertRaises(ValueError):
                    run(installer, 'check')
            finally:
                link.unlink()
                link.symlink_to(original_target)

        source = self.root / 'updated release'
        shutil.copytree(ROOT / 'scripts', source / 'scripts')
        shutil.copytree(ROOT / 'skills', source / 'skills')
        updated = source / 'scripts/sidebar_install.py'
        version = '3.99.1'
        original = frozen['VERSION']
        updated.write_text(updated.read_text(encoding='utf-8').replace(
            f"VERSION = '{original}'", f"VERSION = '{version}'"), encoding='utf-8')
        package = source / 'skills/codex-swarm/package.json'
        package.write_text(json.dumps({**json.loads(package.read_bytes()), 'version': version}), encoding='utf-8')
        next_release = run(updated, 'install')['RELEASE']
        self.assertEqual(anchor, installed / 'market')
        self.assertEqual(frozen['LINK'].resolve(), next_release / 'entry/codex-swarm')
        assert_route(version)
        run(next_release / 'switch.py', 'rollback')
        self.assertEqual(frozen['LINK'].resolve(), installed / 'entry/codex-swarm')
        assert_route(frozen['VERSION'])
        run(installed / 'switch.py', 'uninstall')
        self.assertIsNone(anchor)
        self.assertFalse(os.path.lexists(frozen['LINK']))
        self.assertTrue(installed.is_dir() and next_release.is_dir())


if __name__ == '__main__':
    unittest.main()
