"""A real Git and restricted Python round trip with synthetic local identities."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
ENTRY = ROOT/'scripts/swarm.py'


def main():
    with tempfile.TemporaryDirectory(prefix='写入 ') as parent:
        home = Path(parent).resolve()
        project = home/'项目 A'
        project.mkdir()
        temporary = home/'temp'
        temporary.mkdir()
        env = {k:v for k,v in os.environ.items() if k.upper() in
               ('PATH','USERPROFILE','LOCALAPPDATA','SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','APPDATA','SWARM_ARM64_PYTHON')}
        env.update(HOME=str(home), TEMP=str(temporary), TMP=str(temporary), TMPDIR=str(temporary),
                   CODEX_HOME=str(home), LANG='C.UTF-8', GIT_CONFIG_NOSYSTEM='1',
                   GIT_CONFIG_GLOBAL=os.devnull, GIT_CEILING_DIRECTORIES=str(home))
        sessions = home/'sessions'/datetime.date.today().strftime('%Y/%m/%d')
        sessions.mkdir(parents=True)
        owner = str(uuid.uuid4())

        def cli(*args, thread=owner, bad=False):
            result = subprocess.run([sys.executable, '-IB', ENTRY, '--workspace', project, *args],
                                    env={**env,'CODEX_THREAD_ID':thread}, cwd=project, capture_output=True,
                                    encoding='utf-8', timeout=270)
            assert (result.returncode != 0) == bad, (result.stderr, result.stdout[:160])
            return result.stderr if bad else json.loads(result.stdout)

        status = cli('--check-isolation')
        print(json.dumps(status, ensure_ascii=True), flush=True)
        assert status['available'], 'Native write checks require a functioning isolation backend'

        def git(*args):
            return subprocess.check_output(['git','-c','core.hooksPath='+os.devnull,*args],
                                          cwd=project, env=env, stderr=subprocess.PIPE)
        git('init','-q','--template=')
        git('config','core.autocrlf','false')
        original = b'def twice(n):return 0\n'
        updated = b'def twice(n):return n*2\n'
        check = b'from subject import twice\nassert twice(6) == 12\n'
        source = project/'subject.py'
        source.write_bytes(original)
        (project/'check.py').write_bytes(check)
        (project/'说明.txt').write_bytes('原始内容'.encode())
        git('add','.')
        git('-c','user.name=fixture','-c','user.email=unit@invalid.example','commit','-qm','base')
        index = (project/'.git/index').read_bytes()
        # This empty folder has no tracked entry in the surrounding Git tree.
        unrelated = project/'no baseline'
        unrelated.mkdir()
        preview = cli('--workspace',unrelated,'--explain-route','--strategy','swarm','--write')
        assert not preview['ready'] and 'Git' in preview['blocker'],preview
        plan = home/'plan.json'
        tasks = [dict(id='writer', title='实现',instruction='修复', workspace='worktree',dependencies=[]),
                 dict(id='qa', title='核对',instruction='复核', assignment='verifier', dependencies=['writer'],
                      checks=['python3 -IB check.py'],counterexamples=True)]
        plan.write_text(json.dumps(dict(goal='隔离验证',tasks=tasks,turnBudget=6)), encoding='utf-8')
        source.write_bytes(updated)
        assert 'Git' in cli('--plan',plan,'--write',bad=True)
        source.write_bytes(original)
        assert not cli('--history')['runs']
        assert cli('--plan',plan,bad=True)
        launch = cli('--plan',plan,'--strategy','independent','--write')
        assert launch['isolation'] == status['backend']
        run = Path(launch['run'])
        def op(action, name, actor=owner, bad=False, **rest):
            command = home/'指令.json'
            command.write_text(json.dumps(dict(op=action,id=name,**rest)),encoding='utf-8')
            return cli('--run',run,'--command-file',command,thread=actor,bad=bad)

        def event(thread, kind, typ='event_msg', **kw):
            data = dict(type=typ, timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        payload=dict(type=kind,turn_id=thread,**kw))
            with (sessions/f'rollout-test-{thread}.jsonl').open('a',encoding='utf-8') as out:
                out.write(json.dumps(data)+'\n')

        def join(name, ticket):
            thread = str(uuid.uuid4())
            event(thread,'meta','session_meta',id=thread,parent_thread_id=owner,
                  agent_path='/root/'+ticket['args']['task_name'])
            event(thread,'task_started')
            op('join',name,thread,nonce=ticket['nonce'])
            return thread

        ticket = op('assign','writer')
        work = Path(ticket['cwd'])
        assert work.is_relative_to(run) and work != project
        writer = join('writer',ticket)
        (work/'subject.py').write_bytes(updated)
        op('deliver','writer',writer,text='已修复')
        event(writer,'task_complete')
        review = op('assign','qa')
        frozen = Path(review['cwd'])
        assert frozen != work and frozen.is_relative_to(run)
        assert source.read_bytes()==original and (frozen/'subject.py').read_bytes()==updated
        assert op('guard','qa',writer,bad=True)
        guard = op('guard','qa')
        assert guard['ok'] and guard['backend']==status['backend'],guard
        assert guard['results'][0]['sha256']==hashlib.sha256(check).hexdigest()
        reviewer = join('qa',review)
        assert op('deliver','qa',reviewer,text='还缺反例',verdict='pass',bad=True)
        # Collect an actual independent case without a live agent or a background service.
        case = dict(op='propose',id='qa',basis='负数',expected=-8,
                    source='from subject import twice\nprint(twice(-4))')
        with subprocess.Popen([sys.executable,'-IB',str(ENTRY),'--run',str(run),'--command',json.dumps(case)],
                              env={**env,'CODEX_THREAD_ID':reviewer},cwd=project,stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding='utf-8') as sender:
            try:
                import time
                until = time.monotonic()+12
                while time.monotonic()<until:
                    record=json.loads((run/'state.json').read_bytes())
                    rows=record['state']['tasks'][1]['probe'].get('cases',[])
                    if rows:
                        break
                    if sender.poll() is not None:
                        raise AssertionError(sender.stderr.read()[:250])
                    time.sleep(.05)
                assert rows
                receipt=op('run_case','qa',key=rows[0]['key'])
                out,err=sender.communicate(timeout=60)
                assert sender.returncode==0 and json.loads(out)==receipt,err
                assert receipt['status']=='match' and receipt['restricted'] and receipt['backend']==status['backend'],receipt
                assert 'subject.py:twice' in receipt['calls'],receipt
            finally:
                if sender.poll() is None:
                    sender.kill()
                    sender.wait()
        op('deliver','qa',reviewer,verdict='pass',text='检查与反例均符合预期')
        event(reviewer,'task_complete')
        accepted=op('accept','writer')
        assert accepted['stage']=='passed'
        revision=accepted['revision']
        assert op('apply','writer',revision='stale',bad=True)
        (project/'check.py').write_bytes(check + b'# changed\n')
        assert op('apply','writer',revision=revision,bad=True)
        assert source.read_bytes()==original
        (project/'check.py').write_bytes(check)
        (work/'subject.py').write_bytes(updated+b'# later\n')
        assert op('apply','writer',revision=revision,bad=True)
        assert source.read_bytes()==original
        (work/'subject.py').write_bytes(updated)
        assert op('apply','writer',revision=revision)['stage']=='applied'
        assert source.read_bytes()==updated and (project/'.git/index').read_bytes()==index
        assert op('apply','writer',revision=revision,bad=True)
        print('PASS write plan, fixed script, counterexample, independent approval, stale rejection, confirmed apply')


if __name__ == '__main__':
    main()
