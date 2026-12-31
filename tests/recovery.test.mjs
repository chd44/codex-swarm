import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {server} from '../skills/codex-swarm/scripts/sidebar.mjs';

const cli=fileURLToPath(new URL('../scripts/swarm.py',import.meta.url));
function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'回放 # ')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const caller=randomUUID(), other=randomUUID(), handle=server(root);
  const file=path.join(root,'plan.json');
  fs.writeFileSync(file,JSON.stringify({goal:'sample',tasks:[{id:'one',title:'test',instruction:'do',dependencies:[]}]}));
  const launch=(who,...args)=>spawnSync('python3',['-IB',cli,'--workspace',root,...args],{encoding:'utf8',env:{...process.env,HOME:root,CODEX_HOME:root,CODEX_THREAD_ID:who}});
  const invoke=(...args)=>{const r=launch(caller,...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout)};
  const create=(...flags)=>invoke('--plan',file,...flags).run;
  const run=create(), id=path.basename(run);
  const state=path.join(run,'state.json');
  const endpoint=(name,args,who=caller)=>handle('tools/call',{name,arguments:args,_meta:{threadId:who}}).structuredContent;
  const read=(mount='a',extra={})=>endpoint('read_hive',{mount:mount.repeat(24),expanded:true,key:'',seen:0,...extra});
  const edit=fn=>{const rec=JSON.parse(fs.readFileSync(state));fn(rec.state,rec);fs.writeFileSync(state,JSON.stringify(rec))};
  const finish=()=>edit((s,rec)=>{
    rec.cursors={private:'never-use-cursor'};
    rec.view.secret='never-trust-cached-fields';
    s.version=22;
    Object.assign(s.tasks[0],{status:'done',result:'</script><script>window.injected=true</script> & <b>结果</b>',thread:other,nonce:'never-use-nonce'});
    s.tasks[0].probe={seen:[],cases:[{key:'case12345678',receipt:{status:'error',detail:root+'/never-use-private-detail'}}]};
  });
  const links=(...args)=>invoke('--run',run,...(args.length?args:['--board-link']));
  const files=()=>fs.readdirSync(run).filter(f=>f.endsWith('.html'));
  return {caller,other,root,run,id,create,endpoint,read,state,edit,launch,invoke,finish,links,files};
}
test('specific native reopen is scoped, survives another open and never moves the chat pointer',t=>{
  const {create,finish,read,id,endpoint,other,root,run}=fixture(t);
  finish();
  const more=create();
  const fresh=read('a');
  const parent=path.dirname(run);
  const before=fs.readFileSync(path.join(parent,fs.readdirSync(parent).find(s=>s.startsWith('.chat-'))),'utf8');
  assert.equal(before,path.basename(more));
  assert.equal(endpoint('open_hive',{run:id},other).status,'unavailable');
  assert.throws(()=>endpoint('open_hive',{run:'../'+id}));
  assert.equal(endpoint('open_hive',{run:id}).status,'requested');
  const restored=read('b');assert.equal(restored.view.version,22);
  assert.equal(read('a',{key:fresh.key,seen:fresh.view.version}).status,'same');
  endpoint('open_hive',{});
  assert.equal(read('b',{seen:22,key:restored.key}).status,'same');
  assert.equal(read('c').key,fresh.key);
  assert.equal(JSON.parse(fs.readFileSync(path.join(run,'.sidebar.json'))).rendered,22);
  assert(!fs.existsSync(path.join(run,'.board-link.json')));
});
test('no acknowledgement returns a standalone public view, with safe text, no bridge, stable private file',t=>{
  const {finish,links,run,files,other,caller,state,invoke,root}=fixture(t);
  finish(); const before=fs.readFileSync(state);
  const result=links();
  assert.equal(result.preferred_board,result.open_replay);
  assert.equal(result.open_board,result.open_replay);assert.match(result.native_board,/\.swarmboard\)$/);
  const file=result.replay_path;
  assert.equal(path.dirname(file),run);
  assert.equal(decodeURIComponent(result.open_replay.split('](')[1].slice(0,-1)),file);
  const html=fs.readFileSync(file,'utf8');
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  for(const word of [other,caller,root,'never-use-','never-trust-','window.swarmBridge=','</script><script>window.injected','ui/initialize','postMessage('])assert.ok(!html.includes(word),word);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/<script src|<script defer|<link rel="stylesheet"|url\(['"]?\/art/);
  assert.equal([...html.matchAll(/data:image\/png;base64/g)].length,7);
  for(const [,body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(body);
  const data=JSON.parse(html.match(/<script type="application\/json" id="saved-view">([^<]+)<\/script>/)[1]);
  assert.equal(data.tasks[0].result,'</script><script>window.injected=true</script> & <b>结果</b>');
  const ino=fs.statSync(file).ino; assert.deepEqual(links(),result);
  assert.equal(fs.statSync(file).ino,ino);assert.equal(files().length,1);
  assert.equal(invoke('--chat-status').open_replay,result.open_replay);
  assert.deepEqual(fs.readFileSync(state),before);
});
test('active, disabled, unrelated and read-only queries never export',t=>{
  const {create,files,links,invoke,run,finish,launch,other}=fixture(t);
  assert(!links().open_replay);
  assert.notEqual(launch(other,'--run',run,'--replay').status,0);
  finish();
  assert.notEqual(launch(other,'--run',run,'--board-link').status,0);
  assert.notEqual(launch(other,'--run',run,'--replay').status,0);
  invoke('--status',run);invoke('--chat-status');invoke('--history');
  assert.deepEqual(files(),[]);
  for(const flag of ['--no-panel','--browser-panel']){
    const off=create(flag), file=path.join(off,'state.json'),r=JSON.parse(fs.readFileSync(file));
    r.state.tasks[0].status='done';fs.writeFileSync(file,JSON.stringify(r));
    assert.equal(invoke('--run',off,'--board-link').open_board,null);
    assert.ok(!fs.readdirSync(off).some(f=>f.endsWith('.html')));
  }
});
for(const linked of [true,false]) test((linked?'file':'automatic')+' current receipt suppresses fallback, explicit replay remains possible',t=>{
  const {finish,read,links,files,id}=fixture(t);finish();
  const opt=linked?{board:'Swarm-'+id+'.swarmboard'}:{};
  const a=read('d',opt);assert.equal(read('d',{...opt,key:a.key,seen:22}).status,'same');
  const r=links();assert.ok(r.open_board);assert.equal(r.preferred_board,r.open_board);
  assert(!r.open_replay);assert.deepEqual(files(),[]);
  assert.ok(links('--replay').open_replay);
});
test('old, corrupt or hidden receipts do not hide recovery, newer timeline gets a new file',t=>{
  const {read,finish,edit,links,files,run}=fixture(t);
  const a=read();read('a',{seen:a.view.version,key:a.key});finish();
  const old=links();assert.ok(old.open_replay);
  fs.writeFileSync(path.join(run,'.sidebar.json'),'bad');
  edit(s=>s.version++);const next=links();assert.ok(next.open_replay);
  assert.notEqual(next.replay_path,old.replay_path);assert.equal(files().length,2);
  const b=read('b');read('b',{seen:b.view.version,key:b.key,expanded:false});
  assert.ok(links().open_replay);
});
test('a replaced replay cannot redirect the link, overwrite a file, or break the native link',t=>{
  const {finish,links,root}=fixture(t);finish();
  const file=links().replay_path, outside=path.join(root,'unrelated');
  fs.writeFileSync(outside,'do not change');fs.unlinkSync(file);fs.symlinkSync(outside,file);
  const result=links();assert(!result.open_replay);assert.ok(result.open_board&&result.replay_error);
  assert.equal(fs.readFileSync(outside,'utf8'),'do not change');
});
test('invalid version, unsafe marker, or work still in progress never publishes HTML',t=>{
  const {run,links,files,edit,finish,launch,caller,id}=fixture(t);
  for(const status of ['starting','running','stopping','queued']){
    edit(s=>s.tasks[0].status=status);
    assert.ok(!links().open_replay);
    assert.notEqual(launch(caller,'--run',run,'--replay').status,0);
  }
  finish();edit(s=>s.runtime.coreId='0'.repeat(64));
  assert.ok(links().replay_error);
  fs.writeFileSync(path.join(run,'Swarm-'+id+'.swarmboard'),'tampered');
  assert.equal(links().open_board,null);assert.deepEqual(files(),[]);
});
test('an unsuccessful terminal run can still be inspected',t=>{
  const {edit,links,files}=fixture(t);
  edit(s=>s.tasks[0].status='failed');
  assert.ok(links().open_replay);
  edit(s=>{s.tasks[0].status='stopped';s.version++});
  assert.ok(links().open_replay);assert.equal(files().length,2);
});
