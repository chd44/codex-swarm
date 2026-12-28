"""Disposable real process failures and local trace fixtures. Never kill a pre-existing PID."""
from pathlib import Path
import datetime,os,sys,json,uuid,tempfile,signal,subprocess as sp,time,fcntl,hashlib
top=Path(__file__).resolve().parents[2]
cli=top/'scripts/swarm.py'
out=top/'work'/'evidence';out.mkdir(parents=True,exist_ok=True)
work=top/'work'/'work';work.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory(dir=work,prefix='lost worker ') as home:
    root=Path(home)
    project=root/'project';project.mkdir()
    journals=root/'sessions'/datetime.date.today().strftime('%Y/%m/%d');journals.mkdir(parents=True)
    env=dict(PATH=os.environ['PATH'],
        HOME=home,CODEX_HOME=home,TMPDIR=home,GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',
        GIT_TERMINAL_PROMPT='0',BROWSER='/usr/bin/false',LANG='en_US.UTF-8')
    owner=str(uuid.uuid4())
    def call(*args,user=owner,bad=False):
        r=sp.run([sys.executable,'-IB',cli,*args],cwd=project,env=dict(env,CODEX_THREAD_ID=user),text=True,capture_output=True,timeout=25)
        if bad:
            assert r.returncode,r.stdout[:70]
            return r.stderr.strip()
        assert r.returncode==0,r.stderr[:160]
        return json.loads(r.stdout)
    def git(*args):
        sp.run(['git','-c','core.hooksPath=/dev/null',*args],cwd=project,env=env,capture_output=True,check=True)
    git('init','-q','--template=')
    (project/'app.py').write_text('n=0\n')
    (project/'verify.py').write_text('assert True\n')
    git('add','.');git('-c','user.name=Test','-c','user.email=isolated@invalid.example','commit','-qm','base')
    tasks=[dict(id='x',title='x',instruction='x',workspace='worktree',dependencies=[]),
           dict(id='q',title='q',instruction='q',assignment='verifier',dependencies=['x'],checks=['python3 -IB verify.py'])]
    plan=root/'plan';plan.write_text(json.dumps(dict(goal='recover',tasks=tasks,parallelLimit=1,turnBudget=4)))
    run=Path(call('--plan',plan,'--write','--needs-review')['run'])
    def op(name,user=owner,bad=False,**kwargs):
        return call('--run',run,'--command',json.dumps(dict(op=name,id='x',**kwargs)),user=user,bad=bad)
    def data():return json.loads((run/'state.json').read_text())
    def row(payload,typ='event_msg'):
        return json.dumps(dict(timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),type=typ,payload=payload))+'\n'
    def child(req):
        name=req['args']['task_name'];user=str(uuid.uuid4())
        path=journals/('rollout-temp-'+user+'.jsonl')
        path.write_text(row(dict(id=user,parent_thread_id=owner,agent_path='/root/'+name),'session_meta')+row(dict(type='task_started',turn_id=name)))
        return user,path
    lease=op('assign')
    user,journal=child(lease)
    folder=Path(lease['cwd'])
    code="""import sys,subprocess,pathlib,time
subprocess.run(sys.argv[1:],check=True,stdout=subprocess.DEVNULL)
pathlib.Path("app.py").write_text("n=17\\n")
print('checkpoint',flush=True)
time.sleep(90)
"""
    worker=sp.Popen([sys.executable,'-IB','-c',code,sys.executable,'-IB',cli,'--run',run,'--command',
        json.dumps(dict(op='join',id='x',nonce=lease['nonce']))],cwd=folder,env=dict(env,CODEX_THREAD_ID=user),text=True,stdout=sp.PIPE)
    try:
        assert worker.stdout.readline().strip()=='checkpoint'
        worker.send_signal(signal.SIGSTOP)
        assert call('--run',run)['tasks'][0]['status']=='running'
        worker.send_signal(signal.SIGCONT)
        op('send',text='check pending')
        before=(run/'state.json').read_bytes()
        hidden=journal.with_suffix('.hidden');journal.rename(hidden)
        try:
            assert '工蜂事件' in op('list',bad=True)
            assert (run/'state.json').read_bytes()==before
            assert call('--status',run)['tasks'][0]['status']=='running'
        finally:hidden.rename(journal)
        assert call('--run',run)['tasks'][0]['status']=='running'
        worker.kill()
        assert worker.wait(timeout=8)==-signal.SIGKILL
    finally:
        if worker.poll() is None:worker.kill();worker.wait()
    # Kill a competing controller waiting for the lock. Never trigger a second assignment.
    with (run/'chat.lock').open('r+') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        client=sp.Popen([sys.executable,'-IB',cli,'--run',run,'--command',json.dumps({'op':'pause','value':True})],
                         cwd=project,env=dict(env,CODEX_THREAD_ID=owner),stdout=sp.DEVNULL)
        try:
            time.sleep(.25);assert client.poll() is None
            client.kill();client.wait(timeout=5)
        finally:
            if client.poll() is None:client.kill();client.wait()
    assert (run/'state.json').read_bytes()==before
    assert op('resume_preview',bad=True)
    assert op('stop')['tool']=='interrupt_agent'
    preview=op('resume_preview')
    assert preview['uncertainMessages']==1 and preview['files']==['app.py']
    confirm=dict(ticket=preview['ticket'],text='continue from checkpoint',confirmed=True)
    assert op('resume_fresh',bad=True,**confirm)
    replacement=op('resume_fresh',hostStopped=True,**confirm)
    assert replacement['tool']=='spawn_agent' and replacement['args']['task_name']=='x_r2'
    assert Path(replacement['cwd'])==folder and (folder/'app.py').read_text()=='n=17\n'
    assert op('resume_fresh',hostStopped=True,bad=True,**confirm)
    new,log=child(replacement)
    op('join',user=new,nonce=replacement['nonce'])
    assert op('deliver',user=user,bad=True,text='late')
    (folder/'app.py').write_text('n=17\nresult=n*2\n')
    op('deliver',user=new,text='34')
    with log.open('a')as f:f.write(row(dict(type='task_complete',turn_id='x_r2')))
    v=call('--run',run);assert v['tasks'][0]['status']=='done'
    assert v['turnsUsed']==2 and len(v['messages'])==1 and v['messages'][0]['status']!='queued'
    assert (project/'app.py').read_text()=='n=0\n'
    receipt=dict(killedWorker=True,killedController=True,pausedAndResumed=True,traceDisconnectBlocked=True,
        originalRetained=True,lateRejected=True,duplicateRejected=True,turns=2,messages=1,autoResends=0)
    (out/'failures.json').write_text(json.dumps(receipt,indent=2))
    print(receipt)
