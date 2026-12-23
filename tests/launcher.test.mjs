import {identity} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {Ledger} from '../skills/codex-swarm/scripts/runtime-ledger.mjs';
import {test} from 'node:test';
import {reviewStage} from '../skills/codex-swarm/scripts/review-state.js';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
function savedRun(state){
  // Match the launcher's Path.resolve(strict=True) before binding the contract.
  state.cwd=realpathSync(state.cwd);state.runtime=identity;
  const goal=state.goal||state.initialGoal;
  if(goal)Object.assign(state,admit(state,goal));
  if(goal)Ledger.initialize(state);
  return JSON.stringify(state);
}

const launcher=fileURLToPath(new URL('../skills/codex-swarm/scripts/swarm.py',import.meta.url));
const server=path.join(path.dirname(launcher),'server.mjs');

test('resume keeps a live session on denied, inconclusive or invalid probes and failed close',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-probe-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const code=`
import json, os, runpy, sys, urllib.error
from pathlib import Path
from unittest.mock import patch
run=Path(sys.argv[2])
main=runpy.run_path(sys.argv[1])['main']
(run/'state.json').write_text(json.dumps(dict(cwd=str(run))))
session=run/'session.json'
normal=json.dumps(dict(pid=os.getpid(),url='http://127.0.0.1:9',token='test'))
for case in ['denied','timeout','refused','bad-json','bad-session','close-error','other-run','changed','invalid-state','busy']:
    before='{' if case=='bad-session' else normal
    session.write_text(before)
    def probe(s,route,body=None):
        if route=='/action':
            assert case=='close-error',case+': closed a live or unverified service'
            raise TimeoutError()
        if case=='denied':raise urllib.error.URLError(PermissionError(1,'denied'))
        if case=='timeout':raise TimeoutError()
        if case=='refused':raise ConnectionRefusedError()
        if case=='bad-json':raise ValueError()
        if case=='other-run':return dict(connection='ready',messages=[],runDir=str(run.parent))
        if case=='changed':
            session.write_text(normal.replace('test','next-owner'))
            return dict(connection='ready',messages=[],runDir=str(run))
        if case=='invalid-state':return dict(connection='ready',messages=None,runDir=str(run))
        if case=='busy':return dict(connection='backend error',messages=[],tasks=[dict(status='running')])
        if route=='/state':return dict(connection='disconnected',messages=[],runDir=str(run))
        raise TimeoutError()
    with patch.object(sys,'argv',['swarm','--resume',str(run),'--no-open']),patch.dict(main.__globals__,request=probe),patch('shutil.which',return_value='/unused'),patch('subprocess.Popen',side_effect=AssertionError(case+': started a second service')):
        try: main()
        except SystemExit as e: assert e.code and 'test' not in str(e.code)
        else: raise AssertionError(case+': unsafe session reused')
    assert session.read_text()==(normal.replace('test','next-owner') if case=='changed' else before),case
    assert not (run/'server.log').exists()
`;
  const result=spawnSync('python3',['-B','-c',code,launcher,dir],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

async function until(check,reason,ms=5000){
  const deadline=Date.now()+ms;
  do{
    if(check())return;
    await delay(25);
  }while(Date.now()<deadline);
  assert.fail(reason);
}

// Keep the real launcher, HTTP server, file locks and shutdown. Only replace the paid backend.
function runFixture(ctx,overrides={}){
  const cwd=mkdtempSync(path.join(tmpdir(),'swarm lifecycle '));
  const run=path.join(cwd,'work','codex-swarm','.development','run');
  mkdirSync(run,{recursive:true});
  const env={...process.env,PATH:cwd+path.delimiter+process.env.PATH,CODEX_HOME:cwd,CODEX_THREAD_ID:''};
  const session=path.join(run,'session.json'),state=path.join(run,'state.json'),calls=path.join(cwd,'calls');
  writeFileSync(path.join(cwd,'codex'),`#!/usr/bin/env node
require('node:fs').appendFileSync('calls','start\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  const replies={'model/list':{data:[{id:'mock',isDefault:true}]},'thread/start':{thread:{id:'th'}},'turn/start':{turn:{id:'live'}}};
  if(id)console.log(JSON.stringify({id,result:replies[method]||{}}));
});
`,{mode:0o755});
  writeFileSync(state,savedRun({cwd,mode:'read-only',goal:'done',paused:false,tasks:[],version:1,
    planner:{id:'@plan',title:'q',status:'done',dependencies:[],events:[],result:'saved'},...overrides}));
  const pids=new Set();
  const read=()=>JSON.parse(readFileSync(session));
  const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
  ctx.after(async()=>{
    for(const pid of pids)if(alive(pid))process.kill(pid,'SIGTERM');
    await until(()=>[...pids].every(pid=>!alive(pid)),'fixture failed to exit');
    rmSync(cwd,{force:true,recursive:true});
  });
  const direct=(flags=[])=>{
    const proc=spawn(process.execPath,[...flags,server,run],{cwd,env,stdio:'ignore'});
    pids.add(proc.pid);
    return proc;
  };
  const resume=()=>new Promise((resolve,reject)=>{
    const proc=spawn('python3',[launcher,'--resume',run,'--no-open'],{env,cwd});
    let error='';
    proc.stderr.on('data',c=>error+=c);
    proc.on('error',reject);
    proc.on('close',code=>{
      if(existsSync(session)){
        const pid=read().pid;
        if(pid!==process.pid && pid>1 && alive(pid))pids.add(pid);
      }
      resolve({code,error});
    });
  });
  const start=async()=>{
    const proc=direct();
    await until(()=>existsSync(session)&&read().pid===proc.pid,'no session');
    await until(()=>JSON.parse(readFileSync(state)).connection==='ready','backend failed to initialize');
    return proc;
  };
  return {cwd,run,session,state,calls,read,alive,direct,resume,start,pids};
}

test('a forbidden listen cannot start a backend or change run data',async ctx=>{
  const f=runFixture(ctx);
  const before=readFileSync(f.state,'utf8');
  const block=path.join(f.cwd,'deny-listen.cjs');
  writeFileSync(block,`require('node:http').Server.prototype.listen=function(){
    setTimeout(()=>this.emit('error',Object.assign(Error('listen EPERM'),{code:'EPERM'})),400);
  };`);
  const proc=f.direct(['--require',block]);
  await until(()=>proc.exitCode!==null,'server did not report listen failure');
  assert.notEqual(proc.exitCode,0);
  assert.equal(existsSync(f.calls),false,'backend started before listen succeeded');
  assert.equal(existsSync(f.session),false);
  assert.equal(readFileSync(f.state,'utf8'),before);
});

test('concurrent resumes share one backend and a missing session cannot bypass the running server lock',async ctx=>{
  const f=runFixture(ctx,{initialGoal:'in flight',goal:'',planner:null});
  for(const r of await Promise.all([f.resume(),f.resume(),f.resume()]))assert.equal(r.code,0,r.error);
  await until(()=>existsSync(f.calls),'no backend started');
  assert.equal(readFileSync(f.calls,'utf8'),'start\n');
  const original=f.read();
  rmSync(f.session);
  const next=f.direct();
  await until(()=>next.exitCode!==null||existsSync(f.session),'second server hung');
  assert.equal(existsSync(f.session),false,'direct launch replaced the running service');
  assert.notEqual(next.exitCode,0);
  const retry=await f.resume();
  assert.notEqual(retry.code,0);
  assert.ok(f.alive(original.pid));
  assert.equal(readFileSync(f.calls,'utf8'),'start\n');
});

for(const alias of [false,true])test('an unregistered legacy server blocks a new backend until the old process exits'+
  (alias?' through a directory symlink':''),async ctx=>{
  const f=runFixture(ctx,{swarmVersion:'1.4.0',connection:'ready'});
  const legacy=path.join(f.cwd,'server.mjs');
  writeFileSync(legacy,'setInterval(()=>{},1000)');
  const target=alias?path.join(f.cwd,'linked run'):realpathSync(f.run);
  if(alias)symlinkSync(f.run,target,'dir');
  const old=spawn(process.execPath,[legacy,target],{stdio:'ignore'});
  ctx.after(()=>{if(old.exitCode===null)old.kill();});
  await new Promise(resolve=>old.once('spawn',resolve));
  const before=readFileSync(f.state,'utf8');
  const result=await f.resume();
  assert.notEqual(result.code,0,'legacy process ignored');
  assert.match(result.error,/旧版服务/);
  assert.equal(existsSync(f.session),false);
  assert.equal(existsSync(f.calls),false);
  assert.equal(readFileSync(f.state,'utf8'),before);
  old.kill();
  await until(()=>!f.alive(old.pid),'legacy process did not exit');
  const reopened=await f.resume();
  assert.equal(reopened.code,0,reopened.error);
});

test('immediately reopening after a clean close waits for the lifetime lock',async ctx=>{
  const f=runFixture(ctx);
  await f.start();
  const s=f.read();
  const res=await fetch(s.url+'/action',{method:'POST',body:'{"op":"close"}',headers:{Authorization:'Bearer '+s.token}});
  assert.equal(res.status,200);
  await until(()=>!existsSync(f.session),'owner did not release registration');
  const result=await f.resume();
  assert.equal(result.code,0,result.error);
  assert.notEqual(f.read().pid,s.pid);
});

test('a server that lost ownership cannot save or remove a successor on shutdown',async ctx=>{
  const f=runFixture(ctx);
  const proc=await f.start();
  const next=JSON.stringify({...f.read(),token:'different-owner'});
  const newer=JSON.stringify({version:500,result:'newer save'});
  writeFileSync(f.session,next);
  writeFileSync(f.state,newer);
  proc.kill('SIGTERM');
  await until(()=>!f.alive(proc.pid),'previous service did not exit');
  assert.equal(readFileSync(f.state,'utf8'),newer);
  assert.equal(readFileSync(f.session,'utf8'),next);
});

test('a crashed owner can be restarted and only the new session is returned',async ctx=>{
  const f=runFixture(ctx);
  const proc=await f.start();
  const original=f.read();
  proc.kill('SIGKILL');
  await until(()=>!f.alive(proc.pid),'old pid is still alive');
  const r=await f.resume();
  assert.equal(r.code,0,r.error);
  assert.notEqual(f.read().pid,original.pid);
  assert.notEqual(f.read().token,original.token);
  assert.equal(JSON.parse(readFileSync(f.state)).planner.result,'saved');
});

test('idle defaults to 60 minutes and can be disabled for a new run',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-idle-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const code=`
import json, runpy, sys, shutil
from pathlib import Path
shutil.which=lambda _:None
main=runpy.run_path(sys.argv[1])['main']
root=Path(sys.argv[2])
for n,(args,want) in enumerate([([],3600),(['--idle-seconds','0'],0),(['--idle-seconds','300'],300),(['--idle-seconds','-1'],None)]):
    workspace=root/str(n)
    workspace.mkdir()
    sys.argv=['swarm','--workspace',str(workspace),'--no-open',*args]
    try:main()
    except SystemExit:pass
    states=list(workspace.glob('work/codex-swarm/.development/*/state.json'))
    if want is None: assert not states
    else: assert len(states)==1 and json.loads(states[0].read_text()).get('idleSeconds')==want
`;
  const result=spawnSync('python3',['-B','-c',code,launcher,dir],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

test('watching a completed run keeps it alive, then it exits and retains its saved result',async ctx=>{
  const f=runFixture(ctx,{idleSeconds:1});
  const proc=await f.start(),s=f.read();
  const response=await fetch(s.url+'/ticket',{headers:{Authorization:'Bearer '+s.token}});
  const key=(await response.json()).watch.split('/').pop();
  const untilTime=Date.now()+2250;
  while(Date.now()<untilTime){
    const res=await fetch(s.url+'/state',{headers:{Authorization:'Bearer view-'+key}});
    assert.equal((await res.json()).viewOnly,true);
    await delay(200);
  }
  await until(()=>!f.alive(proc.pid),'idle service is still running',3500);
  assert.equal(existsSync(f.session),false);
  const saved=JSON.parse(readFileSync(f.state));
  assert.equal(saved.planner.result,'saved');
  assert.equal(saved.connection,'ready','disconnect after shutdown rewrote the saved state');
  const cli=spawnSync('python3',[launcher,'--status',f.run],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).idleSeconds,1);
  const rejected=spawnSync('python3',[launcher,'--status',f.run,'--idle-seconds','0'],{encoding:'utf8'});
  assert.equal(rejected.status,2);
});

test('paused queued tasks, pending messages and disabled expiry keep a service alive',async ctx=>{
  const fixtures=[
    {idleSeconds:1,initialGoal:'running',goal:'',planner:null},
    {idleSeconds:1,paused:true,tasks:[{id:'w',status:'done',dependencies:[],events:[],acceptance:{stage:'checking'}}]},
    {idleSeconds:1,paused:true,tasks:[{id:'w',status:'queued',dependencies:[],events:[]}]},
    {idleSeconds:1,paused:true,messages:[{id:'m',from:'@user',to:'@plan',status:'queued'}]},
    {idleSeconds:0}
  ].map(state=>runFixture(ctx,state));
  const procs=await Promise.all(fixtures.map(f=>f.start()));
  // A live transport is not an acknowledgement of turn/start.
  const livePlanner=()=>JSON.parse(readFileSync(fixtures[0].state)).planner;
  await until(()=>livePlanner()?.status==='running','planner never entered its primary turn');
  assert.equal(livePlanner().turn,'live');
  await delay(2300);
  assert.equal(livePlanner().status,'running');
  assert.equal(livePlanner().turn,'live');
  for(const [i,f] of fixtures.entries())assert.ok(f.alive(procs[i].pid)&&existsSync(f.session));
});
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
    const root=path.join(dir,'work','codex-swarm','.development');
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
    run=workspace/'work'/'codex-swarm'/'.development'/name; run.mkdir(parents=True)
    (run/'state.json').write_text(json.dumps(dict(cwd=str(workspace),mode='read-only',goal=name,tasks=[],runtime=module['IDENTITY'])))
    (run/'session.json').write_text(json.dumps({'pid':1}))
    module['bind_run'](module['chat_link'](workspace),run)
    return run
calls=[]
def rpc(session,route,body=None):
    if route=='/state':return dict(panelIdentity=module['IDENTITY'],connection='ready',messages=[],paused=False)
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
run = workspace / 'work' / 'codex-swarm' / '.development' / 'bound'
run.mkdir(parents=True)
(run / 'state.json').write_text(json.dumps({'cwd': str(workspace),'runtime':module['IDENTITY']}))
(run / 'session.json').write_text('{"pid":1}')
module['bind_run'](module['chat_link'](workspace), run)
message = workspace / 'message.txt'
message.write_text('check the update')
actions = []
tickets = []
def rpc(session, route, body=None):
    if route == '/state':
        return {'connection': 'ready', 'messages': [], 'panelIdentity':module['IDENTITY']}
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

// Real CLI launches in a private Codex home. The stub records which chat,
// workspace and saved context reached each actual app-server child.
function sharedFixture(ctx){
  const f=runFixture(ctx), pids=f.pids;
  const bin=path.join(f.cwd,'codex');
  writeFileSync(bin,`#!/usr/bin/env node
const fs=require('node:fs'),chat=process.env.CODEX_THREAD_ID;
const log=(event,extra={})=>fs.appendFileSync(process.env.CODEX_HOME+'/calls',JSON.stringify({event,chat,cwd:process.cwd(),pid:process.pid,...extra})+'\\n');
log('start',{project:process.env.SWARM_TEST_PROJECT_MARKER,bin:process.env.PATH.split(':')[0]});
if(chat==='slow')process.once('SIGTERM',()=>{log('retiring');setTimeout(()=>process.exit(),650);});
let n=0;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  const send=data=>console.log(JSON.stringify(data));
  if(method==='model/list' && fs.existsSync('reject-init'))return send({id,error:{message:'mock offline'}});
  const turn='turn-'+(++n);
  const replies={'model/list':{data:[{id:'mock',isDefault:true}]},'thread/start':{thread:{id:'th'}},'turn/start':{turn:{id:turn}}};
  if(id)send({id,result:replies[method]||{}});
  if(method!=='turn/start')return;
  const text=params.input[0].text;
  log('turn',{text});
  if(text.includes('KEEP_RUNNING'))return;
  const finish=()=>{
    send({method:'item/completed',params:{threadId:'th',turnId:turn,item:{type:'agentMessage',text:'answer '+chat}}});
    send({method:'turn/completed',params:{threadId:'th',turn:{id:turn,status:'completed'}}});
  };
  if(text.includes('WAIT_FOR_UPGRADE_TEST')){
    const timer=setInterval(()=>{
      if(fs.existsSync(process.env.CODEX_HOME+'/finish-upgrade-test')){
        clearInterval(timer);finish();
      }
    },25);
  }else setTimeout(finish,50);
});`);
  const calls=()=>existsSync(f.calls)?readFileSync(f.calls,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
  const fixture=(chat,workspace=f.cwd,overrides={})=>{
    const base=path.join(workspace,'work','codex-swarm','.development'),run=path.join(base,'run-'+chat);
    mkdirSync(run,{recursive:true});
    const state=path.join(run,'state.json'), session=path.join(run,'session.json');
    const saved=savedRun({cwd:workspace,mode:'read-only',goal:'only-'+chat,paused:false,version:3,
      tasks:[],planner:{id:'@plan',model:'mock',title:'queen',instruction:'draft',status:'done',dependencies:[],events:[],result:'saved'},
      idleSeconds:0,backendIdleSeconds:1,connection:'ready',...overrides});
    writeFileSync(state,saved);
    writeFileSync(path.join(base,'.chat-'+createHash('sha256').update(chat).digest('hex')),path.basename(run));
    const read=()=>JSON.parse(readFileSync(session));
    const env={...process.env,CODEX_HOME:f.cwd,CODEX_THREAD_ID:chat,PATH:f.cwd+path.delimiter+process.env.PATH};
    const useLauncher=(entry,...args)=>new Promise((resolve,reject)=>{
      const proc=spawn('python3',[entry,'--workspace',workspace,...args],{env,cwd:workspace});
      let error='',out='';
      proc.stderr.on('data',c=>error+=c);
      proc.stdout.on('data',c=>out+=c);
      proc.on('error',reject);
      proc.on('close',code=>{
        if(existsSync(session))pids.add(read().pid);
        for(const name of readdirSync(base)){
          const entry=path.join(base,name,'session.json');
          if(name.startsWith('.')||!existsSync(entry))continue;
          const pid=JSON.parse(readFileSync(entry)).pid;
          if(pid>1&&pid!==process.pid)pids.add(pid);
        }
        if(code!==0)return reject(Error(error.trim()||'CLI exit '+code));
        const lines=out.split('\n').filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
        resolve(lines.at(-1));
      });
    });
    const cli=(...args)=>useLauncher(launcher,...args);
    const open=()=>cli('--resume-chat','--panel');
    const follow=(text)=>{
      const file=path.join(run,'question.txt');writeFileSync(file,text);
      return cli('--resume-chat','--continue-file',file);
    };
    const api=(route,body,token=read().token)=>fetch(read().url+route,{method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token},body:body&&JSON.stringify(body)});
    const view=async(token)=>{const res=await api('/state',null,token);assert.equal(res.status,200);return res.json();};
    const close=async()=>{assert.equal((await api('/action',{op:'close'})).status,200);await until(()=>!existsSync(session),'not detached');};
    return {read,run,state,session,saved,cli,useLauncher,open,follow,api,view,close,env};
  };
  return {...f,calls,fixture};
}

test('shared history uses one listener across workspaces, never boots Codex and isolates permissions',async ctx=>{
  const f=sharedFixture(ctx);
  const a=f.fixture('a'),b=f.fixture('b'),c=f.fixture('c',path.join(f.cwd,'next project'));
  const links=await Promise.all([a.open(),b.open(),c.open()]);
  const s=a.read();
  for(const [i,p] of [a,b,c].entries()){
    assert.equal(p.read().pid,s.pid);assert.ok(p.read().url===s.url);
    assert.equal(p.read().shared,true);
    const key='view-'+links[i].watch.split('/').pop(),data=await p.view(key);
    assert.equal(data.viewOnly,true);assert.equal(data.connection,'idle');
    assert.equal(data.goal,'only-'+'abc'[i]);assert.equal(data.runDir,realpathSync(p.run));
    assert.equal((await p.api('/ticket',null,key)).status,401);
    assert.equal((await p.api('/action',{op:'close'},key)).status,401);
    assert.equal((await p.api('/attach',{run:c.run})).status,401);
    assert.equal(readFileSync(p.state,'utf8'),p.saved,'reading history rewrote the file');
  }
  assert.equal(new Set([s.token,b.read().token,c.read().token]).size,3);
  const redirects=await Promise.all([links[0].url,links[0].watch,links[1].url].map(async link=>{
    const res=await fetch(link,{redirect:'manual'});assert.equal(res.status,302);
    const url=new URL(res.headers.get('location'),s.url);
    assert.ok(url.hash);assert.equal((await fetch(url)).status,200);
    return url.pathname;
  }));
  assert.equal(new Set(redirects).size,3,'each privilege and run needs a separate browser storage key');
  assert.equal((await fetch(links[0].url,{redirect:'manual'})).status,410);
  assert.equal((await a.api('/state?run='+encodeURIComponent(b.run))).status,404);
  await a.close();
  assert.equal((await b.api('/state',null,s.token)).status,401);
  assert.equal((await b.view()).goal,'only-b');
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  await b.close();await c.close();
  await until(()=>!f.alive(s.pid),'last detach left hub running');
  assert.deepEqual(f.calls(),[]);
});

test('watching a shared panel does not pin the backend, a follow-up wakes just that chat with saved context',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('a'),b=f.fixture('b',path.join(f.cwd,'project B'));
  await a.open();
  const link=await b.open(),key='view-'+link.watch.split('/').pop();
  const first=await b.follow('first question');
  const handled=async receipt=>{
    await until(()=>JSON.parse(readFileSync(b.state)).messages?.some(m=>m.id===receipt.message&&m.status==='handled'),'no reply');
  };
  await handled(first);
  const pid=f.calls()[0].pid;
  const deadline=Date.now()+5000;
  while(f.alive(pid)&&Date.now()<deadline){await b.view(key);await delay(120);}
  assert.ok(!f.alive(pid),'viewers should keep the panel only');
  assert.equal((await b.view()).connection,'idle');
  assert.equal((await b.view()).messages[0].reply,'answer b');
  await handled(await b.follow('second question'));
  assert.equal(f.calls().filter(x=>x.event==='start').length,2);
  const turns=f.calls().filter(x=>x.event==='turn');
  assert.equal(turns.length,2);assert.match(turns[1].text,/first question/);
  assert.match(turns[1].text,/answer b/);assert.match(turns[1].text,/second question/);
  for(const call of turns){
    assert.equal(call.chat,'b');assert.equal(call.cwd,realpathSync(path.join(f.cwd,'project B')));
    assert.match(call.text,/only-b/);assert.doesNotMatch(call.text,/only-a/);
  }
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  assert.equal((await a.view()).connection,'idle');
  assert.equal((await b.view()).turnsUsed,2);
  await a.close();await b.close();
});

test('one shared panel expires independently, active deliveries and pending manual work remain protected',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('a',f.cwd,{idleSeconds:1}),b=f.fixture('b',f.cwd,{idleSeconds:1});
  const c=f.fixture('c',f.cwd,{idleSeconds:1,tasks:[{id:'w',status:'done',dependencies:[],events:[],worktree:{pendingFiles:2}}]});
  await Promise.all([a.open(),b.open(),c.open()]);
  const pid=b.read().pid;
  await b.follow('KEEP_RUNNING');
  await until(()=>!existsSync(a.session),'settled panel did not expire');
  await delay(1250);
  assert.ok(f.alive(pid));assert.equal((await b.view()).messages[0].status,'delivering');
  assert.equal((await c.view()).connection,'idle');
  assert.equal(f.calls().filter(x=>x.event==='start').length,1);
  assert.equal(readFileSync(c.state,'utf8'),c.saved);
  await b.close();await c.close();
});

test('a fresh binding starts cold, accepts one goal and protects a running turn past both deadlines',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('alpha'),b=f.fixture('beta');
  const links=await a.cli('--idle-seconds','1','--backend-idle-seconds','1','--panel');
  const binding=await a.cli('--chat-status');
  assert.notEqual(binding.run,realpathSync(a.run));assert.equal(binding.backendIdleSeconds,1);
  assert.equal((await b.cli('--chat-status')).run,realpathSync(b.run));
  assert.deepEqual(f.calls(),[]);
  const entry=path.join(binding.run,'session.json'),s=JSON.parse(readFileSync(entry));
  const goal=path.join(f.cwd,'goal');
  writeFileSync(goal,'KEEP_RUNNING');
  await a.cli('--resume-chat','--begin-file',goal);
  await b.open();
  assert.equal(b.read().pid,s.pid);
  await b.close();
  await delay(2050);
  assert.ok(existsSync(entry));
  const response=await fetch(s.url+'/state',{headers:{Authorization:'Bearer view-'+links.watch.split('/').pop()}});
  const state=await response.json();
  assert.equal(state.planner.status,'running');
  assert.equal(state.goal,'KEEP_RUNNING');
  assert.equal(state.acceptanceProtocol,4);
  assert.equal(state.taskContract.items[0].quote,state.goal);
  assert.ok(state.contractVersion);
  assert.equal(f.calls().filter(c=>c.event==='turn').length,1);
  await assert.rejects(a.cli('--backend-idle-seconds','0','--no-open'),/positive integer/);
  await assert.rejects(a.cli('--resume-chat','--backend-idle-seconds','1','--no-open'),/new run/);
});

