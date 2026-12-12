import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';
const ctx=vm.createContext({Blob,atob});
for(const f of ['flight.js','hive.js']){
  const file=new URL('../skills/codex-swarm/scripts/'+f,import.meta.url);
  if(existsSync(file))vm.runInContext(readFileSync(file,'utf8'),ctx);
}
const event=(kind,id,from,at,extra={})=>({kind,agent:{id,title:id,status:'running'},from,at,...extra});
test('multiple new handoffs survive a single poll; replies fly back, not to the author',()=>{
  const events=[event('mailQueued','b','a',0,{mailId:'1'}),event('handoff','d','c',11),
    event('mailRead','b','a',150,{mailId:'1'}),event('mailReply','b',null,400,{mailId:'1'}),event('activity','a',null,600)];
  const flights=ctx.flightPaths?.(events,0,4)??[];
  assert.deepEqual(Array.from(flights,x=>[x.from,x.to,x.index]),[['a','b',0],['c','d',1],['b','a',3]]);
  assert.equal(ctx.flightPaths(events,0,1,'a').length,1);
  assert.equal(ctx.flightPaths(events,2,2).length,0);
  assert.equal(ctx.flightPaths(events,3,4,'c').length,0);
});
test('track follows both ends of a real transfer and never reads future events',()=>{
  const events=[event('assign','a','@plan',0),event('start','a',null,100),
    event('mailQueued','b','a',900,{mailId:'m'}),event('done','c',null,1200),
    event('mailReply','b',null,1600,{mailId:'m'})];
  assert.deepEqual(Array.from(ctx.flightSteps?.(events,'a')??[]),[0,1,2,4]);
  assert.equal(ctx.flightPaths(events,0,1,'a').length,1);
  assert.equal(ctx.flightPaths(events,4,4,'a')[0].to,'a');
});
test('hive fits stable non-overlapping workstations at 3 and 5 columns',()=>{
  const ids=['@plan',...Array.from({length:20},(_,i)=>'w'+i)];
  for(const w of [292,360,410,650,900]){
    const layout=ctx.flightLayout?.(ids,w);
    assert.ok(layout);
    const boxes=[...layout.coords.values()];
    assert.equal(boxes.length,21);
    for(const [i,p] of boxes.entries()){
      assert.ok(p.x>=p.width/2-1&&p.x+p.width/2<=w+1);
      assert.ok(p.y-p.height/2>=-1&&p.y+p.height/2<=layout.height+1);
      for(const q of boxes.slice(i+1))assert.ok(Math.abs(p.y-q.y)+.01>=(p.height+q.height)/2 || Math.abs(p.x-q.x)+.01>=(p.width+q.width)/2);
    }
    assert.deepEqual(ctx.flightLayout(ids.slice(0,4),w).coords.get('w1'),layout.coords.get('w1'));
  }
});
test('the panel explains each automatic hold',()=>{
  for(const [kind,word] of [['workspace','写'],['budget','预算'],['rate','限流'],['limit','并发']]){
    const t={id:'task',status:'queued',dependencies:[],waiting:{kind,targets:['w']}};
    assert.match(ctx.waitInfo(t,[t],false).text,new RegExp(word));
  }
});
test('hive encoder streams a looping GIF with multiple color changes',async()=>{
  const encoder=ctx.flightGif?.(10,10);
  assert.ok(encoder);
  const bytes=new Uint8Array(400).fill(255);
  encoder.frame(bytes,10);bytes.fill(20,40,100);encoder.frame(bytes,10);
  const b=Buffer.from(await encoder.finish().arrayBuffer());
  assert.equal(b.subarray(0,6).toString(),'GIF89a');
  assert.equal(b.readUInt16LE(6),10);
  assert.equal(b.at(-1),59);
  assert.ok(b.includes('NETSCAPE2.0'));
});
test('burst replay coalesces only adjacent matching events, while tracking retains individual letters',()=>{
  const events=[event('assign','a','@plan',0),event('assign','b','@plan',10),event('start','b',null,12),
    event('mailQueued','a','b',400),event('mailQueued','a','c',540),event('mailQueued','a','b',831)];
  assert.deepEqual(Array.from(ctx.flightBeats(events,''),b=>b.last),[1,2,4,5]);
  assert.deepEqual(Array.from(ctx.flightBeats(events,'a'),b=>b.last),[0,3,4,5]);
});
test('hive groups transfers up to 300 ms from the first one, but tracking keeps each transfer',()=>{
  const events=[0,300,301].map(at=>event('mailQueued','a','b',at));
  const ranges=focus=>Array.from(ctx.flightBeats(events,focus),b=>[b.first,b.last]);
  assert.deepEqual(ranges(''),[[0,1],[2,2]]);
  assert.deepEqual(ranges('a'),[[0,0],[1,1],[2,2]]);
});
test('tracked caption selects the last related event up to the visible frame',()=>{
  const events=[event('assign','a','@plan',0),event('done','b',null,100),event('done','a',null,300)];
  assert.equal(ctx.flightCaption?.(events,1,'a'),events[0]);
  assert.equal(ctx.flightCaption(events,2,'a'),events[2]);
  assert.equal(ctx.flightCaption(events,1,''),events[1]);
});

test('a turn ending without a receipt stops the reply animation without inventing a return flight',()=>{
  const events=[event('mailQueued','b','a',10,{mailId:'x'}),event('mailRead','b','a',11,{mailId:'x'}),
    event('mailUnconfirmed','b',null,20,{mailId:'x'})];
  assert.equal(ctx.replyIds(events,1).has('b'),true);
  assert.equal(ctx.replyIds(events,2).size,0);
  assert.equal(ctx.flightPaths(events,2,2).length,0);
});
