import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const script=fileURLToPath(new URL('../skills/codex-swarm/scripts/swarm.py',import.meta.url));
test('new launcher run persists custom guardrails before its local service starts',()=>{
 const program=`
from unittest.mock import patch
import runpy, sys, pathlib, tempfile, json
path=sys.argv[1]
main=runpy.run_path(path)['main']
with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ',CODEX_HOME=tmp), patch.object(sys,'argv',[path,'--workspace',tmp,'--no-open','--turn-budget','5','--max-parallel','2','--max-reworks','0']), patch('subprocess.Popen',side_effect=InterruptedError), patch('shutil.which',return_value='/bin/true'):
    try: main()
    except SystemExit as e: assert 'InterruptedError' in str(e)
    else: raise AssertionError('launcher should surface unavailable listener')
    s=json.loads(next(pathlib.Path(tmp).glob('work/codex-swarm/.development/*/state.json')).read_text())
    assert s['turnBudget']==5 and s['parallelLimit']==2 and s['maxReworks']==0
`;
 const run=spawnSync('python3',['-c',program,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
});
test('the installed launcher reports the release version without opening a panel',()=>{
 const run=spawnSync('python3',[script,'--version'],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 assert.equal(run.stdout.trim(),'codex-swarm '+version);
});

test('status reveals provisional and unsent messages for manual recovery',()=>{
 const code=String.raw`
import json,sys,subprocess,tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as d:
    data={'maxReworks':2,'pendingProgress':[{'body':'@b 暂存'}],'unsent':[{'body':'@missing 待核对','error':'无收件人'}]}
    (Path(d)/'state.json').write_text(json.dumps(data))
    print(subprocess.check_output([sys.executable,sys.argv[1],'--status',d],text=True))
`;
 const run=spawnSync('python3',['-c',code,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 const s=JSON.parse(run.stdout);
 assert.equal(s.maxReworks,2);
 assert.deepEqual(s.pendingProgress,[{body:'@b 暂存'}]);
 assert.deepEqual(s.unsent,[{body:'@missing 待核对',error:'无收件人'}]);
});

test('a rework cap is a nonnegative safe integer on new runs only',()=>{
 for(const args of [['-1'],['2.5'],['9007199254740992'],['1','--resume-chat'],['0','--chat-status']]){
   const run=spawnSync('python3',[script,'--max-reworks',...args],{encoding:'utf8'});
   assert.equal(run.status,2);
   assert.match(run.stderr,/--max-reworks/);
   assert.doesNotMatch(run.stderr,/unrecognized arguments/);
 }
});

test('saved status distinguishes the gap between a finished verdict and its review decision',()=>{
 const code=String.raw`
import json,sys,subprocess,tempfile,os,hashlib
from pathlib import Path
with tempfile.TemporaryDirectory() as d:
    root=Path(d);run=root/'work'/'codex-swarm'/'.development'/'one';run.mkdir(parents=True)
    os.environ['CODEX_THREAD_ID']='review-gap'
    (run.parent/('.chat-'+hashlib.sha256(b'review-gap').hexdigest())).write_text('one')
    for stage in ['checking','reworking','passed','blocked','applied']:
        t={'id':'b','status':'done','acceptance':{'stage':stage,'revision':'abc'}}
        data={'cwd':d,'mode':'workspace-write','tasks':[t,{'id':'qa','reviewOf':'b','status':'done'}]}
        (run/'state.json').write_text(json.dumps(data))
        for args in [['--status',run],['--workspace',root,'--chat-status']]:
            got=json.loads(subprocess.check_output([sys.executable,sys.argv[1],*args],text=True))
            assert got['pendingReviews']==(['b'] if stage in ('checking','reworking') else [])
            assert got['reviews']['b']['stage']==stage
`;
 const run=spawnSync('python3',['-c',code,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
});

test('review reservations are visible separately from used turns in both status views',()=>{
 const code=String.raw`
import json,sys,subprocess,tempfile,os,hashlib
from pathlib import Path
with tempfile.TemporaryDirectory() as d:
    root=Path(d);run=root/'work'/'codex-swarm'/'.development'/'one';run.mkdir(parents=True)
    os.environ['CODEX_THREAD_ID']='review-reserve'
    (run.parent/('.chat-'+hashlib.sha256(b'review-reserve').hexdigest())).write_text('one')
    shortage={'pending':2,'needed':2,'reserved':2,'minimum':9,'recipients':['b','c']}
    data={'cwd':d,'mode':'workspace-write','turnsUsed':5,'turnBudget':7,'mailBudget':shortage,'tasks':[
        {'id':'b','status':'running','acceptance':{'stage':'reworking'}},
        {'id':'qa1','reviewOf':'b','status':'queued','recheckReserved':True},
        {'id':'qa2','reviewOf':'b','status':'queued','recheckReserved':True},
        {'id':'qa3','reviewOf':'b','status':'stopped','recheckReserved':True}]}
    (run/'state.json').write_text(json.dumps(data))
    for args in [['--status',run],['--workspace',root,'--chat-status']]:
        got=json.loads(subprocess.check_output([sys.executable,sys.argv[1],*args],text=True))
        assert got['reservedRechecks']==['qa1','qa2']
        assert got['mailBudget']==shortage
`;
 const run=spawnSync('python3',['-c',code,script],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
});