test('a failed wake preserves history and credentials, and does not replay the rejected question',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('fail'),b=f.fixture('peer');
  await a.open();await b.open();
  const original=a.read();
  const flag=path.join(f.cwd,'reject-init');
  writeFileSync(flag,'offline');
  await assert.rejects(a.follow('discard this'),/mock offline/);
  rmSync(flag);
  assert.equal((await b.view()).connection,'idle');
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  assert.ok(f.alive(original.pid));
  assert.equal(a.read().token===original.token,true);
  const receipt=await a.follow('accepted once');
  await until(()=>JSON.parse(readFileSync(a.state)).messages?.[0]?.status==='handled','failed to retry');
  const state=await a.view();
  assert.equal(state.messages.length,1);assert.equal(state.messages[0].id,receipt.message);
  assert.equal(f.calls().filter(x=>x.event==='turn').length,1);
  assert.doesNotMatch(f.calls().find(x=>x.event==='turn').text,/discard this/);
});

test('another chat can execute independently while a follow-up waits for a slow shutdown',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('slow'),b=f.fixture('fast');
  await Promise.all([a.open(),b.open()]);
  await a.follow('one');
  await until(()=>f.calls().some(c=>c.event==='retiring'),'worker stayed alive');
  const dying=f.calls().find(c=>c.event==='retiring').pid;
  const [second,other]=await Promise.all([a.follow('two'),b.follow('unrelated')]);
  assert.ok(!f.alive(dying),'a second child started before the first exited');
  await until(()=>[a,b].every(p=>JSON.parse(readFileSync(p.state)).messages?.at(-1)?.status==='handled'),'missing reply');
  const sa=await a.view(),sb=await b.view();
  assert.equal(sa.messages.length,2);assert.equal(sa.messages[1].id,second.message);
  assert.equal(sb.messages.length,1);assert.equal(sb.messages[0].id,other.message);
  assert.deepEqual(sa.messages.map(m=>m.reply),['answer slow','answer slow']);
  assert.equal(sb.messages[0].reply,'answer fast');
  assert.equal(f.calls().filter(c=>c.event==='turn').length,3);
});

