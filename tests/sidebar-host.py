"""Exercise packaging, CLI-provided thread bindings, changed render acknowledgements and rollback offline."""
import json, shutil, os, pathlib, subprocess, sys, tempfile, threading, queue, tomllib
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
    new=release/('v'+json.loads((root/'package.json').read_text())['version'])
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
    lock=release.parent/'rollout.lock'
    lock.chmod(0o400)
    try:
        print(cli(installer,'check').strip())
        print('PASS read-only installation check without write access to rollout.lock')
    finally:
        lock.chmod(0o600)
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
        # Two private candidate builds, no live tools, accounts, model turn or global reload.
        original_version=json.loads((root/'package.json').read_text())['version']
        frozen=config.read_bytes()
        def candidate(v):
            src=tmp/('source-'+v)
            shutil.copytree(root/'skills',src/'skills')
            shutil.copytree(root/'scripts',src/'scripts')
            pkg=src/'skills/codex-swarm/package.json'
            pkg.write_text(json.dumps(dict(json.loads(pkg.read_text()),version=v),indent=2)+'\n')
            inst=src/'scripts/sidebar_install.py'
            inst.write_text(inst.read_text().replace("VERSION = '"+original_version+"'", "VERSION = '"+v+"'"))
            return inst
        def both(v):
            assert call(first,'open_hive')['status']=='requested'
            assert call(first,'view_board',file=f)['status']=='requested'
            for stable in [uri,file_tool['ui']['resourceUri']]:
                text=rpc('mcpServer/resource/read',dict(threadId=first,server=server,uri=stable))['contents'][0]['text']
                assert 'data-swarm-release="'+v+'"' in text, v
            for extra in [{},{'board':f['name']}]:
                request=dict(mount=os.urandom(12).hex(),key='',expanded=True,seen=0,**extra)
                current=call(first,'read_hive',**request)
                assert current['status']=='ready' and current['view']['swarmVersion']==original_version
                assert current['viewerVersion']==v
                assert call(second,'read_hive',**request)['status'] in ('empty','unavailable')
                assert call(first,'read_hive',**dict(request,seen=current['view']['version'],key=current['key']))['status']=='same'
        before=(run/'state.json').read_bytes()
        for v in ['3.90.1','3.90.2']:
            dest=candidate(v)
            print(cli(dest,'install').strip())
            assert config.read_bytes()==frozen
            both(v)
            assert call(first,'read_hive',**a)['status']=='same'
            assert call(first,'read_hive',**b)['status']=='same'
            assert (run/'state.json').read_bytes()==before
            print('PASS same connected chat, original link + automatic + existing mounts + isolation',v)
        assert json.loads(cli(cli_path,'--run',run,'--board-link',tid=first))==marker
        cli(cli_path,'--run',run,'--command',json.dumps(dict(op='pause',value=False)),tid=first)
        updated=call(first,'read_hive',**a)
        assert updated['view']['paused']==False and updated['view']['swarmVersion']==original_version
        assert call(first,'read_hive',**b)['view']==updated['view']
        print('PASS prior task command uses the original release and both open panels update')
        bad=candidate('3.90.3')
        (bad.parents[1]/'skills/codex-swarm/scripts/panel.html').unlink()
        assert subprocess.run([sys.executable,'-IB',bad,'install'],env=values,cwd=proj,capture_output=True).returncode!=0
        assert link.resolve()==release/'v3.90.2/entry/codex-swarm'
        both('3.90.2')
        print('PASS incomplete update did not replace the active skill')
        syntax=candidate('3.90.4')
        (syntax.parents[1]/'skills/codex-swarm/scripts/panel.js').write_text('function invalid(')
        assert subprocess.run([sys.executable,'-IB',syntax,'install'],env=values,cwd=proj,capture_output=True).returncode!=0
        both('3.90.2')
        print('PASS malformed panel script rejected before switching')
        # An unregistered symlink must never load code from a project or a stray folder.
        invalid=tmp/'unregistered'; invalid.mkdir()
        (invalid/'sidebar.mjs').write_text('throw Error("untrusted")')
        follow=link.readlink()
        link.unlink(); link.symlink_to(invalid)
        try:both('3.90.2')
        finally:
            link.unlink(); link.symlink_to(follow)
        print('PASS invalid update target leaves the loaded viewer available')
        cli(release/'v3.90.2/switch.py','rollback')
        both('3.90.1')
        cli(release/'v3.90.1/switch.py','rollback')
        both(original_version)
        assert config.read_bytes()==frozen and link.resolve()==new/'entry/codex-swarm'
        print('PASS two rollbacks without plugin or backend restart')
        # The historic route is independent of the latest pointer.
        newer=P(json.loads(cli(cli_path,'--plan',plan,tid=first))['run'])
        assert newer!=run
        assert call(second,'open_hive',run=run.name)['status']=='unavailable'
        assert call(first,'open_hive',run=run.name)['status']=='requested'
        target=dict(mount=os.urandom(12).hex(),expanded=True,key='',seen=0)
        restored=call(first,'read_hive',**target)
        assert restored['key']==a['key'] and restored['view']['version']==updated['view']['version']
        assert call(first,'open_hive')['status']=='requested'
        latest=call(first,'read_hive',**dict(target,mount=os.urandom(12).hex()))
        assert latest['key']!=restored['key']
        assert call(first,'read_hive',**dict(target,key=restored['key'],seen=restored['view']['version']))['status']=='same'
        print('PASS explicit original run, stable mount and untouched latest pointer')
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
