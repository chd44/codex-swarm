// Opt-in local smoke test. Requires the installed Codex CLI. No model turns.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Codex} from '../../skills/codex-swarm/scripts/engine.mjs';
import {prepareEnvironment} from '../../skills/codex-swarm/scripts/review-environment.mjs';

const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-sample-')));
const api=new Codex(cwd);
let env;
try{
  fs.writeFileSync(path.join(cwd,'sample'),'original');
  env=prepareEnvironment(cwd,[],(command,args,options)=>{
    const result=spawnSync(command,args,options);
    assert.equal(result.status,0,result.stderr);
    const test=spawnSync(command,[...args.slice(0,args.indexOf('--')+1),'python3','-c',`
import os, tempfile, pathlib
with tempfile.TemporaryDirectory() as d:
    assert pathlib.Path(d).parent == pathlib.Path(os.environ['TMPDIR'])
    pathlib.Path(d,'result').write_text('ok')
try: pathlib.Path('sample').write_text('changed')
except PermissionError: pass
else: raise AssertionError('source writable')
`],options);
    assert.equal(test.status,0,test.stderr);
    return result;
  });
  assert.equal(fs.readFileSync(path.join(cwd,'sample'),'utf8'),'original');
  await api.call('initialize',{clientInfo:{name:'review_smoke',version:'1'}});
  api.write({method:'initialized'});
  const reply=await api.call('thread/start',{cwd,ephemeral:true,approvalPolicy:'never',
    config:{...env.config,allow_login_shell:false}});
  env.check(reply);
  console.log('Python temporary files, read-only source and app-server profile passed');
}finally{
  api.process.kill();
  env?.close();
  fs.rmSync(cwd,{recursive:true,force:true});
}