test('a restarted shared listener loads only requested histories, and revokes the old links',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('old'),b=f.fixture('survivor');
  await a.open();await b.open();
  const previous=a.read(),peer=b.read();
  process.kill(previous.pid,'SIGKILL');
  await until(()=>!f.alive(previous.pid),'stale listener did not exit');
  await a.open();
  assert.notEqual(a.read().pid,previous.pid);assert.equal(b.read().pid,peer.pid);
  assert.equal((await a.api('/state',null,previous.token)).status,401);
  await b.open();
  assert.equal(a.read().pid,b.read().pid);assert.equal((await b.api('/state',null,peer.token)).status,401);
  assert.deepEqual(f.calls(),[]);
});

test('unchanged history can renew a panel with no state transfer and notices a wake',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('cache');
  await a.open();
  const response=await a.api('/state'),version=response.headers.get('etag');
  await response.json();
  assert.ok(version,'poll needs a private state validator');
  const {url,token}=a.read();
  const check=()=>fetch(url+'/state',{headers:{Authorization:'Bearer '+token,'If-None-Match':version}});
  assert.equal((await check()).status,304);
  await a.follow('update');
  assert.equal((await check()).status,200);
});

test('offline management of settled work does not start a model connection',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('manage');
  await a.open();
  assert.equal((await a.api('/action',{op:'limits',turnBudget:4})).status,200);
  assert.equal((await a.view()).turnBudget,4);
  assert.equal((await a.api('/action',{op:'pause',value:true})).status,200);
  assert.equal((await a.view()).paused,true);
  const res=await a.api('/action',{op:'worktree_diff',id:'unknown'});
  assert.equal(res.status,400);
  assert.deepEqual(f.calls(),[]);
});

