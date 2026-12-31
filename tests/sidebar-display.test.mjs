import {webcrypto} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {server} from '../skills/codex-swarm/scripts/sidebar.mjs';

const script=fs.readFileSync(new URL('../skills/codex-swarm/scripts/sidebar-client.js',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function mount(mode,linked=false,failFirst=false){
  const packets=[],attributes=new Set();
  let listener;
  const emit=m=>listener({source:host,data:{jsonrpc:'2.0',...m}});
  const host={postMessage(m){
    packets.push(m);
    if(m.method==='ui/initialize')queueMicrotask(()=>{
      if(failFirst){failFirst=false;emit({id:m.id,error:{code:-1}});return;}
      emit({id:m.id,result:{hostContext:{displayMode:mode}}});
      if(linked)emit({method:'ui/notifications/tool-input',params:{arguments:{file:{name:'Swarm-20261229-000001-000001.swarmboard'}}}});
    });
    if(m.method==='tools/call')queueMicrotask(()=>emit({id:m.id,result:{structuredContent:{
      status:'ready',view:{viewOnly:true,version:1},key:'demo'
    }}}));
  }};
  const window={parent:host,swarmFile:linked,swarmArt:{meadow:''},addEventListener:(type,f)=>listener=f};
  let visibility,now=0;
  const document={hidden:false,addEventListener(type,f){if(type==='visibilitychange')visibility=f},
    documentElement:{dataset:{swarmRelease:'3.75.0'},style:{setProperty(){}},toggleAttribute:(k,on)=>on?attributes.add(k):attributes.delete(k)}};
  vm.runInNewContext(script,{window,document,crypto:webcrypto,setTimeout,clearTimeout,Date:{now:()=>now}});
  return {packets,emit,bridge:window.swarmBridge,shown:()=>attributes.has('data-hive-open'),
    hide:(hidden,elapsed=0)=>{now+=elapsed;document.hidden=hidden;visibility()},
    change:displayMode=>emit({method:'ui/notifications/host-context-changed',params:{displayMode}}),
    reads:()=>packets.filter(m=>m.method==='tools/call')};
}

for(const ms of [50,30000])test('fullscreen first snapshot waits for visibility '+ms,async()=>{
  const w=mount('fullscreen');
  w.hide(true);
  let returned=false;
  const result=w.bridge.read(null).then(r=>{returned=true;return r});
  await tick();
  assert.equal(w.reads().length,1);
  assert.equal(w.bridge.paintable,false);
  assert.equal(returned,false);
  w.hide(false,ms);
  assert.equal((await result).status,200);
  assert.equal(w.reads().length,ms===50?1:2);
  assert(w.reads().every(m=>m.params.arguments.seen===0));
  assert.equal(w.bridge.paintable,true);
  w.hide(true);
  const count=w.reads().length;
  const next=w.bridge.read(1);
  await tick();
  assert.equal(w.reads().length,count);
  w.emit({method:'ui/resource-teardown',id:74,params:{}});
  await assert.rejects(next,/关闭/);
});

test('automatic and file resources opt out of inline mode before the first paint',()=>{
  const handle=server();
  for(const {uri} of handle('resources/list').resources){
    const resource=handle('resources/read',{uri}).contents[0];
    assert.deepEqual(resource._meta['openai/ui'],{availableDisplayModes:['fullscreen'],preferredDisplayMode:'fullscreen'});
    assert.match(resource.text.split('</head>')[0],/html:not\(\[data-hive-open\]\) body\s*\{\s*display:none!important/);
  }
});
for(const linked of [false,true])test((linked?'link':'auto')+' closes without an inline board or read, then reopens',async()=>{
  const w=mount('fullscreen',linked);
  assert.equal(w.shown(),false);
  assert.equal((await w.bridge.read(null)).status,200);
  assert.equal(w.shown(),true);
  assert.equal(w.packets[0].params.appInfo.version,'3.75.0');
  assert.equal(w.bridge.version,'3.75.0');
  assert.deepEqual(Array.from(w.packets[0].params.appCapabilities.availableDisplayModes),['fullscreen']);
  w.change('inline');
  assert.equal(w.shown(),false);
  const refresh=w.bridge.read(1);
  await tick();
  assert.equal(w.reads().length,1);
  assert.equal(w.packets.at(-1).method,'ui/notifications/size-changed');
  assert.ok(w.packets.at(-1).params.height<=1);
  w.change('fullscreen');
  assert.equal((await refresh).status,200);
  assert.equal(w.shown(),true);
  assert.equal(w.reads().length,2);
  assert.ok(w.reads().every(m=>m.params.arguments.expanded));
  assert.equal(w.reads()[0].params.arguments.mount,w.reads()[1].params.arguments.mount);
  assert.equal(w.reads()[1].params.arguments.key,'demo');
});
test('inline start remains silent and teardown releases a waiting read',async()=>{
  const w=mount('inline');
  const read=w.bridge.read(null);
  await tick();
  assert.equal(w.shown(),false);
  assert.equal(w.reads().length,0);
  w.emit({method:'ui/resource-teardown',id:72,params:{}});
  await assert.rejects(read,/关闭/);
  w.change('fullscreen');
  assert.equal(w.shown(),false);
  assert.equal(w.reads().length,0);
});
for(const linked of [true,false])test('retry an initial handshake failure '+(linked?'file':'auto'),{timeout:1500},async()=>{
  const w=mount('fullscreen',linked,true);
  await assert.rejects(w.bridge.read(null),/连接/);
  assert.equal(w.shown(),false);
  assert.equal(w.reads().length,0);
  assert.equal((await w.bridge.read(null)).status,200);
  assert.equal(w.reads().length,1);
  assert.equal(w.shown(),true);
});
