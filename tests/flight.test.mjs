import {projectReviews} from '../skills/codex-swarm/scripts/review-state.js';
const projected=tasks=>projectReviews({tasks}).tasks;
import {test} from 'node:test';
import {hive} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
const ctx=hive({Blob,atob});
const event=(kind,id,from,at,extra={})=>({kind,agent:{id,title:id,status:'running'},from,at,...extra});
test('multiple new handoffs survive a single poll; replies fly back, not to the author',()=>{
  const events=[event('mailQueued','b','a',0,{mailId:'1'}),event('handoff','d','c',11),
    event('mailRead','b','a',150,{mailId:'1'}),event('mailReply','b',null,400,{mailId:'1'}),event('activity','a',null,600)];
  const flights=ctx.flightPaths?.(events,0,4)??[];
  assert.deepEqual(Array.from(flights,x=>[x.from,x.to,x.index]),[['c','d',1],['a','b',2],['b','a',3]]);
  assert.equal(ctx.flightPaths(events,0,1,'a').length,0);
  assert.equal(ctx.flightPaths(events,2,2).length,1);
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
    assert.match(ctx.waitInfo(t,ctx.memberView([t]),false).text,new RegExp(word));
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
  const one=t=>ctx.stations(projected([{id:'bee',role:'builder',status:'done',...t}]),['@plan','bee'],new Set(),false)[0];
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
  const stations=ctx.stations(projected(participants),['@plan',...participants.map(t=>t.id)],new Set(),false);
  assert.equal(stations.filter(t=>t.active).length,6);
  assert.equal(stations.filter(t=>t.kind==='queued'&&t.label==='等复验').length,2);
  assert.equal(stations.filter(t=>t.kind==='done').length,0);
  writers[0].reviewStage='passed';
  const done=ctx.stations(projected(participants),['@plan',...participants.map(t=>t.id)],new Set(),false);
  assert.equal(done[0].kind,'done');assert.equal(done[0].label,'待合回');
});

test('motion distinguishes sleep, work, waiting and attention without changing the run',()=>{
  for(const [kind,pose] of Object.entries({done:'sleep',stopped:'sleep',queued:'wait',partial:'wait',failed:'alert',blocked:'alert',busy:'work'})){
    assert.equal(ctx.beePose(Object.freeze({kind,active:kind==='busy'})),pose);
  }
  assert.equal(ctx.beePose({kind:'busy',active:true,stalled:true}),'alert');
  assert.equal(ctx.beePose({kind:'busy',active:true,stage:'reworking'}),'work');
});
test('pixel courier keeps opposite paths distinct and totals tied to recorded posts',()=>{
  const {deliveryRoute,deliveryLinks,memberLayout,posts}=hive({state:{messages:[]}});
  for(const [a,b] of [[[20,50],[20,150]],[[60,150],[230,150]],[[100,20],[290,140]]]){
    const point=deliveryRoute(a,b);
    assert.deepEqual(Array.from(point(0)),a);
    assert.deepEqual(Array.from(point(1)),b);
    assert.notDeepEqual(Array.from(point(.5)),Array.from(deliveryRoute(b,a)(.5)));
  }
  const layout=memberLayout(['@plan','a','b'],360),people=new Set(['a','b']);
  const timeline=[event('handoff','b','a',1),event('mailQueued','a','b',2),event('handoff','b','a',3),event('activity','b',null,4)];
  const paths=(mode,n)=>Array.from(deliveryLinks(posts(timeline.slice(0,n)),mode,layout,people),l=>[l.from,l.to,l.count,l.index]);
  assert.deepEqual(paths('flow',1),[['a','b',1,0]]);
  assert.deepEqual(paths('mention',1),[]);
  assert.deepEqual(paths('mention',4),[['b','a',1,-1]]);
  assert.deepEqual(paths('flow',4),[['a','b',2,2]]);
  people.delete('a');assert.deepEqual(paths('flow',4),[]);
});