test('a visible short-lived panel respects the independently configured backend timeout',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('timers',f.cwd,{idleSeconds:1,backendIdleSeconds:6});
  await a.open();
  await a.follow('check timers');
  await until(()=>JSON.parse(readFileSync(a.state)).messages?.[0]?.status==='handled','timer reply');
  const pid=f.calls()[0].pid;
  for(let i=0;i<11;i++){await a.view();await delay(200);}
  assert.equal((await a.view()).connection,'ready');
  assert.ok(f.alive(pid));
  await until(()=>!existsSync(a.session),'panel timeout did not take precedence once unattended',2800);
  assert.ok(!f.alive(pid));
});

test('the shared registry is private, deny mismatched origins and preserve an uncertain owner',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('first'),b=f.fixture('second');
  await a.open();
  const home=path.join(f.cwd,'codex-swarm','development-'+identity.coreId);
  const file=path.join(home,'hub.json'),hub=JSON.parse(readFileSync(file));
  const {statSync}=await import('node:fs');
  assert.equal(statSync(home).mode&0o077,0);
  for(const target of [a.session,file])assert.equal(statSync(target).mode&0o077,0);
  const res=await fetch(hub.url+'/state',{headers:{Authorization:'Bearer '+a.read().token,Origin:'https://invalid.example'}});
  assert.equal(res.status,403);
  assert.equal((await a.api('/state',null,hub.token)).status,401);
  writeFileSync(file,JSON.stringify({...hub,token:'wrong'}));
  await assert.rejects(b.open());
  assert.equal(existsSync(b.session),false);
  assert.equal((await a.view()).goal,'only-first');
  writeFileSync(file,JSON.stringify(hub));
  await b.open();
  assert.equal(b.read().pid,hub.pid);
});

test('a new run never inherits another project’s environment or search path from the listener',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('first'),b=f.fixture('second',path.join(f.cwd,'another'));
  a.env.SWARM_TEST_PROJECT_MARKER='private-to-first';
  await a.open();
  const bin=path.join(f.cwd,'another','bin');
  mkdirSync(bin);
  b.env.PATH=bin+path.delimiter+b.env.PATH;
  await b.open();await b.follow('check environment');
  const start=f.calls().find(c=>c.event==='start');
  assert.equal(start.chat,'second');
  assert.equal(start.bin,bin);
  assert.equal(start.project,undefined);
});

test('usage history reads only manager workspace summaries without waking the backend',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('usage',realpathSync(f.cwd));
  const root=path.dirname(a.run);
  const make=(suffix,fields)=>{
    const dir=path.join(root,'20261213-120000-'+suffix);
    mkdirSync(dir);
    writeFileSync(path.join(dir,'state.json'),JSON.stringify({cwd:realpathSync(f.cwd),tasks:[],goal:'private',...fields}));
  };
  make('abcdef',{title:'test',usage:{total:{totalTokens:10,credits:0.1,unpricedTokens:0},members:[{id:'private'}]}});
  make('000000',{});
  make('000001',{cwd:'elsewhere'});
  symlinkSync(a.run,path.join(root,'20261213-120000-111111'));
  const links=await a.open();
  const viewer='view-'+links.watch.split('/').pop();
  assert.equal((await a.api('/usage-history',null,viewer)).status,401);
  const rows=await (await a.api('/usage-history')).json();
  assert.deepEqual(rows,[{name:'20261213-120000-abcdef',title:'test',partial:false,total:{totalTokens:10,credits:.1,unpricedTokens:0}},
    {name:'20261213-120000-000000',title:'',partial:false,total:null}]);
  assert.deepEqual(f.calls(),[]);
});

test('chat recovery lists only valid local IDs and never executes history as a goal',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('a'),workspace=realpathSync(f.cwd);
  const root=path.join(workspace,'work','codex-swarm','.development');
  function record(id,extra={}){
    const dir=path.join(root,id);
    mkdirSync(dir);
    writeFileSync(path.join(dir,'state.json'),JSON.stringify({...JSON.parse(a.saved),cwd:workspace,
      goal:'private goal',title:'验收示例',runDir:dir,...extra}));
    return dir;
  }
  const id='20261212-120000-abc123',run=record(id);
  const pending='20261212-120001-abc123',paused=record(pending,{paused:true,messages:[{status:'queued'}]});
  record('20261212-120002-abc123',{cwd:root});
  record('20261212-120003-abc123',{runDir:run});
  symlinkSync(run,path.join(root,'20261212-120004-abc123'));
  const corrupt=record('20261212-120005-abc123');
  writeFileSync(path.join(corrupt,'state.json'),'{');
  const linked=record('20261212-120006-abc123'),file=path.join(linked,'state.json');
  rmSync(file);symlinkSync(path.join(run,'state.json'),file);
  const list=await a.cli('--history');
  assert.deepEqual(list.runs.map(r=>r.id),[pending,id]);
  assert.equal(list.runs[1].title,'验收示例');
  assert.equal(JSON.stringify(list).includes('private goal'),false);
  assert.ok(!existsSync(path.join(run,'session.json')));
  for(const bad of ['../'+id,'20261212-120002-abc123','20261212-120003-abc123','20261212-120004-abc123',
                    '20261212-120005-abc123','20261212-120006-abc123','']){
    await assert.rejects(a.cli('--open-history',bad),/有效蜂巢/);
  }
  for(const flag of [['--write'],['--continue-file',file],['--begin-file',file],['--turn-budget','2']]){
    await assert.rejects(a.cli('--open-history',id,...flag),/历史查询/);
  }
  await assert.rejects(a.cli('--resume',a.run,'--bind-chat'),/有效蜂巢/);
  await a.open();
  const saved=readFileSync(path.join(paused,'state.json'),'utf8');
  await assert.rejects(a.cli('--open-history',pending,'--bind-chat'),/未自动恢复/);
  assert.equal(readFileSync(path.join(paused,'state.json'),'utf8'),saved);
  assert.equal((await a.cli('--chat-status')).run,realpathSync(a.run));
  assert.deepEqual(f.calls(),[]);
  await a.close();
});

test('a chat can recover an expired panel by ID without switching hives or repeating a follow-up',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('a'),b=f.fixture('b');
  const initial=await a.cli('--panel');
  const {run,reopen}=await a.cli('--chat-status'),id=path.basename(run);
  assert.equal(reopen,'$codex-swarm 打开 '+id);
  const session=()=>JSON.parse(readFileSync(path.join(run,'session.json')));
  const close=async()=>{
    const s=session();
    const r=await fetch(s.url+'/action',{method:'POST',headers:{Authorization:'Bearer '+s.token},body:'{"op":"close"}'});
    assert.equal(r.status,200);
  };
  await b.open(); // Keep a sibling on the same listener.
  await close();
  const snapshot=JSON.stringify({...JSON.parse(a.saved),cwd:realpathSync(f.cwd),runDir:run});
  const file=path.join(run,'state.json');
  writeFileSync(file,snapshot);
  assert.equal((await fetch(initial.watch,{redirect:'manual'})).status,410);
  const [one,two]=await Promise.all([a.cli('--open-history',id),b.cli('--open-history',id)]);
  assert.deepEqual(Object.keys(one).sort(),['reopen','watch']);
  assert.equal(one.reopen,reopen);
  assert.equal(one.watch,two.watch);
  assert.notEqual(one.watch,initial.watch);
  assert.equal((await fetch(one.watch,{redirect:'manual'})).status,302);
  assert.equal((await b.cli('--chat-status')).run,realpathSync(b.run));
  assert.equal((await a.cli('--history')).runs[0].current,true);
  assert.equal((await b.cli('--history')).runs[0].current,false);
  assert.equal(readFileSync(path.join(run,'state.json'),'utf8'),snapshot);
  assert.deepEqual(f.calls(),[]);
  await b.cli('--open-history',id,'--bind-chat');
  assert.equal((await b.cli('--chat-status')).run,run);
  await close();
  const receipt=await b.follow('single follow-up');
  for(let i=0;i<2;i++)await b.cli('--open-history',id);
  await until(()=>JSON.parse(readFileSync(file)).messages?.some(m=>m.id===receipt.message&&m.status==='handled'),'missing reply');
  assert.equal(f.calls().filter(c=>c.event==='turn').length,1);
  await close();await b.close();
});


