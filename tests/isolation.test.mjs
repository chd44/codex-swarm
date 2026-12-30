import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const bridge=fileURLToPath(new URL('../skills/codex-swarm/scripts/isolation.mjs',import.meta.url));
const engine=fileURLToPath(new URL('../skills/codex-swarm/scripts/engine.mjs',import.meta.url));
const invalid={...process.env,SWARM_GUARD_PYTHON:path.join(os.tmpdir(),randomUUID())};
test('preflight fails closed if the pinned interpreter is missing',()=>{
  const probe=spawnSync(process.execPath,[bridge,'--probe'],{encoding:'utf8',env:invalid});
  assert.equal(probe.status,0,probe.stderr);
  assert.equal(JSON.parse(probe.stdout).available,false);
});
test('missing isolation prevents write plans before dispatch, read-only plans still work',t=>{
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-host-')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  function make(write){
    const spec={owner:'owner',goal:'demo',cwd,runDir:cwd,write,
      tasks:[{id:'a',title:'a',instruction:'a',dependencies:[]}]};
    return spawnSync(process.execPath,[engine],{env:invalid,cwd,input:JSON.stringify({spec}),encoding:'utf8'});
  }
  assert.equal(make(false).status,0);
  const denied=make(true);
  assert.notEqual(denied.status,0);
  assert.match(denied.stderr,/隔离/);
  assert.deepEqual(fs.readdirSync(cwd),[]);
});

import {createHash} from 'node:crypto';
import {backend,runRestricted,isolationStatus} from '../skills/codex-swarm/scripts/isolation.mjs';
import {checkGuard} from '../skills/codex-swarm/scripts/guard.mjs';
const digest=data=>createHash('sha256').update(data).digest('hex');
function directory(ctx){
  const d=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pinned-')));
  ctx.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  return d;
}
test('a check receipt is scoped to the exact script, host, snapshot and round',t=>{
  const cwd=directory(t),file='check.py',sha256=digest('pass');
  fs.writeFileSync(path.join(cwd,file),'pass');
  const result={backend,file,sha256,exit:0,ok:true,restricted:true};
  const guard={backend,snapshot:'s',round:1,revision:'r',ok:true,results:[result]};
  const role={pins:[{file,sha256}],checks:['python3 -IB '+file],round:1,snapshot:{revision:'r',digest:'s'},probe:{guard}};
  checkGuard({cwd},role);
  for(const change of [{backend:'wrong'},{round:2},{snapshot:'old'},{revision:'old'},
    ...[{backend:'wrong'},{file:'another.py'},{sha256:'bad'},{restricted:false},{exit:1}].map(a=>({results:[{...result,...a}]}))]){
    assert.throws(()=>checkGuard({cwd},{...role,probe:{guard:{...guard,...change}}}));
  }
  fs.writeFileSync(path.join(cwd,file),'pass\n');
  assert.throws(()=>checkGuard({cwd},role),/基线/);
});

test('a timed out or oversized check cannot return success',t=>{
  if(process.env.CASE_OS_TEST!=='1')return t.skip('requires native isolation checks');
  if(process.platform==='win32')return t.skip('covered by windows-guard.py');
  const status=isolationStatus();
  assert.equal(status.available,true,status.reason);
  const cwd=directory(t);
  for(const source of ['print("x"*200000)','import time\ntime.sleep(30)']){
    fs.writeFileSync(path.join(cwd,'limit.py'),source);
    const r=runRestricted(cwd,'limit.py',digest(source));
    assert.equal(r.restricted,false);
    assert.notEqual(r.status,0);
    assert.match(r.error.code,/ETIMEDOUT|ENOBUFS|SIGKILL/);
  }
});
