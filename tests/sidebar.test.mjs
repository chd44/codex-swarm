import {webcrypto} from 'node:crypto';
import {server,bundle} from '../skills/codex-swarm/scripts/sidebar.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../scripts/swarm.py',import.meta.url));
function setup(ctx){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'侧栏 ')));
  ctx.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const threadId=randomUUID(),agent=randomUUID(),handle=server(root);
  const plan=path.join(root,'plan.json');
  fs.writeFileSync(plan,JSON.stringify({goal:'只读观测',tasks:[{id:'reader',title:'核对',instruction:'查看示例',dependencies:[]}]}));
  function invoke(...args){
    const p=spawnSync('python3',['-IB',cli,'--workspace',root,...args],{env:{...process.env,CODEX_HOME:root,CODEX_THREAD_ID:threadId},encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
  }
  const {run,panel}=invoke('--plan',plan);assert.equal(panel,'sidebar');
  const mount='0123456789abcdef01234567';
  const call=(name,args,id=threadId)=>handle('tools/call',{name,arguments:args,_meta:{threadId:id}}).structuredContent;
  const read=(over={},id)=>call('read_hive',{mount,key:'',expanded:true,seen:0,...over},id);
  return {invoke,call,read,handle,threadId,agent,run,plan,root};
}
test('new launcher and embedded panel use the original view, with no browser resources',ctx=>{
  const {call,handle,read,threadId,run}=setup(ctx);
  const open=call('open_hive',{});assert.deepEqual(open,{status:'requested'});
  const {tools}=handle('tools/list');
  assert.deepEqual(tools.map(x=>x.name),['open_hive','read_hive','view_board']);
  assert.deepEqual(tools[1]._meta.ui.visibility,['app']);
  assert.equal(tools[0]._meta['openai/ui'].entrypoints[0].type,'thread');
  const html=handle('resources/read',{uri:tools[0]._meta.ui.resourceUri}).contents[0].text;
  assert.equal(html,bundle());assert.ok(!html.includes('只读观测'));
  assert.doesNotMatch(html,/<script src|<script defer|<link rel="stylesheet"|url\(['"]?\/art/);
  assert.equal([...html.matchAll(/data:image\/png;base64/g)].length,7);
  const sprites=JSON.parse(html.match(/window.swarmArt=(\{[^<]+\})<\/script>/)[1]);
  for(const name of ['worker','scout','queen','verifier','builder','scribe','meadow'])
    assert.match(sprites[name],/^data:image\/png;base64,iVBOR/);
  for(const [,code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(code);
  const first=read();
  assert.equal(first.status,'ready');assert.equal(first.view.viewOnly,true);
  assert.deepEqual(JSON.parse(JSON.stringify(first.view)),JSON.parse(fs.readFileSync(path.join(run,'state.json'))).view);
  assert.ok(!JSON.stringify(first).includes(threadId));assert.ok(!JSON.stringify(first).includes(run));
});
test('receipt requires a prior version delivered to that panel and never changes engine state',ctx=>{
  const {invoke,read,run}=setup(ctx);
  const before=()=>fs.readFileSync(path.join(run,'state.json'));
  const status=()=>invoke('--run',run,'--sidebar-status');
  const saved=before(),first=read({seen:9999});assert.equal(status().rendered,null);
  const ack={key:first.key,seen:first.view.version};
  assert.equal(read(ack).status,'same');assert.equal(status().updates,1);
  assert.deepEqual(saved,before());
  const request=invoke('--run',run,'--command',JSON.stringify({op:'assign',id:'reader'}));
  const next=read(ack);assert.equal(next.view.tasks[0].status,'starting');
  assert.ok(!JSON.stringify(next).includes(request.nonce));
  assert.equal(status().rendered,first.view.version);
  read({key:next.key,seen:next.view.version});
  assert.equal(status().updates,2);assert.equal(status().current,status().rendered);
});
test('foreign, missing and forged thread, replacement, symlink and legacy access fail closed',ctx=>{
  const {threadId,read,agent,run,invoke,plan,handle}=setup(ctx);
  const {key}=read();assert.equal(read({},agent).status,'empty');
  assert.equal(read({},'').status,'unavailable');
  assert.throws(()=>read({threadId},agent));
  assert.throws(()=>handle('tools/call',{name:'assign',arguments:{}}));
  const file=path.join(run,'state.json'),data=JSON.parse(fs.readFileSync(file));
  data.state.owner=agent;fs.writeFileSync(file,JSON.stringify(data));assert.equal(read().status,'unavailable');
  data.state.owner=threadId;data.state.swarmVersion='3.0.0-rc.3';fs.writeFileSync(file,JSON.stringify(data));
  assert.equal(read().status,'legacy');
  fs.renameSync(file,file+'.bak');fs.symlinkSync(file+'.bak',file);assert.equal(read().status,'unavailable');
  invoke('--plan',plan);assert.equal(read({key}).status,'replaced');
  const link=path.join(path.dirname(run),'.chat-'+createHash('sha256').update(threadId).digest('hex'));
  fs.renameSync(link,link+'.bak');fs.symlinkSync(link+'.bak',link);assert.equal(read().status,'unavailable');
});
test('only a verified project subtree can be selected',ctx=>{
  const {call}=setup(ctx);
  for(const folder of ['/tmp','../x','x/../../z'])assert.throws(()=>call('open_hive',{folder}));
});
test('3.1.0 archives can be displayed without enabling older dispatch or overwriting original state',ctx=>{
  const {run,read,threadId}=setup(ctx);
  const p=path.join(run,'state.json');
  const packet=JSON.parse(fs.readFileSync(p));
  packet.state.swarmVersion='3.1.0';
  packet.state.runtime={version:'3.1.0',channel:'release',protocol:3,engineBuild:6,
    coreId:'e162b0ab35a847f857379c12125a4d5936be57b0b149555045eaf397dd7cdf11'};
  fs.writeFileSync(p,JSON.stringify(packet));
  const snapshot=fs.readFileSync(p);
  assert.equal(read().status,'ready');
  const attempt=spawnSync('python3',['-IB',cli,'--run',run,'--command',JSON.stringify({op:'pause',value:true})],
    {env:{...process.env,CODEX_THREAD_ID:threadId},encoding:'utf8'});
  assert.notEqual(attempt.status,0);
  assert.deepEqual(snapshot,fs.readFileSync(p));
  packet.state.runtime.coreId='invalid';
  fs.writeFileSync(p,JSON.stringify(packet));
  assert.equal(read().status,'legacy');
});
test('file link sticks to its own run and keeps separate observed receipts',ctx=>{
  const {invoke,handle,threadId,run,plan,root,read}=setup(ctx);
  const {open_board,board_path}=invoke('--run',run,'--board-link');
  assert.equal(board_path,path.join(run,'Swarm-'+path.basename(run)+'.swarmboard'));
  assert.ok(open_board.startsWith('[打开蜂巢看板](/'));
  assert.equal(decodeURIComponent(open_board.slice(open_board.indexOf('(')+1,-1)),board_path);
  assert.ok(open_board.includes('%20'));
  assert.equal(fs.statSync(board_path).mode&0o777,0o600);
  assert.ok(!fs.readFileSync(board_path,'utf8').includes(threadId));
  assert.equal(invoke('--chat-status').open_board,open_board);
  const file={name:path.basename(board_path),resourceUri:'host-resource://test'};
  const {tools}=handle('tools/list');
  const viewer=tools.find(t=>t.name==='view_board');
  assert.deepEqual(viewer._meta['openai/ui'].entrypoints,[{type:'file',extensions:['.swarmboard']}]);
  assert.deepEqual(viewer._meta.ui.visibility,['app']);
  const html=handle('resources/read',{uri:viewer._meta.ui.resourceUri}).contents[0].text;
  assert.ok(html.includes('window.swarmFile=true'));
  assert.ok(!bundle().includes('window.swarmFile=true'));
  assert.equal(handle('tools/call',{name:'view_board',arguments:{file},_meta:{threadId}}).structuredContent.status,'requested');
  const old=read();read({seen:old.view.version,key:old.key});
  assert.equal(invoke('--run',run,'--link-status').rendered,null);
  const next=invoke('--plan',plan);assert.notEqual(next.open_board,open_board);
  const args={mount:'1234567890abcdef01234567',key:'',expanded:true,seen:0,board:file.name};
  const click=(id=threadId,marker=board_path,extra={})=>handle('tools/call',{name:'read_hive',arguments:{...args,...extra},
    _meta:{threadId:id,'openai/resource':{path:marker}}}).structuredContent;
  assert.equal(click(randomUUID()).status,'unavailable');
  assert.equal(click(threadId,next.board_path).status,'unavailable');
  assert.equal(click(threadId,path.join(root,file.name)).status,'unavailable');
  assert.equal(click(threadId,board_path,{board:'../'+file.name}).status,'unavailable');
  const shown=click();assert.equal(shown.status,'ready');assert.equal(shown.key,old.key);assert.notEqual(read().key,old.key);
  assert.equal(click(threadId,board_path,{key:shown.key,seen:shown.view.version}).status,'same');
  const ack=invoke('--run',run,'--link-status');
  assert.equal(ack.rendered,ack.current);assert.equal(ack.expanded,true);
  assert.equal(invoke('--run',next.run,'--link-status').rendered,null);
  fs.renameSync(board_path,board_path+'.copy');fs.symlinkSync(board_path+'.copy',board_path);
  assert.equal(click().status,'unavailable');
  fs.unlinkSync(board_path);fs.writeFileSync(board_path,'wrong',{mode:0o600});
  assert.equal(click().status,'unavailable');
  assert.equal(invoke('--run',run,'--board-link').open_board,null);
});
test('board link is omitted when disabled and is never resolved from an arbitrary file',ctx=>{
  const {invoke,plan,handle,threadId}=setup(ctx);
  for(const flag of ['--no-panel','--browser-panel']){
    const off=invoke('--plan',plan,flag);
    assert.ok(!off.open_board);
    assert.ok(!invoke('--chat-status').open_board);
    assert.equal(invoke('--run',off.run,'--board-link').open_board,null);
    assert.ok(!fs.readdirSync(off.run).some(x=>x.endsWith('.swarmboard')));
  }
  assert.throws(()=>handle('tools/call',{name:'view_board',arguments:{file:{name:'../../state.json',resourceUri:'host-resource://a'}},_meta:{threadId}}));
});
test('the mounted file frame passes only its file name, never the resource URI or a path',async ctx=>{
  const {handle,run,threadId,invoke}=setup(ctx);
  const {board_path:marker}=invoke('--run',run,'--board-link');
  const name=path.basename(marker),captured=[];
  let onMessage;
  const reply=data=>queueMicrotask(()=>onMessage({source:host,data:{jsonrpc:'2.0',...data}}));
  const host={postMessage(msg){
    if(msg.method==='ui/initialize')reply({id:msg.id,result:{hostContext:{displayMode:'fullscreen'}}});
    if(msg.method==='ui/notifications/initialized')
      reply({method:'ui/notifications/tool-input',params:{arguments:{file:{name,resourceUri:'host-resource://opaque'}}}});
    if(msg.method==='tools/call'){
      captured.push(msg.params);
      const result=handle('tools/call',{...msg.params,_meta:{threadId,'openai/resource':{path:marker}}});
      reply({id:msg.id,result});
    }
  }};
  const window={swarmFile:true,swarmArt:{meadow:'data:image/png;base64,'},parent:host,addEventListener:(e,f)=>{onMessage=f}};
  const script=fs.readFileSync(new URL('../skills/codex-swarm/scripts/sidebar-client.js',import.meta.url),'utf8');
  vm.runInNewContext(script,{window,crypto:webcrypto,setTimeout,clearTimeout,document:{documentElement:{style:{setProperty(){}},toggleAttribute(){}}}});
  const response=await window.swarmBridge.read(null);
  const data=await response.json();
  assert.equal((await window.swarmBridge.read(data.version)).status,304);
  assert.equal(captured.length,2);
  assert.ok(captured.every(x=>x.arguments.board===name&&x.arguments.expanded));
  assert.ok(!JSON.stringify(captured).includes('opaque'));
  const ack=invoke('--run',run,'--link-status');
  assert.equal(ack.rendered,data.version);
  assert.equal(invoke('--run',run,'--sidebar-status').rendered,null);
});

for(const [version,coreId] of [
  ['3.1.3','f5a54669763be6a7d26f019f3e0311795dfa8b009d363a342b124306319fc9f1'],
  ['3.3.0','24c96caa7ed75df7eeff608a27b1357900134b1c16c2cb2324f9421d58ae10dd'],
  ['3.5.8','0c02c1d5d28eb86e870db1ef83111d267f319e1ec2389abed4d5cdfdaefee67a'],
  ['3.5.7','93225b58b644d8edca20c2ec2e8b195a5ebcb4dfca8a2962400294b4d3ae25a7'],
  ['3.5.6','da744b0af76f1114a3003e55abb67a420373bf1a627bf67a816c40f02d34dd82'],
  ['3.5.5','88460b94e3256e492f354be8d25f72c42c28b01efe41385a2caf498fd4635001'],
  ['3.5.4','fbddaca19076b091b77606dac0cda3265d0662228f0090f1e08a167de5b069ed'],
  ['3.5.3','380db5ff4e1aba930aea4efce897a55df3d42e8123e2981fe9b3789726c1a2b2'],
  ['3.5.3','d4da5ef1a03eaba443dfafba98a0f13a1254e6b8f1e273d78a8bee6e3466f5b3'],
  ['3.5.2','d1631b0f7f2104b220a4de7a10c08655d5f6e4cab64f35571f9083ee3c03d2ca']
])test(version+' task remains visible on a later board, without accepting an unknown build',ctx=>{
  const {run,read,invoke,threadId,root}=setup(ctx);
  const file=path.join(run,'state.json'),record=JSON.parse(fs.readFileSync(file));
  record.state.swarmVersion=version;
  record.state.runtime={channel:'release',version,engineBuild:6,protocol:3,coreId};
  const marker=path.basename(invoke('--run',run,'--board-link').board_path);
  fs.writeFileSync(file,JSON.stringify(record));
  const saved=fs.readFileSync(file);
  assert.equal(read().status,'ready');
  assert.equal(read({board:marker}).status,'ready');
  assert.deepEqual(fs.readFileSync(file),saved);
  const installed='1'.repeat(64);
  const handle=server(root,{cores:new Map([[version,installed]])});
  const bound=()=>handle('tools/call',{name:'read_hive',_meta:{threadId},
    arguments:{key:'',seen:0,mount:'a'.repeat(24),expanded:true}}).structuredContent.status;
  assert.equal(bound(),'legacy','a fallback must never override a registered version');
  record.state.runtime.coreId=installed;
  fs.writeFileSync(file,JSON.stringify(record));
  assert.equal(bound(),'ready');
  record.state.runtime.coreId='0'.repeat(64);
  fs.writeFileSync(file,JSON.stringify(record));
  assert.equal(read({board:marker}).status,'legacy');
});

test('preserved 3.1 viewer URIs accept only the previously shipped resource names',()=>{
  const handle=server();
  for(const legacy of ['board-3-1-0','board-3-1-1','board-3-1-2','link-3-1-2']){
    const uri='ui://codex-swarm/'+legacy+'.html';
    const resource=handle('resources/read',{uri}).contents[0];
    assert.equal(resource.uri,uri);
    assert.equal(resource.text,bundle(legacy.startsWith('link')));
  }
  for(const key of ['board-3-1-9','link-3-1-0','../board-3-1-0','board-3-1-1.html?x=1'])
    assert.throws(()=>handle('resources/read',{uri:'ui://codex-swarm/'+key+'.html'}));
});

test('M12 M13 private render checks and instant expansion for the same version',ctx=>{
  const {read,run,invoke,threadId,root}=setup(ctx);
  const a=read({expanded:false}),ack={key:a.key,seen:a.view.version};
  const file=path.join(run,'.sidebar.json');
  const write=value=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  write({first:0,updates:0,rendered:ack.seen});
  read({...ack,expanded:false});
  const status=()=>invoke('--run',run,'--sidebar-status');
  assert.equal(status().first,ack.seen);assert.equal(status().updates,1);assert.equal(status().expanded,false);
  read(ack);assert.equal(status().expanded,true);
  read({...ack,expanded:false});assert.equal(status().expanded,false);
  const valid=JSON.parse(fs.readFileSync(file));
  for(const [flag,name] of [['--sidebar-status','.sidebar.json'],['--link-status','.board-link.json']]){
    const dest=path.join(run,name);
    const refuse=()=>{
      const p=spawnSync('python3',['-IB',cli,'--run',run,flag],{encoding:'utf8',env:{...process.env,CODEX_HOME:root,CODEX_THREAD_ID:threadId}});
      assert.equal(p.status,1);assert.match(p.stderr,/侧栏/);assert.doesNotMatch(p.stderr,/Traceback/);
    };
    for(const bad of [[],null,...[{first:0},{first:99},{updates:0},{at:4102444800000},{done:1},{accepted:1},{total:0}].map(x=>({...valid,...x}))]){
      fs.writeFileSync(dest,JSON.stringify(bad),{mode:0o600});refuse();
    }
    fs.writeFileSync(dest,JSON.stringify(valid));fs.chmodSync(dest,0o644);refuse();
    fs.unlinkSync(dest);fs.symlinkSync('missing',dest);refuse();fs.unlinkSync(dest);
  }
});
