"""Exercise the isolated read-only CLI and stdin/stdout sidebar on macOS, Linux and Windows."""
import concurrent.futures
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.parse import unquote
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'scripts' / 'swarm.py'
SIDEBAR = ROOT / 'skills' / 'codex-swarm' / 'scripts' / 'sidebar.mjs'
RESULT = '交付核对完成 <script>示例</script> & 结果'


class PortableFlow(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='蜂巢 # ')
        self.addCleanup(temporary.cleanup)
        scratch = Path(temporary.name).resolve()
        self.workspace = scratch / '工作区 空格'
        self.home = scratch / '会话记录 空格'
        cache = scratch / '临时文件 空格'
        for folder in (self.workspace, self.home, cache):
            folder.mkdir()
        self.owner, self.child, self.other = (str(uuid4()) for _ in range(3))
        self.node = shutil.which('node')
        self.assertIsNotNone(self.node, 'The portable flow requires Node on PATH')
        self.env = {
            key: os.environ[key]
            for key in ('PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC')
            if key in os.environ
        }
        self.env.update(
            HOME=str(self.home), USERPROFILE=str(self.home),
            APPDATA=str(cache), LOCALAPPDATA=str(cache), XDG_CACHE_HOME=str(cache),
            TMPDIR=str(cache), TMP=str(cache), TEMP=str(cache),
            CODEX_HOME=str(self.home), CODEX_THREAD_ID=self.owner,
            SWARM_HOST_PYTHON=sys.executable, GIT_CONFIG_NOSYSTEM='1', GIT_CEILING_DIRECTORIES=str(scratch),
        )
        self.plan = self.workspace / '工作 计划.json'
        self.plan.write_text(json.dumps({
            'goal': '合成计划：验证只读交付',
            'parallelLimit': 2,
            'turnBudget': 3,
            'tasks': [{
                'id': 'reader', 'title': '中文岗位', 'instruction': '读取合成记录',
                'dependencies': [],
            }],
        }, ensure_ascii=False), encoding='utf-8')

    def cli_process(self, *args, thread=None, pipe=None):
        env = dict(self.env, CODEX_THREAD_ID=thread or self.owner)
        return subprocess.run(
            [sys.executable, '-IB', str(CLI), '--workspace', str(self.workspace), *map(str, args)],
            cwd=self.workspace, env=env, input=pipe, stdin=subprocess.DEVNULL if pipe is None else None,
            capture_output=True, encoding='utf-8', timeout=60,
        )

    def cli(self, *args, thread=None):
        result = self.cli_process(*args, thread=thread)
        self.assertEqual(result.returncode, 0, f'{args}: {result.stderr}\n{result.stdout}')
        return json.loads(result.stdout)

    def command(self, run, op, **fields):
        return '--run', run, '--command', json.dumps(
            dict(op=op, id='reader', **fields), ensure_ascii=False,
        )

    def marker(self, run, links):
        marker = Path(links['board_path'])
        self.assertEqual(marker, run / f'Swarm-{run.name}.swarmboard')
        self.check_link(links['open_board'], marker)
        content = marker.read_text(encoding='utf-8')
        self.assertNotIn(b'\r', marker.read_bytes())
        self.assertIn(run.name, content)
        self.assertNotIn(self.owner, content)
        self.check_private_file(marker)
        return marker

    def check_link(self, link, target):
        match = re.fullmatch(r'\[[^\]]+\]\((.+)\)', link)
        self.assertIsNotNone(match, link)
        self.assertIn('%20', match[1])
        if os.name == 'nt':
            self.assertEqual(match[1], target.as_uri())
        else:
            self.assertEqual(Path(unquote(match[1])), target)

    def check_private_file(self, file):
        self.assertTrue(file.is_file())
        self.assertEqual(file.resolve(), file)
        if os.name == 'posix':
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)

    def append_event(self, trace, payload, type_='event_msg'):
        with trace.open('a', encoding='utf-8', newline='\n') as stream:
            row = dict(timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                       type=type_, payload=payload)
            stream.write(json.dumps(row, ensure_ascii=False) + '\n')

    @contextlib.contextmanager
    def sidebar(self):
        responses = queue.Queue()
        with tempfile.TemporaryFile(mode='w+b', dir=self.workspace) as errors:
            process = subprocess.Popen(
                [self.node, str(SIDEBAR)], cwd=self.workspace, env=self.env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors,
                encoding='utf-8', text=True,
            )

            def read_responses():
                try:
                    for line in process.stdout:
                        responses.put(line)
                finally:
                    responses.put(None)

            reader = threading.Thread(target=read_responses, daemon=True)
            reader.start()
            request_id = 0

            def request(method, params):
                nonlocal request_id
                request_id += 1
                packet = dict(jsonrpc='2.0', id=request_id, method=method, params=params)
                process.stdin.write(json.dumps(packet, ensure_ascii=False) + '\n')
                process.stdin.flush()
                try:
                    line = responses.get(timeout=45)
                except queue.Empty:
                    self.fail(f'Sidebar did not answer {method} within 45 seconds')
                if line is None:
                    errors.seek(0)
                    self.fail(f'Sidebar closed its output during {method}: {errors.read().decode("utf-8")}')
                response = json.loads(line)
                self.assertEqual((response['jsonrpc'], response['id']), ('2.0', request_id))
                self.assertNotIn('error', response)
                return response['result']

            def call(name, arguments, *, thread=None, marker=None):
                meta = {'threadId': thread or self.owner}
                if marker is not None:
                    meta['openai/resource'] = {'path': str(marker)}
                response = request('tools/call', dict(name=name, arguments=arguments, _meta=meta))
                return response['structuredContent']

            try:
                request('initialize', {'protocolVersion': '2025-11-25'})
                yield call
            finally:
                try:
                    process.stdin.close()
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
                finally:
                    reader.join(timeout=5)
                    process.stdout.close()

    def test_wrong_owner_and_corrupt_binding(self):
        first = Path(self.cli('--plan', self.plan)['run'])
        other = Path(self.cli('--plan', self.plan, thread=self.other)['run'])
        pointer = first.parent / ('.chat-' + hashlib.sha256(self.owner.encode()).hexdigest())
        for invalid in (other.name, '../' + other.name, 'C:other'):
            pointer.write_bytes(invalid.encode('ascii'))
            attempt = self.cli_process('--chat-status')
            self.assertNotEqual(attempt.returncode, 0)
            self.assertFalse(attempt.stdout.strip())
        self.assertEqual(self.cli('--chat-status', thread=self.other)['tasks'][0]['id'], 'reader')

    def test_utf8_commands_and_conflicting_arguments(self):
        self.plan.write_bytes(b'\xef\xbb\xbf' + self.plan.read_bytes())
        run = Path(self.cli('--plan', self.plan)['run'])
        target = self.workspace / '操作 指令.json'
        target.write_text('{"op":"pause","value":true}', encoding='utf-8-sig')
        self.cli('--run', run, '--command-file', target)
        self.assertTrue(self.cli('--status', run)['paused'])
        before = (run / 'state.json').read_bytes()
        for text in ['', '{"op":"pause","op":"assign","value":false}', '[]']:
            target.write_text(text, encoding='utf-8')
            self.assertNotEqual(self.cli_process('--run', run, '--command-file', target).returncode, 0)
        self.assertNotEqual(self.cli_process('--run', run, '--command-file', target, '--command', '{}').returncode, 0)
        self.assertEqual((run / 'state.json').read_bytes(), before)

    def test_command_stdin_is_single_utf8_operation(self):
        run = Path(self.cli('--plan', self.plan)['run'])
        args = ('--run', run, '--command-stdin')
        valid = '\ufeff{"op":"pause","value":true}\r\n'
        result = self.cli_process(*args, pipe=valid)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.cli('--status', run)['paused'])
        before = (run / 'state.json').read_bytes()
        for data in ('', ' ', '[]', '{"op":"pause","op":"list"}', '{}\n{}', ' '*1048577):
            self.assertNotEqual(self.cli_process(*args, pipe=data).returncode, 0)
        for conflict in (('--command', '{}'), ('--command-file', self.plan), ('--sidebar-status',)):
            self.assertNotEqual(self.cli_process(*args, *conflict, pipe=valid).returncode, 0)
        self.assertNotEqual(self.cli_process(*args, thread=self.other, pipe=valid).returncode, 0)
        self.assertEqual((run / 'state.json').read_bytes(), before)

    def prepare_read_only_flow(self):
        created = self.cli('--plan', self.plan)
        self.assertEqual(created['panel'], 'sidebar')
        run = Path(created['run'])
        state_file = run / 'state.json'
        board = self.marker(run, created)
        self.assertEqual(self.cli('--chat-status')['goal'], '合成计划：验证只读交付')
        self.assertEqual(self.cli('--chat-status', thread=self.other), {'run': None})
        denied = self.cli_process('--run', run, '--replay')
        self.assertNotEqual(denied.returncode, 0)

        start = threading.Barrier(2)

        def assign():
            start.wait(timeout=10)
            return self.cli_process(*self.command(run, 'assign'))

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as workers:
            requests = [workers.submit(assign) for _ in range(2)]
            attempts = [request.result() for request in requests]
        successful = [result for result in attempts if result.returncode == 0]
        self.assertEqual(len(successful), 1, attempts)
        lease = json.loads(successful[0].stdout)
        self.assertEqual(lease['tool'], 'spawn_agent')
        assignment = json.loads(lease['args']['message'])
        self.assertEqual(assignment['join']['nonce'], lease['nonce'])
        self.assertTrue(Path(assignment['python']).samefile(sys.executable))
        if os.name == 'nt':
            self.assertIn('--command-file', assignment['protocol'])
            self.assertIn('--command-stdin', assignment['protocol'])
        starting = self.cli('--status', run)
        self.assertEqual(starting['turnsUsed'], 1)
        self.assertEqual(starting['tasks'][0]['status'], 'starting')

        session = self.home / 'sessions' / datetime.date.today().strftime('%Y/%m/%d')
        session.mkdir(parents=True)
        trace = session / f'rollout-synthetic-{self.child}.jsonl'
        self.append_event(trace, dict(id=self.child, parent_thread_id=self.owner,
                                     agent_path='/root/' + lease['args']['task_name']), 'session_meta')
        self.append_event(trace, dict(type='task_started', turn_id='synthetic-turn'))
        def submit(operation):
            result = self.cli_process('--run', run, '--command-stdin', thread=self.child,
                                      pipe=json.dumps(operation, ensure_ascii=False) + '\n')
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)

        joined = submit(assignment['join'])
        self.assertEqual(joined['joined'], 'reader')
        submit(dict(op='deliver', id='reader', text=RESULT))
        before_end = state_file.read_bytes()
        self.append_event(trace, dict(type='task_complete', turn_id='synthetic-turn'))
        self.assertEqual(self.cli('--status', run)['tasks'][0]['status'], 'running')
        self.assertEqual(state_file.read_bytes(), before_end)
        return run, board, lease

    def test_late_panel_ack_preserves_native_link(self):
        run, board, _ = self.prepare_read_only_flow()
        with self.sidebar() as call, concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            self.assertEqual(call('open_hive', {})['status'], 'requested')
            args = dict(mount='e'*24, expanded=True, key='', seen=0)
            first = call('read_hive', args)
            args.update(key=first['key'], seen=first['view']['version'])
            self.assertEqual(call('read_hive', args)['status'], 'same')
            collected = pool.submit(self.cli, '--run', run)
            for _ in range(100):
                if self.cli('--status', run)['tasks'][0]['status'] == 'done':
                    break
                time.sleep(.05)
            else:
                self.fail('Final state was not saved while the panel was open')
            final = call('read_hive', args)
            self.assertEqual(final['view']['tasks'][0]['status'], 'done')
            # Paint is only acknowledged by a later poll, after the CLI saved state.
            time.sleep(.7)
            self.assertFalse(collected.done())
            args.update(seen=final['view']['version'])
            self.assertEqual(call('read_hive', args)['status'], 'same')
            result = collected.result(timeout=5)
            self.check_link(result['open_board'], board)
            self.assertNotIn('open_replay', result)
            self.assertEqual(list(run.glob('*.html')), [])

    def test_read_only_flow(self):
        run, board, lease = self.prepare_read_only_flow()
        state_file = run / 'state.json'
        finished = self.cli('--run', run)
        self.assertEqual(finished['tasks'][0]['status'], 'done')
        self.assertEqual(finished['tasks'][0]['result'], RESULT)
        self.assertTrue(finished['viewOnly'])
        version = finished['version']
        self.assertEqual(self.cli('--run', run)['version'], version)
        self.assertEqual(self.cli('--chat-status')['version'], version)

        latest = self.cli('--plan', self.plan)
        latest_run = Path(latest['run'])
        latest_board = self.marker(latest_run, latest)
        history = self.cli('--history')['runs']
        self.assertEqual({row['id'] for row in history}, {run.name, latest_run.name})
        saved = state_file.read_bytes()

        def panel_options(mount, **fields):
            return {'mount': mount * 24, 'expanded': True, 'seen': 0, 'key': '', **fields}

        with self.sidebar() as call:
            self.assertEqual(call('open_hive', {'run': run.name}, thread=self.other)['status'], 'unavailable')
            self.assertEqual(call('open_hive', {'run': run.name})['status'], 'requested')
            shown = call('read_hive', panel_options('a'))
            self.assertEqual(shown['status'], 'ready')
            self.assertEqual(shown['view'], self.cli('--status', run))
            self.assertIsNone(self.cli('--run', run, '--sidebar-status')['rendered'])
            self.assertEqual(call('open_hive', {})['status'], 'requested')
            latest_view = call('read_hive', panel_options('b'))
            self.assertEqual(latest_view['status'], 'ready')
            self.assertNotEqual(latest_view['key'], shown['key'])
            self.assertEqual(call('read_hive', panel_options('a', key=shown['key'], seen=version))['status'], 'same')

        receipt = self.cli('--run', run, '--sidebar-status')
        self.assertEqual((receipt['rendered'], receipt['done'], receipt['updates']), (version, 1, 1))
        self.assertTrue(receipt['expanded'])
        self.assertIsNone(self.cli('--run', run, '--link-status')['rendered'])
        self.assertIsNone(self.cli('--run', latest_run, '--sidebar-status')['rendered'])
        self.assertEqual(self.cli('--chat-status')['open_board'], latest['open_board'])

        with self.sidebar() as call:
            self.assertEqual(call('open_hive', {'run': run.name})['status'], 'requested')
            reopened = call('read_hive', panel_options('c'))
            self.assertEqual(reopened['key'], shown['key'])
            self.assertEqual(reopened['view']['version'], version)
            self.assertEqual(call('view_board', {'file': {
                'name': board.name, 'resourceUri': 'host-resource://synthetic',
            }})['status'], 'requested')
            file_options = panel_options('d', board=board.name)
            self.assertEqual(call('read_hive', file_options, marker=latest_board)['status'], 'unavailable')
            self.assertEqual(call('read_hive', file_options, marker=board, thread=self.other)['status'], 'unavailable')
            linked = call('read_hive', file_options, marker=board)
            self.assertEqual(linked['status'], 'ready')
            self.assertEqual(linked['key'], shown['key'])
            self.assertEqual(call('read_hive', dict(file_options, key=linked['key'], seen=version),
                                  marker=board)['status'], 'same')

        receipt = self.cli('--run', run, '--link-status')
        self.assertEqual((receipt['rendered'], receipt['first'], receipt['updates']), (version, version, 1))
        self.assertTrue(receipt['expanded'])
        self.assertIsNone(self.cli('--run', latest_run, '--link-status')['rendered'])
        forbidden = self.cli_process('--run', run, '--replay', thread=self.other)
        self.assertNotEqual(forbidden.returncode, 0)

        exported = self.cli('--run', run, '--replay')
        self.assertIn('replay_path', exported, exported)
        replay = Path(exported['replay_path'])
        self.assertEqual(replay.parent, run)
        self.check_private_file(replay)
        self.check_link(exported['open_replay'], replay)
        self.check_link(exported['native_board'], board)
        html = replay.read_text(encoding='utf-8')
        self.assertIn("connect-src 'none'", html)
        for private in (self.owner, self.child, lease['nonce'], str(self.workspace), 'window.swarmBridge=', RESULT):
            self.assertNotIn(private, html)
        embedded = re.search(r'<script type="application/json" id="saved-view">([^<]+)</script>', html)
        self.assertIsNotNone(embedded, 'Replay is missing the public saved view')
        self.assertEqual(json.loads(embedded[1])['tasks'][0]['result'], RESULT)
        self.assertEqual(self.cli('--run', run, '--replay')['replay_path'], str(replay))
        self.assertEqual(list(run.glob('*.html')), [replay])
        self.assertEqual(state_file.read_bytes(), saved)
        self.assertFalse(list(run.glob('.replay-*')))
        replay.write_bytes(b'changed by another process')
        rejected = self.cli('--run', run, '--replay')
        self.assertIn('replay_error', rejected)
        self.assertNotIn('open_replay', rejected)
        self.assertEqual(replay.read_bytes(), b'changed by another process')
        self.assertEqual(state_file.read_bytes(), saved)

    def test_write_gate(self):
        status = self.cli('--check-isolation')
        self.assertIsInstance(status['available'], bool)
        self.assertFalse(self.cli('--history')['runs'])
        denied = self.cli_process('--plan', self.plan, '--write')
        self.assertNotEqual(denied.returncode, 0)
        self.assertFalse(self.cli('--history')['runs'])
        preview = self.cli('--explain-route', '--strategy', 'swarm', '--write')
        self.assertFalse(preview['ready'])  # no Git baseline in this temporary directory
        self.assertIn('Git' if status['available'] else '隔离', preview['blocker'])
        self.assertNotEqual(self.cli_process('--check-isolation','--write').returncode, 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
