'use strict';
// A route needs two known endpoints. A reply uses the original letter's sender.
// Never infer a delivery from a dependency, @mention or queued worker alone.
function flightPaths(events,first,last,focus=''){
  const senders=new Map(),received=new Set(),paths=[];
  for(let i=0;i<=last&&i<events.length;i++){
    const {kind,agent,mailId,from}=events[i];
    if(mailId&&from&&(kind==='mailQueued'||kind==='mailRead'))senders.set(mailId,from);
    if(kind==='mailRead'&&mailId){
      if(received.has(mailId))continue;
      received.add(mailId);
    }
    if(i<first)continue;
    let a=from,b=agent.id;
    if(kind==='mailReply'){a=agent.id;b=senders.get(mailId);}
    else if(!['assign','handoff','mailRead','snapshotSent','reviewPassed','reviewReturned','reviewBlocked'].includes(kind))continue;
    if(!a||!b||a===b||a==='@user'||b==='@user'||focus&&a!==focus&&b!==focus)continue;
    paths.push({from:a,to:b,index:i,kind});
  }
  return paths;
}
function flightSteps(events,focus=''){
  const routes=new Set(focus?flightPaths(events,0,events.length-1,focus).map(p=>p.index):[]);
  const steps=[],all=[],waiting=new Set();
  for(const [i,e] of events.entries()){
    if(focus&&e.agent.id!==focus&&!routes.has(i)&&e.from!==focus)continue;
    all.push(i);
    const approval=!!e.agent.awaitingApproval;
    const changed=waiting.has(e.agent.id)!==approval;
    if(approval)waiting.add(e.agent.id);else waiting.delete(e.agent.id);
    if(changed||!['activity','snapshot'].includes(e.kind))steps.push(i);
  }
  return steps.length?steps:all;
}
function flightCaption(events,index,focus){
  if(!focus)return events[index];
  return events[flightSteps(events.slice(0,index+1),focus).at(-1)];
}
// Keep bursts legible in both the live animation and the replay, without losing events.
const flightGroup=4;
function queueFlight(paths,route,now,duration){
  const prev=paths.at(-1),slot=paths.at(-flightGroup);
  const start=Math.max(now,prev?prev.start+65:now,slot?slot.start+slot.duration:now);
  paths.push({...route,start,duration});
}
function flightBeats(events,focus){
  const beats=[];
  for(const i of flightSteps(events,focus)){
    const prev=beats.at(-1),e=events[i];
    if(!focus&&prev&&i-prev.first<flightGroup&&['assign','handoff','snapshotSent','start','mailQueued','mailRead','mailReply'].includes(e.kind)
      &&e.kind===events[prev.first].kind&&e.at-events[prev.first].at<=300)prev.last=i;
    else beats.push({first:i,last:i});
  }
  return beats;
}
function flightLayout(ids,w,teamSize=Infinity){
  const cols=Math.min(w<452?3:w<600?4:5,Math.max(1,teamSize));
  const width=Math.min(w/cols,235),height=width<121?115:134;
  const coords=new Map([['@plan',{x:w/2,y:56,width:Math.min(w,190),height:112}]]);
  const workers=ids.filter(id=>id!=='@plan');
  workers.forEach((id,n)=>coords.set(id,{x:(w-width*cols)/2+width*(n%cols+.5),y:112+height*(Math.floor(n/cols)+.5),width,height}));
  return {coords,w,height:116+Math.max(1,Math.ceil(workers.length/cols))*height,unit:Math.min(1.34,width/101)};
}