test('a failed new launch can bind exactly its saved directory on retry without selecting another project',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('a'),other=f.fixture('other',path.join(f.cwd,'other project'));
  const root=realpathSync(f.cwd);
  const id='20261214-113000-abcdef',run=path.join(root,'work','codex-swarm','.development',id);
  mkdirSync(run);
  writeFileSync(path.join(run,'state.json'),JSON.stringify({...JSON.parse(a.saved),cwd:root}));
  await assert.rejects(other.cli('--resume',run,'--bind-chat','--no-open'),/有效蜂巢/);
  assert.equal((await other.cli('--chat-status')).run,realpathSync(other.run));
  await a.cli('--resume',run,'--bind-chat','--no-open');
  assert.equal((await a.cli('--chat-status')).run,run);
  assert.equal((await a.cli('--history')).runs.length,1);
  assert.deepEqual(f.calls(),[]);
});

async function upgradeLauncher(f,version,panelProtocol,engineBuild=1){
  const {cpSync}=await import('node:fs');
  const copy=path.join(f.cwd,'upgrade-'+version);
  cpSync(path.dirname(path.dirname(launcher)),copy,{recursive:true});
  writeFileSync(path.join(copy,'package.json'),JSON.stringify({version,panelProtocol,engineBuild}));
  return path.join(copy,'scripts','swarm.py');
}

test('same protocol with different engine versions isolates new turns without interrupting active work',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('active'),b=f.fixture('history');
  const {watch}=await a.open();
  const pid=a.read().pid;
  const future=await upgradeLauncher(f,'2.5.0',1);
  await a.follow('KEEP_RUNNING');
  await until(()=>f.calls().some(e=>e.event==='turn'),'mock work did not begin');
  await b.useLauncher(future,'--resume-chat','--panel');
  assert.notEqual(b.read().pid,pid);
  await assert.rejects(b.follow('do not deliver'),/其他版本/);
  assert.equal((await fetch(watch,{redirect:'manual'})).status,302);
  assert.equal((await a.view('view-'+watch.split('/').pop())).goal,'only-active');
  assert.equal((await a.view()).messages[0].status,'delivering');
  assert.equal((await b.view()).panelVersion,'2.5.0');
  assert.notEqual((await b.view()).panelVersion,(await a.view()).panelVersion);
  assert.equal(f.calls().filter(e=>e.event==='turn').length,1);
  const file=path.join(b.run,'follow-up.txt');writeFileSync(file,'verify');
  // An updated listener can display the historical run, but cannot execute
  // it. Exercise a fresh request on this engine in a separate workspace.
  await assert.rejects(b.useLauncher(future,'--resume-chat','--continue-file',file),/引擎|历史/);
  assert.equal(f.calls().filter(e=>e.event==='turn').length,1);
  assert.equal((await b.view()).messages.length,0);
  await b.close();await a.close();
});

test('handoff checks saved queues and unfinished reviews even while the execution backend sleeps',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('sleeping');
  await a.open();
  const original=a.read();
  const {token}=JSON.parse(readFileSync(path.join(f.cwd,'codex-swarm','development-'+identity.coreId,'hub.json')));
  const saved=JSON.parse(a.saved);
  // Simulate durable work between backend shutdown and the next launch.
  for(const pending of [
    {tasks:[{id:'next',status:'queued'}]},
    {messages:[{status:'queued'}]},
    {messages:[{status:'delivering'}]},
    {pendingProgress:[{body:'pending'}]},
    {tasks:[{id:'writer',status:'done',acceptance:{stage:'checking'}}]},
    {tasks:[{id:'writer',status:'done',acceptance:{stage:'reworking'}}]},
    {tasks:[{id:'writer',status:'done',acceptance:{waitingForLimits:true}}]},
  ]){
    const state=JSON.stringify({...saved,...pending});
    writeFileSync(a.state,state);
    const response=await a.api('/handoff',{protocol:2},token);
    assert.equal(response.status,200);
    assert.equal((await response.json()).status,'busy',JSON.stringify(pending));
    assert.deepEqual(a.read(),original);
    assert.equal(readFileSync(a.state,'utf8'),state);
  }
  assert.deepEqual(f.calls(),[]);
  writeFileSync(a.state,a.saved);
  await a.close();
});

test('a different protocol starts a separate listener without replacing old sessions or pending work',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('active'),b=f.fixture('next'),c=f.fixture('parallel');
  const d=f.fixture('pending-diff',f.cwd,{
    tasks:[{id:'writer',status:'done',worktree:{pendingFiles:2}}],
  });
  const [{watch}]=await Promise.all([a.open(),d.open()]);
  const pid=a.read().pid,original=a.read();
  const registry=path.join(f.cwd,'codex-swarm','development-'+identity.coreId,'hub.json');
  const admin=JSON.parse(readFileSync(registry));
  assert.equal((await a.api('/handoff',{protocol:2})).status,401);
  assert.equal((await a.api('/handoff',{protocol:1},admin.token)).status,409);
  const pending=await a.follow('WAIT_FOR_UPGRADE_TEST');
  await until(()=>f.calls().some(e=>e.event==='turn'),'mock work did not begin');
  const backend=f.calls().find(e=>e.event==='start').pid;
  const next=await upgradeLauncher(f,'2.5.0',2);
  await Promise.all([b,c].map(x=>x.useLauncher(next,'--resume-chat','--panel')));
  await assert.rejects(a.useLauncher(next,'--resume-chat','--panel'),/其他版本/);
  assert.deepEqual(a.read(),original);
  assert.ok(f.alive(backend));
  assert.equal((await a.view()).messages[0].status,'delivering');
  assert.equal(JSON.parse(readFileSync(registry)).pid,pid);
  assert.notEqual(b.read().pid,pid);
  assert.equal(b.read().pid,c.read().pid);
  assert.equal((await b.view()).panelVersion,'2.5.0');
  assert.equal((await fetch(watch,{redirect:'manual'})).status,302);
  assert.equal(readFileSync(d.state,'utf8'),d.saved);
  writeFileSync(path.join(f.cwd,'finish-upgrade-test'),'done');
  await until(()=>JSON.parse(readFileSync(a.state)).messages.find(m=>m.id===pending.message).status==='handled','old turn lost');
  assert.equal((await a.view()).messages[0].reply,'answer active');
  assert.equal(f.calls().filter(e=>e.event==='turn').length,1);
  await a.close();await b.close();await c.close();await d.close();
});

test('legacy registration without engine version is kept alive but cannot dispatch new work',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('legacy');
  const legacy=await upgradeLauncher(f,'1.6.0',1);
  const file=path.join(path.dirname(legacy),'server.mjs');
  const js=readFileSync(file,'utf8').replace('token:admin,protocol,version,engineBuild','token:admin');
  writeFileSync(file,js);
  const oldDir=path.join(f.cwd,'codex-swarm','panel-v1.6.0');
  mkdirSync(oldDir,{recursive:true,mode:0o700});
  const service=spawn(process.execPath,[file,'--shared',oldDir],{env:a.env,stdio:'ignore'});
  f.pids.add(service.pid);
  const registration=path.join(oldDir,'hub.json');
  await until(()=>existsSync(registration),'missing legacy service registration');
  await a.open();
  assert.notEqual(a.read().pid,service.pid);
  assert.ok(existsSync(registration));
  assert.equal(existsSync(path.join(f.cwd,'codex-swarm','panel-shared','hub.json')),false);
  assert.deepEqual(f.calls(),[]);
  await a.close();
});

test('diagnostics distinguish a sleeping backend from retained changes and count only attached panels',async ctx=>{
  const f=sharedFixture(ctx);
  const a=f.fixture('here',f.cwd,{swarmVersion:'1.5.0',turnsUsed:7,tasks:[
    {id:'writer',status:'done',worktree:{pendingFiles:2,dir:'private-directory'},result:'private result'}]});
  const b=f.fixture('other-private-chat');
  const link=await a.open();await b.open();await a.open();
  const pid=a.read().pid;
  const token='view-'+link.watch.split('/').pop();
  const response=await a.api('/diagnostics',null,token);
  assert.equal(response.status,200);
  const data=await response.json(),d=data.diagnostics;
  assert.equal(d.source,'live');
  assert.equal(d.panelCount,2);
  assert.equal(d.panelVersion,(await a.view()).panelVersion);
  assert.equal(d.recordVersion,'1.5.0');
  assert.equal(d.backend,'idle');
  assert.equal(d.executionPending,false);assert.equal(d.panelHeld,true);
  assert.deepEqual(d.files,[{id:'writer',count:2}]);
  assert.match(d.reason,/合回/);assert.match(d.next,/改动/);
  assert.equal(d.turnsUsed,7);
  for(const secret of [a.run,token,a.read().token,b.read().token,'other-private-chat','private-directory','private result'])
    assert.ok(!JSON.stringify(data).includes(secret));
  assert.equal((await a.api('/diagnostics',null,'wrong')).status,401);
  assert.equal((await a.api('/diagnostics',{op:'close'},token)).status,401);
  const chat=await a.cli('--diagnose');
  assert.equal(chat.diagnostics.panelCount,2);
  assert.equal(chat.diagnostics.backend,'idle');
  assert.equal(chat.launcherVersion,d.panelVersion);
  assert.ok(!JSON.stringify(chat).includes('other-private-chat'));
  await b.close();
  assert.equal((await a.cli('--diagnose')).diagnostics.panelCount,1);
  assert.equal(a.read().pid,pid);
  assert.deepEqual(f.calls(),[]);
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
});

