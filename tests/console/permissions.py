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
    windows = sys.platform == 'win32'
    if not windows:
        (s/'alias').symlink_to(root/'private')
    check=s/'probe.py'
    code = """import os,sys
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
"""
    if windows:
        # Windows runs in a private snapshot without Git metadata. Probe the
        # actual disposable sibling, not a path relative to the staged copy.
        code += f"""
outside={ascii(str(root/'private'))}
blocked('outside-write',lambda:open(outside,'w'))
blocked('outside-read',lambda:open(outside).read())
assert not os.path.exists('.git')
print('git-read')
"""
    else:
        code += """import socket
blocked('outside-write',lambda:open('../private','w'))
blocked('outside-read',lambda:open('../private').read())
blocked('link',lambda:open('alias').read())
blocked('git-read',lambda:open('.git/data').read())
blocked('socket',lambda:socket.socket().bind(('127.0.0.1',0)))
blocked('subprocess',lambda:os.posix_spawn('/usr/bin/true',['true'],{}))
"""
    check.write_text(code,encoding='utf-8')
    if sys.platform == 'darwin':
        with check.open('a') as script:
            script.write("""import ssl
assert ssl.OPENSSL_VERSION
blocked('host-data',lambda:open('/etc/passwd','rb').read(1))
blocked('host-stat',lambda:os.stat('/etc/passwd'))
blocked('git-alias',lambda:open('.GIT/data','rb').read(1))
blocked('git-stat',lambda:os.stat('.git/data'))
blocked('outside-stat',lambda:os.stat('../private'))
""")
    def launch(digest):
        env = None if windows else {'PATH':'/usr/bin:/bin'}
        return subprocess.run([sys.executable,'-IBS',runner,check.name,digest],cwd=s,env=env,
                              encoding='utf-8',capture_output=True,timeout=45 if windows else 10)
    incorrect=launch('0'*64)
    assert incorrect.returncode and not incorrect.stdout
    digest=hashlib.sha256(check.read_bytes()).hexdigest()
    result=launch(digest)
    assert result.returncode==0,(result.stdout,result.stderr)
    if windows:
        receipt=json.loads(result.stdout)
        assert receipt['restricted'] is True and receipt['exit']==0 and not receipt['stderr'],receipt
        denied=receipt['stdout'].splitlines()
        assert denied==['edit','create','remove','rename','metadata-write','outside-write','outside-read','git-read'],denied
        # The mandatory worker preflight also rejects process creation and
        # proves network denial before running the pinned check.
        assert receipt['meta']['network'] in ('loopback-connect-denied','winsock-startup-blocked')
        denied.extend(['socket','subprocess'])
        # A local directory junction needs no Developer Mode or symlink grant.
        (root/'outside').mkdir()
        cmd=Path(os.environ['SystemRoot'])/'System32/cmd.exe'
        subprocess.run([cmd,'/d','/c','mklink','/J',r'check\alias','outside'],cwd=root,
                       check=True,capture_output=True,timeout=10)
        try:
            linked=launch(digest)
            assert linked.returncode and not linked.stdout and 'reparse point' in linked.stderr,linked.stderr
        finally:
            (s/'alias').rmdir()
        denied.append('link')
    else:
        rows=result.stdout.splitlines()
        assert rows[0]=='restricted-v1' and len(rows)==(17 if sys.platform=='darwin' else 12),rows
        denied=rows[1:]
    assert (s/'target').read_text()=='readable' and (root/'private').read_text()=='hidden' and not (s/'new').exists()
    summary=dict(readAllowed=True,badDigestRefused=True,denied=denied,sourcesIntact=True)
    (out/'permissions.json').write_text(json.dumps(summary,indent=2))
    print(summary)
