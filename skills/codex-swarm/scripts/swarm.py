#!/usr/bin/env python3
"""Start, reopen or inspect a local Swarm run."""
import argparse
import hashlib
import json
import os
import shutil
import sqlite3
from contextlib import closing
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from uuid import uuid4


def read(path):
    return json.loads(path.read_text())


def request(session, route, body=None):
    payload = json.dumps(body).encode() if body is not None else None
    query = urllib.request.Request(session['url'] + route, data=payload, headers={
        'Authorization': 'Bearer ' + session['token'], 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(query, timeout=100 if body else 3) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        if route == '/action':
            raise SystemExit(json.load(exc).get('error', str(exc))) from exc
        raise


def chat_link(workspace):
    chat = os.getenv('CODEX_THREAD_ID')
    if chat:
        key = hashlib.sha256(chat.encode()).hexdigest()
        return workspace / 'work' / 'codex-swarm' / ('.chat-' + key)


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


def review_status(state):
    # A just-finished verdict can be saved before the repair or approval decision.
    # In that interval all model turns may say "done" while the review is pending.
    reviews = {t['id']: t['acceptance'] for t in state.get('tasks', []) if t.get('acceptance')}
    pending = [key for key, review in reviews.items() if review.get('stage') in ('checking', 'reworking')]
    reserved = [t['id'] for t in state.get('tasks', []) if t.get('status') == 'queued' and t.get('recheckReserved')]
    return dict(reviews=reviews, pendingReviews=pending, reservedRechecks=reserved,
                mailBudget=state.get('mailBudget'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    version = read(Path(__file__).resolve().parents[1] / 'package.json')['version']
    parser.add_argument('--version', action='version', version='codex-swarm ' + version)
    parser.add_argument('--workspace', type=Path, default=Path.cwd())
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--goal')
    group.add_argument('--goal-file', type=Path)
    group.add_argument('--resume', type=Path)
    group.add_argument('--status', type=Path)
    group.add_argument('--chat-status', action='store_true', help='Inspect the current chat binding in this workspace')
    group.add_argument('--resume-chat', action='store_true', help='Reopen the swarm bound to this chat and workspace')
    parser.add_argument('--continue-file', type=Path, help='Send a follow-up silently (use --panel for links)')
    parser.add_argument('--to', help='Existing member for the follow-up (default: coordinator)')
    parser.add_argument('--begin-file', type=Path, help='Assign a goal to a resumed empty hive silently (use --panel for links)')
    parser.add_argument('--write', action='store_true', help='Allow workers to edit the selected workspace')
    parser.add_argument('--default-model', help='Preferred available model for a new run (env: CODEX_SWARM_DEFAULT_MODEL)')
    parser.add_argument('--max-parallel', type=int, help='Optional ceiling for simultaneous tasks and replies, default automatic')
    parser.add_argument('--max-reworks', type=int, help='Automatic fixes per isolated writer, default 2, 0 disables')
    parser.add_argument('--turn-budget', type=int, help='Total worker and reply attempts, excluding initial planning')
    parser.add_argument('--stall-seconds', type=int, help='Inactivity threshold in seconds (default 180)')
    presentation = parser.add_mutually_exclusive_group()
    presentation.add_argument('--no-open', action='store_true')
    presentation.add_argument('--panel', action='store_true', help='Print one-time URL for the Codex side panel')
    args = parser.parse_args()
    workspace = args.workspace.resolve(strict=True)
    link = chat_link(workspace)
    for flag, value in [('--max-parallel', args.max_parallel), ('--turn-budget', args.turn_budget)]:
        if value is not None and (not 1 <= value <= 2**53-1 or args.resume or args.resume_chat or args.status or args.chat_status):
            parser.error(flag + ' requires a positive integer on a new run')
    if args.max_reworks is not None and (not 0 <= args.max_reworks <= 2**53-1 or args.resume or args.resume_chat or args.status or args.chat_status):
        parser.error('--max-reworks requires a nonnegative integer on a new run')
    if args.write and (args.resume or args.resume_chat or args.status or args.chat_status):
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
                summary = dict(run=str(run), goal=state.get('goal') or state.get('initialGoal'),
                               mode=state['mode'], swarmVersion=state.get('swarmVersion'),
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
        print(json.dumps({**review_status(s), **{k: s.get(k) for k in ('goal','paused','planner','tasks','swarmVersion','turnsUsed','parallelLimit','turnBudget','maxReworks','cooldownUntil','recoveryLimit')}, 'connection':s.get('connection','正在连接'), 'queenSettings':s.get('queenSettings'), 'stallSeconds':s.get('stallSeconds',180), 'messages':s.get('messages',[]),
                          'pendingProgress':s.get('pendingProgress',[]), 'unsent':s.get('unsent',[])}, ensure_ascii=False))
        return
    try:
        import fcntl
    except ImportError:
        parser.error('Launching Swarm requires macOS, Linux or WSL (POSIX file locking)')
    if args.resume:
        run = args.resume.resolve(strict=True)
        workspace = Path(read(run / 'state.json')['cwd'])
        if not workspace.is_dir() or (run.parent.name == 'codex-swarm' and run.parent.parent.name == 'work'
                                     and run.parent != workspace.resolve() / 'work' / 'codex-swarm'):
            parser.error('工作区或运行目录已移动，请核对原路径')
    else:
        run = workspace / 'work' / 'codex-swarm' / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid4().hex[:6])
        run.mkdir(mode=0o700, parents=True)
        goal = args.goal_file.read_text() if args.goal_file else args.goal
        state = dict(cwd=str(workspace), mode='workspace-write' if args.write else 'read-only',
                     maxReworks=2 if args.max_reworks is None else args.max_reworks,
                     parallelLimit=args.max_parallel, turnBudget=args.turn_budget, chatProfile=chat_profile(),
                     defaultModel=(args.default_model or os.getenv('CODEX_SWARM_DEFAULT_MODEL', '')).strip(),
                     stallSeconds=args.stall_seconds or 180, initialGoal=goal, goal='', tasks=[], planner=None, paused=False, version=1)
        file = run / 'state.json'
        file.touch(mode=0o600)
        file.write_text(json.dumps(state))
    with (run / 'launch.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        session_file = run / 'session.json'
        session = None
        upgrade_unpaused = False
        if session_file.exists():
            try:
                session = read(session_file)
                old_state = request(session, '/state')
                connection = old_state['connection']
                old_idle = 'messages' not in old_state and all(t['status'] in ('done','stopped','failed') for t in [old_state.get('planner'), *old_state['tasks']] if t)
                upgrade_unpaused = old_idle and not old_state['paused']
                if old_idle or connection not in ('ready', '正在连接'):
                    request(session, '/action', {'op':'close'})
                    for _ in range(50):
                        if not session_file.exists():
                            break
                        time.sleep(.1)
                    if session_file.exists():
                        sys.exit('旧服务仍在关闭，请稍后重开同一次运行')
                    session = None
            except (OSError, ValueError):
                session = None
        if not session:
            node = shutil.which('node')
            if not node or not shutil.which('codex'):
                sys.exit('需要 Node.js 和已登录的 Codex CLI')
            session_file.unlink(missing_ok=True)
            with (run / 'server.log').open('ab') as log:
                proc = subprocess.Popen([node, str(Path(__file__).with_name('server.mjs')), str(run)],
                                        cwd=workspace, stdin=subprocess.DEVNULL, stdout=log,
                                        stderr=log, start_new_session=True)
            for _ in range(120):
                if session_file.is_file():
                    session = read(session_file)
                    break
                if proc.poll() is not None:
                    break
                time.sleep(.1)
            if not session:
                sys.exit('面板启动失败，见 ' + str(run / 'server.log'))
    if upgrade_unpaused:
        request(session, '/action', {'op':'pause','value':False})
    if not args.resume:
        bind_run(link, run)
    if args.begin_file or args.continue_file:
        for _ in range(300):
            status=request(session,'/state')['connection']
            if status=='ready':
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
    if args.panel:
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