test('24-worker fanout preserves every delivery with at most four simultaneously airborne',()=>{
  const events=Array.from({length:24},(_,i)=>event('assign','bee'+i,'@plan',i));
  const beats=ctx.flightBeats(events,''),paths=[];
  assert.equal(beats.length,6);
  assert.deepEqual(Array.from(beats,b=>b.last-b.first+1),Array(6).fill(4));
  for(const route of ctx.flightPaths(events,0,23))ctx.queueFlight(paths,route,0,640);
  assert.equal(paths.length,24);
  for(const {start} of paths)assert.ok(paths.filter(p=>p.start<=start&&start<p.start+p.duration).length<=4);
});
test('lane pagination, member filter and narrow geometry keep directions, times and counts',()=>{
  const links=Array.from({length:48},(_,index)=>({index,count:index+1,from:'a'+index,to:'b'+index}));
  links[3].from='b4';
  for(const w of [276,390,960]){
    const seen=[];
    for(let i=0;i<10;i++){
      const {page,pages,visible}=ctx.routeRows(links,w,'',i);
      assert.equal(i,page);assert.equal(pages,10);
      for(const l of visible){
        const {left,right,card,y}=l.lane;
        assert.ok(left>=card/2&&right+card/2<=w);
        assert.ok(l.point(0)[0]>=left+card/2&&l.point(1)[0]<=right-card/2);
        assert.equal(l.point(.5)[1],y);
        seen.push(l.index);
      }
    }
    assert.equal(new Set(seen).size,48);assert.equal(seen.length,48);
    const filtered=ctx.routeRows(links,w,'b4',8);
    assert.equal(filtered.page,0);
    assert.deepEqual(Array.from(filtered.visible,l=>[l.index,l.count]),[[4,5],[3,4]]);
  }
  const members=new Map([['a',{}],['b',{}],['c',{}]]);
  const layout={coords:new Map([['a',[0,50]],['b',[500,50]],['c',[250,50]]])};
  const link={from:'a',to:'b',point:t=>[500*t,50]};
  assert.equal(ctx.crowdedRoutes([link],layout,members,900),true);
  members.delete('c');assert.equal(ctx.crowdedRoutes([link],layout,members,900),false);
});

test('only executing members count, including independent mail turns but not inline notifications or stale work',()=>{
  const bees=['@plan','api','qa','ui','start','mail','stuck','idle','stop','waiting'].map((id,i)=>({
    id,status:['running','running','running','running','starting','done','done','done','stopping','queued'][i],
    stalled:id==='ui',waiting:id==='qa'?{kind:'approval'}:undefined
  }));
  const ids=bees.map(t=>t.id),messages=[
    {to:'mail',status:'delivering'},{to:'stuck',status:'delivering',stalled:true},
    {to:'idle',status:'delivering',inline:true},{to:'api',status:'delivering',inline:true}
  ];
  const show=offline=>ctx.liveStations(bees,ids,{messages,paused:true,connection:'ready'},offline);
  const live=show(false);
  assert.deepEqual(Array.from(live.filter(b=>b.active),b=>b.id),['@plan','api','mail']);
  assert.equal(live[2].label,'等审批');
  assert.equal(live[4].kind,'starting');
  assert.equal(live[5].label,'回信中');
  assert.equal(live[6].stalled,true);
  assert.equal(show(true).some(b=>b.active),false);
  assert.equal(ctx.liveStations(bees,ids,{connection:'idle'}).some(b=>b.active),false);
});

test('both maps can pause on start, approval transitions and reading a new letter',()=>{
  const events=['start','activity','activity','activity','activity','mailRead','mailReply'].map((kind,i)=>
    event(kind,'a',null,i,{agent:{id:'a',status:'running',awaitingApproval:i===2||i===3},mailId:'m'}));
  assert.deepEqual(Array.from(ctx.replaySteps(events)),[0,2,4,5,6]);
  assert.deepEqual(Array.from(ctx.flightSteps(events)),[0,2,4,5,6]);
  assert.equal(ctx.replyIds([{...events[5],inline:true}],0).size,0);
});

test('live route batches retain each event across redraws, repeated pairs and later arrivals',()=>{
  const {routeFlights}=ctx;
  const edge=(from,...indices)=>({from,to:'qa',indices});
  const links=[edge('b',4),edge('a',1,3,5),edge('c',6),edge('d',7)];
  const one=routeFlights([],links,2,1000);
  assert.deepEqual(Array.from(one,f=>f.index),[3,4,5,6,7]);
  assert.ok(one[2].start-one[0].start>=350);
  const moved=[edge('c',6,8),edge('b',4),edge('a',1,3,5),edge('d',7)];
  const two=routeFlights(one,moved,7,1400);
  assert.deepEqual(Array.from(two,f=>f.index),[3,4,5,6,7,8]);
  assert.equal(two[0].link,moved[2]);
  assert.equal(two[0].start,one[0].start);
  assert.equal(routeFlights(two,[],8,1450).length,0);
  assert.equal(routeFlights(two,moved,8,10000).length,0);
});

