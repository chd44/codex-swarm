'use strict';
const ROLES={
  queen:['蜂后','协调分工','#ffd765'],scout:['侦察蜂','调查取证','#8fe2ed'],
  builder:['工匠蜂','构建实现','#ffad71'],verifier:['校验蜂','复核验收','#9de4a0'],
  scribe:['记录蜂','整理交付','#d1a4fa'],worker:['采集蜂','执行任务','#ffc66b']
};
const roleOf=t=>t.id==='@plan'?'queen':(Object.hasOwn(ROLES,t.role)?t.role:'worker');
const kinds={removed:'移除成员',stalled:'可能停滞',workspace:'工作树',mailQueued:'工蜂寄信',mailRead:'已送达',mailReply:'工蜂回信',mailFailed:'投递失败',mailLimited:'通信已收束',assign:'派发任务',handoff:'成果交接',start:'开始工作',done:'交付完成',failed:'任务失败',stopped:'任务停止',stopping:'正在停止',activity:'工作动态',retry:'重新调度',edit:'分工调整',snapshot:'已有进度',error:'连接异常'};
const timeLabel=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const portrait=(role)=>{const img=document.createElement('img');img.src='/art/'+role+'.png';img.alt=ROLES[role][0];return img;};
let sample=null, cursor=null, playing=false, replayTimer, lastScene='', lastFlight='';
function demoMode(){return !state?.goal && !!sample;}
function entries(){return demoMode()?sample.timeline:state?.timeline||[];}
function frame(){return cursor===null?entries().length-1:Math.min(cursor,entries().length-1);}
function team(){
  if(cursor===null && !demoMode())return tasks();
  const people=new Map();
  for(const e of entries().slice(0,frame()+1))people.set(e.agent.id,e.agent);
  return [...people.values()];
}
function stopReplay(){playing=false;clearTimeout(replayTimer);}
function jump(n){stopReplay();cursor=Math.max(0,Math.min(n,entries().length-1));selected=null;render();}
function play(){
  if(playing){stopReplay();render();return;}
  if(!entries().length)return;
  if(cursor===null || cursor>=entries().length-1)cursor=0;
  selected=null;playing=true;render();schedule();
}
function schedule(){
  clearTimeout(replayTimer);
  if(!playing)return;
  replayTimer=setTimeout(()=>{
    if(cursor>=entries().length-1){stopReplay();render();return;}
    cursor++;render();schedule();
  },1550/parseFloat($('speed').value));
}
const queries={board:'',list:''};
let graphMode='flow', memberFilter='', teamFocus='@plan', expandedProgress=false;
const handle=id=>id==='@plan'?'@coordinator':'@'+id;
const addressed=e=>e.kind==='assign'||e.kind==='handoff'||e.kind==='mailQueued';
function posts(data){
  const out=[];
  data.forEach((e,i)=>{
    if(!['assign','handoff','done','mailQueued','mailReply','mailFailed','mailLimited'].includes(e.kind) || e.kind==='done' && e.agent.id==='@plan')return;
    const sender=addressed(e)&&e.from?e.from:e.agent.id;
    out.push({e,i,no:out.length+1,sender,to:addressed(e)?e.agent.id:null});
  });
  return out;
}
function mentionIds(p,ids){
  if(!['done','mailReply'].includes(p.e.kind) || typeof swarmRecipients!=='function')return [];
  return swarmRecipients(p.e.message,Array.from(ids,id=>({id})),p.sender).map(m=>m.to);
}
function edges(rows,mode){
  const recordedMail=mode==='mention' && !demoMode() && Array.isArray(state?.messages);
  const totals=new Map(), known=new Set();
  for(const p of rows){
    known.add(p.e.agent.id);known.add(p.sender);
    let dest;
    if(recordedMail)dest=p.e.kind==='mailQueued'&&p.to?[p.to]:[];
    else if(mode==='mention')dest=mentionIds(p,known);
    else dest=['assign','handoff'].includes(p.e.kind)&&p.to?[p.to]:[];
    for(const to of dest){
      if(to===p.sender)continue;
      const key=JSON.stringify([p.sender,to]),old=totals.get(key);
      totals.set(key,{from:p.sender,to,count:(old?.count||0)+1});
    }
  }
  return [...totals.values()];
}
function avatar(t){
  const a=element('span','avatar');a.style.setProperty('--tint',ROLES[roleOf(t)][2]);a.append(portrait(roleOf(t)));return a;
}
function taskBrief(t,rows){
  return t.instruction||rows.find(p=>p.e.kind==='assign'&&p.to===t.id)?.e.message||t.title;
}
function mailStatus(id){
  const mail=(state.messages||[]).find(m=>m.id===id);
  if(!mail)return '工蜂寄信';
  if(mail.status==='queued'){
    const target=tasks().find(t=>t.id===mail.to);
    return ['stopped','failed'].includes(target?.status)?'待收件人恢复':'待投递';
  }
  return ({delivering:'投递处理中',handled:'对方已处理',failed:'收件失败',superseded:'旧任务留言'})[mail.status]||mail.status;
}
function rosterRow(t,rows){
  const b=button('',()=>choose(t),'person');
  const latest=rows.filter(p=>p.sender===t.id).at(-1);
  const body=element('span','personBody'),head=element('span','rowTitle');
  head.append(element('b','',handle(t.id)),element('span','muted',t.id==='@plan'?'协调者':(t.assignment||(t.role==='verifier'?'verifier':'worker'))==='verifier'?'工作成员 · 验证员':'工作成员'));
  body.append(head,element('span','excerpt',t.title+' · '+(latest?.e.message||taskBrief(t,rows))),element('small','muted',[t.effectiveModel||t.model,t.effort].filter(Boolean).join(' · ')+'　任务'+(statuses[t.status]||t.status)+(latest?'　#'+latest.no:'')));
  if(cursor===null&&!demoMode()){const inbox=(state.messages||[]).filter(m=>m.to===t.id&&['queued','delivering'].includes(m.status));if(inbox.length)body.append(element('small','muted','收件箱 '+inbox.length+' · '+mailStatus(inbox[0].id)));}
  b.append(avatar(t),body);
  if(cursor===null&&!demoMode()){
    const running=state.messages?.find(m=>m.to===t.id&&m.status==='delivering');
    if(t.stalled||running?.stalled)body.append(element('small','err','可能停滞'));
    if(running&&!state.viewOnly){
      const row=element('div','actions');row.append(b,stopMailButton(t,running));return row;
    }
  }
  return b;
}
function drawOverview(bees,rows){
  const root=$('overview');root.replaceChildren();
  const goal=demoMode()?'选出容易观察的访花行为，安排 20 分钟活动，由验证员核对后交付活动卡。':state.goal;
  const card=element('article','goalCard');card.append(element('small','kicker','目标'),element('h2','',demoMode()?sample.title:state.title||'当前任务'),element('p','',goal||'等待你派发任务。'));root.append(card);
  const workers=bees.filter(t=>t.id!=='@plan'),done=workers.filter(t=>t.status==='done').length;
  const prog=element('details','progress');prog.open=expandedProgress;prog.ontoggle=()=>{if(prog.isConnected)expandedProgress=prog.open;};
  prog.append(element('summary','',done+' / '+workers.length+' 项任务已完成'));
  for(const t of workers)prog.append(element('p','',t.title+'　'+statuses[t.status]));root.append(prog);
  root.append(element('h3','','任务线程'));
  for(const t of workers){
    const b=button('',()=>choose(t),'thread'),h=element('span','rowTitle');
    h.append(element('i','dot '+t.status),element('b','',t.title),element('small','muted',statuses[t.status]));
    b.append(h,element('span','excerpt',taskBrief(t,rows)));root.append(b);
  }
  if(!bees.length)return;
  root.append(element('h3','','团队'));
  const focus=bees.find(t=>t.id===teamFocus)||bees[0];root.append(rosterRow(focus,rows));
  const strip=element('div','strip');
  for(const t of bees){const b=button('',()=>{teamFocus=t.id;drawOverview(bees,rows);},'mini'+(focus===t?' chosen':''));b.title=handle(t.id)+' · '+t.title;b.append(avatar(t),element('small','',handle(t.id)));strip.append(b);}
  root.append(strip);
}
function drawRecords(bees,rows){
  const root=$('records');root.replaceChildren();
  const q=(queries[view]||'').toLowerCase().trim();
  if(view==='board'){
    const byId=new Map(bees.map(t=>[t.id,t]));
    for(const p of rows){
      const ids=[p.sender,p.to,...mentionIds(p,byId.keys())].filter(Boolean);
      const labels=ids.map(handle).join(' ');
      if(memberFilter&&!ids.includes(memberFilter)||!(labels+' '+p.e.message+' '+kinds[p.e.kind]).toLowerCase().includes(q))continue;
      const item=element('article','post'),head=element('div','rowTitle');
      head.append(element('b','',handle(p.sender)),element('span','muted',p.to?'→ '+handle(p.to):''),element('small','postMeta','#'+p.no+' · '+timeLabel(p.e.at)));
      const body=element('div','personBody');body.append(head,element('small','postKind',p.e.kind==='handoff'?'调度器自动交接':p.e.kind==='assign'?'协调者派工':p.e.kind==='mailQueued'?mailStatus(p.e.mailId):p.e.kind==='done'?'成员交付':kinds[p.e.kind]),element('p','message',p.e.message));
      body.append(button('定位到回放 ↗',()=>{view='map';jump(p.i);$('graph').scrollIntoView({block:'start'});},'locate'));
      item.append(avatar(byId.get(p.sender)||p.e.agent),body);root.append(item);
    }
  }else{
    const filtered=bees.filter(t=>[handle(t.id),t.title,t.model,t.effectiveModel,statuses[t.status]].join(' ').toLowerCase().includes(q));
    for(const [label,members] of [['协调者',filtered.filter(t=>t.id==='@plan')],['工作成员',filtered.filter(t=>t.id!=='@plan')]]){
      if(members.length){root.append(element('h3','',label+'　'+members.length));members.forEach(t=>root.append(rosterRow(t,rows)));}
    }
  }
  if(!root.children.length)root.append(element('p','empty','没有匹配的记录'));
}
function hiveRender(){
  const data=entries(),i=frame(),e=data[i],bees=team(),rows=posts(data.slice(0,i+1));
  $('flag').textContent=demoMode()?'示例回放':cursor!==null?'历史回放':'Swarm';
  $('heading').textContent=demoMode()?sample.title:(state.title||state.goal||'蜂群工作台').split('\n')[0];
  $('postCount').textContent=posts(data).length;$('memberCount').textContent=demoMode()?new Set(data.map(e=>e.agent.id)).size:tasks().length;
  for(const [v,id] of [['overview','overviewTab'],['board','boardTab'],['list','listTab'],['map','mapTab']]){
    $(id).setAttribute('aria-current',String(view===v));$(id).classList.toggle('current',view===v);
  }
  $('graph').hidden=view!=='map';$('overview').hidden=view!=='overview';$('browse').hidden=!['board','list'].includes(view);
  $('who').hidden=view!=='board';$('latest').hidden=view!=='board';
  $('query').placeholder=view==='list'?'搜索成员、职责或模型':'搜索消息或 @成员';
  const opts=JSON.stringify(bees.map(t=>t.id));
  if($('who').dataset.list!==opts){
    $('who').dataset.list=opts;$('who').replaceChildren(new Option('全部成员',''),...bees.map(t=>new Option(handle(t.id),t.id)));
    $('who').value=memberFilter;if($('who').selectedIndex<0){memberFilter='';$('who').selectedIndex=0;}
  }
  const key=JSON.stringify([view,graphMode,selected,demoMode(),cursor,queries[view],memberFilter,bees.map(t=>[t.id,t.title,t.model,t.status,t.stalled]),(state.messages||[]).filter(m=>m.status==='delivering').map(m=>[m.id,m.stalled,m.stopRequested]),data.length]);
  if(key!==lastScene){
    lastScene=key;
    if(view==='overview')drawOverview(bees,rows);
    else if(view==='map'){
      $('view').classList.toggle('network',graphMode!=='hive');
      for(const [v,id] of [['flow','flowMode'],['mention','mentionMode'],['hive','hiveMode']])$(id).classList.toggle('current',graphMode===v);
      if(graphMode==='hive')drawHive(bees,e,i);else drawNetwork(bees,rows,e);
    }else drawRecords(bees,rows);
  }
  $('legend').textContent=graphMode==='hive'?'虚线表示任务依赖。':graphMode==='flow'?'箭头表示派工或成果交接，线宽和数字表示截至此刻的次数。':'箭头只统计已展示消息中对具名成员的 @提及，每条消息对同一人计一次。';
  $('eventLabel').textContent=e?(kinds[e.kind]||'动态'):'等待记录';
  $('stamp').textContent=e?(i+1)+' / '+data.length+'　'+timeLabel(e.at):'';
  $('caption').textContent=e?describe(e,bees):'任务开始后可以逐步复盘。';
  $('scrub').max=Math.max(0,data.length-1);$('scrub').value=Math.max(0,i);
  $('play').textContent=playing?'Ⅱ':'▶';$('play').ariaLabel=playing?'暂停复盘':'播放复盘';
  $('play').disabled=!data.length;$('export').disabled=!data.length||exporting;
  $('prev').disabled=i<=0;$('next').disabled=i>=data.length-1;$('scrub').disabled=!data.length;
  $('live').textContent=demoMode()?'末条':'实时';$('live').disabled=cursor===null;
}
function netLayout(n,w){
  const cols=w<480?2:Math.min(4,Math.max(2,Math.floor(w/145)));
  const pairs=Array.from({length:n},(_,i)=>{
    if(!i)return [w/2,38];
    const row=Math.floor((i-1)/cols),k=Math.min(cols,n-1-row*cols);
    return [((i-1)%cols+.5)*w/k,128+row*84];
  });
  return {pairs,h:Math.max(235,(pairs.at(-1)?.[1]||0)+48)};
}
function arrow(ctx,a,b,count,color){
  const dx=b[0]-a[0],dy=b[1]-a[1],theta=Math.atan2(dy,dx);
  const gap=Math.min(50/Math.max(.01,Math.abs(Math.cos(theta))),15/Math.max(.01,Math.abs(Math.sin(theta))));
  const x=b[0]-(gap+2)*Math.cos(theta),y=b[1]-(gap+2)*Math.sin(theta);
  ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=1.3+Math.min(5,Math.log2(count));
  ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(x,y);ctx.stroke();
  ctx.beginPath();ctx.moveTo(x,y);for(const offset of [-.48,.48])ctx.lineTo(x-8*Math.cos(theta+offset),y-8*Math.sin(theta+offset));ctx.fill();
  if(count>1){ctx.font='12px monospace';ctx.fillText(String(count),(a[0]+b[0])/2+4,(a[1]+b[1])/2-4);}
}
function drawNetwork(bees,rows,e){
  const root=$('nodes');root.replaceChildren();$('pollen').hidden=true;
  const w=$('stage').clientWidth;if(!w)return;
  const {pairs,h}=netLayout(bees.length,w);$('stage').style.height=h+'px';
  const c=$('lines'),scale=Math.min(devicePixelRatio,2);c.width=w*scale;c.height=h*scale;c.style.width=w+'px';c.style.height=h+'px';
  const ctx=c.getContext('2d');ctx.scale(scale,scale);
  const lookup=new Map();
  for(const [i,t] of bees.entries()){
    lookup.set(t.id,pairs[i]);const node=button('',()=>choose(t),'netNode'+(t.id===e?.agent.id?' hot':''));
    node.style.left=pairs[i][0]+'px';node.style.top=pairs[i][1]+'px';
    node.append(portrait(roleOf(t)),element('span','',handle(t.id).slice(1)));node.title=t.title;root.append(node);
  }
  const links=edges(rows,graphMode);
  for(const l of links){const a=lookup.get(l.from),b=lookup.get(l.to);if(a&&b)arrow(ctx,a,b,l.count,'#898b96');}
  if(!links.length)root.append(element('small','noEdges',graphMode==='mention'?'截至此刻暂无具名 @提及':'截至此刻暂无交接'));
}
function describe(e,bees){
  const name=id=>{const t=bees.find(t=>t.id===id);return t?(ROLES[roleOf(t)][0]+' · '+t.title):'蜂后';};
  if(e.kind==='mailQueued'||e.kind==='mailRead')return name(e.from)+' → '+name(e.agent.id)+'　'+e.message;
  if(e.kind==='handoff')return name(e.from)+' → '+name(e.agent.id)+'，交付上游结果。';
  return (e.kind==='assign'?'蜂后 → ':'')+name(e.agent.id)+'　'+e.message;
}
function choose(t){selected=t.id;render();$('detail').scrollIntoView({behavior:'smooth',block:'nearest'});}
function drawHive(bees,e,index){
  const root=$('nodes');root.replaceChildren();
  for(const [i,t] of bees.entries()){
    const role=roleOf(t),b=button('',()=>choose(t),'bee '+t.status+(e?.agent.id===t.id?' focal':'')+(selected===t.id?' picked':''));
    b.dataset.id=t.id;b.style.setProperty('--accent',ROLES[role][2]);b.style.setProperty('--delay',(-i*.32)+'s');
    const cell=element('span','hex'),im=portrait(role);cell.append(im);
    const marker=element('span','marker',({done:'✓',running:'•',starting:'•',failed:'!',queued:'◷',stopped:'Ⅱ'})[t.status]||'·');cell.append(marker);
    b.append(cell,element('b','beeRole',ROLES[role][0]),element('span','beeTask',t.title));
    b.title=t.title+' · '+(statuses[t.status]||t.status)+' · '+(t.effectiveModel||t.model||'');
    b.setAttribute('aria-label',ROLES[role][0]+'，'+b.title);
    root.append(b);
  }
  placeBees();
  const flightKey=[demoMode(),index,e?.at,e?.kind].join('|');
  if(lastFlight!==flightKey){lastFlight=flightKey;fly(e);}
}
function placeBees(){
  if(view!=='map')return;
  if(graphMode!=='hive'){drawNetwork(team(),posts(entries().slice(0,frame()+1)),entries()[frame()]);return;}
  const box=$('stage'),w=box.clientWidth;if(!w)return;
  const nodes=[...$('nodes').children],n=nodes.length;
  const compact=w<510;
  const cols=Math.max(2,Math.min(5,Math.floor(w/(compact?102:142))));
  let h=compact?294:315;
  const pos=[];
  if(n<=7){
    pos.push([.5,.49]);
    const ring=nodes.slice(1).length;
    const coords=ring===1?[[.78,.50]]:ring===2?[[.22,.53],[.78,.53]]:ring===3?[[.22,.29],[.78,.29],[.50,.83]]:ring===4?[[.24,.25],[.77,.25],[.77,.77],[.24,.77]]:[[.5,.16],[.78,.31],[.78,.72],[.5,.88],[.22,.72],[.22,.31]];
    if(ring>=5)h=compact?380:400;
    pos.push(...coords);
  }else{
    const rows=Math.ceil(n/cols);h=rows*127+35;
    nodes.forEach((_,i)=>pos.push([((i%cols)+.5)/cols,(Math.floor(i/cols)*127+66)/h]));
  }
  box.style.height=h+'px';
  nodes.forEach((b,i)=>{const [x,y]=pos[i];b.style.left=(x*w)+'px';b.style.top=(y*h)+'px';});
  const c=$('lines'),dpr=Math.min(devicePixelRatio,2);c.width=w*dpr;c.height=h*dpr;c.style.width=w+'px';c.style.height=h+'px';
  const ctx=c.getContext('2d');ctx.scale(dpr,dpr);
  const loc=new Map(nodes.map((b,i)=>[b.dataset.id,[pos[i][0]*w,pos[i][1]*h-15]]));
  for(const t of team()){
    if(t.id==='@plan')continue;
    const end=loc.get(t.id);if(!end)continue;
    for(const id of t.dependencies?.length?t.dependencies:['@plan']){
      const from=loc.get(id);if(!from)continue;
      ctx.strokeStyle='rgba(255,224,148,.62)';ctx.lineWidth=1.5;ctx.setLineDash([2,5]);
      ctx.beginPath();ctx.moveTo(...from);ctx.lineTo(...end);ctx.stroke();
    }
  }
}
function fly(e){
  const p=$('pollen');p.getAnimations().forEach(a=>a.cancel());p.hidden=true;
  if(!e?.from||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const ns=[...$('nodes').children],a=ns.find(n=>n.dataset.id===e.from),b=ns.find(n=>n.dataset.id===e.agent.id);
  if(!a||!b)return;
  const x=parseFloat(a.style.left),y=parseFloat(a.style.top)-18,xx=parseFloat(b.style.left),yy=parseFloat(b.style.top)-18;
  const at=(x,y)=>'translate('+x+'px,'+y+'px) translate(-50%,-50%)';
  p.hidden=false;
  const anim=p.animate([{transform:at(x,y),opacity:0},{transform:at(x*.8+xx*.2,y*.8+yy*.2-15),opacity:1,offset:.2},{transform:at(xx,yy),opacity:1}],{duration:1040/parseFloat($('speed').value),easing:'ease-in-out'});
  anim.onfinish=()=>p.hidden=true;
}
let exporting=false;
function gifData(width,height,frames){
  const parts=[], ascii=s=>Array.from(s,c=>c.charCodeAt(0)),word=n=>[n&255,n>>8];
  const header=[...ascii('GIF89a'),...word(width),...word(height),247,0,0];
  for(let i=0;i<256;i++)header.push(Math.round((i>>5)*255/7),Math.round(((i>>2)&7)*255/7),(i&3)*85);
  header.push(33,255,11,...ascii('NETSCAPE2.0'),3,1,0,0,0);parts.push(Uint8Array.from(header));
  // Reset the GIF dictionary before 9-bit codes would have to grow.
  for(const {pixels,delay} of frames){
    const bytes=[];let carry=0,bits=0,dict=new Map(),next=258,prefix;
    const emit=code=>{carry|=code<<bits;bits+=9;while(bits>=8){bytes.push(carry&255);carry>>>=8;bits-=8;}};
    emit(256);
    for(let i=0;i<pixels.length;i+=4){
      const k=(pixels[i]&224)|((pixels[i+1]&224)>>3)|(pixels[i+2]>>6);
      if(prefix===undefined){prefix=k;continue;}
      const key=prefix*256+k,found=dict.get(key);
      if(found!==undefined){prefix=found;continue;}
      emit(prefix);dict.set(key,next++);prefix=k;
      if(next===508){emit(256);dict.clear();next=258;}
    }
    emit(prefix);emit(257);if(bits)bytes.push(carry&255);
    const block=[33,249,4,0,...word(delay),0,0,44,0,0,0,0,...word(width),...word(height),0,8];
    for(let p=0;p<bytes.length;p+=255){const chunk=bytes.slice(p,p+255);block.push(chunk.length,...chunk);}
    block.push(0);parts.push(Uint8Array.from(block));
  }
  parts.push(Uint8Array.of(59));return new Blob(parts,{type:'image/gif'});
}
async function exportReplay(){
  if(exporting||!entries().length)return;
  exporting=true;$('export').disabled=true;$('export').textContent='正在导出…';
  try{
    const events=entries().slice(),mode=graphMode,title=$('heading').textContent;
    const portraits=new Map();
    await Promise.all(Object.keys(ROLES).map(async r=>{const img=portrait(r);await img.decode();portraits.set(r,img);}));
    const meadow=new Image();if(mode==='hive'){meadow.src='/art/meadow.png';await meadow.decode();}
    const w=480,h=350,canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true}),people=new Map(),parts=[];
    let first=true;
    const stride=Math.max(1,Math.ceil(events.length/100));
    for(let i=0;i<events.length;i++){
      const e=events[i];people.set(e.agent.id,e.agent);
      if(i%stride && i!==events.length-1)continue;
      const bees=[...people.values()],coord=new Map();
      const {pairs,h:layoutHeight}=netLayout(bees.length,w);
      bees.forEach((t,j)=>coord.set(t.id,[pairs[j][0],50+pairs[j][1]*Math.min(1,220/layoutHeight)]));
      if(mode==='hive' && bees.length<=7){
        bees.forEach((t,j)=>{const angle=-Math.PI/2+2*Math.PI*(j-1)/Math.max(1,bees.length-1);
          coord.set(t.id,j===0?[w/2,155]:[w/2+142*Math.cos(angle),155+77*Math.sin(angle)]);});
      }
      const links=edges(posts(events.slice(0,i+1)),mode==='mention'?'mention':'flow');
      const moving=e.from&&coord.has(e.from)&&mode!=='mention';
      for(let f=0;f<(moving?3:1);f++){
        ctx.fillStyle='#0c0c10';ctx.fillRect(0,0,w,h);ctx.fillStyle='#f1f1f3';ctx.font='bold 17px system-ui';ctx.fillText(title,14,28,w-28);
        if(mode==='hive')ctx.drawImage(meadow,0,44,w,230);
        for(const l of links){const a=coord.get(l.from),b=coord.get(l.to);if(a&&b)arrow(ctx,a,b,l.count,'#696b78');}
        for(const t of bees){
          const [x,y]=coord.get(t.id),role=roleOf(t);
          if(mode==='hive'){ctx.imageSmoothingEnabled=false;ctx.drawImage(portraits.get(role),x-24,y-30,48,44);ctx.font='12px system-ui';ctx.fillStyle='#fff5c5';ctx.textAlign='center';ctx.fillText(t.title,x,y+25,100);ctx.textAlign='left';continue;}
          ctx.fillStyle='#24242b';ctx.fillRect(x-48,y-15,96,30);ctx.imageSmoothingEnabled=false;ctx.drawImage(portraits.get(role),x-46,y-12,25,24);
          ctx.fillStyle=ROLES[role][2];ctx.font='11px system-ui';ctx.fillText(handle(t.id),x-20,y+4,64);
        }
        if(moving){const a=coord.get(e.from),b=coord.get(e.agent.id),k=(f+1)/3;ctx.fillStyle='#ffd56f';ctx.fillRect(a[0]+(b[0]-a[0])*k-3,a[1]+(b[1]-a[1])*k-3,7,6);}
        ctx.fillStyle='#bebfc8';ctx.font='13px system-ui';ctx.fillText((i+1)+' / '+events.length+'   '+timeLabel(e.at)+'   '+(kinds[e.kind]||e.kind),14,290);
        ctx.fillStyle='#eeeeef';ctx.fillText(describe(e,bees).replace(/\s+/g,' ').slice(0,65),14,320,w-28);
        const chunk=gifData(w,h,[{pixels:ctx.getImageData(0,0,w,h).data,delay:Math.round((moving?35:95)/parseFloat($('speed').value))}]);
        // Encode and discard each raw frame before composing the final stream.
        parts.push(chunk.slice(first?0:800,chunk.size-1));first=false;
      }
      if(i%4===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    const file=new Blob([...parts,Uint8Array.of(59)],{type:'image/gif'}),link=document.createElement('a');
    link.href=URL.createObjectURL(file);link.download='Swarm-任务复盘.gif';document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);toast('已导出'+(stride>1?'摘要':'')+'回放');
  } finally{exporting=false;$('export').textContent='↓ 导出 GIF';render();}
}
