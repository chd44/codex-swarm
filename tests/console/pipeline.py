"""Test only. Real CLI, Git, command, HTTP. Simulated native child identities and emitted events."""
from pathlib import Path
import datetime as dt,json,os,subprocess,sys,tempfile,uuid,http.client,urllib.parse,hashlib
root=Path(__file__).resolve().parents[2]
D=root/'work'
(D/'work').mkdir(parents=True,exist_ok=True)
(D/'evidence').mkdir(parents=True,exist_ok=True)
src=root/'skills/codex-swarm/scripts'
out=D/'evidence'
now=dt.date.today().strftime('%Y/%m/%d')
with tempfile.TemporaryDirectory(dir=D/'work',prefix='e2e ') as tmp:
    root=Path(tmp);cwd=root/'project';cwd.mkdir()
    home=root/'home';home.mkdir()
    traces=home/'sessions'/now;traces.mkdir(parents=True)
    env=dict(PATH=os.environ['PATH'],CODEX_HOME=str(home),
             HOME=str(home),TMPDIR=str(root),GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',
             GIT_TERMINAL_PROMPT='0',BROWSER='/usr/bin/false',LANG='en_US.UTF-8',PYTHONDONTWRITEBYTECODE='1')
    owner=str(uuid.uuid4())
    def git(*args):
        subprocess.run(['git','-c','core.hooksPath=/dev/null',*args],cwd=cwd,env=env,check=True,capture_output=True)
    git('init','-q');(cwd/'x.py').write_text('def twice(n):return 0\n');(cwd/'check.py').write_text('import sys\nsys.path.insert(0,\".\")\nfrom x import twice\nassert twice(3)==6\n');git('add','x.py','check.py')
    git('-c','user.name=Lab','-c','user.email=lab@invalid.example','commit','-qm','test')
    def cli(*args,actor=owner,fail=False):
        p=subprocess.run([sys.executable,'-IB',src/'swarm.py','--workspace',cwd,*args],cwd=cwd,env={**env,'CODEX_THREAD_ID':actor},
                         capture_output=True,text=True,timeout=30)
        assert (p.returncode!=0)==fail,p.stderr or p.stdout[:120]
        return p.stderr.strip() if fail else json.loads(p.stdout)
    def op(k,id,actor=owner,fail=False,**kw):
        return cli('--run',run,'--command',json.dumps(dict(op=k,id=id,**kw)),actor=actor,fail=fail)
    def event(w,kind,**kw):
        file,thread,turn=w
        with file.open('a') as out:
            out.write(json.dumps(dict(type='event_msg',timestamp=dt.datetime.now(dt.timezone.utc).isoformat(),
                     payload=dict(type=kind,turn_id=turn,**kw)))+'\n')
    def start(id,mode='assign'):
        r=op(mode,id); msg=json.loads(r['args']['message'])
        assert r['tool']=='spawn_agent' and r['args']['fork_turns']=='none'
        thread=str(uuid.uuid4());turn=str(uuid.uuid4())
        f=traces/('rollout-e2e-'+thread+'.jsonl')
        f.write_text(json.dumps(dict(type='session_meta',payload=dict(id=thread,parent_thread_id=owner,agent_path='/root/'+r['args']['task_name'])))+'\n')
        w=(f,thread,turn)
        event(w,'task_started')
        op('join',id,actor=thread,nonce=msg['join']['nonce'])
        return w,Path(r['cwd'])
    def item(w,wd,cmd,exitcode):
        event(w,'item_completed',item=dict(type='CommandExecution',id=str(uuid.uuid4()),cwd=wd.as_uri(),command=cmd,exit_code=exitcode))
    spec=dict(goal='compute double',turnBudget=8,tasks=[
      dict(id='writer',title='impl',instruction='implement',workspace='worktree',dependencies=[]),
      dict(id='qa',title='review',instruction='verify',workspace='read-only',assignment='verifier',dependencies=['writer'],checks=['python3 -IB check.py'])])
    plan=root/'plan.json';plan.write_text(json.dumps(spec))
    run=Path(cli('--plan',plan,'--write','--needs-review')['run'])
    writer,dir=start('writer');(dir/'x.py').write_text('def twice(n):return n*2\n')
    op('deliver','writer',actor=writer[1],text='ready');event(writer,'task_complete')
    errors=[]
    for variant in ['control','failure','wrong-directory','irrelevant','unrestricted','spoof','verified']:
        w,review=start('qa','assign' if not errors else 'recheck')
        assert ' ' in str(review) and '%20' in review.as_uri() and (review/'x.py').exists()
        item(w,cwd,['python3','-IB',str(src/'swarm.py'),'--run',str(run),'--command',
                    json.dumps(dict(op='join',id='qa'))],0)
        if variant!='control':
            where=cwd if variant=='wrong-directory' else review
            code='from x import twice;assert twice(3)=='+('7' if variant=='failure' else '0' if variant=='wrong-directory' else '6')
            cmd=['python3','-IB','check.py'] if variant in ('verified','unrestricted') else [sys.executable,'-B','-c',code]
            p=subprocess.run(cmd,cwd=where,env=env,capture_output=True)
            assert p.returncode==(1 if variant=='failure' else 0)
            item(w,where,cmd,p.returncode)
        good=variant=='verified'
        if good or variant=='spoof':
            assert '蜂后' in op('guard','qa',actor=w[1],fail=True)
            validation=op('guard','qa')
            assert validation['ok'] and all(x['restricted'] for x in validation['results']),validation
            assert op('guard','qa',fail=True)
        if variant=='spoof':
            item(w,cwd,'false # --command swarm.py',1)
            assert cli('--run',run)['tasks'][1]['invalidCheck']
        result=op('deliver','qa',actor=w[1],text='checked',verdict='pass',fail=not good)
        if not good:
            assert '检查' in result, (variant,result)
            errors.append(variant)
            op('deliver','qa',actor=w[1],text='blocked',verdict='blocked')
        event(w,'task_complete')
        if not good:
            assert '复核' in op('accept','writer',fail=True)
            assert 'return 0' in (cwd/'x.py').read_text()
    revision=op('accept','writer')['revision']
    assert op('apply','writer',revision=revision)['stage']=='applied'
    assert (cwd/'x.py').read_text()==(dir/'x.py').read_text()
    server=subprocess.Popen([sys.executable,'-IB',src/'swarm.py','--run',run,'--serve'],cwd=cwd,env={**env,'CODEX_THREAD_ID':owner},
                            stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        line=server.stdout.readline()
        if not line:raise RuntimeError(server.stderr.read()[:150])
        url=urllib.parse.urlsplit(json.loads(line)['watch']);assert url.hostname=='127.0.0.1'
        def get(route,method='GET',token=True):
            conn=http.client.HTTPConnection('127.0.0.1',url.port,timeout=5)
            try:
                conn.request(method,route,headers={'Authorization':'Bearer '+url.fragment} if token else {})
                r=conn.getresponse();return r.status,r.read()
            finally:conn.close()
        assert get('/state',token=False)[0]==403 and get('/action','POST')[0]==405 and get('/storage','POST')[0]==405
        for invalid in ('/../state.json', '/%2e%2e/state.json', '/state?token=invalid', '/state/'):
            assert get(invalid)[0]==403
        for host,auth in [('localhost:'+str(url.port),'Bearer '+url.fragment),
                          (url.netloc,'Bearer '+url.fragment+'0')]:
            conn=http.client.HTTPConnection('127.0.0.1',url.port,timeout=5)
            try:
                conn.request('GET','/state',headers={'Host':host,'Authorization':auth,'Origin':'https://invalid.example'})
                response=conn.getresponse()
                assert response.status==403 and response.getheader('Access-Control-Allow-Origin') is None
                assert url.fragment.encode() not in response.read()
            finally:
                conn.close()
        # Only the owning chat may discover an existing server. No watch secret is returned.
        server_state=cli('--run',run,'--panel-status')
        assert server_state['active'] and server_state['port']==url.port and server_state['rendered'] is None
        again=cli('--run',run,'--serve')
        assert again==server_state and again.get('reused') and url.fragment not in json.dumps(again)
        assert cli('--run',run,'--panel-status',actor=str(uuid.uuid4()),fail=True)
        assert cli('--run',run,'--serve',actor=str(uuid.uuid4()),fail=True)
        assert get('/')[1]==(src/'panel.html').read_bytes()
        status,b=get('/state')
        v=json.loads(b)
        assert status==200 and v['viewOnly'] and v['tasks'][0]['acceptance']['stage']=='applied'
        assert not any(x in b.decode() for x in [owner,w[1],writer[1],str(review),code])
        conn=http.client.HTTPConnection('127.0.0.1',url.port,timeout=5)
        try:
            conn.request('GET','/state',headers={'Authorization':'Bearer '+url.fragment,'X-Swarm-Rendered':str(v['version'])})
            rr=conn.getresponse()
            assert rr.status==200
            rr.read()
        finally:
            conn.close()
        assert cli('--run',run,'--panel-status')['rendered']==v['version']
        assert not any(url.fragment.encode() in f.read_bytes() for f in run.iterdir() if f.is_file())
        assert v['tasks'][0]['round']==1 and v['tasks'][1]['round']==7
        (out/'test-panel.json').write_text(json.dumps(v,ensure_ascii=False,indent=2))
        report=dict(transport='simulated event files',blocked=errors,writerRounds=1,reviewRounds=7,guarded=validation,approved=True,applied=True,
                    noToken=403,postAction=405,postStorage=405,viewOnly=True,events=len(v['timeline']))
        (out/'pipeline.json').write_text(json.dumps(report,indent=2))
        print(report)
    finally:
        if server.poll() is None:server.terminate()
        server.wait(timeout=6)
    assert cli('--run',run,'--panel-status')=={'active':False}
    assert not (run/'.viewer.json').exists() and not server.stdout.read().strip()
    assert server.returncode==0
