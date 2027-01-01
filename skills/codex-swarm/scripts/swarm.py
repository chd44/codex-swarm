#!/usr/bin/env python3
"""Native chat dispatcher and read-only pixel panel. Never opens a browser."""
import argparse
import datetime as dt
import runpy
import hashlib
import http.server
import json
import ntpath
import os
import re
import secrets
import signal
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from uuid import uuid4
from urllib.parse import quote

SCRIPTS = Path(__file__).resolve().parent
# -I deliberately excludes the checkout and working directory from sys.path.
# Load only the helper next to this launcher, including from a standalone ZIP.
host = runpy.run_path(str(SCRIPTS / 'host_files.py'))
private_bytes = host['private_bytes']
require_private = host['require_private']
lock_file = host['lock_file']
WINDOWS = sys.platform == 'win32'
if WINDOWS:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8', newline='\n')


def windows_program(name, workspace=None):
    for entry in os.get_exec_path():
        folder = Path(entry.strip('"'))
        if folder.is_absolute() and (folder / name).is_file():
            resolved = (folder / name).resolve(strict=True)
            if folder != Path.cwd() and (workspace is None or not resolved.is_relative_to(workspace)):
                return str(resolved)
    raise FileNotFoundError('请核对 PATH，找不到 ' + name)


def node():
    if not WINDOWS:
        return 'node'
    return windows_program('node.exe')


def git_command(workspace):
    git = windows_program('git.exe', workspace) if WINDOWS else 'git'
    return [git, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='+os.devnull,
            '-C', str(workspace)]


def git_environment():
    clean = {k: v for k, v in os.environ.items() if not k.upper().startswith('GIT_') or k.upper() == 'GIT_CEILING_DIRECTORIES'}
    return dict(clean, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                GIT_OPTIONAL_LOCKS='0', GIT_TERMINAL_PROMPT='0')


def local_href(path):
    return path.as_uri() if WINDOWS else quote(str(path), safe='/')


ENGINE_VERSION = json.loads((SCRIPTS.parent / 'package.json').read_text(encoding='utf-8'))['version']
CHANNEL = 'test' if os.environ.get('CODEX_SWARM_TEST') == '1' else 'native'
THREAD = os.getenv('CODEX_THREAD_ID')
CHAT_HOME = Path(os.getenv('CODEX_HOME') or Path.home() / '.codex').expanduser().resolve()


def run_root(workspace):
    return workspace / 'work' / 'codex-swarm' / ('.' + CHANNEL)


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def chat_link(workspace):
    chat = os.getenv('CODEX_THREAD_ID')
    if chat:
        key = hashlib.sha256(chat.encode()).hexdigest()
        return run_root(workspace) / ('.chat-' + key)


def linked_run(link, *, legacy=False):
    if not link or not link.is_file():
        return None
    if legacy:
        require_private(link, writable_only=True)
        name = link.read_text(encoding='utf-8').strip()
    else:
        name = private_bytes(link, 80).decode('ascii')
        require(RUN_ID.fullmatch(name), '聊天绑定无效')
    if not name or name.startswith('.') or Path(name).name != name:
        raise SystemExit('聊天绑定无效，请使用 --run 指定运行目录')
    run = link.parent / name
    if host['is_link'](run) or not (run / 'state.json').is_file():
        raise SystemExit('已绑定的运行目录不可用，请检查原目录')
    return run


def replace_file(source, target):
    # A short-lived reader on Windows can prevent renaming the destination.
    # Retry only the same atomic rename. Never truncate or unlink the old file.
    for attempt in range(6):
        try:
            os.replace(source, target)
            return
        except PermissionError as error:
            if not WINDOWS or error.winerror not in (5, 32, 33) or attempt == 5:
                raise
            time.sleep(0.01 * 2**attempt)


def bind_run(link, run):
    if link:
        temp = link.with_name(link.name + '.' + uuid4().hex + '.tmp')
        try:
            temp.touch(mode=0o600, exist_ok=False)
            host['secure_file'](temp)
            temp.write_bytes(run.name.encode('ascii'))
            replace_file(temp, link)
        finally:
            temp.unlink(missing_ok=True)


RUN_ID = re.compile(r'[0-9]{8}-[0-9]{6}-[a-f0-9]{6}')


def board_marker(run):
    return run / ('Swarm-' + run.name + '.swarmboard')


def marker_text(run):
    return ('Swarm 3.1 · ' + run.name + '\n请在原聊天用「Swarm · 蜂巢」打开此文件。'
            '若只看到文字，请在原聊天发送「重新打开蜂巢看板」。\n')


def board_link(run, owner):
    marker = board_marker(run)
    if THREAD and THREAD == owner:
        try:
            if private_bytes(marker, 511) == marker_text(run).encode():
                return dict(board_path=str(marker), open_board='[打开蜂巢看板](' + local_href(marker) + ')')
        except (OSError, ValueError):
            pass
    return dict(open_board=None)


def finished(state):
    return bool(state['tasks']) and all(t['status'] in ('done', 'failed', 'stopped') for t in state['tasks'])


RENDER_FIELDS = ('at', 'rendered', 'first', 'updates', 'total', 'done', 'accepted')


def read_render(file, state):
    tasks = state['tasks']
    try:
        receipt = json.loads(private_bytes(file, 4095))
    except (OSError, ValueError) as exc:
        raise ValueError('侧栏回执不可读取或文件不安全') from exc
    require(isinstance(receipt, dict) and type(receipt.get('expanded')) is bool
            and all(type(receipt.get(k)) is int and 0 <= receipt[k] < 2**53 for k in RENDER_FIELDS)
            and 0 < receipt['first'] <= receipt['rendered'] <= state['version']
            and 0 < receipt['at'] <= time.time()*1000+1000 and receipt['updates'] > 0
            and receipt['accepted'] <= receipt['done'] <= receipt['total'] == len(tasks), '侧栏进度无效')
    # Earlier frames can legitimately lag behind a completed task.
    if receipt['rendered'] == state['version']:
        require(receipt['done'] == sum(t['status'] == 'done' for t in tasks)
                and receipt['accepted'] == sum((t.get('acceptance') or {}).get('stage') in
                       ('passed', 'applied') for t in tasks), '侧栏回执与当前任务数不符')
    return receipt