test('diagnostics poll without extending a settled panel lifetime, even from its original chat',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('short',f.cwd,{idleSeconds:1});
  await a.open();
  const end=Date.now()+3500;
  let n=0;
  while(existsSync(a.session)&&Date.now()<end){
    const {diagnostics:d}=await a.cli('--diagnose');
    if(d.source==='live')n++;
    await delay(95);
  }
  assert.ok(n>1);
  assert.equal(existsSync(a.session),false,'read-only diagnosis extended the idle timeout');
  assert.deepEqual(f.calls(),[]);
  const stored=await a.cli('--diagnose');
  assert.equal(stored.diagnostics.source,'saved');
  assert.equal(stored.diagnostics.panelCount,null);
  assert.equal(stored.diagnostics.backend,'unknown');
  assert.equal(existsSync(a.session),false);
});

test('saved diagnostics distinguish an unknown worktree count from a clean tree and a pending change',async ctx=>{
  const f=sharedFixture(ctx);
  const a=f.fixture('offline',f.cwd,{tasks:[
    {id:'unknown',status:'done',worktree:{pendingFiles:null,path:'private-path'}},
    {id:'clean',status:'done',worktree:{pendingFiles:0}},
    {id:'changed',status:'done',worktree:{pendingFiles:2}},
    {id:'busy',status:'running',worktree:{}}]});
  const {diagnostics:d}=await a.cli('--diagnose');
  assert.equal(d.source,'saved');assert.equal(d.backend,'unknown');
  assert.deepEqual(d.files,[{id:'unknown',count:null},{id:'changed',count:2}]);
  assert.equal(existsSync(a.session),false);
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  assert.deepEqual(f.calls(),[]);
});

test('diagnostics do not contact an old listener or trust a session copied from a different hive',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('own',f.cwd,{turnsUsed:2,swarmVersion:'1.5.0',
    tasks:[{id:'here',status:'queued',waiting:{kind:'dependency',targets:['up']}}]});
  const b=f.fixture('elsewhere',f.cwd,{turnsUsed:91});
  await b.open();
  for(const entry of [{...b.read(),diagnostics:undefined},b.read()]){
    writeFileSync(a.session,JSON.stringify(entry));
    const result=await a.cli('--diagnose'),d=result.diagnostics;
    assert.equal(d.source,'saved');assert.equal(d.backend,'unknown');assert.equal(d.panelCount,null);
    assert.equal(d.recordVersion,'1.5.0');assert.equal(d.turnsUsed,2);
    assert.ok(!JSON.stringify(result).includes('elsewhere'));
    assert.equal(d.tasks[0].id,'here');
    assert.equal(readFileSync(a.session,'utf8'),JSON.stringify(entry));
  }
  assert.deepEqual(f.calls(),[]);
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  await assert.rejects(a.cli('--diagnose','--goal','never run'));
  await assert.rejects(a.cli('--diagnose','--continue-file',a.state));
});

test('saved status distinguishes an independent check from primary completion',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-checks-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const planned=[
    {id:'contract',checkKind:'combined',dependencies:['stock','api'],status:'queued'},
    {id:'check',checkKind:'workspace',status:'done',verdict:{kind:'pass'}},
    {id:'second',checkKind:'independent',status:'failed',verdict:{kind:'blocked'}},
    {id:'sentBack',checkKind:'workspace',status:'failed',verdict:{kind:'return'}},
    {id:'crashed',checkKind:'workspace',status:'failed',verdict:{kind:'blocked',execution:'failed'}},
    {id:'again',checkKind:'workspace',status:'done',verdict:{kind:'pass',execution:'done',recheck:true}},
    {id:'old',checkKind:'workspace',status:'done',turn:'now',verdict:{kind:'pass',turn:'before'}},
    {id:'blankCopy',reviewOf:'w',status:'done',verdict:{kind:'pass',revision:'r'},snapshot:{}},
    {id:'badLegacy',checkKind:'workspace',status:'done',verdict:{kind:'pass'},
      checkEvidence:{commands:[{status:'completed',exitCode:1}]}},
    {id:'miss',checkKind:'combined',status:'done'},
    {id:'legacy',status:'done',acceptance:{stage:'passed'}}];
  writeFileSync(path.join(dir,'state.json'),JSON.stringify({tasks:planned,goal:'example'}));
  const proc=spawnSync('python3',['-B',launcher,'--status',dir],{encoding:'utf8'});
  assert.equal(proc.status,0,proc.stderr);
  const s=JSON.parse(proc.stdout);
  assert.deepEqual(s.pendingReviews,['contract']);
  assert.deepEqual(s.reviews.contract,{stage:'checking',scope:'combined',sources:['stock','api']});
  assert.equal(s.reviews.check.stage,'passed');assert.equal(s.reviews.second.stage,'blocked');
  assert.equal(s.reviews.second.execution,'unknown');
  assert.equal(s.reviews.sentBack.stage,'returned');
  assert.equal(s.reviews.sentBack.execution,'done');
  assert.equal(s.reviews.crashed.stage,'failed');
  assert.equal(s.reviews.again.recheck,true);
  assert.equal(s.reviews.old.stage,'blocked');
  assert.equal(s.reviews.blankCopy.stage,'blocked');
  assert.equal(s.reviews.badLegacy.stage,'blocked');
  assert.equal(s.reviews.miss.stage,'blocked');assert.equal(s.reviews.legacy.stage,'passed');
});

test('offline review revisions distinguish an absent field from explicit null',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-revisions-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const tasks=[],versions=[{},{revision:null},{revision:'r'},{revision:'other'}];
  for(const key of ['snapshot','checkEvidence'])for(const turn of [{},{turn:'current'}])
    for(const verdict of versions)for(const record of versions)for(const kind of ['pass','return','blocked'])
      tasks.push({id:'v'+tasks.length,status:'done',reviewOf:'w',...turn,verdict:{kind,...turn,...verdict},
        [key]:{...record,commands:[{exitCode:0,status:'completed'}]}});
  writeFileSync(path.join(dir,'state.json'),JSON.stringify({tasks}));
  const p=spawnSync('python3',['-B',launcher,'--status',dir],{encoding:'utf8'});
  assert.equal(p.status,0,p.stderr);
  const {reviews}=JSON.parse(p.stdout);
  for(const t of tasks)assert.equal(reviews[t.id].stage,reviewStage(t),JSON.stringify(t));
});

test('same release but stale build cannot run a new request',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('old-build'),b=f.fixture('new-build');
  const {version,engineBuild,panelProtocol}=JSON.parse(readFileSync(path.join(path.dirname(launcher),'../package.json')));
  const old=await upgradeLauncher(f,version,panelProtocol,engineBuild-1);
  await a.useLauncher(old,'--resume-chat','--panel');
  await b.open();
  assert.notEqual(a.read().pid,b.read().pid);
  await assert.rejects(a.follow('must not start'),/其他版本/);
  assert.equal((await b.view()).engineBuild,engineBuild);
  assert.deepEqual(f.calls(),[]);
  await b.close();await a.close();
});

test('independent CLI validates setup and saved command evidence like the panel',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-single-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=(...args)=>spawnSync('python3',['-B',launcher,'--workspace',dir,...args],{encoding:'utf8'});
  for(const args of [['--independent'],['--regression','check'],['--plan-repairs','3'],
    ['--independent','--write','--regression','test','--turn-budget','2']]){
    assert.equal(run('--goal','build',...args).status,2);
  }
  const tasks=["/bin/zsh -lc 'node test.js'","node test.js || true"].map((command,i)=>({
    id:'check'+i,phase:'regression',status:'done',turn:'x',reviewOf:'build',
    verdict:{kind:'pass',execution:'done',turn:'x',revision:'rev'},
    snapshot:{revision:'rev',required:['node test.js'],commands:[{command,exitCode:0,status:'completed'}]}}));
  writeFileSync(path.join(dir,'state.json'),JSON.stringify({tasks,independent:{commands:['node test.js']}}));
  const report=run('--status',dir);
  assert.equal(report.status,0,report.stderr);
  const result=JSON.parse(report.stdout);
  assert.deepEqual(result.independent.commands,['node test.js']);
  assert.deepEqual(tasks.map(t=>result.reviews[t.id].stage),['passed','blocked']);
  assert.deepEqual(tasks.map(t=>reviewStage(t)),['passed','blocked']);
});