let flightArt;
function loadFlightArt(){
  return flightArt??=Promise.all([...Object.keys(ROLES),'meadow'].map(async name=>{
    const image=portrait(name);
    await image.decode();
    return [name,image];
  })).then(Object.fromEntries).catch(error=>{flightArt=undefined;throw error});
}
function replyIds(events,last){
  const letters=new Map();
  for(let i=0;i<=last;i++){
    const e=events[i];
    if(e.kind==='mailRead'&&!e.inline)letters.set(e.mailId,e.agent.id);
    if(['mailReply','mailFailed','mailUnconfirmed'].includes(e.kind))letters.delete(e.mailId);
  }
  return new Set(letters.values());
}
// A message injected into a running turn isn't another worker or a separate reply.
function liveStations(bees,ids,run,offline=false){
  const replies=new Set(),holds=new Map();
  for(const m of run.messages||[]){
    if(m.status!=='delivering'||m.inline)continue;
    replies.add(m.to);
    if(m.stalled||m.stopRequested)holds.set(m.to,m.stopRequested?'stopping':'stalled');
  }
  for(const a of run.approvals||[])holds.set(a.member,'approval');
  return stations(bees,ids,replies,run.paused,holds,offline||run.connection!=='ready');
}
function currentStations(bees){
  const ids=currentRoster();
  return cursor===null?liveStations(bees,ids,state,!!$('connection').dataset.offline)
    :stations(bees,ids,replyIds(entries(),frame()),false);
}
const holdLabels={unknown:'状态待确认',stalled:'疑似停滞',approval:'等审批',stopping:'正在停止',starting:'启动中'};
function stations(bees,ids,replying,paused,holds=new Map(),unconfirmed=false){
  const roster=memberView(bees);
  const reasons={busy:'等通信',review:'等验收',paused:'已暂停',task:'等上游',blocked:'受阻',limit:'等并发',budget:'等预算',mail:'等回信',rate:'限流',workspace:'等写入'};
  return bees.map(t=>{
    const role=roleOf(t),status=roster.status.get(t.id),n=ids.indexOf(t.id);
    const reply=replying.has(t.id);
    const approval=t.awaitingApproval||t.waiting?.kind==='approval';
    const hold=unconfirmed&&(reply||t.stalled||holds.has(t.id)||['running','starting','stopping'].includes(status))?'unknown':
      holds.get(t.id)||(approval?'approval':t.stalled?'stalled':['starting','stopping'].includes(status)?status:null);
    const active=!hold&&(status==='running'||reply);
    const wait=waitInfo(t,roster,paused);
    const stage=t.acceptance?.stage||t.reviewStage,verdict=t.verdict?.kind||t.verdictKind;
    const working=t.reviewOf?((t.snapshot?.round||t.reviewRound)?'复验中':'验收中'):
      stage==='reworking'?'返工 · '+t.reworkCount:role==='queen'?'分工中':ROLES[role][1];
    const outcome=({checking:'等验收',passed:t.workspace==='read-only'?'已验收':'待合回',applied:'已合回',blocked:'需处理',reworking:'等复验'})[stage];
    const label=hold?(hold==='starting'&&stage==='reworking'?'返工启动中':holdLabels[hold]):reply?'回信中':active?working:
      status==='done'&&outcome||reasons[wait?.kind]|| (status==='queued'?'待启动':statuses[status]||status);
    const held=stage==='blocked'||status==='reviewBlocked'||status==='returned';
    // A writer's turn can end while its repair still awaits group review.
    const awaiting=status==='done'&&['checking','reworking'].includes(stage);
    const kind=hold||(active?'busy':held?'blocked':awaiting?'queued':TONE[status]==='done'?'done':status);
    return {id:t.id,n,role,title:t.title,active,label,kind,hold,stalled:hold==='stalled',reason:wait?.text,stage,verdict,reviewOf:t.reviewOf};
  });
}
function shortText(ctx,str,max){
  const text=String(str||'').replace(/\s+/g,' ').trim();
  if(ctx.measureText(text).width<=max)return text;
  let out='';
  for(const c of text){
    if(ctx.measureText(out+c+'…').width>max)break;
    out+=c;
  }
  return out+'…';
}

// Pose is cosmetic. Never change task state or infer new traffic from it.
function beePose(bee){
  if(bee.stalled||['failed','blocked','returned','reviewBlocked'].includes(bee.kind))return 'alert';
  if(bee.active)return 'work';
  if(['done','stopped'].includes(bee.kind))return 'sleep';
  return 'wait';
}