def render_status(run, state):
    """Return (final frame confirmed, recently expanded frame still behind)."""
    pending = False
    now = time.time() * 1000
    for name in ('.board-link.json', '.sidebar.json'):
        try:
            receipt = read_render(run/name, state)
            if receipt['expanded']:
                if receipt['rendered'] < state['version']:
                    pending |= now - receipt['at'] <= 90000
                else:
                    return True, False
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return False, pending


def final_render(run, state, *, wait=False):
    current, pending = render_status(run, state)
    if not wait or not pending:
        return current
    # The panel may be between polls (up to 8 s), then needs another poll
    # to acknowledge the frame. Share one grace window across repeated calls.
    try:
        age = max(0, time.time() - (run/'state.json').stat().st_mtime)
    except OSError:
        return False
    deadline = time.monotonic() + max(0, 11 - age)
    while pending:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        time.sleep(min(.25, remaining))
        current, pending = render_status(run, state)
    return current and checked(run)['state'] == state


def publish_replay(run, state, create, historical):
    version = state['version']
    prefix = f'Swarm-{run.name}-v{version}-'
    if not create and not any(run.glob(prefix+'*.html')):
        return None
    # Regenerate from the verified public view even on cache hits. Never
    # return a link to HTML solely because its filename looks legitimate.
    binding = [historical['version'], historical['coreId']] if historical else []
    data = subprocess.run([node(), str(SCRIPTS/'replay.mjs'), state['cwd'], run.name, str(version), *binding],
                          stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30,
                          env={**os.environ, 'SWARM_HOST_PYTHON': sys.executable}).stdout
    require(data.startswith(b'<!doctype html>') and data.rstrip().endswith(b'</html>'), '回放内容无效')
    dest = run/(prefix+hashlib.sha256(data).hexdigest()[:20]+'.html')
    if not os.path.lexists(dest):
        if not create:
            return None
        fd, temp = tempfile.mkstemp(dir=run, prefix='.replay-')
        try:
            with os.fdopen(fd, 'wb') as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            require(checked(run)['state'] == state, '状态已变化，请重新取得链接')
            try:
                if WINDOWS:
                    # Same-directory rename on Windows never replaces an existing file.
                    # Some desktop sandboxes do not permit creating hard links.
                    os.rename(temp, dest)
                    temp = None
                else:
                    os.link(temp, dest)
            except FileExistsError:
                pass
        finally:
            if temp is not None:
                Path(temp).unlink(missing_ok=True)
    require(private_bytes(dest, len(data)) == data, '回放副本已变化')
    return dict(replay_path=str(dest), open_replay='[打开蜂巢离线回放]('+local_href(dest)+')')


def delivery_links(run, state, *, create=False, force=False, historical=None):
    links = board_link(run, state['owner'])
    if force:
        require(links['open_board'] and finished(state), '仅可导出本聊天已结束的侧栏任务')
    if not links['open_board'] or not finished(state):
        return links
    links['preferred_board'] = links['open_board']
    if not force and final_render(run, state, wait=create):
        return links
    try:
        replay = publish_replay(run, state, create, historical)
        if replay:
            # Older chats may only understand open_board. Give those clients
            # the usable link too, with the native route available separately.
            links.update(replay, native_board=links['open_board'], open_board=replay['open_replay'],
                         preferred_board=replay['open_replay'])
        else:
            links['replay_pending'] = True
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        # Display failure must never roll back observations or replay commands.
        links['replay_error'] = '未能核对或保存回放。原记录保留，请检查目录权限与剩余空间后重试。'
    return links


def reopen_command(run):
    if RUN_ID.fullmatch(run.name):
        return '$codex-swarm 打开 ' + run.name
    return None