test('ring keeps members distinct, queen on top and links clear of their endpoints',()=>{
  for(const w of [296,375,520,720,920,1180])for(let n=1;n<=21;n++){
    const ids=['@plan',...Array.from({length:n-1},(_,i)=>'w'+i)];
    const {coords,card,height}=ctx.ringLayout(ids,w);
    assert.equal(coords.size,n);
    const points=[...coords.values()];
    assert.equal(points[0][0],w/2);
    for(const [i,[x,y]] of points.entries()){
      assert.ok(x>=card/2&&x<=w-card/2&&y>=32&&y+24<=height);
      for(const [u,v] of points.slice(i+1)){
        assert.ok(Math.abs(x-u)>=card+5||Math.abs(y-v)>=58,'overlap '+[w,n,i,x,y,u,v,card]);
        const point=ctx.ringRoute([x,y],[u,v],{card,height,w},true);
        for(const [t,a,b] of [[0,x,y],[1,u,v]]){
          const [px,py]=point(t);
          assert.ok(Math.abs(px-a)>=card/2||Math.abs(py-b)>=19);
        }
      }
    }
  }
});

test('different senders stagger at the same recipient even across polls, without blocking other recipients',()=>{
  const edge=(from,to,index)=>({from,to,indices:[index]});
  const links=[edge('a','qa',1),edge('b','qa',2),edge('c','qa',3),edge('d','other',4)];
  const first=ctx.routeFlights([],links,0,1000);
  const next=ctx.routeFlights(first,[...links.map(l=>({...l})),edge('e','qa',5)],4,1100);
  const starts=next.filter(f=>f.link.to==='qa').map(f=>f.start);
  assert.equal(starts.length,4);
  for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=630);
  assert.ok(next[3].start<starts[1]);
  assert.deepEqual(Array.from(next.slice(0,4),f=>f.start),Array.from(first,f=>f.start));
});

test('history recedes on busy rings while deliberate focus and active flights remain legible',()=>{
  const ring={ring:true};
  assert.ok(ctx.routeOpacity(ring,36,{})<ctx.routeOpacity(ring,3,{}));
  assert.ok(ctx.routeOpacity(ring,36,{busy:true})<ctx.routeOpacity(ring,36,{}));
  assert.equal(ctx.routeOpacity(ring,36,{busy:true,highlight:true}),1);
  assert.equal(ctx.routeOpacity(ring,36,{busy:true,focus:true,focused:true}),1);
  assert.equal(ctx.routeOpacity({lane:true},36,{busy:true}),1);
});

test('mentions count posts immediately but only fly once at confirmed delivery in timeline order',()=>{
  const c=hive({state:{messages:[{id:'x',status:'handled'}]}});
  const layout=c.memberLayout(['a','b'],500),people=new Set(['a','b']);
  const e=(kind,id)=>event(kind,'b','a',1,{mailId:id});
  const data=[e('mailQueued','x'),e('mailQueued','y'),e('mailQueued','z'),e('mailFailed','z'),
    e('mailRead','y'),e('mailRead','x'),e('mailRead','x')];
  const links=n=>c.deliveryLinks(c.posts(data.slice(0,n)),'mention',layout,people);
  assert.equal(links(4)[0].count,3);
  assert.equal(links(4)[0].index,-1);
  assert.equal(c.routeFlights([],links(4),-1,0).length,0);
  assert.equal(links(5)[0].index,4);
  assert.equal(links(7)[0].count,3);
  assert.deepEqual(Array.from(c.routeFlights([],links(7),3,0),f=>f.index),[4,5]);
  assert.equal(c.routeFlights([],links(7),5,0).length,0);
  assert.deepEqual(Array.from(c.flightPaths(data,0,6),f=>f.index),[4,5]);
  assert.equal(c.posts(data).length,4);
});

test('approved read-only members never promise a pending merge in live or replay',()=>{
  const a={id:'a',title:'Reader',role:'scout',workspace:'read-only',assignment:'worker',status:'done',dependencies:[]};
  for(const status of [{acceptance:{stage:'passed'}},{reviewStage:'passed'}]){
    for(const workspace of ['read-only','worktree']){
      const rows=ctx.stations([{...a,workspace,...status}],['a'],new Set(),false);
      assert.equal(rows[0].label,workspace==='read-only'?'已验收':'待合回');
    }
  }
});