// Shared pixel-art renderer. Each moving envelope owns its own progress [0,1].
function paintFlight(ctx,art,layout,bees,paths,clock,focus,still=false,captions){
  const {w,height:h,unit}=layout,scale=unit*.695,tau=Math.PI*2;
  const mix=(a,b,p)=>a+(b-a)*p,wave=p=>Math.sin(tau*p),peak=p=>Math.sin(Math.PI*Math.max(0,Math.min(1,p)));
  const gold='#ffdc80',cream='#fff2cf',tones=[gold,'#97e4ff','#ffcc7c','#b9ef99'];

  function rect(x,y,b,d,c){ctx.fillStyle=c;ctx.fillRect(x,y,b,d)}
  function ellipse(x,y,rx,ry,c){
    ctx.fillStyle=c;ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,tau);ctx.fill();
  }
  function glow(x,y,r,c,intensity=1){
    if(intensity<=0)return;
    ctx.save();ctx.globalAlpha*=intensity;
    const grad=ctx.createRadialGradient(x,y,0,x,y,r);
    grad.addColorStop(0,c);grad.addColorStop(1,'transparent');
    rect(x-r,y-r,2*r,2*r,grad);ctx.restore();
  }
  function sparkle(x,y,r,c){
    const u=Math.max(.8,r/3);
    rect(x-u/2,y-r,u,2*r,c);rect(x-r,y-u/2,2*r,u,c);rect(x-u,y-u,2*u,2*u,cream);
  }
  function at(x,y,a=1,rot=0){ctx.save();ctx.translate(x,y);ctx.rotate(rot);ctx.scale(a,a)}
  function box(x,y,b,d,r,fill,stroke){
    ctx.beginPath();ctx.roundRect(x,y,b,d,r);ctx.fillStyle=fill;ctx.fill();
    if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=1.2;ctx.stroke()}
  }
  function leaf(x,y,c){
    rect(x,y,3,1,c);rect(x+1,y+1,3,1,c);rect(x+2,y+2,3,1,c);
  }
  function grass(x,y,flip,bloom){
    at(x,y,1);ctx.scale(flip,1);
    rect(0,-6,1,7,'#467e4a');rect(1,-8,1,4,'#679553');leaf(-4,-4,'#82ad52');
    rect(1,-3,2,2,'#3b9858');rect(3,-4,2,2,'#78b870');
    if(bloom){
      rect(0,-10,3,5,bloom);rect(-1,-9,5,3,bloom);rect(1,-8,1,1,'#fff09c');
    }
    ctx.restore();
  }
  function plank(x,y,width,height){
    rect(x,y,width,height,'#271b23');
    rect(x+1,y+1,width-2,height-2,'#794328');
    rect(x+1,y+1,width-2,1,'#f5bc6a');rect(x+1,y+2,width-2,1,'#bd733f');
    rect(x+2,y+height-2,width-5,1,'#4e2a24');
    for(let i=5;i<width-5;i+=21)rect(x+i,y+3,4,1,'#965539');
  }
  function book(x,y,c){
    rect(x,y,13,4,'#271a22');rect(x+1,y+1,11,2,c);
    rect(x+3,y+1,8,1,'#f6d397');
  }
  function tick(x,y,c){
    for(let i=0;i<3;i++)rect(x+i,y+i,2,2,c);
    for(let i=0;i<6;i++)rect(x+3+i,y+2-i,2,2,c);
  }
  function scroll(x,y,lines,checked=0){
    at(x,y,1);
    rect(-9,-19,18,21,'#352230');rect(-8,-18,16,19,'#c37943');
    rect(-7,-17,14,17,'#ffe6ac');rect(-6,-16,12,14,'#fff3cf');
    rect(-10,-20,20,4,'#4d2a24');rect(-9,-19,18,2,'#e99a54');rect(-8,-19,15,1,'#ffdf88');
    for(let j=0;j<3;j++){
      const z=-13+4*j;
      if(j<lines){
        rect(-5,z,2,2,j<checked?'#338254':'#dc9847');
        rect(-2,z,7-j,1,'#895643');
        if(j<checked){rect(-5,z-1,2,1,'#397451');rect(-4,z-2,2,1,'#397451')}
      }
    }
    ctx.restore();
  }
  function wingCycle(sprite,idx,flutter,slow){
    const mask=[
      [[6,24],[15,22],[18,18],[24,19],[28,25],[27,30],[23,33],[22,37],[12,40],[5,34]],
      [[0,16],[9,16],[12,11],[18,12],[23,17],[20,26],[19,32],[14,36],[2,32]],
      [[0,15],[9,15],[13,10],[20,12],[23,16],[21,24],[20,31],[18,35],[10,36],[0,34]],
      [[1,16],[10,16],[12,10],[21,10],[23,14],[18,20],[17,25],[22,28],[20,33],[13,35],[4,33],[0,26]]
    ][idx];
    const hinge=[[25,33],[19,29],[20,30],[20,29]][idx];
    const [x,y]=hinge;
    function trace(){
      ctx.moveTo(mask[0][0],mask[0][1]);
      for(const point of mask.slice(1))ctx.lineTo(point[0],point[1]);
      ctx.closePath();
    }
    if(flutter>0){
      ctx.save();ctx.beginPath();ctx.rect(0,0,70,64);trace();ctx.clip('evenodd');
      ctx.drawImage(sprite,0,0);ctx.restore();
      const beat=wave(clock*(slow?1.65:4.5)+idx*.23);
      const angle=.40*beat*flutter;
      const extent=.87+beat*.21;
      ctx.save();ctx.translate(x,y);ctx.rotate(angle);ctx.scale(1+flutter*.18,mix(1,extent,flutter));ctx.translate(-x,-y);
      ctx.beginPath();trace();ctx.clip();ctx.drawImage(sprite,0,0);ctx.restore();
    }else ctx.drawImage(sprite,0,0);
  }
  function paper(x,y,type,s,angle){
    at(x,y,s,angle);glow(0,0,26,'#ffce547d');
    if(type==='card'){scroll(0,10,3)}
    else if(type==='snapshotSent'){
      // Open folder with two pages of code.
      rect(-13,-7,26,17,'#142637');rect(-12,-10,12,5,'#142637');
      rect(-11,-9,10,5,'#68ccff');rect(-12,-6,24,15,'#368ac1');
      rect(-8,-11,13,13,'#fff6ce');rect(-4,-13,13,14,'#c4edff');
      for(let i=0;i<3;i++)rect(-2,-11+i*3,[8,5,7][i],1,'#386791');
      rect(-12,-2,24,11,'#7cddff');rect(-12,-2,24,2,'#d0f8ff');
      for(const side of [-1,1])for(let i=0;i<3;i++){
        rect(side*(4+i)-1,1+i,2,2,'#195178');rect(side*(6-i)-1,3+i,2,2,'#195178');
      }
    }else if(type.startsWith('review')){
      const pass=type==='reviewPassed',back=type==='reviewReturned';
      const color=pass?'#4ace90':back?'#ff735f':'#ffc353';
      rect(-10,-8,20,16,'#302232');rect(-8,-10,16,20,'#302232');
      rect(-9,-7,18,14,color);rect(-7,-9,14,18,color);rect(-7,-7,14,14,cream);
      if(pass)tick(-5,0,'#18643e');
      else if(back)for(let i=0;i<9;i++){
        rect(i-5,i-5,3,3,'#bb3539');rect(3-i,i-5,3,3,'#bb3539');
      }else{rect(-1,-5,3,6,'#783e22');rect(-1,3,3,2,'#783e22');}
    }else{
      const isResponse=type==='ok',face=isResponse?'#ccffd0':'#ffedb8',edge=isResponse?'#4aa474':'#dd823c';
      rect(-11,-6,22,14,'#39212a');rect(-10,-7,20,16,'#39212a');
      rect(-10,-5,20,12,edge);rect(-9,-6,18,13,face);rect(-9,6,18,1,edge);
      for(let i=0;i<10;i++){
        const py=-5+Math.floor(i*.7);
        rect(-10+i,py,2,2,edge);rect(8-i,py,2,2,edge);
      }
      if(isResponse)tick(-5,0,'#20714f');
      else{rect(-2,0,4,4,'#b44128');rect(-1,0,2,2,'#ff8a40')}
    }
    ctx.restore();
  }
  function mood(pose,phase,role,face){
    if(pose==='sleep'){
      // A little night mask sits on the face in sprite coordinates.
      const y=role==='queen'?32:role==='builder'?30:26;
      at(43,y,1);
      rect(-12,-4,23,9,'#342138');rect(-10,-5,19,11,'#342138');
      rect(-10,-4,19,8,'#665489');rect(-11,-3,21,6,'#554378');
      for(const x of [-8,1]){
        rect(x,0,6,2,'#ffefce');rect(x-1,-1,2,2,'#ffefce');rect(x+5,-1,2,2,'#ffefce');
      }
      ctx.restore();
      for(let j=0;j<2;j++){
        const q=(phase*.43+j*.5)%1;
        at(60+wave(q)*3,14-q*21,.7+q*.65);
        if(face<0){ctx.translate(8,0);ctx.scale(-1,1);}
        ctx.globalAlpha*=peak(q)**.5;
        rect(-1,-1,10,3,'#102539');rect(-1,6,10,3,'#102539');
        rect(0,0,8,2,cream);rect(0,6,8,2,cream);
        for(let k=0;k<4;k++)rect(5-k*1.4,1+k*1.5,2.5,2,'#cbe9ff');
        ctx.restore();
      }
    }else if(pose==='wait'){
      const q=(phase*.42)%1,sand=Math.min(1,q/.8);
      at(60,12,1,Math.PI*Math.max(0,(q-.8)*5));
      for(let j=0;j<6;j++){
        const r=6-j;
        for(const side of [-1,1]){
          rect(-r,side*(6-j),2*r,1,'#b2f3ff');
          if(side<0?j>sand*6:j<sand*6)rect(1-r,side*(6-j),2*r-2,1,'#e99428');
        }
      }
      for(const dy of [-9,7]){rect(-8,dy,16,3,'#452e28');rect(-7,dy,14,1,gold)}
      rect(-1,-1,2,2+Math.floor(phase*12)%4,gold);
      ctx.restore();
    }else if(pose==='alert'){
      at(60,10+wave(phase*.7)*2);
      rect(-6,-8,12,16,'#492331');rect(-8,-6,16,12,'#492331');
      rect(-5,-7,10,14,'#ff8956');rect(-7,-5,14,10,'#ff8956');
      rect(-1,-5,3,6,'#492331');rect(-1,3,3,2,'#492331');ctx.restore();
    }
  }
  function bench(i,x,y,bee,flip){
    const done=bee.kind==='done', busy=beePose(bee)==='work';
    at(x,y,unit);ctx.scale(flip,1);
    ellipse(0,10,40,5,'#041a23af');
    grass(-28,11,-1,tones[i]);grass(28,12,1,bee.n%2?'#ef9ba1':'#ffd366');
    for(const xx of [-20,15]){rect(xx,2,5,9,'#291822');rect(xx+1,3,3,7,'#875133');rect(xx+1,4,1,5,'#cf8450')}
    plank(-24,0,48,6);plank(-27,-3,54,6);
    const j=Math.floor(clock*1.85+bee.n*.543)%4;
    if(bee.stage==='reworking'&&busy){
      // The repair bench pulses in time with the builder's tapping motion.
      const q=(clock*.93+bee.n*.381)%1,down=peak((q-.25)/.44)**2;
      rect(10,-8,15,5,'#214b62');rect(11,-9,13,3,'#75def4');rect(6,-5,7,2,'#db8e4c');
      at(12,-9,1,-.95+down*1.25);rect(0,-13,3,13,'#774122');rect(1,-12,1,11,'#ffb64d');
      rect(-4,-16,12,6,'#152936');rect(-3,-15,10,4,'#96bacc');rect(-3,-15,10,1,'#fff7db');ctx.restore();
      if(down>.45)sparkle(20,-12,3+down*2,gold);
      book(-25,-7,'#bc6146');
    }else if(bee.reviewOf){
      scroll(18,-3,3,bee.verdict==='pass'?3:busy?j:0);
      book(-25,-7,'#3580aa');book(-23,-11,'#3eb79b');
      if(busy){
        const scan=-21+Math.round(10*wave(clock*.7+bee.n*.12));
        rect(10,scan,17,1,'#8afff9');glow(18,scan,12,'#a8f7ff75');
      }else if(bee.verdict)paper(20,-14,bee.verdict==='pass'?'reviewPassed':bee.verdict==='return'?'reviewReturned':'reviewBlocked',.72,0);
    }else if(i===1){
      book(-25,-7,'#336c83');book(-24,-11,'#e69f4e');
      if(bee.n%2===1)book(-26,-15,'#499282');
      rect(5,-5,19,2,'#ffd599');rect(8,-6,12,1,'#fff5cd');
      if(busy)rect(7+Math.round(6*(1+wave(clock*.95+bee.n*.21))),-8,2,3,'#a1fbff');
    }else if(i===2){
      rect(-24,-12,9,9,'#402435');rect(-23,-11,7,7,'#bc773c');
      for(let j=0;j<3;j++)rect(-23+j*3,-16-j,2,7+j,['#fa8955','#f6c568','#7adcd4'][j]);
      scroll(20,-3,busy?1+j%3:3);
      if(busy){
        at(16+4*wave(clock*1.8+bee.n),-16+(j%3)*4,1,.62);
        rect(-2,-14,4,14,'#512e22');rect(-1,-13,2,11,'#ffc144');rect(-1,-2,2,2,cream);
        ctx.restore();
      }
    }else{
      book(-25,-7,'#61884b');book(-26,-11,'#33817f');
      scroll(19,-3,3,done?3:busy?j:0);
      if(done)tick(15,-13,'#23815e');
    }
    rect(-8,2,16,4,'#36242a');rect(-6,3,12,2,done?'#9affac':busy?tones[i]:'#71614b');
    if(busy)glow(0,-1,31,'#ffcf5d40');ctx.restore();
  }


  const mark=id=>id==='@plan'?'蜂后':String(bees.find(b=>b.id===id)?.n||'').padStart(2,'0');
  const points=new Map(bees.map(b=>{
    const cell=layout.coords.get(b.id);
    return [b.id,{...cell,y:cell.y-(b.n?19:14)}];
  }));
  ctx.save();ctx.imageSmoothingEnabled=false;
  ctx.drawImage(art.meadow,0,0,w,h);
  rect(0,0,w,h,focus?'#01131c75':'#001a2630');
  for(let j=0;j<32;j++){
    const x=(j*131.3)%w,y=(j*81.7)%h;
    const py=y+wave(clock*.29+j)*4;
    rect(x,py,2,2,'#ffd47480');
    if(wave(clock*.32+j*.41)>.83)sparkle(x,py,3,gold);
  }
  const touches=new Map(),parcels=[],plates=[];
  function touch(id,pose){
    const count=(touches.get(id)?.count||0)+1;
    if(count>1)pose.label='交接 ×'+count;
    touches.set(id,{...pose,count});
  }
  for(const {from,to,kind,p} of paths){
    const a=points.get(from),b=points.get(to);
    if(!a||!b||p<0||p>1)continue;
    const vertical=Math.abs(a.x-b.x)<2;
    const side=vertical?(a.x>w/2?-1:1):Math.sign(b.x-a.x);
    const dx=side*Math.min(a.width*.29,35),rise=Math.min(a.y-14,b.y-14,37);
    const point=q=>{
      const arc=4*q*(1-q);
      return [mix(a.x+dx,b.x+(vertical?dx:-dx),q)+(vertical?side*13*arc:0),mix(a.y,b.y,q)-(vertical?0:rise*arc)];
    };
    const color=({snapshotSent:'#80ddff',reviewPassed:'#95ffc0',reviewReturned:'#ff927e',
      reviewBlocked:'#ffd566',mailReply:'#aff8ad',mailRead:'#88efff'})[kind]||gold;
    ctx.save();ctx.strokeStyle=color;ctx.lineWidth=1.8;ctx.setLineDash([3,5]);ctx.lineDashOffset=-clock*12;
    ctx.beginPath();ctx.moveTo(...point(0));
    for(let j=1;j<=32;j++)ctx.lineTo(...point(j/32));
    ctx.stroke();ctx.restore();
    const verbs=({snapshotSent:['代码给','验收'],reviewReturned:['退回','收意见'],
      reviewPassed:['通过','获通过'],reviewBlocked:['受阻','需核对']})[kind]||['交给','接收'];
    touch(from,{face:side,p,color,label:verbs[0]+' '+mark(to)});
    touch(to,{face:vertical?side:-side,p,color,label:verbs[1]+' '+mark(from),receive:true});
    parcels.push({kind,point,p,side,color});
  }
  for(const b of bees){
    const {x,y,width}=points.get(b.id),n=b.n,i=({queen:0,scout:1,builder:2,verifier:3})[b.role]??3;
    const touch=touches.get(b.id),hot=focus===b.id,pose=beePose(b),rest=pose==='sleep',busy=pose==='work';
    const face=x>w/2?-1:1,seed=n*.381,beat=wave(clock*(.66+n%4*.067)+seed);
    const sw=n?scale:.94;
    const strike=busy?peak(((clock*(i===1 ? .63:i===2 ? .93:.74)+seed)%1-.25)/.44)**2:0;
    let dx=busy?(i===1?7:3)*wave(clock*.52+seed)+face*(strike*6-3):0;
    let dy=busy?beat*3+strike*7:rest?9:6,tilt=busy ? .05*beat+strike*.17:0;
    const phase=clock+seed*4;
    if(rest){
      const breath=wave(phase*.38);
      dy=9+breath*2.6;tilt=.13+.055*breath;
    }else if(!busy){
      dx=wave(phase*.31)*4;dy=2+beat*4;tilt=.11*wave(phase*.48);
    }
    // Ease into a handoff from the current pose, then return to precisely that pose.
    const lean=touch?peak(touch.p)**2:0;
    if(touch){
      dx=mix(dx,touch.face*13,lean);
      dy=mix(dy,-10,lean);
      tilt=mix(tilt,(touch.receive?-.18:.16)*touch.face*face,lean);
    }
    ctx.save();
    if(focus&&!hot&&!touch)ctx.globalAlpha=.37;
    if(hot||touch)glow(x,y,58,(hot?gold:touch.color)+'80');
    if(n)bench(i,x,y+Math.min(26*unit,29),b,face);

    at(x+dx*sw,y+dy*sw,sw*(rest?mix(.88,1,lean):1),tilt*face);
    ctx.scale(face,1);ctx.translate(-35,-32);
    wingCycle(art[b.role],['worker','scribe'].includes(b.role)?1:i,still?0:mix(busy ? .85:rest ? .09:.45,1,lean),!busy);
    ctx.globalAlpha*=1-lean;
    mood(pose,phase,b.role,face);
    ctx.restore();
    if(strike>.6&&!touch)sparkle(x+face*17*sw,y+13*sw,3+strike*2,'#fff098');
    ctx.restore();
    // Draw labels above crossing flight paths so large fan-outs stay readable.
    plates.push(()=>{
      ctx.save();if(focus&&!hot&&!touch&&!busy)ctx.globalAlpha=.55;
      const ink=hot?'#2d2016':touch?.color||(['failed','blocked','stopped'].includes(b.kind)?'#ffad8c':rest?'#bce9af':busy?ROLES[b.role][2]:'#c2d8df');
      const cy=y+(n?width<121?54:62:48),bw=Math.min(width-5,n?142:182);
      box(x-bw/2,cy-18,bw,36,7,hot?gold:busy?'#0a483e':'#0a1d28f5',busy?'#70ffd1':hot?cream:ink+'81');
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold 12px system-ui';
      ctx.fillStyle=busy&&!hot?'#abffdc':ink;
      const caption=busy?(n?mark(b.id)+(b.id.length<=6&&bw>=120?' @'+b.id:''):'蜂后')+' · '+b.label:mark(b.id)+'  '+(touch?.label||(b.kind==='done'&&n?'✓ ':'')+b.label);
      ctx.fillText(caption,x,cy-7,bw-6);
      ctx.font='12px system-ui';ctx.fillStyle=hot?'#34251b':cream;
      ctx.fillText(captions?.get(b.id)??shortText(ctx,b.title,bw-8),x,cy+8);
      ctx.restore();
    });
  }
  for(const {point,p,side,kind,color} of parcels){
    const q=p*p*(3-2*p);
    for(let j=1;j<=6&&q>j*.021;j++){
      const [x,y]=point(q-.021*j);
      rect(x,y+wave(clock+j*.1)*2,4-j*.5,4-j*.5,color);
    }
    const [x,y]=point(q);
    glow(x,y,23,color+'88');
    const type=kind==='handoff'?'card':kind==='mailReply'?'ok':kind;
    paper(x,y,type,.9*unit,side*.25*(2*q-1));
  }
  for(const draw of plates)draw();
  ctx.restore();
}