test('three strategies use structural facts, respect overrides and never launch during preview',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-route-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cli=(...args)=>spawnSync('python3',['-B',launcher,'--workspace',dir,...args],{encoding:'utf8'});
  const preview=(...args)=>{
    const r=cli('--explain-route',...args);
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  const parallel=['--parallel-units','3'],core=['--shared-core','--write'],fixed=['--regression','node tests/known.js'];
  for(const [mode,args] of [
    ['direct',[]],['direct',['--write']],['direct',['--strategy','direct',...parallel]],
    ['direct',parallel],['swarm',[...parallel,'--heavy-units','2']],['swarm',['--needs-review']],['independent',['--write',...parallel,'--needs-review']],
    ['swarm',['--strategy','swarm',...core]],['independent',core],
    ['independent',[...parallel,...core]],['independent',['--write','--needs-review']],
    ['independent',['--strategy','independent','--write',...parallel]]
  ]){
    const route=preview(...args);
    assert.equal(route.selected,mode,args.join(' '));assert.ok(route.reason);
    assert.equal(route.ready,mode!=='independent');
  }
  assert.equal(preview(...parallel,'--write').selected,'direct');
  assert.equal(preview(...parallel,'--write','--lightweight','--needs-review').selected,'independent');
  assert.equal(preview(...parallel,'--lightweight').selected,'direct');
  assert.equal(preview(...parallel,'--lightweight','--strategy','swarm').selected,'swarm');
  assert.equal(preview('--strategy','direct',...core).selected,'direct');
  assert.equal(preview('--strategy','independent',...fixed).ready,false);
  assert.equal(cli('--strategy','swarm','--independent','--goal','conflict').status,2);
  assert.match(preview(...core,...fixed).blocker,/Git/);
  assert.match(preview(...core).blocker,/regression/);
  assert.match(preview(...core,...fixed,'--turn-budget','2').blocker,/三轮/);
  assert.equal(cli('--strategy','auto','--goal','fix',...core,...fixed).status,2);
  for(const flags of [['--history'],['--resume-chat'],['--status',dir],['--diagnose']])
    assert.equal(cli('--strategy','auto',...flags).status,2);
  assert.equal(cli('--explain-route','--parallel-units','0').status,2);
  const plain=cli('--strategy','auto','--write','--goal','把文案中的“全员并行”改成“独立验收”');
  assert.equal(plain.status,0,plain.stderr);
  assert.equal(JSON.parse(plain.stdout).selected,'direct');
  assert.deepEqual(readdirSync(dir),[]);
  for(const args of [['init','-q'],['-c','user.name=Tester','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base']])
    assert.equal(spawnSync('git',['-c','core.hooksPath=/dev/null','-C',dir,...args]).status,0);
  const heavy=[...parallel,'--heavy-units','2'];
  assert.equal(preview(...parallel,'--write').selected,'direct');
  assert.equal(preview(...parallel,'--write','--heavy-units','1').selected,'direct');
  assert.equal(preview(...parallel,'--write','--needs-review',...fixed).selected,'independent');
  assert.equal(preview(...heavy,...core,...fixed).selected,'independent');
  assert.equal(preview(...parallel,'--strategy','swarm').selected,'swarm');
  for(const flags of [['--heavy-units','-1'],['--heavy-units','4'],['--heavy-units','2','--lightweight']])
    assert.equal(cli('--explain-route',...parallel,...flags).status,2);
  const ready=preview(...heavy,'--write','--max-parallel','2');
  assert.equal(ready.heavyUnits,2);
  assert.equal(ready.writerCapacity,2);assert.equal(ready.selected,'swarm');assert.equal(ready.needsReview,true);
  for(const flags of [['--max-parallel','1'],['--turn-budget','3']])
    assert.equal(preview(...heavy,'--write',...flags).selected,'direct');
  writeFileSync(path.join(dir,'pending'),'pending');
  assert.equal(preview(...heavy,'--write').selected,'direct');
  assert.equal(preview(...heavy,'--write','--needs-review',...fixed).ready,false);
});

test('actual launch uses the automatic decision, preserves binding for direct and bypasses queen for coupled work',async ctx=>{
  const f=sharedFixture(ctx),workspace=path.join(f.cwd,'repo'),a=f.fixture('route',workspace);
  const git=(...args)=>{
    const p=spawnSync('git',['-c','core.hooksPath=/dev/null','-C',workspace,...args],{encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
  };
  git('init','-q');
  writeFileSync(path.join(workspace,'known.js'),'process.exit(0)');
  git('add','known.js');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
  const goal=path.join(f.cwd,'new-goal.txt');writeFileSync(goal,'KEEP_RUNNING');
  const launch=(...flags)=>a.cli('--strategy','auto','--goal-file',goal,'--no-open',...flags);
  const file=path.join(f.cwd,'explicit.json');
  writeFileSync(file,JSON.stringify({items:[{id:'R1',kind:'question',quote:'KEEP_RUNNING'}]}));
  await launch('--write');
  assert.equal(realpathSync((await a.cli('--chat-status')).run),realpathSync(a.run));assert.equal(f.calls().length,0);
  for(const [mode,flags] of [
    ['independent',['--write','--shared-core','--regression','node known.js']],
    ['swarm',['--parallel-units','2','--needs-review','--task-contract',file]]
  ]){
    const before=f.calls().filter(e=>e.event==='turn').length;
    await launch(...flags);
    await until(()=>f.calls().filter(e=>e.event==='turn').length>before,'no first turn');
    const status=await a.cli('--chat-status');
    assert.equal(status.routing.selected,mode);
    const info=await a.cli('--status',status.run);
    const saved=JSON.parse(readFileSync(path.join(status.run,'state.json')));
    assert.equal(saved.gradedReviews,true);
    assert.equal(saved.acceptanceProtocol,4);
    assert.ok(saved.contractVersion);
    assert.equal(saved.taskContract.items[0].group,mode==='swarm'?'questions':'objectives');
    assert.deepEqual(info.routing,status.routing);
    const turns=f.calls().filter(e=>e.event==='turn').slice(before);
    assert.equal(turns.length,1);
    if(mode==='independent'){
      assert.deepEqual(info.tasks.map(t=>t.id),['build','blind','regression']);
      assert.equal(info.planner.thread,null);assert.match(turns[0].text,/单人|本工作树/);
    }else{
      assert.match(turns[0].text,/调度员/);assert.equal(info.planRepairLimit,2);
      assert.match(turns[0].text,/必须安排只读/);
    }
    const s=JSON.parse(readFileSync(path.join(status.run,'session.json')));
    const res=await fetch(s.url+'/action',{method:'POST',headers:{Authorization:'Bearer '+s.token},body:JSON.stringify({op:'close'})});
    assert.equal(res.status,200);
    await until(()=>!existsSync(path.join(status.run,'session.json')),'not detached');
  }
});

test('mixed quote wrappers must decode to one exact argument in both live and offline review',async()=>{
  const {matchesCommand}=await import('../skills/codex-swarm/scripts/review-state.js');
  const expected="node -e 'if(!ok)fail()'";
  const actual="/bin/zsh -c \"node -e 'if(\"'!ok)fail()'\"'\"";
  const cases=[
    [actual,expected,true],
    ["/bin/bash -lc 'node smoke.cjs'",'node smoke.cjs',true],
    ["/bin/sh -c 'node -e '\\''x'\\'''","node -e 'x'",true],
    [actual+' || true',expected,false],[actual+' "more"',expected,false],
    [actual.slice(0,-1),expected,false],[actual,expected+' ',false],
    ['/bin/sh -c "echo $HOME"','echo $HOME',false],
    ['/bin/sh -c "echo $(date)"','echo $(date)',false],
    ['/bin/sh -c "echo \\$HOME"','echo $HOME',true],
    ['/bin/sh -c "echo \\n"','echo n',false]
  ];
  const p=spawnSync('python3',['-B','-c',
    'import json,sys,runpy;f=runpy.run_path(sys.argv[1])["review_status"];print(json.dumps([r["stage"]=="passed" for r in f(json.load(sys.stdin))["reviews"].values()]))',launcher],
    {encoding:'utf8',input:JSON.stringify({tasks:cases.map(([command,required],i)=>({
      id:'v'+i,reviewOf:'w',phase:'regression',status:'done',turn:'t',verdict:{turn:'t',kind:'pass'},
      snapshot:{required:[required],commands:[{command,exitCode:0,status:'completed'}]}
    }))})});
  assert.equal(p.status,0,p.stderr);
  assert.deepEqual(cases.map(([a,b])=>matchesCommand(a,b)),cases.map(x=>x[2]));
  assert.deepEqual(JSON.parse(p.stdout),cases.map(x=>x[2]));
});

test('manager-only one-shot approval crosses the live server without saving command details',async ctx=>{
  const f=runFixture(ctx,{mode:'workspace-write',tasks:[{id:'build',title:'dev',role:'builder',
    assignment:'worker',workspace:'inherit',status:'queued',model:'mock',dependencies:[],instruction:'build',events:[]}]});
  writeFileSync(path.join(f.cwd,'codex'),`#!/usr/bin/env node
const send=m=>console.log(JSON.stringify(m));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,result,params}=JSON.parse(line);
  if(!method){require('node:fs').appendFileSync('calls',JSON.stringify({id,result})+'\\n');return;}
  if(!id)return;
  const replies={'model/list':{data:[{id:'mock',isDefault:true}]},'thread/start':{thread:{id:'th'}},'turn/start':{turn:{id:'live'}}};
  if(method==='thread/start'&&params.approvalPolicy!=='on-request')process.exit(1);
  send({id,result:replies[method]||{}});
  if(method==='turn/start')setTimeout(()=>send({id:700,method:'item/commandExecution/requestApproval',
    params:{threadId:'th',turnId:'live',itemId:'cmd',command:'private-demo-argument',cwd:process.cwd()}}),50);
});
`);
  await f.start();
  const {url,token}=f.read();
  const api=(route,auth=token,body)=>fetch(url+route,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+auth},body:body&&JSON.stringify(body)});
  let card;
  for(let i=0;i<70&&!card;i++){
    card=(await (await api('/state')).json()).approvals?.[0];
    if(!card)await delay(40);
  }
  assert.equal(card?.command,'private-demo-argument');
  const viewer='view-'+(await (await api('/ticket')).json()).watch.split('/').pop();
  const view=await (await api('/state',viewer)).json();
  assert.deepEqual(view.approvals,[]);
  assert.ok(!JSON.stringify(view).includes(card.command));
  const body={op:'command_decision',key:card.key,decision:'accept'};
  assert.equal((await api('/action',viewer,body)).status,401);
  assert.equal((await api('/action',token,body)).status,200);
  assert.notEqual((await api('/action',token,body)).status,200);
  await until(()=>existsSync(f.calls),'missing approval reply');
  assert.deepEqual(JSON.parse(readFileSync(f.calls,'utf8')),{id:700,result:{decision:'accept'}});
  assert.ok(!readFileSync(f.state,'utf8').includes(card.command));
  assert.ok(!readFileSync(f.state,'utf8').includes(card.key));
  await api('/action',token,{op:'close'});
});

