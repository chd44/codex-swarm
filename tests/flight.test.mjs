import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';
const ctx=vm.createContext({Blob,atob});
for(const f of ['retry.js','review-state.js','flight.js','hive.js']){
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

test('review flights travel only on recorded handoffs, with returns directed back to the writer',()=>{
  const timeline=[event('snapshotSent','qa','build',0),event('reviewCheck','qa',null,10),
    event('reviewReturned','build','qa',11),event('rework','build',null,12),
    event('snapshotSent','qa','build',15),event('reviewPassed','build','qa',16),
    event('reviewReady','build',null,17),event('reviewBlocked','build','qa',20)];
  assert.deepEqual(Array.from(ctx.flightPaths(timeline,0,7),p=>[p.index,p.from,p.to]),
    [[0,'build','qa'],[2,'qa','build'],[4,'build','qa'],[5,'qa','build'],[7,'qa','build']]);
  assert.deepEqual(Array.from(ctx.flightSteps(timeline,'qa')),[0,1,2,4,5,7]);
  assert.equal(ctx.flightPaths(timeline,0,7,'other').length,0);
  assert.deepEqual(Array.from(ctx.flightBeats([timeline[0],event('snapshotSent','docs','build',50)],''),b=>b.last),[1]);
});
test('workstations distinguish real repair, rejection, holds and accepted-but-not-merged states',()=>{
  const one=t=>ctx.stations([{id:'bee',role:'builder',status:'done',...t}],['@plan','bee'],new Set(),false)[0];
  assert.match(one({status:'running',acceptance:{stage:'reworking'},reworkCount:1}).label,/返工.*1/);
  assert.match(one({reviewStage:'reworking',reworkCount:1,status:'starting'}).label,/返工/);
  assert.match(one({reviewStage:'passed'}).label,/待合回/);
  assert.match(one({reviewStage:'applied'}).label,/已合回/);
  assert.match(one({status:'running',reviewOf:'a',snapshot:{round:1}}).label,/复验/);
  assert.match(one({verdict:{kind:'return'}}).label,/退回/);
  assert.notEqual(one({verdictKind:'blocked'}).kind,'done');
  assert.match(one({status:'queued',waiting:{kind:'review',targets:['qa']}}).reason,/验收/);
});

test('a recorded snapshot start recovers a missing flight without rewriting history or double counting either arrival order',()=>{
  const a={id:'qa',title:'QA',reviewOf:'build',snapshotTag:'abcdef123456',reviewRound:1,status:'running'};
  const logged=event('snapshotSent','qa','build',12,{agent:a,revision:'abcdef123456'.padEnd(64,'0')});
  const start=event('start','qa',null,14,{agent:a});
  ctx.state={timeline:[event('activity','qa',null,10,{agent:{...a,status:'starting'}}),start]};
  const replay=ctx.entries();
  assert.equal(replay.length,2);assert.equal(ctx.state.timeline[1].kind,'start');
  assert.equal(ctx.flightPaths(replay,0,0).length,0);
  const recovered=ctx.flightPaths(replay,0,1);
  assert.deepEqual(Array.from(recovered,p=>[p.from,p.to,p.index]),[['build','qa',1]]);
  assert.equal(replay[1].at,start.at);assert.match(replay[1].message,/abcdef123456/);
  assert.equal(ctx.posts(replay).length,1);
  ctx.state={timeline:[logged,start]};
  assert.equal(ctx.flightPaths(ctx.entries(),0,1).length,1);
  assert.equal(ctx.entries()[1].kind,'start');
  for(const absent of ['reviewOf','snapshotTag']){
    ctx.state={timeline:[{...start,agent:{...a,[absent]:undefined}}]};
    assert.equal(ctx.flightPaths(ctx.entries(),0,0).length,0);
  }
});

test('both finished writers count as waiting while six snapshot rechecks are running',()=>{
  const writers=['ship','store'].map(id=>({id,role:'builder',status:'done',reviewStage:'reworking',reworkCount:1}));
  const checks=writers.flatMap(w=>[0,1,2].map(i=>({id:w.id+i,reviewOf:w.id,reviewRound:1,role:'verifier',status:'running'})));
  const participants=[...writers,...checks];
  const stations=ctx.stations(participants,['@plan',...participants.map(t=>t.id)],new Set(),false);
  assert.equal(stations.filter(t=>t.active).length,6);
  assert.equal(stations.filter(t=>t.kind==='queued'&&t.label==='等复验').length,2);
  assert.equal(stations.filter(t=>t.kind==='done').length,0);
  writers[0].reviewStage='passed';
  const done=ctx.stations(participants,['@plan',...participants.map(t=>t.id)],new Set(),false);
  assert.equal(done[0].kind,'done');assert.equal(done[0].label,'待合回');
});
