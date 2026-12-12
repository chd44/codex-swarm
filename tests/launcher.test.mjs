import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const launcher=fileURLToPath(new URL('../skills/codex-swarm/scripts/swarm.py',import.meta.url));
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

test('chat discovery reads only settings for the invoking thread and tolerates unavailable metadata',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-chat-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=`
import os, pathlib, runpy, sqlite3, sys
profile=runpy.run_path(sys.argv[1])['chat_profile']
assert profile()=={}
db=sqlite3.connect(pathlib.Path(os.environ['CODEX_HOME'])/'state_5.sqlite')
db.execute('create table threads(id text, model text, reasoning_effort text)')
db.executemany('insert into threads values(?,?,?)',[('current','chosen','high'),('other','unrelated','low')])
db.commit()
assert profile()=={'model':'chosen','effort':'high'}
os.environ['CODEX_THREAD_ID']='missing'
assert profile()=={}
del os.environ['CODEX_THREAD_ID']
assert profile()=={}
`;
  const r=spawnSync('python3',['-c',script,launcher],{encoding:'utf8',env:{...process.env,CODEX_HOME:dir,CODEX_THREAD_ID:'current'}});
  assert.equal(r.status,0,r.stderr);
});

test('launcher isolates chat and workspace bindings and routes continuation to the selected run',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-routing-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=`
import json, os, pathlib, runpy, sys
from unittest.mock import patch
module=runpy.run_path(sys.argv[1]); main=module['main']; workspace=pathlib.Path(sys.argv[2])
def launch(*args):
    with patch.object(sys,'argv',['swarm','--workspace',str(workspace),*args]):
        main()
def setup(name):
    run=workspace/'work'/'codex-swarm'/name; run.mkdir(parents=True)
    (run/'state.json').write_text(json.dumps(dict(cwd=str(workspace),mode='read-only',goal=name,tasks=[])))
    (run/'session.json').write_text(json.dumps({'pid':1}))
    module['bind_run'](module['chat_link'](workspace),run)
    return run
calls=[]
def rpc(session,route,body=None):
    if route=='/state':return dict(connection='ready',messages=[],paused=False)
    calls.append(body);return dict(id='receipt',status='queued',paused=False)
os.environ['CODEX_THREAD_ID']='alpha'
first=setup('first')
os.environ['CODEX_THREAD_ID']='beta'
launch('--chat-status')
second=setup('second')
os.environ['CODEX_THREAD_ID']='alpha'
launch('--chat-status')
follow=workspace/'follow.txt';follow.write_text('test follow-up')
with patch.dict(main.__globals__,request=rpc):
    launch('--resume-chat','--continue-file',str(follow),'--to','@review','--no-open')
    assert calls==[dict(op='followup',id='review',text='test follow-up')]
third=setup('third');launch('--chat-status')
os.environ['CODEX_THREAD_ID']='beta';launch('--chat-status')
workspace=workspace/'another';workspace.mkdir();launch('--chat-status')
del os.environ['CODEX_THREAD_ID'];launch('--chat-status')
`;
  const r=spawnSync('python3',['-c',script,launcher,dir],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  const runs=r.stdout.split('\n').filter(line=>line.startsWith('{"run"')).map(line=>JSON.parse(line).goal||null);
  assert.deepEqual(runs,[null,'first','third','second',null,null]);
  assert.match(r.stdout,/运行目录 .*first/);
});

test('background dispatch stays silent and an explicit panel can still be opened', ctx => {
  const dir = mkdtempSync(path.join(tmpdir(), 'swarm-dispatch-'));
  ctx.after(() => rmSync(dir, {recursive: true, force: true}));
  const script = `
import json, os, runpy, sys
from pathlib import Path
from unittest.mock import patch

module = runpy.run_path(sys.argv[1])
main = module['main']
workspace = Path(sys.argv[2])
os.environ['CODEX_THREAD_ID'] = 'dispatch'
run = workspace / 'work' / 'codex-swarm' / 'bound'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps({'cwd': str(workspace)}))
(run / 'session.json').write_text('{"pid":1}')
module['bind_run'](module['chat_link'](workspace), run)
message = workspace / 'message.txt'
message.write_text('check the update')
actions = []
tickets = []
def rpc(session, route, body=None):
    if route == '/state':
        return {'connection': 'ready', 'messages': []}
    if route == '/action':
        actions.append(body)
        return {'id': len(actions), 'status': 'queued', 'paused': False}
    assert route == '/ticket', route
    tickets.append(route)
    return {'url': 'http://example.invalid/manager', 'watch': 'http://example.invalid/watch'}

def launch(*args):
    with patch.object(sys, 'argv', ['swarm', '--workspace', str(workspace), *map(str, args)]):
        main()

with patch.dict(main.__globals__, request=rpc), patch('subprocess.run') as mac, patch('webbrowser.open') as other:
    launch('--resume', run, '--begin-file', message)
    for i in range(10):
        launch('--resume-chat', '--continue-file', message, '--to', 'worker-' + str(i))
    assert [action['op'] for action in actions] == ['begin'] + ['followup'] * 10
    assert [action['id'] for action in actions[1:]] == ['worker-' + str(i) for i in range(10)]
    assert mac.call_count + other.call_count == 0, 'background dispatch opened a browser'
    assert not tickets, 'background dispatch requested a management URL'

    launch('--resume-chat', '--continue-file', message, '--panel')
    assert len(tickets) == 1 and mac.call_count + other.call_count == 0
    launch('--resume', run, '--begin-file', message, '--panel')
    assert actions[-1]['op'] == 'begin' and actions[-1]['goal'] == message.read_text()
    assert len(tickets) == 2 and mac.call_count + other.call_count == 0
    launch('--resume-chat', '--panel')
    assert len(actions) == 13 and len(tickets) == 3 and mac.call_count + other.call_count == 0
    launch('--resume-chat')
    assert len(tickets) == 4 and mac.call_count + other.call_count == 1
`;
  const result = spawnSync('python3', ['-c', script, launcher, dir], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const responses = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(responses.filter(r => r.message).map(r => r.message), Array.from({length: 11}, (_, i) => i + 2));
  const links = {url: 'http://example.invalid/manager', watch: 'http://example.invalid/watch'};
  assert.deepEqual(responses.filter(r => r.url), [links, links, links]);
});
