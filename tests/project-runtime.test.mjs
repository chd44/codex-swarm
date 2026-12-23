import {test} from 'node:test';
import assert from 'node:assert/strict';
import {boundary,executionRuntime} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {runtimeEvidence} from '../skills/codex-swarm/scripts/project-review.mjs';
import {commandInfo} from '../skills/codex-swarm/scripts/review-protocol.mjs';

const member={id:'review',workspace:'read-only',checkKind:'combined'};
const s={cwd:'/repo',runDir:'/repo/work/run',projectReview:{workflow:{},controls:[{member:'review',read:[],checks:['python3 -B check.py']}]}};
test('a version probe uses the same minimal interpreter access and path as a controlled role',()=>{
  const profile=boundary(s,member,s.runDir+'/snapshot-a');
  const mounts=profile.permissions[profile.default_permissions].filesystem;
  const current=executionRuntime();
  let calls=0;
  const answer=runtimeEvidence(s,(file,args,options)=>{
    calls++;
    assert.equal(file,'codex');assert.equal(args[0],'sandbox');
    assert.ok(!args.some(x=>x.includes(':root')||x.includes('sandbox_mode')));
    assert.ok(args.some(x=>x.includes('":minimal"="read"')));
    for(const [k,v] of Object.entries(current.filesystem)){
      assert.ok(args.some(x=>x.includes(JSON.stringify(k)+'='+JSON.stringify(v))));
      assert.equal(mounts[k],v);
    }
    for(const [k,v] of Object.entries(current.env)){
      assert.equal(options.env[k],v);
      assert.equal(profile.shell_environment_policy.set[k],v);
    }
    assert.ok(!args.join(' ').includes('check.py'));
    return {status:0,stdout:'Python 3.14.2\n'};
  });
  assert.equal(calls,1);assert.equal(answer.python3,'Python 3.14.2');
  assert.equal(runtimeEvidence(s,()=>({status:1,stdout:'Python 3.14.2'})).python3,undefined);
});
test('private, relative, or forged interpreter paths do not grant access to their parents',()=>{
  for(const f of ['/Users/person/.venv/bin/python3','/tmp/custom/bin/python3','../bin/python3',
    '/Library/Frameworks/Python.framework/Versions/3.12/../../../Notes/bin/python3']){
    const {filesystem,env}=executionRuntime(f);
    assert.ok(!Object.keys(filesystem).some(k=>k.includes('/Users/person')||k.includes('/tmp/custom')||k.includes('Notes')));
    assert.equal(filesystem[':root'],undefined);
    assert.equal(env.PATH,undefined);
  }
});
test('a terminal Python failure is not attributed to an earlier harmless cache warning',()=>{
  const r=commandInfo('python3 -B check.py',{exitCode:1,status:'failed',aggregatedOutput:
    'cache: Operation not permitted\nTraceback (most recent call last):\n  File "private.py", line 6\nre.error: bad escape in private data\n'});
  assert.equal(r.failure,'执行异常');
  assert.doesNotMatch(JSON.stringify(r),/private|cache/);
});
