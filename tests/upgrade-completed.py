"""Offline, unpacked desktop upgrade. Only accept known, checksum-pinned input packages."""
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CURRENT = json.loads((ROOT/'package.json').read_bytes())['version']
# Two distinct packages circulated under 3.5.3. Test both without editing their files.
PREVIOUS = {
    'bf0c6cbc4d27680dee5b49f72150551e33493572225b3cdf5bd17c2ff60753f8':
        ('3.5.8', '0c02c1d5d28eb86e870db1ef83111d267f319e1ec2389abed4d5cdfdaefee67a'),
    '76e4e47558c5f24d16996d0b0befb29b1251d325c5d6f971ab53457f955c85a8':
        ('3.5.7', '93225b58b644d8edca20c2ec2e8b195a5ebcb4dfca8a2962400294b4d3ae25a7'),
    '03d486ad7eb0e00f32ef11d845d002ed6eac6d5c2dc27932fa038b3bf1ce7c45':
        ('3.5.6', 'da744b0af76f1114a3003e55abb67a420373bf1a627bf67a816c40f02d34dd82'),
    '5f0bb81aee6edde7ddf1d7b91e5385917f70bb7253371aec1e7689b2baf5bf7f':
        ('3.5.5', '88460b94e3256e492f354be8d25f72c42c28b01efe41385a2caf498fd4635001'),
    'd3b4f2e4289c867e48b2c7405187b10cc9be1724e6f08312a111d697850a5dee':
        ('3.5.3', '380db5ff4e1aba930aea4efce897a55df3d42e8123e2981fe9b3789726c1a2b2'),
    '87040b70e3039a24fee7ca6f880aa47bb0570d4580ee394d36b424e1641ef45f':
        ('3.5.3', 'd4da5ef1a03eaba443dfafba98a0f13a1254e6b8f1e273d78a8bee6e3466f5b3'),
    '9c6ab0dfb0e9ba46a57037208503a38717db92b4b0b26d09b2e02e59c2cca908':
        ('3.5.4', 'fbddaca19076b091b77606dac0cda3265d0662228f0090f1e08a167de5b069ed'),
}


