#!/usr/bin/env python3
"""Start, reopen or inspect a local Swarm run."""
import argparse
import hashlib
import http.client
import json
import os
import re
import shutil
import sqlite3
from contextlib import closing, contextmanager
import subprocess
import sys
import time
import tempfile
from pathlib import Path
from uuid import uuid4


PACKAGE = json.loads((Path(__file__).resolve().parents[1] / 'package.json').read_text())
ENGINE_VERSION = PACKAGE['version']
ENGINE_BUILD = PACKAGE.get('engineBuild', 1)


SCRIPTS = Path(__file__).resolve().parent
CHANNEL = 'test' if os.environ.get('CODEX_SWARM_TEST') == '1' else PACKAGE.get('runtimeChannel', 'development')
if CHANNEL not in ('development', 'release', 'test'):
    raise SystemExit('未知运行环境')


def run_root(workspace):
    return workspace / 'work' / 'codex-swarm' / ('.' + CHANNEL)


def source_id(root=SCRIPTS):
    h = hashlib.sha256()
    for name in ['../package.json'] + sorted(f.name for f in root.iterdir() if f.suffix in ('.mjs', '.js', '.cjs', '.py')):
        h.update(name.encode() + b'\0' + (root / name).read_bytes() + b'\0')
    return h.hexdigest()


SOURCE = source_id()
PROTOCOL = PACKAGE.get('panelProtocol', 1)
IDENTITY = dict(channel=CHANNEL, version=ENGINE_VERSION, engineBuild=ENGINE_BUILD,
                protocol=PROTOCOL, coreId=SOURCE)


def matching_engine(info):
    return all(info.get(k) == v for k, v in IDENTITY.items())


def read(path):
    return json.loads(path.read_text())


def request(session, route, body=None):
    # Never forward a local management token through a proxy or a redirect.
    match = re.fullmatch(r'http://127\.0\.0\.1:([0-9]{1,5})', session['url'])
    if not match or not 0 < int(match[1]) <= 65535 or not session['token']:
        raise ValueError('无效的面板地址或凭据')
    payload = json.dumps(body).encode() if body is not None else None
    client = http.client.HTTPConnection('127.0.0.1', int(match[1]), timeout=100 if body else 3)
    try:
        client.request('POST' if payload is not None else 'GET', route, payload, {
            'Authorization': 'Bearer ' + session['token'], 'Content-Type': 'application/json'})
        response = client.getresponse()
        if response.status != 200:
            if route == '/handoff' and response.status == 503:
                raise OSError('旧看板正在关闭')
            if route in ('/action', '/attach', '/handoff'):
                raise SystemExit(json.load(response).get('error', response.reason))
            raise OSError('面板请求失败')
        return json.load(response)
    finally:
        client.close()


def live_registration(file):
    try:
        record = read(file)
    except FileNotFoundError:
        return None
    pid = record['pid']
    if type(pid) is not int or not 0 < pid <= 2**31-1:
        raise ValueError('无效的进程号')
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass  # The authenticated attach may still succeed.
    return record


def existing_session(run, browse=False, protocol=1):
    """Only a missing record or a demonstrably dead owner allows a replacement."""
    file = run / 'session.json'
    try:
        session = live_registration(file)
        if session is None:
            return None, False
        if not browse and session.get('shared') and session.get('protocol', 1) != protocol:
            sys.exit('现有蜂巢由其他版本管理，不接管连接。')
        state = request(session, '/state')
        if read(file) != session:
            raise ValueError('面板登记已变化')
        if 'runDir' in state and Path(state['runDir']).resolve() != run.resolve():
            raise ValueError('面板属于另一运行目录')
        if not browse and (not matching_engine(state.get('panelIdentity') or {}) or
                           state.get('executionIdentity') is not None and
                           not matching_engine(state['executionIdentity'])):
            sys.exit('现有蜂巢由其他版本引擎管理。请先用 --open-history 查看，待原任务完成并关闭原面板后再接续，未发送新请求。')
        connection = state['connection']
        if not isinstance(connection, str) or not connection or not isinstance(state.get('messages', []), list):
            raise ValueError('无效的连接状态')
        members = [t for t in [state.get('planner'), *state.get('tasks', [])] if t]
        old_idle = ('messages' not in state and 'tasks' in state and
                    all(t['status'] in ('done','stopped','failed') for t in members))
        if (not old_idle and connection in ('ready', '正在连接')) or (session.get('shared') and connection == 'idle'):
            return session, False
        if browse:
            sys.exit('原面板连接已中断，查看记录不会替换服务。请先检查原运行。')
        # Reopen a disconnected backend or upgrade an idle pre-mail service.
        if (any(t['status'] in ('starting','running','stopping') for t in members) or
                any(m['status'] == 'delivering' for m in state.get('messages', []))):
            sys.exit('原面板仍有任务或消息执行中，未关闭或替换服务。')
        request(session, '/action', {'op':'close'})
        for _ in range(50):
            if not file.exists():
                if session.get('shared'):
                    return None, False  # Other panels may still use the listener.
                try:
                    os.kill(session['pid'], 0)
                except ProcessLookupError:
                    return None, old_idle and not state.get('paused', False)
            time.sleep(.1)
        sys.exit('旧服务仍在关闭，请稍后重开同一次运行')
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
        sys.exit('无法确认原面板状态，已保留会话，未启动新服务。请检查本机回环网络权限后重试同一运行'
                 '（' + type(exc).__name__ + '）。')


def wait_for_service_exit(run, name='service', *, collect=False):
    # The previous process may have unregistered while its backend drains.
    # The server takes the authoritative lifetime lock, including direct starts.
    import fcntl
    with (run / (name + '.lock')).open('a') as lock:
        for _ in range(3800 if collect else 20):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return
            except BlockingIOError:
                time.sleep(.05)
    sys.exit('该运行仍有服务持锁，未启动新服务。请检查原面板，勿删除锁文件。')


