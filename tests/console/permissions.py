"""Verify enforcement against only disposable files; no external connection."""
import tempfile,json,subprocess,hashlib,sys,os
from pathlib import Path
D=Path(__file__).resolve().parents[2]
runner=D/'skills/codex-swarm/scripts/restricted.py'
out=D/'work'/'evidence';out.mkdir(parents=True,exist_ok=True)
work=D/'work'/'work';work.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory(dir=work,prefix='只读 check ')as tmp:
    root=Path(tmp);s=root/'check';s.mkdir()
    (root/'private').write_text('hidden')
    (s/'target').write_text('readable')
    (s/'.git').mkdir();(s/'.git/data').write_text('unavailable')
    (s/'alias').symlink_to(root/'private')
    check=s/'probe.py'
    check.write_text("""import os,sys,socket
assert open('target').read()=='readable'
def blocked(name,fn):
    try:fn()
    except PermissionError:print(name,flush=True);return
    raise AssertionError(name)
blocked('edit',lambda:open('target','w'))
blocked('create',lambda:open('new','w'))
blocked('remove',lambda:os.unlink('target'))
blocked('rename',lambda:os.rename('target','other'))
blocked('metadata-write',lambda:os.chmod('target',0o755))
blocked('outside-write',lambda:open('../private','w'))
blocked('outside-read',lambda:open('../private').read())
blocked('link',lambda:open('alias').read())
blocked('git-read',lambda:open('.git/data').read())
blocked('socket',lambda:socket.socket().bind(('127.0.0.1',0)))
blocked('subprocess',lambda:os.posix_spawn('/usr/bin/true',['true'],{}))
""")
    def launch(digest):
        return subprocess.run([sys.executable,'-IBS',runner,check.name,digest],cwd=s,env={'PATH':'/usr/bin:/bin'},
                              text=True,capture_output=True,timeout=10)
    incorrect=launch('0'*64)
    assert incorrect.returncode and 'restricted-v1' not in incorrect.stdout
    result=launch(hashlib.sha256(check.read_bytes()).hexdigest())
    assert result.returncode==0,(result.stdout,result.stderr)
    rows=result.stdout.splitlines()
    assert rows[0]=='restricted-v1' and len(rows)==12,rows
    assert (s/'target').read_text()=='readable' and (root/'private').read_text()=='hidden' and not (s/'new').exists()
    summary=dict(readAllowed=True,badDigestRefused=True,denied=rows[1:],sourcesIntact=True)
    (out/'permissions.json').write_text(json.dumps(summary,indent=2))
    print(summary)
