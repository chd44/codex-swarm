#!/usr/bin/env python3
"""Start, reopen or inspect a local Swarm run."""
import argparse
import json
import os
import shutil
import sqlite3
from contextlib import closing
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from uuid import uuid4


def read(path):
    return json.loads(path.read_text())


def request(session, route, body=None):
    payload = json.dumps(body).encode() if body is not None else None
    query = urllib.request.Request(session['url'] + route, data=payload, headers={
        'Authorization': 'Bearer ' + session['token'], 'Content-Type': 'application/json'})
    with urllib.request.urlopen(query, timeout=100 if body else 3) as response:
        return json.load(response)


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, default=Path.cwd())
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--goal')
    group.add_argument('--goal-file', type=Path)
    group.add_argument('--resume', type=Path)
    group.add_argument('--status', type=Path)
    parser.add_argument('--begin-file', type=Path, help='Assign a goal to a resumed empty hive')
    parser.add_argument('--write', action='store_true', help='Allow workers to edit the selected workspace')
    parser.add_argument('--default-model', help='Preferred available model for a new run (env: CODEX_SWARM_DEFAULT_MODEL)')
    parser.add_argument('--stall-seconds', type=int, help='Inactivity threshold in seconds (default 180)')
    presentation = parser.add_mutually_exclusive_group()
    presentation.add_argument('--no-open', action='store_true')
    presentation.add_argument('--panel', action='store_true', help='Print one-time URL for the Codex side panel')
    args = parser.parse_args()
    if args.default_model is not None and (args.resume or args.status or not args.default_model.strip()):
        parser.error('--default-model requires a model ID when starting a new run')
    if args.stall_seconds is not None and (args.stall_seconds < 1 or args.resume or args.status):
        parser.error('--stall-seconds requires a positive value when starting a new run')
    if args.begin_file and not args.resume:
        parser.error('--begin-file requires --resume')
    if args.status:
        s = read(args.status / 'state.json')
        print(json.dumps({**{k: s[k] for k in ('goal','connection','paused','planner','tasks')}, 'queenSettings':s.get('queenSettings'), 'stallSeconds':s.get('stallSeconds',180), 'messages':s.get('messages',[])}, ensure_ascii=False))
        return
    try:
        import fcntl
    except ImportError:
        parser.error('Launching Swarm requires macOS, Linux or WSL (POSIX file locking)')
    workspace = args.workspace.resolve(strict=True)
    if args.resume:
        run = args.resume.resolve(strict=True)
        workspace = Path(read(run / 'state.json')['cwd'])
    else:
        run = workspace / 'work' / 'codex-swarm' / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid4().hex[:6])
        run.mkdir(mode=0o700, parents=True)
        goal = args.goal_file.read_text() if args.goal_file else args.goal
        state = dict(cwd=str(workspace), mode='workspace-write' if args.write else 'read-only',
                     chatProfile=chat_profile(),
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
    if args.begin_file:
        for _ in range(300):
            status=request(session,'/state')['connection']
            if status=='ready':
                break
            if status!='正在连接':
                sys.exit(status)
            time.sleep(.1)
        action = {'op':'begin','goal':args.begin_file.read_text()}
        if os.getenv('CODEX_THREAD_ID'):
            action['chatProfile'] = chat_profile()
        request(session, '/action', action)
    print('运行目录 ' + str(run), flush=True)
    if args.panel:
        links=request(session, '/ticket')
        print(json.dumps(links))
    elif not args.no_open:
        link = request(session, '/ticket')['url']
        if sys.platform == 'darwin':
            subprocess.run(['open', link], check=True)
        else:
            import webbrowser
            if not webbrowser.open(link):
                sys.exit('浏览器未能打开，请在桌面环境使用 --resume 重新打开。')


if __name__ == '__main__':
    main()
