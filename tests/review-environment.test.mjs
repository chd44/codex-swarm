import {spawnSync} from "node:child_process";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {prepareEnvironment,requirements} from '../skills/codex-swarm/scripts/review-environment.mjs';

test('fixed checks can declare dependencies without disclosing them to blind review',()=>{
  const plan={requires:['browser','loopback']};
  assert.deepEqual(requirements({phase:'blind',snapshot:{required:[]}},plan),[]);
  assert.deepEqual(requirements({phase:'regression',snapshot:{required:['npm test']}},plan),plan.requires);
  assert.deepEqual(requirements({instruction:'node --test tests/example.mjs'}),[]);
  assert.deepEqual(requirements({instruction:'playwright test http://localhost:4010'}),['browser','loopback']);
});

test('review profiles isolate scratch, preserve network limits and reject broadened responses',ctx=>{
  const cwd=process.cwd();
  const ok=()=>({status:0,stdout:'ready'});
  const a=prepareEnvironment(cwd,[],ok),b=prepareEnvironment(cwd,[],ok);
  ctx.after(()=>{a.close();b.close();});
  const {default_permissions:name,permissions,shell_environment_policy:{set}}=a.config;
  const tmp=set.TMPDIR;
  assert.notEqual(tmp,b.config.shell_environment_policy.set.TMPDIR);
  assert.deepEqual(set,{TMPDIR:tmp,TMP:tmp,TEMP:tmp});
  assert.deepEqual(permissions[name],{filesystem:{':root':'read',[tmp]:'write'},network:{enabled:false}});
  const sandbox={type:'workspaceWrite',networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true,writableRoots:[tmp]};
  const reply={cwd,approvalPolicy:'never',sandbox};
  a.check(reply);
  for(const delta of [{networkAccess:true},{excludeSlashTmp:false},{excludeTmpdirEnvVar:false},{type:'dangerFullAccess'},{writableRoots:[tmp,cwd]},{writableRoots:[]}]){
    assert.throws(()=>a.check({...reply,sandbox:{...sandbox,...delta}}),/环境/);
  }
  assert.throws(()=>a.check({...reply,cwd:tmp}),/环境/);
  assert.throws(()=>a.check({}),/环境/);
  fs.writeFileSync(path.join(tmp,'output'),'ok');
  a.close();
  assert.equal(fs.existsSync(tmp),false);
  assert.equal(fs.existsSync(b.config.shell_environment_policy.set.TMPDIR),true);
});

test('failed probes clean their own files and never execute project test arguments',()=>{
  let root;
  assert.throws(()=>prepareEnvironment(process.cwd(),['browser'],(cmd,args,options)=>{
    root=path.dirname(options.env.TMPDIR);
    assert.equal(cmd,'codex');
    assert.equal(args[0],'sandbox');
    assert.equal(args.at(-1),'["browser"]');
    assert.equal(options.env.NODE_OPTIONS,'');
    return {status:1,stderr:'private details\n找不到可执行的 Chrome/Chromium'};
  }),/^Error: 找不到可执行的 Chrome/);
  assert.ok(root&&!fs.existsSync(root));
});

test('launcher records explicit requirements for fixed checks only',()=>{
  const code=`
import runpy, pathlib, sys, tempfile, json
from unittest.mock import patch
p="skills/codex-swarm/scripts/swarm.py"
main=runpy.run_path(p)['main']
main.__globals__['has_git_baseline']=lambda cwd: True
# Allow the real local contract check. Stop at the daemon launch.
import subprocess
popen=subprocess.Popen
def stop_daemon(args,*a,**kw):
    if args[0]=='node' and args[1].endswith('/task-contract.mjs'):
        return popen(args,*a,**kw)
    raise InterruptedError
with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ',CODEX_HOME=tmp), patch.object(sys,'argv',[p,'--workspace',tmp,'--no-open','--independent','--write','--goal','verify','--regression','node test.js','--review-requires','browser','--review-requires','loopback','--review-requires','browser']), patch('subprocess.Popen',side_effect=stop_daemon), patch('shutil.which',return_value='/bin/true'):
    try: main()
    except SystemExit as e: assert 'InterruptedError' in str(e),str(e)
    state=json.loads(next(pathlib.Path(tmp).glob('work/codex-swarm/.development/*/state.json')).read_text())
    assert state['independent']['requires']==['browser','loopback']
`;
  const r=spawnSync('python3',['-c',code],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
});

test('scratch allocation retries temporary failures only, never a sandbox failure',ctx=>{
  for(const [code,retry] of [['ENOENT',true],['ENOSPC',true],['EACCES',false],['EPERM',false]]){
    const mock=ctx.mock.method(fs,'mkdtempSync',()=>{throw Object.assign(Error(code),{code});});
    try{
      assert.throws(()=>prepareEnvironment(process.cwd(),[],()=>assert.fail('unexpected probe')),
        e=>e.message.includes(code)&&!!e.retryableProbe===retry);
    }finally{mock.mock.restore();}
  }
  const error=Object.assign(Error('missing sandbox'),{code:'ENOENT'});
  assert.throws(()=>prepareEnvironment(process.cwd(),[],()=>{throw error;}),e=>e===error&&!e.retryableProbe);
});
