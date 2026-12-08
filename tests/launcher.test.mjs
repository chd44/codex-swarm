import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const launcher=fileURLToPath(new URL('../scripts/swarm.py',import.meta.url));
test('native platform without flock gets an actionable error before creating run data',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-platform-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script="import runpy,sys;sys.modules['fcntl']=None;sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')";
  const r=spawnSync('python3',['-c',script,launcher,'--workspace',dir,'--no-open'],{encoding:'utf8'});
  assert.equal(r.status,2);assert.match(r.stderr,/macOS, Linux or WSL/);assert.deepEqual(readdirSync(dir),[]);
});

test('launcher captures CLI before environment default for each new run',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-model-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  // Stop at executable discovery after the real launcher has initialized the run.
  const script="import runpy,sys,shutil;shutil.which=lambda _:None;sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')";
  for(const [args,expected] of [[['--default-model','flag-model'],'flag-model'],[[],'env-model']]){
    const existing=new Set(readdirSync(path.join(dir),{recursive:false}));
    const root=path.join(dir,'work','codex-swarm');
    const before=existing.has('work')?readdirSync(root):[];
    const r=spawnSync('python3',['-c',script,launcher,'--workspace',dir,'--no-open',...args],{encoding:'utf8',env:{...process.env,CODEX_SWARM_DEFAULT_MODEL:'env-model'}});
    assert.equal(r.status,1);assert.match(r.stderr,/Codex CLI/);
    const run=readdirSync(root).find(n=>!before.includes(n));
    assert.equal(JSON.parse(readFileSync(path.join(root,run,'state.json'),'utf8')).defaultModel,expected);
  }
});
