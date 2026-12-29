"""Exercise packaging, CLI-provided thread bindings, changed render acknowledgements and rollback offline."""
import json, os, pathlib, subprocess, sys, tempfile, threading, queue, tomllib
P=pathlib.Path
root=P(__file__).resolve().parents[1]
exe=next((str(path) for app in ('ChatGPT','Codex') for base_dir in [P('/Applications'),P.home()/'Applications']
          for path in [base_dir/(app+'.app')/'Contents/Resources/codex-cli/bin/codex',base_dir/(app+'.app')/'Contents/Resources/codex'] if path.is_file()),None)
if not exe:raise SystemExit('Requires a supported desktop CLI on macOS')
base=root/'work/tmp'
base.mkdir(exist_ok=True,parents=True)
def check_cycle(tmp):
    home=tmp/'fresh user';proj=tmp/'project';proj.mkdir()
    values={'PATH':os.environ['PATH'],'LANG':'en_US.UTF-8','CODEX_HOME':str(home/'.codex'),'HOME':str(home),'TMPDIR':str(tmp),'BROWSER':'/usr/bin/false','SWARM_CODEX_CLI':exe}
    release=home/'.local/share/codex-swarm/releases';link=home/'.agents/skills/codex-swarm'
    new=release/'v3.1.3'
    config=home/'.codex/config.toml';config.parent.mkdir(parents=True)
    config.write_text('[analytics]\nenabled=false\n[projects.'+json.dumps(str(proj),ensure_ascii=False)+']\ntrust_level="trusted"\n')
    def cli(*args,tid=None):
        env=dict(values)
        if tid:env['CODEX_THREAD_ID']=tid
        return subprocess.check_output([sys.executable,'-IB',*args],env=env,cwd=proj,text=True,timeout=40)
    original=tomllib.loads(config.read_text())
    installer=root/'scripts/sidebar_install.py'
    link.mkdir(parents=True)
    (link/'my-notes').write_text('preserve')
    collision=subprocess.run([sys.executable,'-IB',installer,'install'],env=values,cwd=proj,
                             text=True,capture_output=True,timeout=40)
    assert collision.returncode!=0 and 'Existing skill' in collision.stderr
    assert (link/'my-notes').read_text()=='preserve' and not new.exists()
    link.rename(home/'saved-user-skill')
    print(cli(installer,'install').strip())
    print(cli(installer,'check').strip())
    print(cli(installer,'install').strip())
    print('PASS clean install, existing skill protected and repeat install is idempotent')
    assert link.resolve()==new/'entry/codex-swarm'
    server='swarm_sidebar'
    proc=subprocess.Popen([exe,'app-server','--stdio'],cwd=proj,env=values,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL,text=True)
    q=queue.Queue()
    def get():
        for line in proc.stdout:q.put(json.loads(line))
        q.put(None)
    threading.Thread(target=get,daemon=True).start()
    num=0
    def rpc(method,params,notify=False):
        nonlocal num
        num+=1
        packet=dict(method=method,params=params)
        if not notify:packet['id']=num
        proc.stdin.write(json.dumps(packet)+'\n');proc.stdin.flush()
        if notify:return
        while True:
            m=q.get(timeout=20);assert m is not None
            if m.get('id')==num:
                assert 'error' not in m,str(m.get('error'))[:250]
                return m['result']
    try:
        rpc('initialize',dict(clientInfo=dict(name='swarm_check',version='3.1.3'),capabilities={'experimentalApi':True}))
        rpc('initialized',{},True)
        thread=lambda:rpc('thread/start',dict(cwd=str(proj),ephemeral=True,sandbox='read-only'))['thread']['id']
        first=thread();second=thread()
        descriptor=rpc('mcpServerStatus/list',dict(serverName=server,threadId=first,detail='full'))['data'][0]
        assert descriptor['pluginId']=='swarm-sidebar@swarm-local-31'
        uri=descriptor['tools']['open_hive']['_meta']['ui']['resourceUri']
        file_tool=descriptor['tools']['view_board']['_meta']
        assert file_tool['openai/ui']['entrypoints']==[{'type':'file','extensions':['.swarmboard']}]
        file_html=rpc('mcpServer/resource/read',dict(threadId=first,server=server,uri=file_tool['ui']['resourceUri']))['contents'][0]
        assert 'window.swarmFile=true' in file_html['text']
        data=rpc('mcpServer/resource/read',dict(threadId=first,server=server,uri=uri))['contents'][0]
        assert data['mimeType']=='text/html;profile=mcp-app' and 'window.swarmBridge' in data['text']
        for resource in (file_html,data):
            assert resource['_meta']['openai/ui']=={'availableDisplayModes':['fullscreen'],'preferredDisplayMode':'fullscreen'}
            assert 'html:not([data-hive-open]) body{display:none!important}' in resource['text']
        print('PASS automatic and file viewer advertise only fullscreen, content hidden until expanded')
        def call(t,name,**kwargs):
            return rpc('mcpServer/tool/call',dict(threadId=t,server=server,tool=name,arguments=kwargs))['structuredContent']
        a=dict(mount='0123456789abcdef01234567',key='',seen=0,expanded=True)
        assert call(first,'read_hive',**a)['status']=='empty'
        plan=proj/'plan.json'
        plan.write_text(json.dumps({'goal':'Offline gate','tasks':[dict(id='a',title='probe',instruction='inspect',dependencies=[])]}))
        cli_path=link/'scripts/swarm.py'
        run=P(json.loads(cli(cli_path,'--plan',plan,tid=first))['run'])
        assert call(first,'open_hive')['status']=='requested'
        response=call(first,'read_hive',**a)
        assert response['status']=='ready',response['status']
        assert response['view']==json.loads(cli(cli_path,'--status',run,tid=first))
        assert not (run/'.viewer.json').exists()
        a.update(key=response['key'],seen=response['view']['version'])
        assert call(second,'read_hive',**a)['status']=='empty'
        assert call(first,'read_hive',**a)['status']=='same'
        cli(cli_path,'--run',run,'--command',json.dumps(dict(op='pause',value=True)),tid=first)
        changed=call(first,'read_hive',**a)
        assert changed['view']['paused']
        a.update(seen=changed['view']['version'])
        call(first,'read_hive',**a)
        status=json.loads(cli(cli_path,'--run',run,'--sidebar-status',tid=first))
        assert status['current']==status['rendered'] and status['updates']==2
        marker=json.loads(cli(cli_path,'--run',run,'--board-link',tid=first))
        assert marker['open_board'].startswith('[打开蜂巢看板](')
        assert P(marker['board_path']).is_file()
        f=dict(name=P(marker['board_path']).name,resourceUri='host-resource://fixture')
        assert call(first,'view_board',file=f)['status']=='requested'
        b=dict(mount='af1234567890abcdef012345',key='',expanded=True,seen=0,board=f['name'])
        assert call(second,'read_hive',**b)['status']=='unavailable'
        clicked=call(first,'read_hive',**b)
        assert clicked['view']==changed['view']
        b.update(key=clicked['key'],seen=clicked['view']['version'])
        assert call(first,'read_hive',**b)['status']=='same'
        linked=json.loads(cli(cli_path,'--run',run,'--link-status',tid=first))
        assert linked['rendered']==status['current'] and linked['updates']==1
        print('PASS app-server file metadata, simulated file input, matching task, separate receipt, cross-thread denial')
        print('PASS real desktop app-server: two isolated threads, data and receipt updates, no viewer listener')
    finally:
        proc.stdin.close()
        try:proc.wait(4)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(5)
    for action in ['uninstall','install','uninstall']:
        print(cli(new/'switch.py',action).strip())
        if action=='uninstall':
            assert not os.path.lexists(link) and 'swarm-local-31' not in config.read_text()
            assert all(tomllib.loads(config.read_text())[k]==v for k,v in original.items())
        else:assert link.resolve()==new/'entry/codex-swarm'
    assert (home/'saved-user-skill/my-notes').read_text()=='preserve'
    assert (run/'state.json').exists()
    print('PASS uninstall, reinstall, uninstall. Preserved run and unrelated settings.')
if __name__=='__main__':
    with tempfile.TemporaryDirectory(dir=base) as d:check_cycle(P(d))