def has_git_baseline(workspace):
    env = git_environment()
    try:
        result = subprocess.run([*git_command(workspace), 'rev-parse', '--is-inside-work-tree',
                                 '--verify', 'HEAD^{commit}'], env=env, timeout=10,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and result.stdout.startswith(b'true\n')


def parallel_base(workspace):
    env = git_environment()
    def git(*args):
        return subprocess.check_output([*git_command(workspace), *args], env=env,
                                       timeout=10, stderr=subprocess.DEVNULL).strip()
    try:
        base = git('rev-parse', '--verify', 'HEAD^{commit}')
        # An unrelated empty or ignored folder below a checkout must never
        # acquire the parent's baseline just because Git walked upwards.
        if git('rev-parse', '--show-prefix') and git('cat-file', '-t', 'HEAD:./') != b'tree':
            return None
        if not git('status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude)work/codex-swarm'):
            return base.decode('ascii')
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    return None


def isolation_status():
    result = subprocess.run([node(), str(SCRIPTS/'isolation.mjs'), '--probe'],
                            capture_output=True, encoding='utf-8', timeout=120 if WINDOWS else 60,
                            env={**os.environ, 'SWARM_GUARD_PYTHON': sys.executable})
    require(result.returncode == 0, '隔离能力检测失败，请核对运行环境')
    status = json.loads(result.stdout)
    require(isinstance(status.get('available'), bool), '隔离能力回执无效')
    return status


def select_route(args, workspace):
    # The current chat supplies project facts. Never parse the goal as flags,
    # infer authorization from prose, or call a model to classify a request.
    units = args.parallel_units or 1
    for n in (args.max_parallel, args.turn_budget):
        if n is not None:
            require(type(n) is int and 0 < n < 2**53, '并发与轮次上限必须是正整数')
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
    if args.explain_route and args.write:
        status = isolation_status()
        if not status['available']:
            blocker = status['reason']
        elif selected in ('independent','swarm') and not blocker and not parallel_base(workspace):
            blocker = '写入需要干净且已有提交的 Git 基线'
    capacity = min(units, args.max_parallel or units) if base else None
    if capacity:
        reason += f'，隔离写入并发上限 {capacity}'
    return dict(heavyUnits=args.heavy_units, lightweight=args.lightweight, parallelBase=base, writerCapacity=capacity,
                selected=selected, requested=choice, reason=reason, ready=not blocker,
                blocker=blocker, parallelUnits=units, sharedCore=args.shared_core, needsReview=review)


def unique_json(text):
    def distinct(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError('契约字段或成员编号重复')
        return dict(pairs)

    return json.loads(text, object_pairs_hook=distinct)


def read_contract_json(path):
    return unique_json(path.read_text(encoding='utf-8-sig'))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def save(file, obj):
    fd, tmp = tempfile.mkstemp(dir=file.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as output:
            json.dump(obj, output, ensure_ascii=False, allow_nan=False)
            output.flush()
            os.fsync(output.fileno())
        require_private(Path(tmp))
        replace_file(tmp, file)
    finally:
        Path(tmp).unlink(missing_ok=True)


def engine(**params):
    result = subprocess.run([node(), str(SCRIPTS / 'engine.mjs')], text=True, encoding='utf-8',
                            input=json.dumps(params, allow_nan=False), capture_output=True, timeout=250 if WINDOWS else 90,
                            env={**os.environ, 'SWARM_GUARD_PYTHON':sys.executable})
    require(result.returncode == 0, result.stderr.strip() or '原生桥接失败')
    return json.loads(result.stdout)


def rollout_record(line, offset):
    # A complete bad line could hide a command. Never advance past it or
    # include the worker's arguments in the error.
    try:
        return json.loads(line.decode('utf-8'))
    except (ValueError, RecursionError):
        raise ValueError(f'工蜂事件记录损坏（字节偏移 {offset}），无法解析完整 JSON 行。'
                         '已暂停核对，请修复原始记录后重试，不能跳过该行') from None


def source(thread, owner, role, day=None):
    # Only inspect the specified direct child's trace, never search other conversations.
    require(thread != owner and re.fullmatch('[a-f0-9-]{36}', thread or ''), '需要独立子线程')
    today = dt.date.today()
    days = [dt.date.fromisoformat(day)] if day else [today+dt.timedelta(days=i) for i in (-1, 0, 1)]
    matches = [f for d in days for f in (CHAT_HOME/'sessions'/d.strftime('%Y/%m/%d')).glob('rollout-*-'+thread+'.jsonl')]
    require(len(matches) == 1 and matches[0].resolve() == matches[0], '未找到唯一的工蜂事件记录')
    path = matches[0]
    with path.open('rb') as f:
        header = rollout_record(f.readline(), 0)
        meta = header.get('payload') if isinstance(header, dict) else None
        require(isinstance(meta, dict) and meta.get('id') == thread and meta.get('parent_thread_id') == owner
                and meta.get('agent_path') == role, '工蜂不属于当前蜂后或岗位')
        offset = f.tell()
    return path, offset


def command_text(command):
    # Accept one shell argument or an exact argv. Never run a line from an event.
    if isinstance(command, str):
        return command
    if not isinstance(command, list) or not all(isinstance(x, str) for x in command):
        return None
    if len(command) == 3 and command[0] in ('bash','sh','zsh','/bin/bash','/bin/sh','/bin/zsh','/usr/bin/bash') and command[1] in ('-c','-lc'):
        return command[2]
    return shlex.join(command)


def powershell_control(line):
    """Read the documented literal JSON pipeline without evaluating shell code."""
    # PowerShell also recognizes curly quotes as delimiters. Only the explicit
    # ASCII quoting forms in the dispatch protocol can earn an exemption.
    if any(c in line for c in '\0\r\n‘’“”'):
        return [], None
    line = line.strip()
    payload = None
    pipe = re.match(
        r"(?i)(?:\$OutputEncoding\s*=\s*\[System\.Text\.UTF8Encoding\]::new\(\$false\)\s*;\s*)?"
        r"'((?:[^']|'')*)'\s*\|\s*(?=&)", line)
    if pipe:
        payload = pipe[1].replace("''", "'")
        line = line[pipe.end():]
    line = re.sub(r'^&[ \t]+', '', line)
    word = re.compile(r"""(?:'((?:[^']|'')*)'|"([^"$\x60]*)"|([\w.:/\\-]+))(?=[ \t]|\Z)""")
    argv = []
    while line:
        match = word.match(line)
        if not match or len(argv) >= 7:
            return [], None
        argv.append(match[1].replace("''", "'") if match[1] is not None else match[2] or match[3] or '')
        line = line[match.end():].lstrip(' \t')
    return argv, payload


def control_call(command, run, member):
    """Recognize only a single literal invocation of this run's dispatcher."""
    line = command_text(command)
    if not line or any(c in line for c in '\0\r\n'):
        return False
    payload = None
    if WINDOWS:
        # Native argv or PowerShell's literal call operator, never a script block.
        if isinstance(command, list) and ntpath.basename(command[0]).lower() in (
                'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'):
            if (len(command) < 3 or command[-2].lower() not in ('-command', '-c')
                    or any(x.lower() not in ('-noprofile','-nologo','-noninteractive') for x in command[1:-2])):
                return False
            line = command[-1]
        elif isinstance(command, list):
            line = None
        if line is not None:
            argv, payload = powershell_control(line)
        else:
            argv = command
    else:
        # Quoted JSON, spaces and escaped path characters are data, never shell syntax.
        if not re.fullmatch(r"""(?:[ \t]|[\w./:+-]|'[^']*'|"(?:[^"\\$\x60]|\\.)*"|\\.)+""", line):
            return False
        try:
            argv = shlex.split(line)
        except ValueError:
            return False
    if not argv or argv[0] not in ('python3', sys.executable, *(['python'] if WINDOWS else [])):
        return False
    args = argv[2:] if argv[1:2] == ['-IB'] else argv[1:]
    if args[:3] != [str(SCRIPTS/'swarm.py'), '--run', run]:
        return False
    if args[3:] == ['--command-stdin']:
        if payload is None:
            return True  # An argv-only event carries no pipe contents.
    elif payload is not None or len(args) != 5:
        return False
    elif args[3] == '--command-file':
        return bool(args[4]) and not args[4].startswith('-')  # Never open a path from an observation.
    elif args[3] == '--command':
        payload = args[4]
    else:
        return False
    try:
        action = unique_json(payload)
    except (ValueError, RecursionError):
        return False
    return (isinstance(action, dict) and action.get('id') == member and
            action.get('op') in ('join', 'ack', 'deliver', 'propose', 'case_result', 'send'))


def same_command_directory(here, cwd):
    if not isinstance(here, str):
        return False
    if not WINDOWS:
        return here in (cwd, 'file://'+cwd, Path(cwd).as_uri())
    # Normalize only drive case and slash spelling. Keep the rest exact,
    # including directory case (NTFS may be case-sensitive) and URI authority.
    expected = cwd.replace('\\', '/')
    if not re.match(r'^[A-Za-z]:/', expected):
        return False
    raw = here.replace('\\', '/')
    for drive in (expected[0].upper(), expected[0].lower()):
        local = drive + expected[1:]
        if raw in (local, 'file://'+local, 'file:///'+local, 'file:///'+local[:2]+quote(local[2:])):
            return True
    return False


def scan(state, cursors, joining=None):
    packets, actor = [], {'thread': THREAD}
    for task in state['tasks']:
        key = task['id']
        new = joining == key
        thread = THREAD if new else task.get('thread')
        if not thread:
            continue
        if new:
            require(task.get('lease') and task['status'] == 'starting', '派工编号、父会话或轮次不符，岗位可能已经登记')
        role = task['lease']['path'] if new else task['path']
        cur = cursors.setdefault(thread, {})
        path, begin = source(thread, state['owner'], role, cur.get('day'))
        stat = path.stat()
        require(cur.get('inode', stat.st_ino) == stat.st_ino and stat.st_size >= cur.get('offset', begin),
                '工蜂记录被替换或截断，暂停核对')
        cur.update(inode=stat.st_ino, day='-'.join(path.parts[-4:-1]))
        with path.open('rb') as stream:
            stream.seek(cur.get('offset', begin))
            while True:
                start = stream.tell()
                line = stream.readline()
                if not line.endswith(b'\n'):
                    break
                row = rollout_record(line, start)
                if not isinstance(row, dict) or row.get('type') not in ('event_msg', 'token_usage_record'):
                    continue
                p = row.get('payload')
                if not isinstance(p, dict):
                    continue
                kind = p.get('type')
                if kind == 'item_completed' and not isinstance(p.get('item'), dict):
                    continue
                if kind == 'task_started':
                    cur['turn'] = p['turn_id']
                    cur['ended'] = False
                    continue
                turn = p.get('turn_id') or cur.get('turn')
                if not turn:
                    continue
                require(isinstance(row.get('timestamp'), str), '工蜂事件缺少有效时间')
                at = int(dt.datetime.fromisoformat(row['timestamp'].replace('Z', '+00:00')).timestamp()*1000)
                ev = dict(id=key, thread=thread, turn=turn, at=at, key=start)
                if row['type'] == 'token_usage_record' and p.get('turn_token_usage'):
                    ev.update(kind='usage', model=p.get('model') or p.get('model_id'), usage=p['turn_token_usage'], key=p.get('response_id') or start)
                elif kind in ('task_complete', 'turn_aborted', 'task_aborted', 'turn_cancelled'):
                    if turn == cur.get('turn'):
                        cur['ended'] = True
                    ev.update(kind='end' if kind == 'task_complete' else 'abort', key=turn)
                elif kind == 'item_completed' and p['item'].get('type') == 'CommandExecution':
                    item = p['item']
                    ev.update(kind='command', exit=item.get('exit_code'), key=item.get('id'))
                    if task.get('snapshot'):
                        # Never persist arguments, output, or paths of unrelated commands.
                        command = command_text(item.get('command'))
                        control = control_call(item.get('command'), state['runDir'], key)
                        expected = task.get('checks') or []
                        if command in expected:
                            ev['checkIndex'] = expected.index(command)
                        cwd = str(Path(state['runDir'])/task['snapshot']['key'])
                        here = item.get('cwd')
                        # A native notification may contain a local file URI. Compare
                        # only the exact expected path and its URI, never a remote host.
                        same = same_command_directory(here, cwd)
                        ev.update(check=False if control else True if isinstance(command,str) and command.strip() else None,
                                  cwd=cwd if same else None)
                elif kind == 'item_completed' and p['item'].get('type') == 'SubAgentActivity':
                    ev.update(kind='interaction', key=p['item'].get('id', start))
                else:
                    continue
                if not new:
                    packets.append(ev)
            cur['offset'] = start
        if thread == THREAD and not cur.get('ended'):
            actor.update(path=role, parent=state['owner'], turn=cur.get('turn'))
    return sorted(packets, key=lambda e:e['at']), actor


def checked(run):
    run = run.absolute()
    require(RUN_ID.fullmatch(run.name) and run == run.resolve(strict=True), '运行路径无效')
    require_private(run, directory=True)
    file = run/'state.json'
    record = json.loads(private_bytes(file, 64 * 1024 * 1024))
    state = record['state']
    require(state.get('native') == 3 and run_root(Path(state['cwd'])) == run.parent
            and state['runDir'] == str(run), '拒绝接管旧版本或其他工作区')
    return record


def watch_cases(run, command):
    """Owner opt-in for one assignment only. Exit on replacement or timeout."""
    require(set(command)=={'op','id'}, '监听只接受岗位编号')
    until=time.monotonic()+600
    bound=None
    count=0
    while time.monotonic()<until:
        state=checked(run)['state']
        require(THREAD and THREAD==state['owner'], '只有蜂后可开启反例执行')
        t=next((x for x in state['tasks'] if x['id']==command['id']),None)
        require(t and t.get('counterexamples') and t.get('snapshot'), '需要已派出的反例验收岗位')
        identity=(t['snapshot']['revision'],t['round']+int(t['status']=='starting'))
        if bound is None:
            bound=identity
        if identity!=bound or t['status'] not in ('starting','running') or (t['status']=='running' and t.get('submission')):
            return {'executed':count}
        if not state['paused'] and t['status']=='running':
            todo=next((c for c in t['probe'].get('cases',[]) if not c.get('receipt')),None)
            if todo:
                if transact(run,dict(op='run_case',id=t['id'],key=todo['key']),watch=bound):
                    count+=1
                continue
        time.sleep(.4)
    return {'executed':count,'timeout':True}



def transact(run, command=None, *, watch=None):
    require(THREAD, '需要当前聊天')
    require(checked(run)['state'].get('swarmVersion') == ENGINE_VERSION,'原任务请用创建时的版本继续')
    with lock_file(run/'chat.lock'):
        record = checked(run)
        state = record['state']
        owner = THREAD == state['owner']
        joining = command['id'] if command and command['op'] == 'join' else None
        require(owner or joining or command and any(t.get('thread') == THREAD for t in state['tasks']),
                '未登记的聊天')
        events, actor = scan(state, record['cursors'], joining)
        # Commit observations separately. A refused action must not erase a stop or a late receipt.
        if events:
            changed = engine(state=state, events=events)
            state = changed['state']
            record.update(state=state, view=changed['view'])
            save(run/'state.json', record)
        if not command:
            return record['view']
        if watch:
            # Recheck under chat.lock after observation. A competing watcher
            # may already have executed this exact proposal or ended the turn.
            member = next(t for t in state['tasks'] if t['id'] == command['id'])
            if (not owner or state['paused'] or member['status'] != 'running' or member.get('submission')
                    or (member['snapshot']['revision'], member['round']) != watch
                    or not any(c['key'] == command['key'] and not c.get('receipt')
                               for c in member['probe'].get('cases', []))):
                return None
        reply = engine(state=state, command=command, who=actor)
        record.update(state=reply['state'], view=reply['view'])
        save(run/'state.json', record)
        result = reply['result']
        if isinstance(result, dict) and result.get('tool') in ('spawn_agent', 'followup_task'):
            payload = json.loads(result['args']['message'])
            payload['cli'] = str(SCRIPTS/'swarm.py')
            payload['python'] = sys.executable
            if WINDOWS:
                entry = ('Windows PowerShell 用标准输入提交操作，不要创建、删除临时命令文件。'
                         '每次先设置 $OutputEncoding=[System.Text.UTF8Encoding]::new($false)，然后执行 '
                         """'<join的单行JSON>' | & "<python>" -IB "<cli>" --run "<run>" --command-stdin 登记。"""
                         '替换为所给的绝对路径。JSON 内的单引号在 PowerShell 单引号字符串中写成两个单引号。'
                         '交付时同样用 UTF-8 管道，操作和只读核对分开执行。'
                         '兼容已有 --command-file 或 --command 调用。')
            else:
                entry = '先执行 python3 -IB "<cli>" --run "<run>" --command <join的JSON> 登记。'
            payload['protocol'] = (entry +
                                   '最后用同一命令提交含 op=deliver、id=岗位编号和 text=结论 的 JSON。'
                                   '审查岗另传 verdict=pass/return/blocked，退回时 target 取 returnTargets 中的岗位 id，不能传要求编号。'
                                   '接到有 mailId 的信后，先核对原文，再提交 op=ack、id、mailId、body 和 text=答复。'
                                   '有 requirements 时交付须在 covers 列出实际完成的要求编号。有 excerpts 时按要求提交 findings 数组，每项含 id、answer 和 citations 数组，每条引用含 material、line、quote 原行。'
                                   '代码检查只由蜂后执行受限检查，不能自行执行或用普通命令代替。仅在本次任务范围内操作，禁止浏览器、网络、访问无关目录及再派工。')
            if payload.get('counterexamples'):
                payload['protocol'] += ('先用 op=propose、id、basis=依据、expected=预期 JSON 值、source=仅输出一个 JSON 值的 Python 源码提出反例。'
                    '反例仅支持公开项目函数、普通数据、循环、推导式和限定标准库（如 json、math）。'
                    '不支持栈帧、系统接口、动态执行或异常对象绑定。蜂后受限执行，结果以回执为准。如 pending，用 op=case_result、id、key 查询。match 可放行，mismatch 退回，仅当 error 回执带 fixture 且确属测试构造错误，才可用原 expected 与 replaces=原 key 提交修正版。等待蜂后对比原件和修正版并明确确认，通过 case_result 查询 confirmed。真实不符不得替换，证据不足则 blocked。')
            result['args']['message'] = json.dumps(payload, ensure_ascii=False)
        return result


def initialize(args, workspace):
    spec = read_contract_json(args.plan)
    require(THREAD and isinstance(spec, dict), '须在蜂后聊天中提供分工')
    allowed = {'goal','tasks','requirements','materials','maxReworks','parallelLimit','turnBudget'}
    require(not spec.keys()-allowed, '有尚未适配的契约或未知字段，拒绝降级派工')
    root = run_root(workspace)
    require(root.resolve() == root, '运行路径不可穿过链接')
    run = root / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid4().hex[:6])
    args.heavy_units = args.heavy_units or 0
    for field in ('parallelLimit', 'turnBudget'):
        if field in spec:
            require(type(spec[field]) is int and 0 < spec[field] < 2**53, field+' 必须是正整数')
    if args.max_parallel is None:
        args.max_parallel = spec.get('parallelLimit')
    if args.turn_budget is None:
        args.turn_budget = spec.get('turnBudget')
    args.strategy = args.strategy or 'swarm'
    if args.strategy == 'independent':
        tasks = spec.get('tasks', [])
        writers = [t for t in tasks if isinstance(t,dict) and t.get('workspace')=='worktree']
        reviewers = [t for t in tasks if isinstance(t,dict) and t.get('assignment')=='verifier']
        require(args.write and len(writers)==len(reviewers)==1 and len(tasks)==2 and
                reviewers[0].get('dependencies') == [writers[0].get('id')] and reviewers[0].get('checks'),
                '独立验收需声明一名独立写入岗、一名依赖它的复核岗和已授权的固定检查')
        args.regression = reviewers[0]['checks']
    route = select_route(args, workspace)
    require(route['ready'] and (route['selected']=='swarm' or args.strategy=='independent'),
            route['blocker'] or '当前任务不适合多人派工')
    if args.write:
        require(any(isinstance(t, dict) and t.get('workspace') == 'worktree'
                    for t in spec.get('tasks', [])), '写入计划缺少独立工作树岗位')
        base = parallel_base(workspace)
        require(base, '写入实验仅允许有干净基线的独立 Git 工程')
        route.update(parallelBase=base, writerCapacity=min(args.parallel_units or 1, args.max_parallel or args.parallel_units or 1))
    spec.update(owner=THREAD, runDir=str(run), cwd=str(workspace), write=args.write, routing=route,
                parallelLimit=args.max_parallel, turnBudget=args.turn_budget)
    packet = engine(spec=spec)
    host['private_mkdir'](run)
    require_private(run, directory=True)
    save(run/'state.json', dict(state=packet['state'], view=packet['view'], cursors={}))
    result = {'run':str(run),'routing':route,'tasks':[t['id'] for t in spec['tasks']],
              'panel':None if args.no_panel else 'codex' if args.browser_panel else 'sidebar'}
    if args.write:
        result['isolation'] = packet['state']['isolation']
    if result['panel'] == 'sidebar':
        try:
            flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0)
            with os.fdopen(os.open(board_marker(run), flags, 0o600), 'wb') as marker:
                marker.write(marker_text(run).encode('utf-8'))
            result.update(board_link(run, THREAD))
        except OSError:
            result.update(open_board=None, link_error='链接创建失败，请沿用原面板，不要重建计划')
    bind_run(chat_link(workspace), run)
    return result

def history(workspace):
    rows = []
    root = run_root(workspace)
    for folder in dict.fromkeys([root, root.parent/'.development', root.parent/'.release', root.parent]):
        if not folder.is_dir() or folder.resolve()!=folder:
            continue
        for run in folder.iterdir():
            if not RUN_ID.fullmatch(run.name):
                continue
            try:
                file = run/'state.json'
                if not file.is_file() or file.resolve()!=file:
                    continue
                s = checked(run)['state'] if folder == root else read(file)
                if s['cwd']!=str(workspace) or s.get('runDir',str(run))!=str(run):
                    continue
                size = sum(p.stat().st_size for p in run.rglob('*') if not p.is_symlink() and p.is_file())
                rows.append(dict(id=run.name, storageBytes=size, title=str(s.get('title',''))[:80], members=len(s['tasks']),
                                 channel=folder.name, native=folder==root))
            except (OSError,ValueError,KeyError,TypeError):
                continue
    return sorted(rows,key=lambda r:r['id'],reverse=True)


def panel(run, status_only=False):
    """Keep one server per run. The watch key exists only in this process and the viewer."""
    require(THREAD and checked(run)['state']['owner']==THREAD, '仅蜂后可管理看板')
    lock = run/'.viewer.lock'
    info = run/'.viewer.json'
    if status_only and not lock.exists():
        return {'active':False}
    try:
        with lock_file(lock, blocking=False, create=not status_only):
            if status_only:
                return {'active': False}
            def stop_viewer(signum, frame):
                raise SystemExit(0)
            previous = signal.signal(signal.SIGTERM, stop_viewer)
            try:
                return serve_panel(run, info)
            except KeyboardInterrupt:
                return None
            finally:
                signal.signal(signal.SIGTERM, previous)
                info.unlink(missing_ok=True)
    except BlockingIOError:
        # A second caller must never issue a second browser request.
        for _ in range(15):
            if info.is_file() and not info.is_symlink():
                data = json.loads(private_bytes(info, 4096))
                return dict(active=True, reused=True, port=data['port'], rendered=data['rendered'])
            time.sleep(.02)
        return {'active': True, 'reused': True, 'rendered': None}


def serve_panel(run, info):
    last_seen = time.monotonic()
    rendered = None
    token = 'view-'+secrets.token_hex(32)
    files = {'/':'panel.html','/mentions.js':'mentions.cjs','/flight.json':'art/flight.json'}
    for name in ('panel.css','panel.js','retry.js','review-view.js','flight.js','hive.js'):
        files['/'+name] = name
    for name in ('queen','scout','builder','verifier','scribe','worker','meadow'):
        files['/art/'+name+'.png'] = 'art/'+name+'.png'
    types = {'.html':'text/html','.js':'text/javascript','.cjs':'text/javascript',
             '.css':'text/css','.png':'image/png','.json':'application/json'}

    class Reader(http.server.BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(2)
            super().setup()

        def log_message(self, *args):
            pass

        def send(self, code, data, mime='application/json'):
            self.send_response(code)
            self.send_header('Content-Type',mime)
            self.send_header('Content-Length',str(len(data)))
            self.send_header('Cache-Control','no-store')
            self.send_header('X-Content-Type-Options','nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            self.send(405,b'{"error":"view only"}')

        def do_GET(self):
            nonlocal last_seen, rendered
            if self.headers.get('Host')!=self.server.authority:
                return self.send(403,b'{}')
            if self.path in files:
                f = SCRIPTS/files[self.path]
                return self.send(200,f.read_bytes(),types[f.suffix])
            if self.path!='/state' or not secrets.compare_digest(self.headers.get('Authorization',''),'Bearer '+token):
                return self.send(403,b'{}')
            try:
                view = transact(run)
                last_seen = time.monotonic()
                # The next authenticated poll echoes the last successfully drawn version.
                seen = self.headers.get('X-Swarm-Rendered','')
                if re.fullmatch(r'[0-9]{1,15}',seen) and int(seen)<=view['version'] and (rendered is None or int(seen)>rendered):
                    rendered = int(seen)
                    save(info,dict(port=server.server_port,rendered=rendered))
                self.send(200,json.dumps(view).encode())
            except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
                self.send(503,b'{"error":"observation unavailable"}')

    with http.server.HTTPServer(('127.0.0.1',0),Reader) as server:
        server.authority = '127.0.0.1:'+str(server.server_port)
        save(info,dict(port=server.server_port,rendered=None))
        print(json.dumps(dict(watch='http://'+server.authority+'/#'+token)),flush=True)
        server.timeout=1
        while time.monotonic()-last_seen<90:
            server.handle_request()


def archived_status(run, workspace=None):
    # An explicit local query never attaches, executes an older binary or falls
    # back to another project's chat. The projection uses the existing verifier.
    file = run/'state.json'
    require_private(file, writable_only=True)
    state = read(file)
    require(isinstance(state,dict) and 'state' not in state and 'native' not in state and
            any(k in state for k in ('tasks','pendingProgress','unsent')), '不是可读的旧记录')
    if workspace is not None:
        require(state.get('cwd')==str(workspace) and state.get('runDir',str(run))==str(run), '旧记录工作区不匹配')
    tasks = state.get('tasks',[])
    checks = [t for t in tasks if t.get('checkKind') or t.get('reviewOf')]
    reviews = {t['id']:t['acceptance'] for t in tasks if t.get('acceptance')}
    if checks:
        payload = dict(tasks=checks, receiptProtocol=state.get('receiptProtocol'))
        out = subprocess.run([node(),str(SCRIPTS/'review-state.js')],input=json.dumps(payload),
                             capture_output=True,text=True,encoding='utf-8',timeout=10)
        require(out.returncode==0,'旧复核记录无法验证')
        for t,v in zip(checks,json.loads(out.stdout),strict=True):
            row = dict(stage=v['stage'],scope=t.get('checkKind','worktree'),sources=t.get('dependencies',[]))
            verdict = v.get('verdict',t.get('verdict'))
            if verdict:
                row['execution']=v['execution']
                row.update({key:verdict[key] for key in ('checks','severity','outcomes','recheck') if verdict.get(key)})
            reviews[t['id']] = row
    return dict(viewOnly=True, source='archive', reviews=reviews,
                pendingReviews=[k for k,v in reviews.items() if v.get('stage') in ('checking','reworking')],
                reservedRechecks=[t['id'] for t in tasks if t.get('status')=='queued' and t.get('recheckReserved')],
                maxReworks=state.get('maxReworks'),mailBudget=state.get('mailBudget'),
                pendingProgress=state.get('pendingProgress',[]),unsent=state.get('unsent',[]))


def continue_original(run, *, display_only=False):
    """Only installed, verified builds can receive a command for their own run."""
    state = checked(run)['state']
    version = state.get('swarmVersion')
    if version == ENGINE_VERSION or CHANNEL == 'test':
        return
    base = Path.home()/'.local/share/codex-swarm'
    if SCRIPTS != base/'releases'/('v'+ENGINE_VERSION)/'entry/codex-swarm/scripts':
        return
    if not isinstance(version, str) or not re.fullmatch(r'3\.\d+\.\d+', version):
        return
    registry = base/'sidebar-v1.json'
    if not registry.is_file() or registry.is_symlink():
        return
    require_private(registry, writable_only=True)
    index = read(registry)
    require(isinstance(index, dict) and index.get('format') == 1 and isinstance(index.get('releases'), dict), '旧任务的安装登记无效')
    trusted = index['releases'].get(version)
    if trusted is None:
        return
    require(isinstance(trusted, dict) and isinstance(trusted.get('runtime'), dict),
            '旧任务的运行版本登记无效')
    if state.get('runtime') != trusted['runtime']:
        return
    # Historical display never runs an old command. Keep all work and
    # event collection pinned to the original verified execution version.
    if display_only and finished(state) and version in ('3.1.3','3.2.0','3.2.1','3.3.0','3.4.0','3.5.0','3.5.1','3.5.2','3.5.3','3.5.4','3.5.5','3.5.6','3.5.7','3.5.8'):
        runtime = trusted['runtime']
        require(runtime.get('version') == version and re.fullmatch('[a-f0-9]{64}', runtime.get('coreId', '')),
                '旧任务的运行版本登记无效')
        return runtime
    # Never execute the path from a task, a marker, or the working directory.
    old = base/'releases'/('v'+version)/'entry/codex-swarm/scripts'
    require_private(old, directory=True, writable_only=True)
    h = hashlib.sha256()
    for name in ['../package.json', *sorted(f.name for f in old.iterdir()
                                             if f.suffix in ('.mjs','.cjs','.js','.py'))]:
        file = old/name
        require(not file.is_symlink() and file.is_file(), '旧任务的安装文件异常')
        h.update(name.encode()+b'\0'+file.read_bytes()+b'\0')
    require(h.hexdigest() == trusted['runtime']['coreId'] and
            read(old.parent/'package.json')['version'] == version, '原执行版本已变化，未切换')
    argv = [sys.executable, '-IB', str(old/'swarm.py'), *sys.argv[1:]]
    if WINDOWS:
        # Keep the parent alive while the verified launcher owns stdio.
        raise SystemExit(subprocess.call(argv))
    os.execv(sys.executable, argv)


def positive_limit(value):
    if not re.fullmatch('[0-9]{1,16}', value) or not 0 < int(value) < 2**53:
        raise argparse.ArgumentTypeError('并发与轮次上限必须是正整数')
    return int(value)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace',type=Path,default=Path.cwd())
    parser.add_argument('--version',action='version',version='codex-swarm '+ENGINE_VERSION)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--check-isolation', action='store_true',
                       help='test local write prerequisites without running project code')
    group.add_argument('--plan',type=Path)
    group.add_argument('--run',type=Path)
    group.add_argument('--status',type=Path)
    for option in ['history','chat-status','diagnose','explain-route']:
        group.add_argument('--'+option,action='store_true')
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument('--command', help='one JSON operation from the current chat')
    commands.add_argument('--command-file', type=Path, help='one UTF-8 JSON operation, without shell quoting')
    commands.add_argument('--command-stdin', action='store_true', help='read one UTF-8 JSON operation from a pipe')
    parser.add_argument('--no-panel',action='store_true',help='create this plan without requesting a Codex panel')
    parser.add_argument('--browser-panel',action='store_true',help='request the compatibility viewer explicitly')
    parser.add_argument('--board-link',action='store_true',help='return native link and privately save a missing final replay')
    parser.add_argument('--replay',action='store_true',help='export a read-only replay for a finished sidebar run')
    parser.add_argument('--link-status',action='store_true',help='check a file viewer receipt separately from automatic opens')
    parser.add_argument('--sidebar-status',action='store_true',help='last observed panel render, not an acceptance decision')
    parser.add_argument('--panel-status',action='store_true',help='inspect this run’s viewer without starting it')
    parser.add_argument('--serve',action='store_true',help='serve the local read-only panel without launching any browser')
    parser.add_argument('--strategy',choices=['auto','direct','independent','swarm'])
    for option in ['max-parallel','parallel-units','heavy-units','turn-budget']:
        parser.add_argument('--'+option,type=positive_limit if option in ('max-parallel','turn-budget') else int)
    for option in ['write','needs-review','shared-core','lightweight']:
        parser.add_argument('--'+option,action='store_true')
    parser.add_argument('--regression',action='append')
    a=parser.parse_args()
    if a.check_isolation:
        if any(k not in ('workspace', 'check_isolation') and v is not None and v is not False
               for k, v in vars(a).items()):
            parser.error('--check-isolation 是单独的能力检查')
        return isolation_status()
    if a.command_file is not None:
        a.command = a.command_file.read_text(encoding='utf-8-sig')
    if a.command is not None and not a.command.strip():
        parser.error('请提供一个 JSON 操作')
    has_command = a.command is not None or a.command_stdin
    workspace=a.workspace.resolve(strict=True)
    require(workspace.is_dir(), '工作区路径必须是目录')
    if a.browser_panel and (a.no_panel or not a.plan):
        parser.error('--browser-panel 仅用于显式启用兼容看板')
    queries = (a.sidebar_status, a.link_status, a.board_link, a.replay)
    if any(queries) and (sum(queries)>1 or not a.run or a.serve or a.panel_status or has_command):
        parser.error('侧栏与链接查询仅用于单独查询运行')
    if a.no_panel and not a.plan:
        parser.error('--no-panel 仅用于创建计划')
    if (has_command or a.serve or a.panel_status) and not a.run or sum(map(bool,(has_command,a.serve,a.panel_status)))>1:
        parser.error('请指定运行且不要混用派工和看板')
    if a.parallel_units is not None and a.parallel_units<1 or not 0<=(a.heavy_units or 0)<=(a.parallel_units or 1):
        parser.error('分组参数无效')
    if a.lightweight and a.heavy_units:
        parser.error('轻量任务不能同时包含重任务')
    if a.explain_route:
        a.heavy_units=a.heavy_units or 0
        return select_route(a,workspace)
    if not a.plan and any(getattr(a,k) is not None for k in
                          ('strategy','max_parallel','parallel_units','heavy_units','turn_budget')):
        parser.error('新任务参数不可用于已有运行或只读查询')
    if a.regression:
        parser.error('受限回归执行须由独立环境承担，不可降级')
    if a.plan:
        return initialize(a,workspace)
    if a.write:
        parser.error('现有记录不可扩大权限')
    if a.history:
        return {'runs':history(workspace)}
    run=a.run or a.status or linked_run(chat_link(workspace))
    if not run and a.chat_status and THREAD:
        channel=read(SCRIPTS.parent/'package.json').get('runtimeChannel')
        if channel in ('development','release') and CHANNEL!='test':
            old_link=run_root(workspace).parent/('.'+channel)/chat_link(workspace).name
            require(old_link.resolve()==old_link,'绑定路径无效')
            old=linked_run(old_link, legacy=True)
            if old:
                return archived_status(old,workspace)
    if not run:
        return {'run':None}
    run=run.absolute()
    if a.status and run.parent.name not in ('.native','.test'):
        return archived_status(run)
    if not a.run and not a.status:
        require(THREAD and checked(run)['state']['owner'] == THREAD, '当前聊天与任务绑定不符')
    historical = False
    if (a.run or a.chat_status) and run.parent.name == '.native':
        historical = continue_original(run, display_only=a.board_link or a.chat_status or a.replay)
    if any(queries):
        saved = checked(run)['state']
        require(THREAD and saved['owner']==THREAD and (historical or saved.get('swarmVersion')==ENGINE_VERSION),'仅原任务蜂后可核对侧栏')
        if a.board_link or a.replay:
            return delivery_links(run, saved, create=True, force=a.replay, historical=historical)
        file = run/('.board-link.json' if a.link_status else '.sidebar.json')
        if not os.path.lexists(file):
            return {'rendered':None,'current':saved['version']}
        receipt = read_render(file, saved)
        return dict({k:receipt[k] for k in RENDER_FIELDS},current=saved['version'],expanded=receipt['expanded'])
    if a.serve or a.panel_status:
        return panel(run,a.panel_status)
    if a.command_stdin:
        if sys.stdin is None or sys.stdin.isatty():
            parser.error('--command-stdin 需要通过管道传入一个 UTF-8 JSON 操作')
        payload = sys.stdin.buffer.read(1048577)
        require(len(payload) <= 1048576, '标准输入操作超过 1 MiB')
        a.command = payload.decode('utf-8-sig')
        require(a.command.strip(), '请提供一个 JSON 操作')
    if a.command:
        command=unique_json(a.command)
        require(isinstance(command,dict) and isinstance(command.get('op'),str),'须提供一个 JSON 操作')
        if command['op']=='watch_cases':
            return watch_cases(run,command)
        reply=transact(run,command)
        if command.get('op')=='propose':
            # Release the state lock while waiting for the owner's process.
            until=time.monotonic()+(55 if WINDOWS else 20)
            while reply['status']=='pending' and time.monotonic()<until:
                time.sleep(.45)
                try:
                    reply=transact(run,dict(op='case_result',id=command['id'],key=reply['key']))
                except (ValueError, OSError, subprocess.SubprocessError):
                    # The proposal already committed. Keep its key on a paused or unavailable poll.
                    break
        return reply
    record=checked(run)
    if a.diagnose:
        v=record['view']
        return dict(source='saved',run=run.name,paused=v['paused'],statuses={t['id']:t['status'] for t in v['tasks']})
    if a.chat_status and (historical or record['state'].get('swarmVersion') == ENGINE_VERSION) and THREAD == record['state']['owner']:
        links = delivery_links(run, record['state'], historical=historical)
        if links['open_board']:
            return dict(record['view'], **{k:v for k,v in links.items() if not k.endswith('_path')})
    if a.status or a.chat_status:
        return record['view']
    if record['state']['owner'] != THREAD:
        return record['view']
    view = transact(run)
    if finished(view):
        saved = checked(run)['state']
        if saved['version'] == view['version'] and saved['owner'] == THREAD:
            links = delivery_links(run, saved, create=True)
            if links['open_board']:
                return dict(view, **{k:v for k,v in links.items() if not k.endswith('_path')})
    return view


if __name__=='__main__':
    try:
        result = main()
        if result is not None:
            print(json.dumps(result,ensure_ascii=False))
    except (KeyError,TypeError,ValueError,OSError,subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
