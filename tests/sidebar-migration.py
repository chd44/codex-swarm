"""Exercise an existing 3.1.3 install in a temporary user account. No user task data."""
import hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, tomllib, uuid
P=pathlib.Path
root=P(__file__).resolve().parents[1]
installer=root/'scripts/sidebar_install.py'
version=json.loads((root/'package.json').read_text())['version']
source=P(sys.argv[1]).resolve()
exe=sys.argv[2]
def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()
with tempfile.TemporaryDirectory() as tmp:
    d=P(tmp).resolve()
    home=d/'test home'
    proj=d/'project';proj.mkdir()
    base=home/'.local/share/codex-swarm'
    old=base/'releases/v3.1.3'
    new=base/'releases'/('v'+version)
    link=home/'.agents/skills/codex-swarm'
    config=home/'.codex/config.toml'
    env=dict(HOME=str(home),CODEX_HOME=str(config.parent),PATH=os.environ['PATH'],
             TMPDIR=str(d),SWARM_CODEX_CLI=exe,LANG='en_US.UTF-8',BROWSER='/usr/bin/false')
    def cmd(*args,ok=True,tid=None,custom=None):
        val=env.copy()
        if tid:val['CODEX_THREAD_ID']=tid
        if custom:val.update(custom)
        r=subprocess.run(args,env=val,cwd=proj,text=True,capture_output=True,timeout=40)
        assert (r.returncode==0)==ok,(r.stdout[:100],r.stderr[:350])
        return r.stdout if ok else r.stderr
    def py(*args,**kw):return cmd(sys.executable,'-IB',*args,**kw)
    def cfg():
        data=tomllib.loads(config.read_text())
        data['marketplaces'].pop('swarm-local-31')
        return data
    config.parent.mkdir(parents=True)
    config.write_text('[analytics]\nenabled=false\n[desktop.preferred-file-viewers]\n'
                      """'["local","swarmboard"]' = '["swarm_sidebar","view_board","ui://codex-swarm/link-3-1-3.html","swarm-sidebar@swarm-local-31"]'\n""")
    shutil.copytree(source,old)
    mcp=old/'market/plugins/swarm-sidebar/.mcp.json'
    spec=json.loads(mcp.read_text())
    spec['mcpServers']['swarm_sidebar']['args']=[str(old/'entry/codex-swarm/scripts/sidebar.mjs')]
    mcp.write_text(json.dumps(spec))
    manifest=old/'manifest.json'
    m=json.loads(manifest.read_text())
    if 'market' in m:
        m['market']['plugins/swarm-sidebar/.mcp.json']=sha(mcp)
    else:
        m['config']=str(config)
        m['files']['market/plugins/swarm-sidebar/.mcp.json']=sha(mcp)
    manifest.write_text(json.dumps(m))
    cmd(exe,'plugin','marketplace','add',old/'market','--json')
    cmd(exe,'plugin','add','swarm-sidebar@swarm-local-31','--json')
    link.parent.mkdir(parents=True)
    link.symlink_to(old/'entry/codex-swarm')
    user=str(uuid.uuid4())
    script=link/'scripts/swarm.py'
    plan=proj/'sample.json'
    plan.write_text(json.dumps(dict(goal='isolated upgrade', tasks=[dict(id='check',title='check',instruction='local sample',dependencies=[])])))
    run=P(json.loads(py(script,'--plan',plan,tid=user))['run'])
    saved=(run/'state.json').read_bytes()
    link_before=py(script,'--run',run,'--board-link',tid=user)
    initial=cfg()
    expected={p:sha(p) for p in old.rglob('*') if p.is_file()}
    # A controlled, one-time CLI failure follows marketplace replacement.
    shim=d/'cli'
    shim.write_text('#!/bin/sh\nif [ "$1 $2" = "plugin add" ] && [ ! -f "$HOME/failure" ]; then touch "$HOME/failure"; exit 9; fi\nexec "'+exe+'" "$@"\n')
    shim.chmod(0o700)
    py(installer,'install',ok=False,custom={'SWARM_CODEX_CLI':str(shim)})
    assert (home/'failure').exists() and cfg()==initial and link.resolve()==old/'entry/codex-swarm'
    assert str(old) in cmd(exe,'mcp','get','swarm_sidebar','--json')
    print('PASS failed plugin activation restores prior registration and skill')
    print(py(installer,'install').strip())
    assert cfg()==initial and link.resolve()==new/'entry/codex-swarm'
    assert py(script,'--run',run,'--board-link',tid=user)==link_before
    py(script,'--run',run,'--board-link',tid=str(uuid.uuid4()),ok=False)
    assert (run/'state.json').read_bytes()==saved
    assert json.loads(py(script,'--chat-status',tid=user))['swarmVersion']=='3.1.3'
    py(script,'--run',run,'--command','{"op":"pause","value":true}',tid=user)
    state=json.loads((run/'state.json').read_bytes())['state']
    assert state['paused'] and state['swarmVersion']=='3.1.3'
    print('PASS existing 3.1.3 link, scoped status, permission, and original execution version')
    for action in ['rollback','install']:
        print(py(new/'switch.py',action).strip())
        assert cfg()==initial
        assert link.resolve()==(old if action=='rollback' else new)/'entry/codex-swarm'
    assert {p:sha(p) for p in old.rglob('*') if p.is_file()}==expected
    print('PASS 3.1.3 rollback and second activation retain file viewer preference, old release and unrelated config')