let tracking='',scene=null;
function followBee(id){
  stopReplay();tracking=id;lastScene='';
  if(id&&cursor!==null){
    const steps=flightSteps(entries(),id);
    cursor=steps.filter(i=>i<=cursor).at(-1)??cursor;
  }
  render();
}
function stopFlight(){
  if(scene)cancelAnimationFrame(scene.raf);
  scene=null;
}
// Only the visible canvas owns a clock. A paused cursor holds the record, not the bee's breathing.
function animateScene(s,now){
  if(scene!==s||document.hidden||!stageVisible)return;
  if(!s.draw(now)||s.still)return;
  // Carry fractional intervals forward. Comparing each RAF to the last paint
  // used to skip every third vsync on a 60 Hz display, even on an idle GPU.
  const interval=1000/60;
  s.due=Math.max((s.due??now)+interval,now+interval*.5);
  const next=t=>{
    if(scene!==s)return;
    if(t+.8>=s.due)animateScene(s,t);
    else s.raf=requestAnimationFrame(next);
  };
  s.raf=requestAnimationFrame(next);
}
let stageVisible=true;
function resumeScene(){
  if(!scene?.draw)return;
  cancelAnimationFrame(scene.raf);
  scene.still=reducedMotion();scene.due=undefined;
  animateScene(scene,performance.now());
}
function drawHive(bees,beat,people=currentStations(bees)){
  const box=$('stage'),w=box.clientWidth;if(!w)return;
  const data=entries(),last=frame(),live=cursor===null,ids=currentRoster();
  const inspect=view==='overview';
  const count=ids.length-1;
  const columns=inspect&&count>5&&count<=8?4:count;
  const present=new Set(bees.map(b=>b.id));
  const layout=flightLayout(ids.filter(id=>present.has(id)),w,columns);
  box.style.height=layout.height+'px';
  const root=$('nodes'),focused=document.activeElement?.dataset?.id;root.replaceChildren();
  const select=$('follow'),options=[new Option('全部成员','')];
  for(const b of people){
    const {id}=b,{x,y,width,height}=layout.coords.get(id);
    const name=handle(id)+' · '+b.title;
    const hit=keyed(button('',()=>inspect?openDetail(id):followBee(tracking===id?'':id),'beeHit'),'bee:'+id);
    hit.dataset.id=id;hit.title=name+' · '+(b.reason||b.label);
    hit.setAttribute('aria-label',(inspect?'查看详情 ':'追踪 ')+hit.title);
    if(!inspect)hit.setAttribute('aria-pressed',String(tracking===id));
    Object.assign(hit.style,{left:x+'px',top:y+'px',width:width-4+'px',height:height-2+'px'});
    root.append(hit);
    if(id===focused)hit.focus({preventScroll:true});
    options.push(new Option((b.n?String(b.n).padStart(2,'0'):'蜂后')+' '+name,id));
  }
  select.replaceChildren(...options);select.value=tracking;
  select.onchange=()=>followBee(select.value);
  $('inspect').hidden=!tracking;$('inspect').onclick=()=>{
    const target=[...root.children].find(b=>b.dataset.id===tracking);
    target?.focus({preventScroll:true});openDetail(tracking);
  };
  const workers=people.filter(b=>b.n);
  const counts=new Map(),labels={busy:'忙碌',queued:'等待',blocked:'受阻'};
  for(const b of workers){
    const label=b.hold?b.label:labels[b.kind]||statuses[b.kind]||b.kind;
    counts.set(label,(counts.get(label)||0)+1);
  }
  $('hiveCount').textContent=['工蜂 '+workers.length,...Array.from(counts,([label,n])=>label+' '+n)].join('　');
  const trace=$('trace');trace.hidden=!tracking;trace.replaceChildren();
  const routes=flightPaths(data,0,last,tracking);
  if(tracking){
    const own=routes.filter(p=>p.from===tracking).length;
    trace.append(element('span','',handle(tracking)+'  发出 '+own+' · 收到 '+(routes.length-own)));
    for(const {from,to,index} of routes.slice(-4)){
      const item=button(handle(from)+' → '+handle(to),()=>jump(index),'chip link');
      item.title=String(data[index].message||'');trace.append(item);
    }
  }
  const online=!live||state.connection==='ready'&&!$('connection').dataset.offline;
  const prev=scene,now=performance.now(),same=prev&&prev.online===online&&prev.live===live&&prev.focus===tracking;
  const first=live?(same?prev.last+1:0):(beat?.first??last);
  const incoming=!online||prev?.online===false&&live||same&&last===prev.last?[]:routes.filter(p=>p.index>=first&&(!live||same||data[p.index].at>=Date.now()-1300));
  const duration=live?1140:stepMs*.94/playbackSpeed();
  const paths=same&&(live||last===prev.last)?prev.paths.filter(p=>p.start+p.duration>now):[];
  for(const p of incoming){
    if(live)queueFlight(paths,p,now,incoming.length>flightGroup?640:duration);
    else paths.push({...p,start:now,duration});
  }
  stopFlight();
  const s=scene={live,online,focus:tracking,last,ctx:sizeCanvas(w,layout.height),paths,still:reducedMotion()};
  loadFlightArt().then(art=>{
    if(scene!==s)return;
    // Measure labels once per layout, not on every tick.
    s.ctx.font='12px system-ui';
    const captions=new Map(people.map(b=>{
      const cell=layout.coords.get(b.id);
      return [b.id,shortText(s.ctx,b.title,Math.min(cell.width-5,b.n?142:182)-8)];
    }));
    s.draw=time=>{
      s.paths=s.paths.filter(p=>time<p.start+p.duration);
      const moving=s.paths.filter(p=>p.start<=time).map(p=>({...p,p:s.still ? .5:(time-p.start)/p.duration}));
      paintFlight(s.ctx,art,layout,people,moving,s.still?0:time/1000,s.focus,s.still,captions);
      return true;
    };
    animateScene(s,performance.now());
  }).catch(err=>problem('蜂巢绘制失败 · '+err.message));
}

