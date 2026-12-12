import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../skills/codex-swarm/scripts/swarm.py',import.meta.url));
test('new launcher run persists custom guardrails before its local service starts',()=>{
 const program=`
from unittest.mock import patch
import runpy, sys, pathlib, tempfile, json
path=sys.argv[1]
main=runpy.run_path(path)['main']
with tempfile.TemporaryDirectory() as tmp, patch.object(sys,'argv',[path,'--workspace',tmp,'--no-open','--turn-budget','5','--max-parallel','2']), patch('subprocess.Popen',side_effect=InterruptedError), patch('shutil.which',return_value='/bin/true'):
    try: main()
    except InterruptedError: pass
    s=json.loads(next(pathlib.Path(tmp).glob('work/codex-swarm/*/state.json')).read_text())
    assert s['turnBudget']==5 and s['parallelLimit']==2
`;
 const run=spawnSync('python3',['-c',program,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
});
test('the installed launcher reports the release version without opening a panel',()=>{
 const run=spawnSync('python3',[script,'--version'],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 assert.equal(run.stdout.trim(),'codex-swarm 1.3.5');
});

test('status reveals provisional and unsent messages for manual recovery',()=>{
 const code=String.raw`
import json,sys,subprocess,tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as d:
    data={'pendingProgress':[{'body':'@b 暂存'}],'unsent':[{'body':'@missing 待核对','error':'无收件人'}]}
    (Path(d)/'state.json').write_text(json.dumps(data))
    print(subprocess.check_output([sys.executable,sys.argv[1],'--status',d],text=True))
`;
 const run=spawnSync('python3',['-c',code,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 const s=JSON.parse(run.stdout);
 assert.deepEqual(s.pendingProgress,[{body:'@b 暂存'}]);
 assert.deepEqual(s.unsent,[{body:'@missing 待核对',error:'无收件人'}]);
});