def upgrade(package, scratch):
    with package.open('rb') as f:
        digest = sha256(f.read()).hexdigest()
        version, core = PREVIOUS[digest]
        with zipfile.ZipFile(f) as archive:
            archive.extractall(scratch)
    assert CURRENT != version
    print(f'Testing {version} ({core}) -> {CURRENT} from ZIP {digest}', flush=True)
    old = scratch/f'codex-swarm-v{version}'
    home, project = scratch/'user', scratch/'project 中文'
    project.mkdir()
    config = home/'.codex'
    config.mkdir(parents=True)
    (config/'config.toml').write_text('[analytics]\nenabled=false\n', encoding='utf-8')
    base = home/'.local/share/codex-swarm'
    cli = home/'.agents/skills/codex-swarm/scripts/swarm.py'
    owner, worker = str(uuid4()), str(uuid4())
    env = {k: os.environ[k] for k in ('PATH','SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','SWARM_CODEX_CLI')
           if k in os.environ}
    env.update(HOME=str(home), USERPROFILE=str(home), CODEX_HOME=str(config), LANG='en_US.UTF-8',
               APPDATA=str(scratch), LOCALAPPDATA=str(scratch), TEMP=str(scratch), TMP=str(scratch),
               TMPDIR=str(scratch), SWARM_HOST_PYTHON=sys.executable)

    def invoke(*args, thread=owner, bad=False):
        result = subprocess.run([sys.executable, '-IB', *args], cwd=project,
                                env={**env, 'CODEX_THREAD_ID': thread}, capture_output=True,
                                encoding='utf-8', timeout=60)
        assert result.returncode == int(bad), (args, result.stderr[:500])
        return result.stdout

    def install(root):
        for mode in ('install','check'):
            print(invoke(root/'scripts/sidebar_install.py', mode).strip(), flush=True)

    def call(*args, **kw):
        return json.loads(invoke(cli, *args, **kw))

    def create():
        plan = project/'plan.json'
        plan.write_text(json.dumps(dict(goal='offline migration', tasks=[
            dict(id='test', title='test', instruction='sample', dependencies=[])])), encoding='utf-8')
        return Path(call('--plan', plan)['run'])

    install(old)
    run = create()
    lease = call('--run', run, '--command', '{"op":"assign","id":"test"}')
    logs = config/'sessions'/date.today().strftime('%Y/%m/%d')
    logs.mkdir(parents=True, exist_ok=True)
    trace = logs/f'rollout-synthetic-{worker}.jsonl'

    def event(kind, **payload):
        with trace.open('a', encoding='utf-8') as f:
            f.write(json.dumps(dict(type=kind, payload=payload, timestamp=datetime.now(timezone.utc).isoformat()))+'\n')

    event('session_meta', id=worker, parent_thread_id=owner, agent_path='/root/test')
    event('event_msg', type='task_started', turn_id='t')
    call('--run', run, '--command', json.dumps(json.loads(lease['args']['message'])['join']), thread=worker)
    call('--run', run, '--command', '{"op":"deliver","id":"test","text":"complete"}', thread=worker)
    event('event_msg', type='task_complete', turn_id='t')
    assert call('--run', run)['tasks'][0]['status'] == 'done'
    saved = (run/'state.json').read_bytes()
    assert json.loads(saved)['state']['runtime']['coreId'] == core
    install(ROOT)
    new = base/'releases'/('v'+CURRENT)
    assert cli.resolve() == new/'entry/codex-swarm/scripts/swarm.py'
    assert json.loads((base/'sidebar-v1.json').read_bytes())['anchor'] == version

    registry = base/'sidebar-v1.json'
    valid_index = registry.read_bytes()
    try:
        for invalid in ([], 42, {'format': 1, 'releases': {version: ['bad']}}):
            registry.write_bytes(json.dumps(invalid).encode())
            bad = subprocess.run([sys.executable, '-IB', cli, '--run', run, '--replay'], cwd=project,
                                 env={**env, 'CODEX_THREAD_ID': owner}, capture_output=True,
                                 encoding='utf-8', timeout=45)
            assert bad.returncode == 1 and '登记无效' in bad.stderr and 'Traceback' not in bad.stderr, bad
            assert (run/'state.json').read_bytes() == saved
    finally:
        registry.write_bytes(valid_index)
    print('PASS V355-3 corrupt registry stops replay before dispatch')
    assert call('--run', run, '--command', '{"op": "list", "note": "two words"}')['tool'] == 'list_agents'
    invoke(cli, '--run', run, '--command', '{"op": "invalid action"}', bad=True)
    print('PASS V355-X1 previous launcher stdout, quoted arguments and nonzero exit')

    def read(viewer, thread, board=''):
        server = json.loads((viewer/'market/plugins/swarm-sidebar/.mcp.json').read_bytes())['mcpServers']['swarm_sidebar']
        args = dict(mount=uuid4().hex[:24], expanded=True, key='', seen=0)
        if board:
            args['board'] = board
        req = dict(jsonrpc='2.0', id=1, method='tools/call',
                   params=dict(name='read_hive', arguments=args, _meta=dict(threadId=thread)))
        out = subprocess.check_output([server['command'], *server['args']], cwd=project, env=env,
                                      input=json.dumps(req)+'\n', encoding='utf-8', timeout=40)
        return json.loads(out)['result']['structuredContent']

    for viewer in (base/'releases'/('v'+version), new):
        result = read(viewer, owner)
        assert result['status'] == 'ready' and result['view']['tasks'][0]['status'] == 'done', result.get('status')
        assert read(viewer, worker, 'Swarm-'+run.name+'.swarmboard')['status'] == 'unavailable'
        print('PASS read_hive', viewer.name, 'ready, other thread denied', flush=True)

    # Status never writes an export. The old viewer may have produced different HTML.
    before = list(run.glob('*.html'))
    assert 'replay_error' not in call('--chat-status') and list(run.glob('*.html')) == before
    for args in [('--run', run, '--replay'), ('--run', run, '--board-link'), ('--chat-status',)]:
        links = call(*args)
        assert 'replay_error' not in links and links.get('open_replay'), (args, list(links))
        candidates = [p for p in run.glob('Swarm-*.html') if p.name in links['open_replay']]
        assert len(candidates) == 1 and candidates[0].read_bytes().startswith(b'<!doctype html>')
        print('PASS', args[-1], 'verified HTML', flush=True)
    invoke(cli, '--run', run, '--replay', thread=worker, bad=True)
    assert (run/'state.json').read_bytes() == saved
    assert json.loads((create()/'state.json').read_bytes())['state']['swarmVersion'] == CURRENT
    assert read(new, owner)['status'] == 'ready'
    print(invoke(new/'switch.py', 'rollback').strip())
    assert call('--status', run)['swarmVersion'] == version
    assert (run/'state.json').read_bytes() == saved
    print('PASS new task, old state unchanged and rollback')


if __name__ == '__main__':
    if not sys.argv[1:] or not __debug__:
        raise SystemExit('Pass one or more original desktop ZIP paths with assertions enabled.')
    if os.name == 'posix':
        os.umask(0o077)
    for file in sys.argv[1:]:
        with tempfile.TemporaryDirectory(prefix='swarm-upgrade-') as temp:
            upgrade(Path(file), Path(temp).resolve())