// GIF89a, shared meadow/sprite palette. Index 255 marks unchanged pixels.
function flightGif(w,h){
  const table=Uint8Array.from(atob('AhUfAhojAxwlBBciBBkkBB0lBCAoBRwlBSIoBSMqBSQrBhwkBiMpBiMrBiQrBiUsBxwnBx8oByAmByUtByYtCBstCCQtCCUrCCctCCcuCCguCRwxCSgsChgjChwzCiIoCiUrCi0zCxskCyEmCyQyCygvDB8wDRwmDR4oDR43DSErDSI5DSUoDiotDycrDy4xDzM2EBskECgxESMrEhskEh8mEiNAEiY4EioyEygoFCNFFC4sFDY2FSQnFSoqFx4mFyEwFycqFzo4GCVIGSZHGS4rGh4lGjI1HCIoHChKHChLHDEsHDg0HSU+HiYoHisuHyEnHzg9Hzw1IBslIClNIDQsIRcZIiU1IysoJCxNJEI/JSMoJTcsJUFJJkI8Jx0nJzlRJ0MzKicpKkpDKys1KzovLC9RLRYTLRscLSEoLS8rLiYuL0w3L09IMSQjMS85MVZKMjUyMkhWMygzMzFOM0AxNFRQNFdKNSsqNT1HODUoOEpPOSAnOjNGOykqOzIyOzNMO0lDPDw4PRwVPjwzPj4qPywuQDIpQFY+QGpWQUkyQjRFQmVrQmxGQyIpQ1xGRFFRRS8wRTErRUgvRjssRllZRltRRyUfR0VCSS4sSTYrSTY/SXuKSjUzS0ExTFBBTGJVTHpfTlEzTzstT3tOUCoeUEY1UTYsUmNVUzs9VD0yVFdBVHloVkxHWDEjWEIxWTo+WTo+WWJKWks5WolbWz00XlVMXp9NX0oyYkY7Y2FIZDokZlM8Z0Ytal5NbJhybpSHb0IocVA3cVw+dG5Ud6qcejkefZRbfq14f1hKf2hUgEgqhVYxhXtfhcuPiHJbiWQ9jMCNjMGqjbGKjbqGkYRrkYhtknBHkn1hlksgl4ptml84mmJXoIhnpVceqntWq5t9rmUusL2HtHY2v2okv3Jiv4I9wp1Pw5ZlxLSMz5M4z7Rw0HMk0sWp16tw3oRz4MSQ6YAf6cBq7KU37Nir8tqB9ZGA9eG19pVM9uXB99B3+7U5/5N9/9yA/+KRAP8A'),x=>x.charCodeAt(0));
  const word=x=>[x&255,x>>>8],ascii=s=>[...s].map(c=>c.charCodeAt());
  const chunks=[new Uint8Array([...ascii('GIF89a'),...word(w),...word(h),247,0,0]),table,
    new Uint8Array([33,255,11,...ascii('NETSCAPE2.0'),3,1,0,0,0])];
  const lut=new Uint8Array(32768);
  for(let i=0;i<lut.length;i++){
    const r=(i>>10)*8+4,g=(i>>5&31)*8+4,b=(i&31)*8+4;
    let min=Infinity;
    for(let j=0;j<255;j++){
      const dr=r-table[j*3],dg=g-table[j*3+1],db=b-table[j*3+2];
      const score=3*dr*dr+4*dg*dg+2*db*db;
      if(score<min){min=score;lut[i]=j}
    }
  }
  const last=new Uint8Array(w*h).fill(255),dif=new Uint8Array(w*h);
  const dictionary=new Int32Array(16384),codes=new Uint16Array(16384);
  const bytes=new Uint8Array(w*h*2+1024);
  function frame(pixels,delay){
    let left=w,right=-1,top=h,bottom=-1;
    for(let y=0,i=0;y<h;y++){
      for(let x=0;x<w;x++,i++){
        const k=i*4,index=lut[((pixels[k]&248)<<7)|((pixels[k+1]&248)<<2)|(pixels[k+2]>>3)];
        if(last[i]===index){dif[i]=255;continue}
        last[i]=index;dif[i]=index;
        if(left>x)left=x;if(right<x)right=x;
        if(top>y)top=y;bottom=y;
      }
    }
    if(right<0)left=right=top=bottom=0;
    const desc=[33,249,4,5,...word(delay),255,0,44,...word(left),...word(top),...word(right-left+1),...word(bottom-top+1),0,8];
    bytes.set(desc);
    let at=desc.length,block=at++,bits=0,offset=0,width=9,next=258;
    function byte(value){
      if(at-block===256){bytes[block]=255;block=at++}
      bytes[at++]=value;
    }
    function write(code){
      bits|=code<<offset;offset+=width;
      while(offset>=8){byte(bits&255);bits>>>=8;offset-=8}
    }
    function reset(){dictionary.fill(-1);next=258;width=9}
    reset();write(256);
    let prefix=-1;
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const color=dif[y*w+x];
      if(prefix===-1){prefix=color;continue}
      const key=(prefix<<8)|color;
      let slot=(Math.imul(key,0x9e3779b1)>>>18);
      while(dictionary[slot]!==-1&&dictionary[slot]!==key)slot=(slot+1)&16383;
      if(dictionary[slot]===key){prefix=codes[slot];continue}
      write(prefix);
      if(next===1<<width&&width<12)width++;
      if(next<4096){dictionary[slot]=key;codes[slot]=next++}
      else{write(256);reset()}
      prefix=color;
    }
    write(prefix);if(next===1<<width&&width<12)width++;write(257);
    if(offset)byte(bits&255);
    bytes[block]=at-block-1;bytes[at++]=0;chunks.push(bytes.slice(0,at));
  }
  return {frame,finish(){return new Blob([...chunks,new Uint8Array([59])],{type:'image/gif'})}};
}