def snapshot(home):
    # Publish atomically under the per-identity launch lock. Never overwrite a
    # directory that may still be mapped by a live listener.
    dest = home / 'runtime'
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=home) as tmp:
            stage = Path(tmp) / 'runtime'
            stage.mkdir()
            shutil.copyfile(SCRIPTS.parent / 'package.json', stage / 'package.json')
            shutil.copytree(SCRIPTS, stage / 'scripts', symlinks=True,
                            ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
            if any(p.is_symlink() for p in stage.rglob('*')):
                raise ValueError('运行快照不接受符号链接')
            if source_id(stage / 'scripts') != SOURCE:
                raise ValueError('生成快照期间源码已变化')
            for f in stage.rglob('*'):
                if f.is_file():
                    f.chmod(0o400)
            stage.rename(dest)
    if dest.resolve() != dest or any(f.is_symlink() for f in dest.rglob('*')) or source_id(dest / 'scripts') != SOURCE:
        raise ValueError('运行快照不一致，未启动服务')
    return dest / 'scripts' / 'server.mjs'


def start_hub(home, node):
    file = home / 'hub.json'
    wait_for_service_exit(home, 'hub')
    # A listener can outlive its first caller. Do not carry project secrets,
    # Git overrides or shell startup hooks into other workspaces. Workers use
    # the CLI login in this Codex home and their own launcher's path and ID.
    system = ('HOME','USER','LOGNAME','SHELL','LANG','LC_ALL','LC_CTYPE','TZ',
              'TMPDIR','TMP','TEMP','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME')
    env = {k: os.environ[k] for k in system if k in os.environ}
    env.update(CODEX_SWARM_PYTHON=sys.executable, CODEX_HOME=str(home.parent.parent), PATH=os.defpath,
               CODEX_SWARM_TEST='1' if CHANNEL == 'test' else '0',
               CODEX_SWARM_EXPECTED_CORE=SOURCE)
    with (home / 'server.log').open('ab') as log:
        proc = subprocess.Popen([node, str(snapshot(home)), '--shared', str(home)],
                                cwd=home, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                start_new_session=True, env=env)
    for _ in range(120):
        if proc.poll() is not None:
            break
        if file.is_file():
            candidate = read(file)
            if candidate.get('pid') == proc.pid:
                return candidate
        time.sleep(.1)
    sys.exit('共享面板启动失败，见 ' + str(home / 'server.log'))


@contextmanager
def launch_lock(home, name='launch.lock'):
    import fcntl
    info = home.stat()
    if home != home.resolve() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        sys.exit('共享面板目录必须由当前用户独占，请检查 ' + str(home))
    with (home / name).open('a') as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        yield


def attach_to_hub(home, hub, run, browse, protocol):
    if not matching_engine(hub):
        raise ValueError('引擎版本不一致，未派工')
    wait_for_service_exit(run)
    request(hub, '/attach', {'run': str(run), 'thread': os.getenv('CODEX_THREAD_ID'),
                             'path': os.environ.get('PATH', os.defpath),
                             'browse': browse, **IDENTITY})
    session = read(run / 'session.json')
    if (session['pid'] != hub['pid'] or session['url'] != hub['url'] or not session.get('shared')
            or session.get('protocol', 1) != protocol
            or session['token'] == hub['token'] or read(home / 'hub.json') != hub):
        raise ValueError('登记已变化')
    return session


def compatible_snapshot(saved):
    runtime = saved.get('runtime')
    if not isinstance(runtime, dict) or runtime.get('channel') != CHANNEL:
        return None
    core = runtime.get('coreId')
    if not isinstance(core, str) or not re.fullmatch('[a-f0-9]{64}', core) or core == SOURCE:
        return None
    base = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex').expanduser().resolve()
    home = base / 'codex-swarm' / (CHANNEL + '-' + core)
    scripts = home / 'runtime' / 'scripts'
    try:
        if home.resolve() != home or home.stat().st_uid != os.getuid() or home.stat().st_mode & 0o077:
            return None
        if any(f.is_symlink() for f in [scripts.parent, *scripts.parent.rglob('*')]):
            return None
        package = read(scripts.parent / 'package.json')
        expected = dict(channel=CHANNEL, version=package['version'], engineBuild=package['engineBuild'],
                        protocol=package['panelProtocol'], coreId=source_id(scripts))
        if expected != runtime or (CHANNEL != 'test' and package.get('runtimeChannel') != CHANNEL):
            return None
        return scripts / 'swarm.py'
    except (OSError, ValueError, KeyError, TypeError):
        return None


def attach(run, node, protocol, browse=False):
    base = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex').expanduser().resolve()
    home = base / 'codex-swarm' / (CHANNEL + '-' + SOURCE)
    try:
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        with launch_lock(home):
            if source_id() != SOURCE or protocol != PROTOCOL or read(SCRIPTS.parent / 'package.json') != PACKAGE:
                raise ValueError('启动期间版本变化')
            hub = live_registration(home / 'hub.json') or start_hub(home, node)
            return attach_to_hub(home, hub, run, browse, protocol)
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
        sys.exit('无法确认共享看板，未替换原服务。请检查本机目录和回环网络权限后重试同一运行'
                 '（' + type(exc).__name__ + '）。')


def chat_link(workspace):
    chat = os.getenv('CODEX_THREAD_ID')
    if chat:
        key = hashlib.sha256(chat.encode()).hexdigest()
        return run_root(workspace) / ('.chat-' + key)


def linked_run(link):
    if not link or not link.is_file():
        return None
    name = link.read_text().strip()
    if not name or name.startswith('.') or Path(name).name != name:
        raise SystemExit('聊天绑定无效，请使用 --resume 指定运行目录')
    run = link.parent / name
    if run.is_symlink() or not (run / 'state.json').is_file():
        raise SystemExit('已绑定的运行目录不可用，请检查原目录')
    return run


def bind_run(link, run):
    if link:
        temp = link.with_name(link.name + '.' + uuid4().hex + '.tmp')
        try:
            temp.touch(mode=0o600, exist_ok=False)
            temp.write_text(run.name)
            temp.replace(link)
        finally:
            temp.unlink(missing_ok=True)


RUN_ID = re.compile(r'[0-9]{8}-[0-9]{6}-[a-f0-9]{6}')


def reopen_command(run):
    if RUN_ID.fullmatch(run.name):
        return '$codex-swarm 打开 ' + run.name
    return None


def history_record(workspace, name):
    """Accept only launcher-created paths directly under this workspace."""
    if not RUN_ID.fullmatch(name):
        raise ValueError('请使用完整的蜂巢编号，可用 --history 查看')
    run = run_root(workspace) / name
    if not run.exists():
        run = run_root(workspace).parent / name
    file = run / 'state.json'
    if file.resolve(strict=True) != file or not file.is_file():
        raise ValueError('运行路径无效')
    state = read(file)
    if (not isinstance(state, dict) or state.get('cwd') != str(workspace)
            or state.get('runDir', str(run)) != str(run)
            or state.get('mode') not in ('read-only', 'workspace-write')
            or not isinstance(state.get('tasks'), list)):
        raise ValueError('运行记录与当前项目不匹配')
    return run, state


def history(workspace, link):
    """Local, explicit discovery only. Never inspect sessions or choose by recency."""
    root = run_root(workspace)
    roots = [p for p in (root, root.parent) if p.is_dir() and p.resolve() == p]
    try:
        current = linked_run(link)
    except (SystemExit, OSError, ValueError):
        current = None
    rows = []
    for name in sorted({name for p in roots for name in os.listdir(p)}, reverse=True):
        if not RUN_ID.fullmatch(name):
            continue
        try:
            run, state = history_record(workspace, name)
            # Never substitute raw prompts or model outputs for a missing title.
            title = state.get('title')
            rows.append(dict(id=name, current=run == current, members=len(state['tasks']),
                             title=' '.join(title.split())[:80] if isinstance(title, str) else '',
                             paused=bool(state.get('paused')), reopen=reopen_command(run)))
        except (OSError, ValueError, RuntimeError):
            continue  # A missing or damaged sibling must not hide other runs.
    return rows


def chat_profile():
    """Read only the invoking chat's indexed settings. Older Codex stores may lack them."""
    thread = os.getenv('CODEX_THREAD_ID')
    if not thread:
        return {}
    home = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex').expanduser()
    try:
        stores = [p for p in home.glob('state_*.sqlite') if p.stem[6:].isdigit()]
        if not stores:
            return {}
        store = max(stores, key=lambda p: int(p.stem[6:]))
        with closing(sqlite3.connect(store.resolve().as_uri() + '?mode=ro', uri=True, timeout=.3)) as db:
            columns = {r[1] for r in db.execute('pragma table_info(threads)')}
            effort = 'reasoning_effort' if 'reasoning_effort' in columns else 'NULL'
            row = db.execute(f'SELECT model, {effort} FROM threads WHERE id=?', (thread,)).fetchone()
            if row and isinstance(row[0], str) and row[0].strip():
                return {'model': row[0], 'effort': row[1]}
    except (OSError, sqlite3.Error):
        pass
    return {}


def review_states(members):
    if not members:
        return {}
    evaluator = Path(__file__).resolve().with_name('review-state.js')
    # One local invocation. Do not expose prompts, transcripts or tokens in argv.
    fields = ('status', 'turn', 'phase', 'checkKind', 'reviewOf', 'snapshot', 'checkEvidence',
              'verdict', 'verdictKind', 'reviewExecution')
    rows = [{k: t[k] for k in fields if k in t} for t in members]
    outcome = subprocess.run(['node', str(evaluator)], input=json.dumps(rows), capture_output=True, encoding='utf-8')
    if outcome.returncode:
        raise ValueError('无法读取复核记录')
    return dict(zip((t['id'] for t in members), json.loads(outcome.stdout)))


def review_status(state):
    # A just-finished verdict can be saved before the repair or approval decision.
    # In that interval all model turns may say "done" while the review is pending.
    reviews = {t['id']: t['acceptance'] for t in state.get('tasks', []) if t.get('acceptance')}
    checks = [t for t in state.get('tasks', []) if t.get('checkKind') or t.get('reviewOf')]
    states = review_states(checks)
    for task in checks:
        reviews[task['id']] = dict(stage=states[task['id']]['stage'], scope=task.get('checkKind', 'worktree'),
                                  sources=task.get('dependencies', []))
        if task.get('verdict'):
            reviews[task['id']]['execution'] = states[task['id']]['execution']
            if task['verdict'].get('severity'):
                reviews[task['id']]['severity'] = task['verdict']['severity']
            if task['verdict'].get('recheck'):
                reviews[task['id']]['recheck'] = True
    if state.get('projectReview'):
        audit = state.get('projectAudit') or {}
        status = audit.get('state', 'discover')
        reviews['@project'] = dict(stage=status if status in ('blocked','passed') else 'checking',
                                   status=status, issues=(audit.get('alignment') or {}).get('issues', []),
                                   reason=audit.get('error'), final=audit.get('final'))
    pending = [key for key, review in reviews.items() if review.get('stage') in ('checking', 'reworking')]
    reserved = [t['id'] for t in state.get('tasks', []) if t.get('status') == 'queued' and t.get('recheckReserved')]
    return dict(reviews=reviews, pendingReviews=pending, reservedRechecks=reserved,
                mailBudget=state.get('mailBudget'))


def diagnose(run, state):
    """Only query a known read-only endpoint. Even /state renews a panel lease."""
    file = run / 'session.json'
    reason = '没有在线登记，以下为保存记录'
    try:
        if file.is_symlink():
            raise ValueError('invalid session')
        session = read(file)
        if session.get('diagnostics') == 1:
            result = request(session, '/diagnostics')
            if (result.get('runDir') != str(run) or session != read(file)
                    or result['diagnostics'].get('source') != 'live'):
                raise ValueError('changed registration')
            return result['diagnostics']
        reason = '现有登记未提供只读诊断，可能仍是旧版服务。以下为保存记录'
    except FileNotFoundError:
        pass
    except (OSError, ValueError, TypeError, KeyError, AttributeError, http.client.HTTPException):
        reason = '无法确认看板连接，以下为保存记录'
    # Do not present a saved connection or a remembered version as live.
    members = [t for t in [state.get('planner'), *state['tasks']] if t]
    states = review_states(members)
    checks = {t['id']: states[t['id']]['stage'] for t in members if t.get('checkKind') or t.get('reviewOf')}
    tasks = [dict(id=t['id'], status=states[t['id']]['execution'], stalled=bool(t.get('stalled')),
                  waiting=(t.get('waiting') or {}).get('kind'),
                  targets=(t.get('waiting') or {}).get('targets', []))
             for t in members if t.get('status') != 'done' or
             checks.get(t['id'], 'passed') != 'passed']
    reviews = [dict(id=t['id'], stage=t['acceptance'].get('stage'),
                    waitingForLimits=bool(t['acceptance'].get('waitingForLimits')))
               for t in members if (t.get('acceptance') or {}).get('stage') in ('checking', 'reworking', 'blocked')]
    reviews.extend(dict(id=key, stage=stage, waitingForLimits=False)
                   for key, stage in checks.items() if stage != 'passed')
    files = []
    for t in members:
        # An explicit null is a failed check. Busy members omit the field.
        count = (t.get('worktree') or {}).get('pendingFiles', 0)
        if count is None or count > 0:
            files.append(dict(id=t['id'], count=count))
    mail = [{k: m.get(k) for k in ('from', 'to', 'status')} for m in state.get('messages', [])
            if m.get('status') in ('queued', 'delivering')]
    mail.extend({'from': m.get('from'), 'to': m.get('to'), 'status': 'pending'}
                for m in state.get('pendingProgress', []))
    if (state.get('projectAudit') or {}).get('state')=='blocked':
        reason='项目复核受阻，已停止派工'
        reviews.append(dict(id='@project',stage='blocked',waitingForLimits=False))
    return dict(source='saved', backend='unknown', panelVersion=None, panelCount=None,
                recordVersion=state.get('swarmVersion'), turnsUsed=state.get('turnsUsed', 0),
                paused=state.get('paused', False), tasks=tasks, mail=mail, reviews=reviews,
                files=files, reason=reason, next='先核对原看板或历史记录，不要重复派工。')


def has_git_baseline(workspace):
    env = os.environ.copy()
    for key in ('GIT_DIR', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'):
        env.pop(key, None)
    try:
        result = subprocess.run(['git', '-C', str(workspace), 'rev-parse', '--is-inside-work-tree',
                                 '--verify', 'HEAD^{commit}'], env=env, timeout=10,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and result.stdout.startswith(b'true\n')


def parallel_base(workspace):
    env = dict(os.environ, GIT_OPTIONAL_LOCKS='0')
    for key in ('GIT_DIR', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'):
        env.pop(key, None)
    def git(*args):
        return subprocess.check_output(['git', '-C', str(workspace), *args], env=env,
                                       timeout=10, stderr=subprocess.DEVNULL).strip()
    try:
        base = git('rev-parse', '--verify', 'HEAD^{commit}')
        if not git('status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude)work/codex-swarm'):
            return base.decode('ascii')
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    return None


def select_route(args, workspace):
    # The current chat supplies project facts. Never parse the goal as flags,
    # infer authorization from prose, or call a model to classify a request.
    units = args.parallel_units or 1
    review = args.needs_review or args.shared_core or bool(args.regression)
    choice = args.strategy or 'auto'
    base, fallback = None, None
    if choice == 'auto' and units > 1 and not args.shared_core:
        if args.lightweight:
            fallback = '整体工作量小，分工和复核开销可能超过直接完成'
        elif args.heavy_units < 2:
            fallback = '不足两组重任务，预计并行节省难覆盖规划、交接和联合验收'
        elif args.max_parallel == 1:
            fallback = '并发上限为 1，无法同时派工'
        elif args.write and args.turn_budget is not None and args.turn_budget < 4:
            fallback = '预算不足以同时安排蜂后、两名开发和验收'
        elif args.write:
            base = parallel_base(workspace)
            if not base:
                fallback = '未确认干净的 Git 基线，无法隔离并行写入'
    if choice != 'auto':
        selected, reason = choice, '按明确指定的模式执行'
    elif units > 1 and not args.shared_core and not fallback:
        selected, reason = 'swarm', f'{units} 组独立工作中有 {args.heavy_units} 组重任务，预计并行收益足以覆盖协调成本'
    elif review and args.write:
        selected = 'independent'
        reason = '多处修改共用核心逻辑，集中开发再独立验收' if args.shared_core else '改动需要独立验证，交给一人开发并复核'
    elif review:
        selected, reason = 'swarm', '只读任务需要独立核对，不启动写入岗'
    else:
        selected, reason = 'direct', '没有可独立拆分的交付或额外复核需求，当前聊天直接处理'
    if fallback:
        reason = fallback + ('，保留独立验证' if review else '，当前聊天直接处理')
    if selected == 'swarm' and args.write and units > 1:
        review = True
    if selected == 'direct' and review:
        reason += '，仅做本地自测，未安排独立复核'
    blocker = None
    if selected == 'independent':
        review = True
        if not args.write:
            blocker = '独立验收需要已授权的 --write'
        elif not args.regression:
            blocker = '独立验收缺少已授权、可在只读快照中执行的 --regression 命令'
        elif args.turn_budget is not None and args.turn_budget < 3:
            blocker = '独立验收至少需要开发、盲审和回归三轮'
        elif not has_git_baseline(workspace):
            blocker = '独立验收需要有提交的 Git 工作区，请核对 HEAD'
        elif fallback and not parallel_base(workspace):
            blocker = '请确认验收输入已在干净的 Git 基线中，不能跳过复核'
    capacity = min(units, args.max_parallel or units) if base else None
    if capacity:
        reason += f'，隔离写入并发上限 {capacity}'
    return dict(heavyUnits=args.heavy_units, lightweight=args.lightweight, parallelBase=base, writerCapacity=capacity,
                selected=selected, requested=choice, reason=reason, ready=not blocker,
                blocker=blocker, parallelUnits=units, sharedCore=args.shared_core, needsReview=review)


def material_manifest(specs, text, workspace):
    """Pin only explicit workspace originals. Never persist the material contents."""
    if not isinstance(specs, dict) or not specs:
        raise ValueError('材料清单需要成员和原件')
    result = {}
    for author, rule in specs.items():
        options = [r['sourceAny'] for r in text if r['member'] == author and 'sourceAny' in r]
        if not options or not isinstance(rule, dict) or set(rule) != {'primary', 'files'}:
            raise ValueError('材料清单应对应成员的 sourceAny，并声明 primary 与 files')
        primary, files = rule['primary'], rule['files']
        allowed = set().union(*options)
        if (not isinstance(primary, list) or not primary or not isinstance(files, dict)
                or any(not isinstance(k, str) or k in allowed for k in primary)
                or len(set(primary)) != len(primary) or set(files) != allowed.union(primary)):
            raise ValueError('材料须覆盖主问题和其他编号，且不能重叠')
        pinned = {}
        for key, name in files.items():
            if (not re.fullmatch('[a-zA-Z0-9_-]+', key) or not isinstance(name, str)
                    or Path(name).is_absolute() or Path(name).stem != key
                    or any(part.startswith('.') for part in name.split('/'))
                    or Path(name).suffix not in ('.txt', '.png', '.jpg', '.jpeg', '.webp')):
                raise ValueError('请指定与编号同名的工作区文本或图片')
            path = workspace / name
            if path.resolve(strict=True) != path or not path.is_file():
                raise ValueError('必须提供工作区内原件')
            limit = 65536 if name.endswith('.txt') else 5242880
            with path.open('rb') as stream:
                data = stream.read(limit + 1)
            if not 0 < len(data) <= limit or (name.endswith('.txt') and not data.decode('utf-8').strip()):
                raise ValueError('材料为空或超过限制')
            pinned[key] = dict(path=name, sha256=hashlib.sha256(data).hexdigest())
        result[author] = dict(primary=primary, files=pinned)
    return result


def read_contract_json(path):
    def distinct(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError('契约字段或成员编号重复')
        return dict(pairs)

    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=distinct)


def admission(state, path):
    data = dict(state=state)
    if path:
        data['input'] = read_contract_json(path)
    checker = Path(__file__).resolve().with_name('task-contract.mjs')
    result = subprocess.run(['node', str(checker)], encoding='utf-8', capture_output=True,
                            input=json.dumps(data, allow_nan=False))
    if result.returncode:
        raise ValueError(result.stderr.strip())
    return json.loads(result.stdout)


def read_mail_contract(path, workspace):
    def member(key):
        return isinstance(key, str) and key not in ('all', 'coordinator') and re.fullmatch('[a-zA-Z0-9_-]+', key)

    rules = read_contract_json(path)
    if not isinstance(rules, dict) or not rules:
        raise ValueError('需要非空的发件人表')
    # A reserved key keeps literal checks separate from delivery counts.
    if '$materials' in rules and not rules['$materials']:
        raise ValueError('材料清单不能为空')
    materials = rules.pop('$materials', None)
    order = rules.pop('$order', [])
    forwards = rules.pop('$forward', {})
    review_send = rules.pop('$reviewSend', {})
    if not isinstance(review_send, dict):
        raise ValueError('复核发信授权需要收件人名单')
    for sender, peers in review_send.items():
        if (not member(sender) or sender in rules or not isinstance(peers, list) or not peers
                or any(not member(peer) or peer == sender for peer in peers) or len(set(peers)) != len(peers)):
            raise ValueError('复核授权需指定不同成员且不得与同一发件人的封数规则重复')
    text = rules.pop('$text', [])
    if not isinstance(text, list) or not (text or rules or review_send):
        raise ValueError('需要非空的核对规则')
    for rule in text:
        if not isinstance(rule, dict) or not member(rule.get('member')):
            raise ValueError('文字核对需要成员编号')
        peers = rule.keys() & {'replyTo', 'sendTo'}
        if len(peers) > 1 or any(not member(rule[k]) or rule[k] == rule['member'] for k in peers):
            raise ValueError('每条规则只能指定一个不同的通信对象')
        checks = rule.keys() - {'member', 'replyTo', 'sendTo'}
        if not checks or checks - {'prefix', 'suffix', 'exact', 'lastLine', 'singleLine', 'sourceAny'}:
            raise ValueError('文字核对项缺失或不支持')
        for key in checks:
            value = rule[key]
            if key == 'sourceAny':
                if (peers or len(checks) != 1 or not isinstance(value, list) or not value
                        or any(not isinstance(item, str) or not re.fullmatch('[a-zA-Z0-9_-]+', item) for item in value)
                        or len(set(value)) != len(value)):
                    raise ValueError('sourceAny 需单列为主任务规则，提供不重复的材料编号')
            elif key == 'singleLine':
                if value is not True:
                    raise ValueError('singleLine 只接受 true')
            elif not isinstance(value, str) or not value.strip() or (key == 'lastLine' and value.splitlines() != [value]):
                raise ValueError('核对原文不能为空，末行须为一行')
    for sender, targets in rules.items():
        if not member(sender) or not isinstance(targets, dict):
            raise ValueError('每名发件人须指定收件人表')
        for target, count in targets.items():
            if not member(target) or target == sender or type(count) is not int or not 0 <= count < 2**53:
                raise ValueError('通信关系需要不同的成员编号和非负整数封数')
    # A forward narrows two existing grants. It never creates a destination.
    if not isinstance(forwards, dict):
        raise ValueError('转交约定需要按转交人列出收件人与来源')
    for via, destinations in forwards.items():
        if not isinstance(destinations, dict) or not destinations:
            raise ValueError('转交约定需要收件人和来源')
        for target, origin in destinations.items():
            if (not member(origin) or origin == target or not rules.get(origin, {}).get(via)
                    or not rules.get(via, {}).get(target)):
                raise ValueError('转交须为三个不同的成员，且两段都须有对应的投递授权')
    if not isinstance(order, list):
        raise ValueError('时序规则须为数组')
    assigned = set()
    for row in order:
        if not isinstance(row, dict) or row.keys() != {'member', 'images', 'sends'}:
            raise ValueError('时序规则需要 member、images 和 sends')
        actor, images, sends = row['member'], row['images'], row['sends']
        if (not member(actor) or actor not in rules or actor in assigned
                or not isinstance(images, list) or not images
                or any(not isinstance(x, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}\.(png|jpe?g|webp|gif|bmp|avif)', x, re.I) for x in images)
                or len(set(images)) != len(images) or not isinstance(sends, list)):
            raise ValueError('时序规则要求唯一发件人、不同的图片文件名和操作数组')
        assigned.add(actor)
        used = set()
        for send in sends:
            if (not isinstance(send, dict) or send.keys() != {'after', 'to', 'delivery'}
                    or send['after'] not in images or send['delivery'] not in ('now', 'after_task')):
                raise ValueError('指定看图后的发信方式')
            targets = send['to']
            if (not isinstance(targets, list) or not targets
                    or any(not member(x) or rules[actor].get(x) != 1 or x in used
                           or x in forwards.get(actor, {}) for x in targets)
                    or len(set(targets)) != len(targets)):
                raise ValueError('时序收件人须有唯一主任务投递授权')
            used.update(targets)
    manifest = material_manifest(materials, text, workspace) if materials is not None else None
    return rules, text, review_send, forwards, order, manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    version, protocol = ENGINE_VERSION, PACKAGE['panelProtocol']
    parser.add_argument('--version', action='version', version='codex-swarm ' + version)
    parser.add_argument('--workspace', type=Path, default=Path.cwd())
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--goal')
    group.add_argument('--goal-file', type=Path)
    group.add_argument('--resume', type=Path)
    group.add_argument('--status', type=Path)
    group.add_argument('--history', action='store_true', help='List saved hives in this workspace without opening them')
    group.add_argument('--open-history', metavar='ID', help='Get a read-only link for an exact saved hive, without dispatch')
    parser.add_argument('--bind-chat', action='store_true', help='Explicitly select the opened hive for this chat and workspace')
    group.add_argument('--chat-status', action='store_true', help='Inspect the current chat binding in this workspace')
    group.add_argument('--diagnose', action='store_true', help='Read current chat diagnostics without opening or waking a hive')
    group.add_argument('--resume-chat', action='store_true', help='Reopen the swarm bound to this chat and workspace')
    parser.add_argument('--continue-file', type=Path, help='Send a follow-up silently (use --panel for links)')
    parser.add_argument('--to', help='Existing member for the follow-up (default: coordinator)')
    parser.add_argument('--begin-file', type=Path, help='Assign a goal to a resumed empty hive silently (use --panel for links)')
    parser.add_argument('--private-scratch',action='store_true',help='Allow isolated temporary test data only for new reviewed read-only workspace jobs')
    parser.add_argument('--workspace-only', action='store_true', help='Restrict tools to the selected workspace, isolated worktrees and review snapshots for this new run')
    parser.add_argument('--write', action='store_true', help='Allow workers to edit the selected workspace')
    parser.add_argument('--default-model', help='Preferred available model for a new run (env: CODEX_SWARM_DEFAULT_MODEL)')
    parser.add_argument('--max-parallel', type=int, help='Optional ceiling for simultaneous tasks and replies, default automatic')
    parser.add_argument('--max-reworks', type=int, help='Automatic fixes per isolated writer or eligible read-only answer, default 2, 0 disables')
    parser.add_argument('--project-review', type=Path, help='Independent goal, assignment and integrated review of an explicit local text file list (JSON)')
    parser.add_argument('--operation-grants', type=Path, help='Bind explicit one-shot read-only command grants and scoped text inputs')
    parser.add_argument('--fixed-plan', type=Path, help='Complete read-only roster with independent checks and assignments')
    parser.add_argument('--task-contract', type=Path, help='Lock explicit read-only requirements before planning (JSON)')
    parser.add_argument('--mail-contract', type=Path, help='JSON file of delivery counts, $materials originals, $order timing, $forward origins, $reviewSend permissions and $text rules for read-only swarm review')
    parser.add_argument('--turn-budget', type=int, help='Total worker and reply attempts, excluding initial planning')
    parser.add_argument('--stall-seconds', type=int, help='Inactivity threshold in seconds (default 180)')
    parser.add_argument('--idle-seconds', type=int,
                        help='Close an unattended, settled new run after N seconds (default 3600, 0 disables)')
    parser.add_argument('--backend-idle-seconds', type=int,
                        help='Release a settled execution backend after N seconds (default 30, minimum 1)')
    presentation = parser.add_mutually_exclusive_group()
    presentation.add_argument('--no-open', action='store_true')
    presentation.add_argument('--panel', action='store_true', help='Print one-time URL for the Codex side panel')
    parser.add_argument('--independent', action='store_true', help='One Git writer, blind check, then fixed regression in isolated read-only snapshots')
    parser.add_argument('--review-requires', action='append', choices=['loopback','browser'], help='Preflight a fixed regression dependency before spending a reviewer turn (repeatable)')
    parser.add_argument('--regression', action='append', help='Exact authorized check command, repeatable with --independent')
    parser.add_argument('--review-model', help='Available model ID for both read-only checks')
    parser.add_argument('--plan-repairs', type=int, choices=[0,1,2], help='Extra planner attempts on correctable errors (default 2)')
    parser.add_argument('--strategy', choices=['auto','direct','independent','swarm'],
                        help='New goals only. Auto uses task facts supplied by the current chat')
    parser.add_argument('--heavy-units', type=int, help='Independent multi-stage or long-running units with a clear payoff from parallel work')
    parser.add_argument('--lightweight', action='store_true', help='A short single-author pass covers the whole bundle')
    parser.add_argument('--parallel-units', type=int, help='Number of independently deliverable units, not files or workers')
    parser.add_argument('--shared-core', action='store_true', help='Complex changes share one invariant or state machine')
    parser.add_argument('--needs-review', action='store_true', help='Require an independent check')
    parser.add_argument('--explain-route', action='store_true', help='Preview the decision without creating a run')
    args = parser.parse_args()
    if args.private_scratch and (args.write or not args.workspace_only or not args.needs_review or
            not args.task_contract or not (args.goal or args.goal_file) or args.resume or args.operation_grants):
        parser.error('--private-scratch 仅限新建的限定工作区只读复核，需任务契约且不可与托管操作混用')
    if args.project_review and (not args.needs_review or args.resume or not (args.goal or args.goal_file) or args.strategy not in ('auto','swarm')):
        parser.error('--project-review requires a new goal, --needs-review and --strategy auto or swarm')
    if args.operation_grants and (not args.task_contract or args.resume or args.write or not (args.goal or args.goal_file)):
        parser.error('--operation-grants requires a new read-only goal with --task-contract')
    if args.fixed_plan and not args.task_contract:
        parser.error('--fixed-plan requires --task-contract')
    if args.task_contract:
        if args.strategy not in (None, 'auto', 'swarm') or args.write or args.independent:
            parser.error('--task-contract 仅用于新建只读多蜂任务，需使用结构化通信')
        args.needs_review = True
    if args.mail_contract:
        if args.strategy != 'swarm' or args.write:
            parser.error('--mail-contract 仅用于新建只读 --strategy swarm 任务')
        try:
            mail_contract, text_contract, review_send, forwards, order, materials = read_mail_contract(args.mail_contract, args.workspace.resolve())
        except (OSError, ValueError) as exc:
            parser.error(f'--mail-contract 无效，{exc}')
        args.needs_review = True
    routed = (args.strategy or args.explain_route or args.independent or
              args.parallel_units is not None or args.shared_core or args.needs_review or args.lightweight or args.heavy_units is not None)
    workspace = args.workspace.resolve(strict=True)
    routing = None
    if routed:
        if (args.history or args.open_history is not None or args.resume or args.resume_chat or args.diagnose
                or args.status or args.chat_status or args.continue_file or args.begin_file or args.to or args.bind_chat):
            parser.error('三档选择仅适用于新目标，原任务沿用原分工')
        if args.parallel_units is not None and args.parallel_units < 1:
            parser.error('--parallel-units 至少为 1')
        args.heavy_units = args.heavy_units or 0
        if not 0 <= args.heavy_units <= (args.parallel_units or 1):
            parser.error('--heavy-units 必须介于 0 和独立交付组数之间')
        if args.lightweight and args.heavy_units:
            parser.error('轻量任务不能同时包含重任务')
        if args.independent:
            if args.strategy not in (None, 'independent'):
                parser.error('--independent 和 --strategy 冲突')
            args.strategy = 'independent'
        if not args.explain_route and not (args.goal_file or (args.goal or '').strip()):
            parser.error('新任务需要 --goal 或 --goal-file')
        routing = select_route(args, workspace)
        args.independent = routing['selected'] == 'independent'
        if args.plan_repairs is not None and routing['selected'] != 'swarm':
            parser.error('--plan-repairs 只用于蜂后规划')
        if not args.explain_route and routing['blocker']:
            parser.error(routing['blocker'])
    if args.plan_repairs is not None and not (args.explain_route or args.goal_file or (args.goal or '').strip()):
        parser.error('规划纠错设置需要新任务 --goal 或 --goal-file')
    if args.review_requires and not args.independent:
        parser.error('--review-requires 仅用于新建独立验收的固定回归')
    if not args.independent and (args.regression or args.review_model is not None):
        parser.error('固定回归和验收模型只适用于独立验收，请核对 --strategy independent')
    if args.review_model is not None and not args.review_model.strip():
        parser.error('--review-model 不能为空')
    if any(not c.strip() or len(c)>4096 or '\n' in c or '\r' in c for c in args.regression or []):
        parser.error('回归命令须为非空单行，最多 4096 个字符')
    if routing and (args.explain_route or routing['selected'] == 'direct'):
        print(json.dumps(routing, ensure_ascii=False))
        return
    link = chat_link(workspace)
    if args.diagnose:
        if (args.write or args.begin_file or args.continue_file or args.to or args.bind_chat or args.panel or args.no_open
                or any(x is not None for x in (args.default_model, args.max_parallel, args.max_reworks,
                       args.turn_budget, args.stall_seconds, args.idle_seconds, args.backend_idle_seconds))):
            parser.error('运行诊断不能派工、打开看板或修改设置')
        try:
            run = linked_run(link)
            if not run:
                print(json.dumps(dict(run=None, error='此聊天在该工作区没有绑定蜂巢'), ensure_ascii=False))
                return
            file = run / 'state.json'
            if link.is_symlink() or file.resolve(strict=True) != file:
                raise ValueError('绑定路径无效')
            state = read(file)
            if Path(state['cwd']).resolve() != workspace or state.get('runDir', str(run)) != str(run):
                raise ValueError('当前项目与保存记录不匹配')
            result = diagnose(run, state)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
            parser.error('无法核实当前蜂巢的记录，请检查原聊天与工作区')
        print(json.dumps(dict(run=run.name, launcherVersion=version, diagnostics=result), ensure_ascii=False))
        return
    browse = args.open_history is not None
    if args.history or browse:
        if (args.write or args.begin_file or args.continue_file or args.to or args.no_open
                or (args.history and (args.bind_chat or args.panel))
                or any(x is not None for x in (args.default_model, args.max_parallel, args.max_reworks,
                       args.turn_budget, args.stall_seconds, args.idle_seconds, args.backend_idle_seconds))):
            parser.error('历史查询不能派工、修改参数或扩大权限')
        if args.history:
            print(json.dumps({'runs': history(workspace, link)}, ensure_ascii=False))
            return
    if args.bind_chat and (not link or not (args.resume or browse) or args.begin_file or args.continue_file):
        parser.error('--bind-chat 需要当前聊天和明确的 --resume 或 --open-history，不能同时派工')
    if browse or args.bind_chat:
        try:
            run, _ = history_record(workspace, args.open_history if browse else args.resume.name)
            if args.resume and args.resume.absolute() != run:
                parser.error('只能绑定当前项目中的原始运行目录')
            args.resume = run
        except (OSError, ValueError, RuntimeError) as exc:
            parser.error('未找到当前项目的有效蜂巢，请用 --history 核对编号。' + str(exc))
    existing = args.resume or args.resume_chat or args.status or args.chat_status
    if args.idle_seconds is not None and (not 0 <= args.idle_seconds <= (2**53-1)//1000 or existing):
        parser.error('--idle-seconds requires a nonnegative number of seconds on a new run')
    for flag, value in [('--backend-idle-seconds', args.backend_idle_seconds), ('--max-parallel', args.max_parallel), ('--turn-budget', args.turn_budget)]:
        if value is not None and (not 1 <= value <= 2**53-1 or existing):
            parser.error(flag + ' requires a positive integer on a new run')
    if args.max_reworks is not None and (not 0 <= args.max_reworks <= 2**53-1 or existing):
        parser.error('--max-reworks requires a nonnegative integer on a new run')
    if args.workspace_only and (existing or args.history or args.open_history):
        parser.error('--workspace-only 仅用于新建蜂群，恢复时沿用原权限')
    if args.write and existing:
        parser.error('--write 仅用于新建蜂群；已有运行沿用原权限')
    if args.to and not args.continue_file:
        parser.error('--to requires --continue-file')
    if args.begin_file and args.continue_file:
        parser.error('choose either --begin-file or --continue-file')
    if args.continue_file and not (args.resume or args.resume_chat):
        parser.error('--continue-file requires --resume or --resume-chat')
    if args.resume_chat or args.chat_status:
        try:
            run = linked_run(link)
            if run and Path(read(run / 'state.json')['cwd']).resolve() != workspace:
                raise SystemExit('绑定的工作区已移动，请确认原目录或新建蜂群')
        except (SystemExit, OSError, ValueError, KeyError) as error:
            if args.chat_status:
                print(json.dumps({'run': None, 'error': str(error)}, ensure_ascii=False))
                return
            parser.error(str(error))
        if args.chat_status:
            summary = {'run': None}
            if run:
                state = read(run / 'state.json')
                summary = dict(run=str(run), reopen=reopen_command(run), usage=state.get('usage'), goal=state.get('goal') or state.get('initialGoal'),
                               mode=state['mode'], routing=state.get('routing'), swarmVersion=state.get('swarmVersion'), idleSeconds=state.get('idleSeconds'),
                               backendIdleSeconds=state.get('backendIdleSeconds', 30),
                               turnsUsed=state.get('turnsUsed', 0), turnBudget=state.get('turnBudget'),
                               maxReworks=state.get('maxReworks'),
                               **review_status(state),
                               parallelLimit=state.get('parallelLimit'), cooldownUntil=state.get('cooldownUntil'), paused=state.get('paused', False),
                               autoPaused=state.get('paused', False) and state.get('pausedBeforeClose') is False,
                               memberStatuses={t['id']:t.get('status') for t in state['tasks']},
                               members=[t['id'] for t in state['tasks']])
            print(json.dumps(summary, ensure_ascii=False))
            return
        if not run:
            parser.error('此聊天在该工作区没有绑定蜂群；已知运行目录时请用 --resume')
        args.resume = run
    if args.default_model is not None and (args.resume or args.status or not args.default_model.strip()):
        parser.error('--default-model requires a model ID when starting a new run')
    if args.stall_seconds is not None and (args.stall_seconds < 1 or args.resume or args.status):
        parser.error('--stall-seconds requires a positive value when starting a new run')
    if args.begin_file and not args.resume:
        parser.error('--begin-file requires --resume')
    if args.status:
        s = read(args.status / 'state.json')
        print(json.dumps({**review_status(s), **{k: s.get(k) for k in ('goal','paused','planner','tasks','usage','routing','independent','planRepairLimit','swarmVersion','turnsUsed','parallelLimit','turnBudget','maxReworks','cooldownUntil','recoveryLimit')}, 'connection':s.get('connection','正在连接'), 'queenSettings':s.get('queenSettings'), 'stallSeconds':s.get('stallSeconds',180), 'messages':s.get('messages',[]),
                          'idleSeconds':s.get('idleSeconds'), 'backendIdleSeconds':s.get('backendIdleSeconds',30), 'pendingProgress':s.get('pendingProgress',[]), 'unsent':s.get('unsent',[])}, ensure_ascii=False))
        return
    try:
        import fcntl
    except ImportError:
        parser.error('Launching Swarm requires macOS, Linux or WSL (POSIX file locking)')
    if args.resume:
        run = args.resume.resolve(strict=True)
        workspace = Path(read(run / 'state.json')['cwd']).resolve()
        if run.parent.name in ('.development', '.test', '.release') and run.parent != run_root(workspace):
            parser.error('运行目录与当前工作区或环境不一致')
        if not workspace.is_dir() or (run.parent.name == 'codex-swarm' and run.parent.parent.name == 'work'
                                     and run.parent != workspace.resolve() / 'work' / 'codex-swarm'):
            parser.error('工作区或运行目录已移动，请核对原路径')
    else:
        goal = args.goal_file.read_text() if args.goal_file else args.goal
        if (routing or args.independent or args.plan_repairs is not None) and not (goal or '').strip():
            parser.error('目标不能为空')
        state = dict(cwd=str(workspace), runtime=IDENTITY, swarmVersion=ENGINE_VERSION, gradedReviews=True, mode='workspace-write' if args.write else 'read-only',
                     maxReworks=2 if args.max_reworks is None else args.max_reworks,
                     parallelLimit=args.max_parallel, turnBudget=args.turn_budget, chatProfile=chat_profile(),
                     defaultModel=(args.default_model or os.getenv('CODEX_SWARM_DEFAULT_MODEL', '')).strip(),
                     stallSeconds=args.stall_seconds or 180,
                     idleSeconds=3600 if args.idle_seconds is None else args.idle_seconds,
                     backendIdleSeconds=args.backend_idle_seconds or 30,
                     reviewProtocol=2, mailProtocol=2, initialGoal=goal, goal='', tasks=[], planner=None, paused=False, version=1)
        if args.workspace_only:
            state['workspaceOnly'] = True
        if args.private_scratch:
            state['privateScratch'] = True
        if args.project_review:
            try:
                state['projectReview'] = read_contract_json(args.project_review)
            except (OSError, ValueError) as exc:
                parser.error(f'--project-review 无效，{exc}')
        if args.operation_grants:
            state['operationGrants'] = read_contract_json(args.operation_grants)
        if args.fixed_plan:
            state['fixedPlan'] = read_contract_json(args.fixed_plan)
            if not isinstance(state['fixedPlan'], dict) or not state['fixedPlan']:
                parser.error('固定计划须为非空对象')
        if args.mail_contract:
            if mail_contract:
                state['mailContract'] = mail_contract
            if materials:
                state['materialContract'] = materials
            if order:
                state['orderContract'] = order
            if order or any('sourceAny' in r for r in text_contract):
                state['factProtocol'] = 1
            if forwards:
                state['forwardContract'] = forwards
            if review_send:
                state['reviewSend'] = review_send
            if text_contract:
                state['textContract'] = text_contract
        if routing:
            state['routing'] = routing
            print(json.dumps(routing, ensure_ascii=False), flush=True)
        if args.independent:
            state['independent'] = dict(commands=list(dict.fromkeys(c.strip() for c in args.regression)), model=args.review_model)
            if args.review_requires:
                state['independent']['requires'] = sorted(set(args.review_requires))
        else:
            state['planRepairLimit'] = 2 if args.plan_repairs is None else args.plan_repairs
        if (goal or '').strip():
            try:
                state.update(admission(state, args.task_contract))
            except (OSError, ValueError) as exc:
                parser.error(f'任务契约无效，{exc}')
        run = run_root(workspace) / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid4().hex[:6])
        if run.resolve() != run:
            parser.error('运行目录不能经过链接')
        run.mkdir(mode=0o700, parents=True)
        file = run / 'state.json'
        file.touch(mode=0o600)
        file.write_text(json.dumps(state))
    saved = read(run / 'state.json')
    if (args.bind_chat or args.begin_file or args.continue_file) and run.parent != run_root(workspace):
        parser.error('历史记录仅可查看，不迁移原绑定')
    if (args.begin_file or args.continue_file) and saved.get('runtime') != IDENTITY:
        pinned = compatible_snapshot(saved)
        if pinned:
            # Never interpret a saved command or path. Re-enter the exact
            # locally installed snapshot with this explicit request only.
            os.execv(sys.executable, [sys.executable, '-I', '-B', str(pinned), *sys.argv[1:]])
        parser.error('历史记录属于其他版本或缺少引擎身份，仅可查看，未发送新请求')
    with (run / 'launch.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        session, upgrade_unpaused = existing_session(run, browse, protocol)
        if not session:
            node = shutil.which('node')
            if not node or (not args.resume and not shutil.which('codex')):
                sys.exit('需要 Node.js 和已登录的 Codex CLI')
            # Wait outside the hub lock so other runs and the idle hub are
            # unaffected while the original reader finishes submitted turns.
            try:
                collecting = read(run / 'session.json').get('collect')
            except FileNotFoundError:
                collecting = False
            if collecting:
                wait_for_service_exit(run, collect=True)
            session = attach(run, node, protocol, browse)
    if upgrade_unpaused:
        request(session, '/action', {'op':'pause','value':False})
    if not args.resume or (args.bind_chat and not browse):
        bind_run(link, run)
    if args.begin_file or args.continue_file:
        for _ in range(300):
            status=request(session,'/state')['connection']
            if status=='ready' or (status=='idle' and session.get('shared')):
                break
            if status!='正在连接':
                sys.exit(status)
            time.sleep(.1)
        else:
            sys.exit('等待蜂群连接超时，请稍后续接同一运行')
        if args.begin_file:
            action = {'op':'begin','goal':args.begin_file.read_text()}
            profile = chat_profile()
            if profile:
                action['chatProfile'] = profile
        else:
            target = (args.to or 'coordinator').lstrip('@')
            action = {'op':'followup', 'id':'@plan' if (target == 'coordinator' or args.to == '@plan') else target,
                      'text':args.continue_file.read_text()}
        receipt = request(session, '/action', action)
        if args.continue_file:
            print(json.dumps({'message':receipt['id'], 'status':receipt['status'], 'paused':receipt['paused']}))
    print('运行目录 ' + str(run), flush=True)
    if browse:
        links = request(session, '/ticket')
        watch = links['watch']
        if not re.fullmatch(re.escape(session['url']) + r'/watch/[a-f0-9]+', watch):
            sys.exit('观看地址无效，请检查原面板')
        if args.bind_chat:
            bind_run(link, run)
        print(json.dumps(links if args.panel and saved.get('runtime') == IDENTITY else {'watch': watch, 'reopen': reopen_command(run)}, ensure_ascii=False))
    elif args.panel:
        links=request(session, '/ticket')
        print(json.dumps(links))
    elif not (args.no_open or args.continue_file or args.begin_file):
        link = request(session, '/ticket')['url']
        if sys.platform == 'darwin':
            subprocess.run(['open', link], check=True)
        else:
            import webbrowser
            if not webbrowser.open(link):
                sys.exit('浏览器未能打开，请在桌面环境使用 --resume 重新打开。')


if __name__ == '__main__':
    main()