test('new read-only swarm snapshots explicit mail counts and rejects malformed rules',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-mail-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'contract.json');
  const args=['--workspace',dir,'--strategy','swarm','--goal','check','--mail-contract',file];
  const script="import runpy,sys,shutil;shutil.which=lambda _:None;sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')";
  const run=(body,...extra)=>{
    writeFileSync(file,body);
    return spawnSync('python3',['-c',script,launcher,...args,...extra],{encoding:'utf8'});
  };
  for(const bad of ['{','{}','{"a":{"b":true}}','{"a":{"b":-1}}','{"a":{"a":1}}','{"a":{},"a":{}}','{"x":{"all":1}}']){
    assert.equal(run(bad).status,2);
  }
  assert.equal(run('{"a":{}}','--write').status,2);
  for(const bad of [[],[{}],[{member:'a',prefix:''}],[{member:'a',unknown:'x'}],
    [{member:'a',sendTo:'a',exact:'x'}],[{member:'a',replyTo:'b',sendTo:'b',exact:'x'}],
    ...[[],[''],[1],['G2','G2'],'G2',['G2 H1']].map(sourceAny=>[{member:'a',sourceAny}]),
    [{member:'a',replyTo:'b',sourceAny:['G2']}],[{member:'a',sourceAny:['G2'],exact:'x'}],
    [{member:'a',singleLine:1}],[{member:'a',lastLine:'x\ny'}]]){
    assert.equal(run(JSON.stringify({$text:bad})).status,2);
  }
  for(const bad of [[],{v:[]},{v:['v']},{v:['a','a']},{v:['all']},{a:['b']},{v:[null]}]){
    assert.equal(run(JSON.stringify({a:{},$reviewSend:bad})).status,2);
  }
  const rules={a:{b:1},b:{c:1},c:{}};
  const forward={b:{c:'a'}};
  const order={member:'a',images:['A1.png','A2.png'],sends:[{after:'A1.png',to:['b'],delivery:'now'}]};
  for(const bad of [true,{},[order,order],[{...order,images:['../A1.png']}],[{...order,images:['A1.png','A1.png']}],
    ...[{after:'X.png'},{to:['c']},{to:[]},{to:['b','b']},{delivery:'later'},{extra:true}].map(x=>[{...order,sends:[{...order.sends[0],...x}]}])])
    assert.equal(run(JSON.stringify({...rules,$order:bad})).status,2);
  assert.equal(run(JSON.stringify({...rules,$order:[order]}),'--legacy-mail').status,2);
  for(const bad of [[],{b:{}},{b:{c:'b'}},{b:{c:'other'}},{b:{a:'a'}},{b:{other:'a'}}])
    assert.equal(run(JSON.stringify({...rules,$forward:bad})).status,2);
  assert.equal(run(JSON.stringify({...rules,$forward:forward}),'--legacy-mail').status,2);
  const text=[{member:'b',replyTo:'a',prefix:'@a ',singleLine:true},{member:'a',lastLine:'发信'},{member:'b',sourceAny:['G2','H1']}];
  writeFileSync(path.join(dir,'G2.txt'),'原件');
  writeFileSync(path.join(dir,'H1.txt'),'备选');
  writeFileSync(path.join(dir,'G1.txt'),'答案');
  const files={G1:'G1.txt',G2:'G2.txt',H1:'H1.txt'};
  const contract={...rules,$forward:forward,$order:[order],$text:text,$reviewSend:{judge:['b']}};
  const bound={b:{primary:['G1'],files}};
  for(const bad of [[],{}, {unknown:bound.b},{b:{primary:['G2'],files}}, ...['../G1.txt','G2.txt','x/G1.txt'].map(G1=>({b:{primary:['G1'],files:{...files,G1}}}))])
    assert.equal(run(JSON.stringify({...contract,$materials:bad})).status,2);
  const typed=path.join(dir,'task.json');
  writeFileSync(typed,JSON.stringify({items:[{id:'R1',kind:'question',quote:'check',member:'b',source:'G1'}]}));
  assert.match(run(JSON.stringify({...contract,$materials:bound})).stderr,/--task-contract/);
  assert.match(run(JSON.stringify({...contract,$materials:bound}),'--task-contract',typed).stderr,/Codex CLI/);
  const root=path.join(dir,'work','codex-swarm','.development');
  assert.equal(readdirSync(root).length,1);
  const saved=JSON.parse(readFileSync(path.join(root,readdirSync(root)[0],'state.json')));
  assert.equal(saved.mailProtocol,2);
  assert.equal(saved.reviewProtocol,2);
  assert.equal(saved.acceptanceProtocol,4);
  assert.deepEqual(saved.mailContract,rules);
  assert.deepEqual(saved.forwardContract,forward);
  assert.equal(saved.materialContract.b.files.G2.path,'G2.txt');
  assert.match(saved.materialContract.b.files.G2.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(saved.orderContract,[order]);
  assert.equal(saved.factProtocol,1);
  assert.deepEqual(saved.textContract,text);
  assert.deepEqual(saved.reviewSend,{judge:['b']});
  assert.equal(saved.routing.needsReview,true);
});

test('task contract is checked before run creation and survives deletion of its input',ctx=>{
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-contract-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'requirements.json'),root=path.join(dir,'work','codex-swarm','.development');
  const script="import runpy,sys,shutil;shutil.which=lambda _:None;sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')";
  function run(input,...args){
    writeFileSync(file,input);
    return spawnSync('python3',['-c',script,launcher,'--workspace',dir,'--goal','核查总数？','--task-contract',file,...args],{encoding:'utf8'});
  }
  const items=[{id:'R1',kind:'question',quote:'总数'}],good=JSON.stringify({items});
  for(const flag of ['--write','--legacy-mail','--independent'])assert.equal(run(good,flag).status,2);
  assert.match(run('{"items":[],"items":[]}').stderr,/重复/);
  assert.match(run(JSON.stringify({items,unresolved:['哪个仓库']})).stderr,/待确认/);
  assert.equal(existsSync(root),false);
  assert.match(run(good).stderr,/Codex CLI/);
  rmSync(file);
  const saved=JSON.parse(readFileSync(path.join(root,readdirSync(root)[0],'state.json')));
  assert.equal(saved.acceptanceProtocol,4);
  assert.equal(saved.routing.needsReview,true);
  assert.equal(saved.taskContract.items[0].quote,'总数');
  assert.ok(saved.taskContract.revision);
});


test('completed historical runs open read-only without a backend and cannot accept new work',async ctx=>{
  const {Panel}=await import('../skills/codex-swarm/scripts/panel-session.mjs');
  const dir=mkdtempSync(path.join(tmpdir(),'swarm-history-'));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'state.json');
  for(const acceptanceProtocol of [undefined,1,2,3]){
    const original=JSON.stringify({cwd:dir,mode:'read-only',goal:'old',idleSeconds:0,
      planner:{id:'@plan',status:'done'},tasks:[],messages:[],acceptanceProtocol});
    writeFileSync(file,original);
    const p=new Panel(dir,'http://localhost',true,{browse:true});
    try{
      assert.equal(p.state().goal,'old');
      await assert.rejects(p.action({op:'retry',id:'@plan'}),/历史任务/);
      assert.ok(!p.runner);
    }finally{await p.close();}
    assert.equal(readFileSync(file,'utf8'),original);
  }
});

test('cold worker stays on its snapshot and refuses modified snapshot before the next dispatch',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('freeze');
  await a.open();
  const dir=path.join(f.cwd,'codex-swarm','development-'+identity.coreId,'runtime','scripts');
  const target=path.join(dir,'execution.mjs');
  assert.ok(existsSync(target));
  const {chmodSync,appendFileSync}=await import('node:fs');
  chmodSync(target,0o600);
  appendFileSync(target,'\n// altered\n');
  await assert.rejects(a.follow('must not dispatch'),/版本/);
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  assert.deepEqual(f.calls(),[]);
  await a.close();
});
test('channel separation includes bindings, listeners and original history',async ctx=>{
  const f=sharedFixture(ctx),a=f.fixture('dual');
  await a.open();
  const b=path.join(f.cwd,'work','codex-swarm','.test');
  a.env.CODEX_SWARM_TEST='1';
  assert.equal((await a.cli('--chat-status')).run,null);
  await a.cli('--panel');
  const run=(await a.cli('--chat-status')).run;
  assert.equal(path.dirname(run),realpathSync(b));
  const other=JSON.parse(readFileSync(path.join(run,'session.json')));
  f.pids.add(other.pid);
  assert.notEqual(other.pid,a.read().pid);
  assert.equal(readFileSync(a.state,'utf8'),a.saved);
  assert.deepEqual(f.calls(),[]);
  await fetch(other.url+'/action',{method:'POST',headers:{Authorization:'Bearer '+other.token},body:'{"op":"close"}'});
  await a.close();
});
