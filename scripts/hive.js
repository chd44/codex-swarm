'use strict';
// hive.js — vocabulary, pure state derivation, and the four views.
// Everything from "Pure derivation" down to "Rendering" is DOM-free so the
// tests can load this file into an empty vm context and call it directly.
// Keep those helpers as function declarations: the tests read them as globals.

// ── Vocabulary ────────────────────────────────────────────────────────────
const ROLES={
  queen:['蜂后','协调分工','#ffd765'],scout:['侦察蜂','调查取证','#8fe2ed'],
  builder:['工匠蜂','构建实现','#ffad71'],verifier:['校验蜂','复核验收','#9de4a0'],
  scribe:['记录蜂','整理交付','#d1a4fa'],worker:['采集蜂','执行任务','#ffc66b']
};
const roleOf=t=>t.id==='@plan'?'queen':(Object.hasOwn(ROLES,t.role)?t.role:'worker');
const statuses={queued:'等待调度',starting:'启动中',running:'运行中',stopping:'正在停止',stopped:'已停止',failed:'失败',done:'完成',blocked:'等上游重跑'};
// One tone per status; CSS maps tones to colours so status reads the same everywhere.
const TONE={done:'done',running:'busy',starting:'busy',stopping:'busy',queued:'wait',blocked:'bad',failed:'bad',stopped:'idle'};
const kinds={userMessage:'你发的消息',removed:'移除成员',stalled:'可能停滞',workspace:'工作树',mailQueued:'工蜂寄信',mailRead:'已送达',mailReply:'工蜂回信',mailFailed:'投递失败',mailLimited:'通信已收束',assign:'派发任务',handoff:'成果交接',start:'开始工作',done:'交付完成',failed:'任务失败',stopped:'任务停止',stopping:'正在停止',activity:'工作动态',retry:'重新调度',edit:'分工调整',snapshot:'已有进度',error:'连接异常'};
const WAIT_ICON={blocked:'!',paused:'Ⅱ',task:'⧗',mail:'✉',schedule:'…',stalled:'?',replying:'✉'};
const timeLabel=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const handle=id=>id==='@plan'?'@coordinator':id==='@user'?'你':'@'+id;
const addressed=e=>e.kind==='assign'||e.kind==='handoff'||e.kind==='mailQueued';

// ── Replay cursor ─────────────────────────────────────────────────────────
// cursor===null is the live view. Any number is a history frame: everything
// drawn must then come from the timeline up to that frame, never from live state.
let cursor=null, playing=false, replayTimer, lastScene='', lastFlight='';
function entries(){return state?.timeline||[];}
function frame(){return cursor===null?entries().length-1:Math.min(cursor,entries().length-1);}
function team(){
  if(cursor===null)return tasks();
  const people=new Map();
  for(const e of entries().slice(0,frame()+1)){
    if(e.kind==='removed')people.delete(e.agent.id);else people.set(e.agent.id,e.agent);
  }
  return [...people.values()];
}
function stopReplay(){playing=false;clearTimeout(replayTimer);}
function jump(n){stopReplay();cursor=Math.max(0,Math.min(n,entries().length-1));selected=null;render();}
// Keep the raw timeline for member state and the live view. Only collaboration
// milestones get a playback stop; other records still contribute to each snapshot.
function replaySteps(data=entries()){
  const milestones=data.flatMap((event,index)=>
    ['activity','start','mailRead','snapshot'].includes(event.kind)?[]:[index]);
  return milestones.length?milestones:data.map((_,index)=>index);
}
const stepMs=850;
const playbackSpeed=()=>parseFloat($('speed').value)||1;
function stepPosition(steps){
  const next=steps.findIndex(index=>index>frame());
  return next<0?steps.length-1:Math.max(0,next-1);
}
function jumpStep(position){
  const steps=replaySteps();
  if(steps.length)jump(steps[Math.max(0,Math.min(position,steps.length-1))]);
}
function play(){
  if(playing){stopReplay();render();return;}
  const steps=replaySteps();
  if(!steps.length)return;
  if(cursor===null || cursor>=steps.at(-1))cursor=steps[0];
  selected=null;playing=true;render();schedule();
}
function schedule(){
  clearTimeout(replayTimer);
  if(!playing)return;
  const next=replaySteps().find(index=>index>cursor);
  if(next===undefined){stopReplay();render();return;}
  replayTimer=setTimeout(()=>{cursor=next;render();schedule();},stepMs/playbackSpeed());
}

// ── Pure derivation ───────────────────────────────────────────────────────
function posts(data){
  const out=[];
  data.forEach((e,i)=>{
    if(!['assign','handoff','done','mailQueued','mailReply','mailFailed','mailLimited','userMessage'].includes(e.kind) || e.kind==='done' && e.agent.id==='@plan')return;
    // A message typed into a running member's turn is logged against that member.
    const fromUser=e.kind==='userMessage';
    const sender=fromUser?'@user':addressed(e)&&e.from?e.from:e.agent.id;
    out.push({e,i,no:out.length+1,sender,to:fromUser||addressed(e)?e.agent.id:null});
  });
  return out;
}
// Swarm.log prefixes steer messages with "你 → <title> · "; the board already shows that.
function postText(e){
  const prefix='你 → '+e.agent.title+' · ';
  return e.kind==='userMessage'&&e.message?.startsWith(prefix)?e.message.slice(prefix.length):e.message;
}
function mentionIds(p,ids){
  if(!['done','mailReply'].includes(p.e.kind) || typeof swarmRecipients!=='function')return [];
  return swarmRecipients(p.e.message,Array.from(ids,id=>({id})),p.sender).map(m=>m.to);
}
function edgeGroups(rows,mode){
  const recordedMail=mode==='mention' && Array.isArray(state?.messages);
  const totals=new Map(), known=new Set();
  for(const p of rows){
    known.add(p.e.agent.id);known.add(p.sender);
    let dest;
    if(recordedMail)dest=p.e.kind==='mailQueued'&&p.to?[p.to]:[];
    else if(mode==='mention')dest=mentionIds(p,known);
    else dest=['assign','handoff'].includes(p.e.kind)&&p.to?[p.to]:[];
    for(const to of dest){
      if(to===p.sender || p.sender==='@user')continue;
      const key=JSON.stringify([p.sender,to]),old=totals.get(key);
      if(old)old.posts.push(p);else totals.set(key,{from:p.sender,to,posts:[p]});
    }
  }
  return [...totals.values()];
}
function edges(rows,mode){
  return edgeGroups(rows,mode).map(({from,to,posts})=>({from,to,count:posts.length}));
}
function boardGroups(rows,letters){
  const groups=new Map();
  for(const post of rows){
    const m=letters.get(post.e.mailId);
    const chain=m?(m.chain||m.id):null;
    const key=chain?'chain:'+chain:'post:'+post.i;
    if(!groups.has(key))groups.set(key,{chain,posts:[]});
    groups.get(key).posts.push(post);
  }
  return [...groups.values()].sort((a,b)=>a.posts.at(-1).i-b.posts.at(-1).i);
}
// First appearance owns the slot, even when a member is removed or retried.
function rosterIds(events,members){
  return [...new Set(['@plan',...events.map(e=>e.agent.id),...members.map(t=>t.id)])];
}
// The roster only grows (timeline is append-only), so one pass per change is enough;
// badges used to recompute it once per avatar on every render.
let rosterMemo={key:null,ids:[]};
function currentRoster(){
  const data=entries(),live=state?tasks():[],key=data.length+'|'+live.map(t=>t.id).join(',');
  if(rosterMemo.key!==key)rosterMemo={key,ids:rosterIds(data,live)};
  return rosterMemo.ids;
}
function memberMark(id,ids=currentRoster()){
  const n=ids.indexOf(id);
  return n<=0?null:{number:String(n).padStart(2,'0'),color:'hsl('+((n*137)%360)+' 75% 76%)'};
}
// "queued" behind a failed or stopped upstream will never start on its own.
function effectiveStatus(t,members,seen=new Set()){
  if(t.status!=='queued'||seen.has(t.id))return t.status;
  seen.add(t.id);
  return (t.dependencies||[]).some(id=>{
    const d=members.find(n=>n.id===id);
    return d&&['failed','stopped','blocked'].includes(effectiveStatus(d,members,new Set(seen)));
  })?'blocked':'queued';
}
// Why a queued member has not started. The first reason is the one to act on.
//   blocked  – an upstream task failed or stopped; it needs a rerun
//   paused   – the user paused scheduling
//   task     – an upstream task is still running or queued
//   mail     – the scheduler is holding it for a reply another member owes
//   schedule – nothing specific; waiting for a free slot
function waitInfo(t,members,paused){
  if(t.status!=='queued')return null;
  if(t.waiting?.kind==='disconnected'){
    const reason={kind:'schedule',ids:[],text:'等待 Codex 重新连接'};
    return {kind:reason.kind,reasons:[reason],text:reason.text};
  }
  const deps=(t.dependencies||[]).filter(id=>members.find(d=>d.id===id)?.status!=='done');
  const broken=deps.filter(id=>{const d=members.find(x=>x.id===id);return d&&['failed','stopped','blocked'].includes(effectiveStatus(d,members));});
  const names=ids=>ids.map(handle).join('、');
  const reasons=[];
  if(broken.length)reasons.push({kind:'blocked',ids:broken,text:'上游 '+names(broken)+' 没有完成，需先重跑'});
  if(paused)reasons.push({kind:'paused',ids:[],text:'调度已暂停'});
  const pending=deps.filter(id=>!broken.includes(id));
  if(pending.length)reasons.push({kind:'task',ids:pending,text:'等 '+names(pending)+' 的任务完成'});
  else if(!broken.length&&!paused&&t.waitingMail?.length)reasons.push({kind:'mail',ids:t.waitingMail,text:'等 '+names(t.waitingMail)+' 回信'});
  if(!reasons.length)reasons.push({kind:'schedule',ids:[],text:'排队中，等待空闲名额'});
  return {kind:reasons[0].kind,reasons,text:reasons.map(r=>r.text).join('；')};
}
// What a member most recently handed over: its own completions and replies only.
// (mailFailed is recorded against the recipient, so it must not count as theirs.)
function latestDelivery(id,rows){
  const p=rows.filter(p=>p.sender===id&&['done','mailReply'].includes(p.e.kind)).at(-1);
  return p?{no:p.no,kind:p.e.kind,text:p.e.message,at:p.e.at}:null;
}
// Live-only: things the user can do something about, most urgent first.
function nextSteps({workers,planner,messages=[],paused,manage}){
  const steps=[];
  const add=(t,tone,text,action,label)=>steps.push({id:t?.id??null,tone,text,action:action||null,label:label||null});
  const fix=manage?'查看并重跑':'查看';
  if(planner?.status==='failed')add(planner,'bad','分工失败'+(planner.error?'：'+planner.error:''),'open',fix);
  if(paused&&manage){
    const n=workers.filter(t=>t.status==='queued').length;
    add(null,'wait','调度已暂停'+(n?'，'+n+' 项任务在排队':''),'resume','继续调度');
  }
  for(const t of workers){
    const delivering=messages.find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
    if(t.status==='failed')add(t,'bad','任务失败'+(t.error?'：'+t.error:''),'open',fix);
    else if(t.status==='stopped')add(t,'idle','任务已停止'+(t.error?'：'+t.error:''),'open',fix);
    else if(t.stalled||delivering?.stalled){
      const at=delivering?.stalled?delivering.lastActivityAt:t.lastActivityAt;
      add(t,'warn','可能停滞'+(at?'，最近活动 '+timeLabel(at):''),'open','查看');
    }
    const files=t.worktree?.pendingFiles;
    if(t.worktree&&(files>0||files===null))
      add(t,'review',files===null?'工作树状态待核对':files+' 个文件待审阅合回',manage&&'review',manage&&'查看改动');
  }
  const done=workers.filter(t=>t.status==='done').length;
  if(workers.length&&done===workers.length&&!messages.some(m=>['queued','delivering'].includes(m.status))){
    const upstream=new Set(workers.flatMap(t=>t.dependencies||[]));
    for(const t of workers.filter(t=>!upstream.has(t.id)&&t.result))add(t,'done','最终交付：'+t.title,'open','查看交付');
  }
  return steps;
}
// Live-only: letters in flight, phrased from the recipient's side (the row shows who).
function mailActivity(messages=[],members=[]){
  const out=[];
  const sender=id=>id==='@user'?'你':handle(id)+' ';
  for(const m of messages){
    if(m.status==='delivering')
      out.push({id:m.to,mail:m.id,tone:'busy',text:m.inline?sender(m.from)+(m.accepted?'的消息已送入当前轮次':'的消息正在送达'):'正在处理 '+sender(m.from)+'的来信'});
    else if(m.status==='queued'){
      const stuck=['stopped','failed'].includes(members.find(t=>t.id===m.to)?.status);
      out.push({id:m.to,mail:m.id,tone:stuck?'bad':'wait',text:stuck?'有 '+sender(m.from)+'的来信，需先重跑才能收到':sender(m.from)+'的来信待投递'});
    }
  }
  return out;
}

// ── Rendering helpers ─────────────────────────────────────────────────────
const portrait=(role)=>{const img=document.createElement('img');img.src='/art/'+role+'.png';img.alt='';return img;};
const pill=(status,label)=>element('span','pill tone-'+(TONE[status]||status),label||statuses[status]||status);
// Rebuild a region without dropping keyboard focus: interactive children carry a
// stable data-key, and the element holding focus is found again afterwards.
function rebuild(root,build){
  const active=document.activeElement,key=root.contains(active)?active.dataset.key:null;
  build();
  if(key)root.querySelector('[data-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true});
}
function keyed(el,key){el.dataset.key=key;return el;}
function badge(t){
  const mark=memberMark(t.id);
  if(!mark)return document.createTextNode('');
  const label=element('small','memberBadge',mark.number);
  label.style.setProperty('--badge',mark.color);label.title=handle(t.id);return label;
}
function avatar(t){
  const a=element('span','avatar');a.style.setProperty('--tint',ROLES[roleOf(t)][2]);a.append(portrait(roleOf(t)),badge(t));return a;
}
function roleLabel(t){
  if(t.id==='@plan')return '蜂后 · 协调者';
  const name=ROLES[roleOf(t)][0];
  return t.assignment==='verifier'&&roleOf(t)!=='verifier'?name+'（验证）':name;
}
function waitLine(w){
  const line=element('span','wait wait-'+w.kind);
  line.append(element('i','',WAIT_ICON[w.kind]),element('span','',w.text));return line;
}
function mailTone(m){return ({queued:'wait',delivering:'busy',handled:'done',failed:'bad',superseded:'idle'})[m?.status]||'info';}
function taskBrief(t,rows){
  return t.instruction||rows.find(p=>p.e.kind==='assign'&&p.to===t.id)?.e.message||t.title;
}
function mailStatus(id){
  const mail=(state.messages||[]).find(m=>m.id===id);
  if(!mail)return '工蜂寄信';
  if(mail.inline && mail.status==='handled')return '已送达 · 轮次已结束';
  if(mail.inline && mail.status==='delivering')return mail.accepted?'已送入当前轮次':'正在送达';
  if(mail.status==='queued'){
    const target=tasks().find(t=>t.id===mail.to);
    return ['stopped','failed'].includes(target?.status)?'待收件人恢复':'待投递';
  }
  return ({delivering:'投递处理中',handled:'对方已处理',failed:'收件失败',superseded:'旧任务留言'})[mail.status]||mail.status;
}
function sectionHead(text,count){
  const h=element('h3','sectionHead',text);
  if(count!==undefined)h.append(element('small','',String(count)));
  return h;
}

// ── Member card (overview and member list share it) ──────────────────────
function memberCard(t,rows,full){
  const live=cursor===null,status=live?effectiveStatus(t,tasks()):t.status;
  const card=element('div','member tone-'+(TONE[status]||'idle'));card.dataset.member=t.id;
  card.style.setProperty('--tint',ROLES[roleOf(t)][2]);
  const open=keyed(button('',()=>choose(t),'memberOpen'),'open:'+t.id);
  if(selected===t.id)open.setAttribute('aria-current','true');
  const main=element('span','memberMain'),head=element('span','memberHead');
  head.append(element('b','handle',handle(t.id)),element('span','role',roleLabel(t)),pill(status));
  main.append(head,element('span','memberTitle',t.title));
  let running=null;
  if(live){
    const w=waitInfo(t,tasks(),state.paused);if(w)main.append(waitLine(w));
    running=(state.messages||[]).find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
    if(running)main.append(waitLine({kind:'replying',text:'正在处理 '+(running.from==='@user'?'你':handle(running.from))+' 的来信'}));
    if(t.stalled||running?.stalled)main.append(waitLine({kind:'stalled',text:'可能停滞，已有一段时间没有新活动'}));
    if(t.status==='failed'&&t.error)main.append(element('span','memberError',t.error));
  }
  const latest=latestDelivery(t.id,rows);
  if(latest){
    const line=element('span','latest');
    line.append(element('small','',(latest.kind==='mailReply'?'最新回信':'最新交付')+' #'+latest.no),element('span','',latest.text));
    main.append(line);
  }
  if(full){
    const meta=[t.effectiveModel||t.model,t.effort&&'推理 '+t.effort].filter(Boolean);
    if(live){
      const inbox=(state.messages||[]).filter(m=>m.to===t.id&&['queued','delivering'].includes(m.status));
      if(inbox.length)meta.push('收件箱 '+inbox.length+'（'+mailStatus(inbox[0].id)+'）');
    }
    if(meta.length)main.append(element('small','memberMeta',meta.join('，')));
  }
  open.append(avatar(t),main);
  open.setAttribute('aria-label',handle(t.id)+'，'+roleLabel(t)+'，'+(statuses[status]||status)+'。'+t.title);
  card.append(open);
  if(live&&running&&!state.viewOnly){
    const row=element('div','memberActions');row.append(keyed(stopMailButton(t,running),'stopmail:'+t.id));card.append(row);
  }
  return card;
}

// ── Overview ──────────────────────────────────────────────────────────────
// A honeycomb row: one cell per member, coloured by status, in roster order.
function comb(bees){
  const live=cursor===null,box=element('section','comb');box.setAttribute('aria-label','成员状态一览');
  const cells=element('div','cells'),tally={done:0,busy:0,wait:0,bad:0,idle:0};
  const workers=bees.filter(t=>t.id!=='@plan');
  for(const t of bees){
    const status=live?effectiveStatus(t,tasks()):t.status,tone=TONE[status]||'idle';
    if(t.id!=='@plan')tally[tone]++;
    const mark=memberMark(t.id);
    const cell=keyed(button('',()=>choose(t),'cell tone-'+tone+(selected===t.id?' chosen':'')),'cell:'+t.id);
    cell.append(portrait(roleOf(t)),element('small','',mark?mark.number:'后'));
    cell.title=handle(t.id)+' · '+(statuses[status]||status)+' · '+t.title;
    cell.setAttribute('aria-label',handle(t.id)+'，'+(statuses[status]||status));
    cells.append(cell);
  }
  const sum=element('p','tally');
  const part=(tone,text)=>{if(text){const s=element('span','tone-'+tone);s.append(element('i'),document.createTextNode(text));sum.append(s);}};
  if(workers.length){
    part('done',tally.done+' / '+workers.length+' 已交付');
    part('busy',tally.busy&&tally.busy+' 进行中');
    part('wait',tally.wait&&tally.wait+' 等待');
    part('bad',tally.bad+tally.idle&&(tally.bad+tally.idle)+' 需处理');
  }else part('busy',state.planner?.status==='failed'?'蜂后分工失败':'蜂后正在分工');
  box.append(cells,sum);return box;
}
function stepRow(s,bees){
  const t=bees.find(x=>x.id===s.id);
  const who=element('span','stepWho');
  if(t)who.append(avatar(t),element('b','',handle(t.id)));
  const text=element('span','stepText',s.text);
  if(s.action==='open'&&t){
    const row=keyed(button('',()=>choose(t),'step tone-'+s.tone),s.key||'step:open:'+s.id);
    row.append(who,text,element('span','stepGo',s.label));return row;
  }
  const row=element('div','step tone-'+s.tone);row.append(who,text);
  if(s.action==='review'&&t)row.append(keyed(button(s.label,()=>openReview(t),'stepGo'),'step:review:'+s.id));
  if(s.action==='resume')row.append(keyed(button(s.label,()=>action({op:'pause',value:false}),'stepGo'),'step:resume'));
  return row;
}
function drawOverview(bees,rows){
  const root=$('overview');
  rebuild(root,()=>{
    const goalOpen=root.querySelector('.overviewGoal')?.open;root.replaceChildren();
    const goal=state.goal;
    if(goal && goal!==$('heading').textContent){
      const card=element('details','overviewGoal');
      card.open=!!goalOpen;card.append(keyed(element('summary','',goal.split('\n')[0]),'goal'),element('p','instruction',goal));root.append(card);
    }
    root.append(comb(bees));
    const workers=bees.filter(t=>t.id!=='@plan'),planner=bees.find(t=>t.id==='@plan');
    if(cursor===null){
      const manage=!state.viewOnly;
      const steps=nextSteps({workers,planner,messages:state.messages||[],paused:state.paused,manage});
      if(steps.length){
        root.append(sectionHead(manage?'需要你处理':'需要关注',steps.length));
        const list=element('div','steps');for(const s of steps)list.append(stepRow(s,bees));root.append(list);
      }
      const mail=mailActivity(state.messages||[],tasks());
      if(mail.length){
        root.append(sectionHead('通信进行中',mail.length));
        const list=element('div','steps');
        for(const m of mail){
          const t=bees.find(x=>x.id===m.id);
          list.append(stepRow({id:m.id,key:'mail:'+m.mail,tone:m.tone,text:m.text,action:t?'open':null,label:'查看'},bees));
        }
        root.append(list);
      }
    }
    root.append(sectionHead('成员与任务',bees.length));
    const list=element('div','members');
    for(const t of [planner,...workers].filter(Boolean))list.append(memberCard(t,rows,false));
    root.append(list);
  });
}

// ── Board and member list ────────────────────────────────────────────────
function postRow(p,byId,letters){
  const item=element('article','post'+(p.sender==='@user'?' fromUser':'')),head=element('div','postHead');
  const letter=letters.get(p.e.mailId);
  const to=p.to||(p.e.kind==='mailReply'?letter?.from:null);
  head.append(element('b','',handle(p.sender)));
  if(to)head.append(element('span','postTo','→ '+handle(to)));
  head.append(element('small','postMeta','#'+p.no+' '+timeLabel(p.e.at)));
  const body=element('div','postBody');
  const live=cursor===null;
  const label=p.e.kind==='mailQueued'&&live?mailStatus(p.e.mailId):p.e.kind==='mailQueued'&&p.sender==='@user'?'你的追问':kinds[p.e.kind];
  const tone=p.e.kind==='mailQueued'&&live?mailTone(letter):({mailFailed:'bad',mailLimited:'idle',done:'done',mailReply:'done',userMessage:'busy'})[p.e.kind]||'info';
  body.append(head,element('span','pill tone-'+tone,label),element('p','message',postText(p.e)),
    keyed(button('在回放中查看',()=>{view='map';jump(p.i);$('graph').scrollIntoView({block:'start'});},'locate'),'locate:'+p.i));
  const face=p.sender==='@user'?element('span','avatar you','你'):avatar(byId.get(p.sender)||p.e.agent);
  item.append(face,body);return item;
}
function chainCard(group,byId,letters){
  const first=group.posts[0],lastReply=group.posts.filter(p=>p.e.kind==='mailReply'||p.e.kind==='mailFailed').at(-1);
  const envelopes=group.posts.filter(p=>p.e.kind==='mailQueued');
  const card=element('article','chainCard'),head=element('div','postHead');
  head.append(element('b','',handle(first.sender)),element('span','postTo',first.to?'→ '+handle(first.to):''));
  if(cursor===null){
    const active=envelopes.filter(p=>['queued','delivering'].includes(letters.get(p.e.mailId)?.status));
    if(active.length)head.append(pill(active.some(p=>letters.get(p.e.mailId).status==='delivering')?'running':'queued',active.length+' 封待处理'));
    else if(envelopes.length&&envelopes.every(p=>letters.get(p.e.mailId)?.status==='superseded'))head.append(pill('idle','旧任务通信'));
    else if(lastReply)head.append(pill(lastReply.e.kind==='mailFailed'?'bad':'done',lastReply.e.kind==='mailFailed'?'投递失败':'已答复'));
  }
  card.append(head,element('p','message',first.e.message));
  if(lastReply){
    const reply=element('div','chainReply'+(lastReply.e.kind==='mailFailed'?' failed':''));
    reply.append(element('small','',(lastReply.e.kind==='mailFailed'?'投递失败':letters.get(lastReply.e.mailId)?.inline?'轮次结果':'最近答复')+' · '+handle(lastReply.sender)),
      element('p','message',lastReply.e.message));
    card.append(reply);
  }
  const details=element('details');
  details.open=openChains.has(group.chain);
  details.append(keyed(element('summary','','查看通信经过（'+envelopes.length+' 封信）'),'chain:'+group.chain));
  const fill=()=>{
    if(details.open && details.children.length===1)for(const p of group.posts)details.append(postRow(p,byId,letters));
  };
  details.ontoggle=()=>{if(details.isConnected){if(details.open)openChains.add(group.chain);else openChains.delete(group.chain);fill();}};
  fill();card.append(details);return card;
}
let boardMode='chains',boardEdge=null;
const openChains=new Set();
const queries={board:'',list:''};
let graphMode='flow', memberFilter='';
function inspectEdge(from,to){
  stopReplay();boardEdge={from,to,mode:graphMode};view='board';selected=null;
  memberFilter='';queries.board='';$('who').value='';$('query').value='';render();
  $('browse').scrollIntoView({block:'start'});$('clearEdge').focus();
}
function drawRecords(bees,rows){
  const root=$('records');
  rebuild(root,()=>{
    root.replaceChildren();
    const q=(queries[view]||'').toLowerCase().trim();
    if(view==='board'){
      const byId=new Map(bees.map(t=>[t.id,t]));
      const letters=new Map((state.messages||[]).map(m=>[m.id,m]));
      const edgePosts=boardEdge && edgeGroups(rows,boardEdge.mode).find(l=>l.from===boardEdge.from && l.to===boardEdge.to)?.posts;
      const matches=p=>{
        const m=letters.get(p.e.mailId);
        const ids=[p.sender,p.to,m?.from,m?.to,...mentionIds(p,byId.keys())].filter(Boolean);
        return (!memberFilter||ids.includes(memberFilter)) &&
          (ids.map(handle).join(' ')+' '+postText(p.e)+' '+kinds[p.e.kind]).toLowerCase().includes(q);
      };
      for(const group of boardGroups(boardMode==='chains'?rows:[],letters)){
        if(boardEdge && !group.posts.some(p=>edgePosts?.includes(p)))continue;
        if(!group.posts.some(matches))continue;
        root.append(group.chain?chainCard(group,byId,letters):postRow(group.posts[0],byId,letters));
      }
      if(boardMode==='time')for(const p of (boardEdge?(edgePosts||[]):rows).filter(matches))root.append(postRow(p,byId,letters));
    }else{
      const filtered=bees.filter(t=>[handle(t.id),t.title,roleLabel(t),t.model,t.effectiveModel,statuses[t.status]].join(' ').toLowerCase().includes(q));
      for(const [label,members] of [['协调者',filtered.filter(t=>t.id==='@plan')],['工作成员',filtered.filter(t=>t.id!=='@plan')]]){
        if(!members.length)continue;
        root.append(sectionHead(label,members.length));
        const list=element('div','members');members.forEach(t=>list.append(memberCard(t,rows,true)));root.append(list);
      }
    }
    if(!root.children.length)root.append(element('p','empty',q||memberFilter?'没有匹配的记录，换个关键词或成员试试。':'还没有记录。'));
  });
}

// ── Frame renderer ───────────────────────────────────────────────────────
function hiveRender(){
  const data=entries(),i=frame(),e=data[i],bees=team(),rows=posts(data.slice(0,i+1));
  const live=cursor===null;
  $('flag').textContent=live?'Swarm':'历史回放';
  $('heading').textContent=(state.title||state.goal||'蜂群工作台').split('\n')[0];
  // In a history frame the counts describe that moment, not the run so far.
  $('postCount').textContent=live?posts(data).length:rows.length;$('memberCount').textContent=bees.length;
  for(const [v,id] of [['overview','overviewTab'],['board','boardTab'],['list','listTab'],['map','mapTab']]){
    $(id).setAttribute('aria-current',view===v?'page':'false');$(id).classList.toggle('current',view===v);
  }
  $('graph').hidden=view!=='map';$('overview').hidden=view!=='overview';$('browse').hidden=!['board','list'].includes(view);
  $('boardMode').hidden=view!=='board';$('boardMode').value=boardMode;
  $('clearEdge').hidden=view!=='board'||!boardEdge;
  if(boardEdge)$('clearEdge').textContent='只看 '+handle(boardEdge.from)+' → '+handle(boardEdge.to)+'　显示全部';
  $('who').hidden=view!=='board';$('latest').hidden=view!=='board';
  $('query').placeholder=view==='list'?'搜索成员、职责或模型':'搜索消息或 @成员';
  const opts=JSON.stringify(bees.map(t=>t.id));
  if($('who').dataset.list!==opts){
    $('who').dataset.list=opts;$('who').replaceChildren(new Option('全部成员',''),...bees.map(t=>new Option(handle(t.id),t.id)));
    $('who').value=memberFilter;if($('who').selectedIndex<0){memberFilter='';$('who').selectedIndex=0;}
  }
  const key=JSON.stringify([view,graphMode,boardMode,boardEdge,selected,cursor,queries[view],memberFilter,state.paused,state.viewOnly,
    bees.map(t=>[t.id,t.title,t.model,t.effectiveModel,t.effort,t.waiting,t.status,t.stalled,t.stalled&&t.lastActivityAt,t.error,t.dependencies,t.waitingMail,t.worktree?.pendingFiles]),
    (state.messages||[]).filter(m=>['queued','delivering'].includes(m.status)).map(m=>[m.id,m.status,m.accepted,m.stalled,m.stopRequested]),data.length]);
  if(key!==lastScene){
    lastScene=key;
    if(view==='overview')drawOverview(bees,rows);
    else if(view==='map'){
      $('view').classList.toggle('network',graphMode!=='hive');
      for(const [v,id] of [['flow','flowMode'],['mention','mentionMode'],['hive','hiveMode']]){$(id).classList.toggle('current',graphMode===v);$(id).setAttribute('aria-pressed',String(graphMode===v));}
      if(graphMode==='hive')drawHive(bees,e,i);else drawNetwork(bees,rows,e);
    }else drawRecords(bees,rows);
  }
  $('legend').textContent=graphMode==='hive'?'虚线表示任务依赖；格子右下角是状态。':graphMode==='flow'?'箭头表示派工或成果交接，线宽和数字表示截至此刻的次数。':'箭头只统计已展示消息中对具名成员的 @提及，每条消息对同一人计一次。';
  if(view==='map' && graphMode!=='hive')$('legend').textContent+=' 点连线查看对应留言。';
  const steps=replaySteps(data),position=stepPosition(steps);
  $('graph').classList.toggle('history',!live);
  $('liveState').textContent=live?'实时':'历史画面';
  $('liveState').className='liveState '+(live?'isLive':'isHistory');
  $('liveNote').textContent=live?'显示当前状态，新记录会自动出现。':'只显示 '+(e?timeLabel(e.at):'')+' 之前发生的事。';
  $('eventLabel').textContent=e?(kinds[e.kind]||'动态'):'等待记录';
  $('stamp').textContent=e?'第 '+(position+1)+' / '+steps.length+' 步　'+timeLabel(e.at):'';
  $('caption').textContent=e?describe(e,bees):'任务开始后可以逐步复盘。';
  $('scrub').max=Math.max(0,steps.length-1);$('scrub').value=Math.max(0,position);
  $('scrub').setAttribute('aria-valuetext',e?'第 '+(position+1)+' 步，共 '+steps.length+' 步，'+timeLabel(e.at):'没有记录');
  $('play').textContent=playing?'Ⅱ':'▶';$('play').ariaLabel=playing?'暂停复盘':'播放复盘';
  $('play').disabled=!data.length;$('export').disabled=!data.length||exporting;
  $('first').disabled=position<=0;$('prev').disabled=position<=0;$('next').disabled=position>=steps.length-1;$('scrub').disabled=!data.length;
  $('live').disabled=live;
}

// ── Relationship map: DOM nodes on top, Canvas for lines underneath ──────
function memberLayout(ids,w,hive){
  const coords=new Map();
  const compact=w<510,ringHeight=compact?380:400;
  const ring=[[.50,.49],[.22,.28],[.78,.72],[.78,.28],[.22,.72],[.50,.13],[.50,.87]];
  const cols=hive?Math.max(2,Math.min(5,Math.floor(w/(compact?102:142)))):Math.max(2,Math.min(4,Math.floor(w/145)));
  let height=hive?ringHeight:235;
  ids.forEach((id,i)=>{
    let x,y;
    if(hive && i<ring.length){
      x=ring[i][0]*w;y=ring[i][1]*ringHeight;
    }else if(!hive && i===0){
      x=w/2;y=38;
    }else{
      const slot=i-(hive?ring.length:1);
      x=((slot%cols)+.5)*w/cols;
      y=(hive?ringHeight+66:128)+Math.floor(slot/cols)*(hive?127:84);
      height=Math.max(height,y+(hive?72:48));
    }
    coords.set(id,[x,y]);
  });
  return {coords,height};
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
function dependencyLines(ctx,bees,loc){
  ctx.strokeStyle='rgba(255,224,148,.62)';ctx.lineWidth=1.5;ctx.setLineDash([2,5]);
  for(const t of bees){
    if(t.id==='@plan')continue;
    const end=loc(t.id);if(!end)continue;
    for(const id of t.dependencies?.length?t.dependencies:['@plan']){
      const from=loc(id);if(!from)continue;
      ctx.beginPath();ctx.moveTo(...from);ctx.lineTo(...end);ctx.stroke();
    }
  }
  ctx.setLineDash([]);
}
function sizeCanvas(w,h){
  const c=$('lines'),scale=Math.min(devicePixelRatio,2);c.width=w*scale;c.height=h*scale;c.style.width=w+'px';c.style.height=h+'px';
  const ctx=c.getContext('2d');ctx.scale(scale,scale);return ctx;
}
function drawNetwork(bees,rows,e){
  const root=$('nodes');root.replaceChildren();
  const w=$('stage').clientWidth;if(!w)return;
  const {coords,height:h}=memberLayout(currentRoster(),w,false);$('stage').style.height=h+'px';
  const ctx=sizeCanvas(w,h);
  const lookup=new Map();
  for(const t of bees){
    const pos=coords.get(t.id);lookup.set(t.id,pos);
    const node=keyed(button('',()=>choose(t),'netNode'+(t.id===e?.agent.id?' hot':'')+(selected===t.id?' picked':'')),'node:'+t.id);
    node.dataset.id=t.id;node.style.left=pos[0]+'px';node.style.top=pos[1]+'px';
    node.append(portrait(roleOf(t)),badge(t),element('span','',handle(t.id).slice(1)));
    node.title=t.title;node.setAttribute('aria-label',handle(t.id)+'，'+t.title);root.append(node);
  }
  const links=edges(rows,graphMode);
  for(const l of links){
    const a=lookup.get(l.from),b=lookup.get(l.to);if(!a||!b)continue;
    arrow(ctx,a,b,l.count,'#8e968c');
    const dx=b[0]-a[0],dy=b[1]-a[1];
    const hit=keyed(button('',()=>inspectEdge(l.from,l.to),'edgeHit'),'edge:'+l.from+'>'+l.to);
    hit.title=handle(l.from)+' → '+handle(l.to)+' · 查看 '+l.count+' 条相关留言';
    hit.setAttribute('aria-label',hit.title);
    const both=links.some(other=>other.from===l.to&&other.to===l.from);
    const fraction=both ? 0.65 : 0.5;
    hit.style.left=(a[0]+dx*fraction)+'px';hit.style.top=(a[1]+dy*fraction)+'px';
    hit.style.width=Math.max(22,Math.hypot(dx,dy)*(both ? 0.3 : 0.8))+'px';
    hit.style.transform='translate(-50%,-50%) rotate('+Math.atan2(dy,dx)+'rad)';
    root.prepend(hit);
  }
  const moving=graphMode==='flow'?['assign','handoff'].includes(e?.kind):e?.kind==='mailQueued';
  showFlight(moving && links.some(l=>l.from===e.from && l.to===e.agent.id)?e:null,frame());
  if(!links.length)root.append(element('small','noEdges',graphMode==='mention'?'截至此刻暂无具名 @提及':'截至此刻暂无交接'));
}
function describe(e,bees){
  const name=id=>{if(id==='@user')return '你';const t=bees.find(t=>t.id===id);return t?(handle(t.id)+' '+t.title):'蜂后';};
  if(e.kind==='mailQueued'||e.kind==='mailRead')return name(e.from)+' → '+name(e.agent.id)+'　'+e.message;
  if(e.kind==='handoff')return name(e.from)+' → '+name(e.agent.id)+'，交付上游结果。';
  if(e.kind==='userMessage')return '你 → '+name(e.agent.id)+'　'+postText(e);
  return (e.kind==='assign'?'蜂后 → ':'')+name(e.agent.id)+'　'+e.message;
}
function drawHive(bees,e){
  const root=$('nodes');root.replaceChildren();
  const live=cursor===null;
  for(const [i,t] of bees.entries()){
    const role=roleOf(t),status=live?effectiveStatus(t,tasks()):t.status,stalled=live&&t.stalled;
    const b=keyed(button('',()=>choose(t),'bee '+status+(stalled?' stalled':'')+(e?.agent.id===t.id?' focal':'')+(selected===t.id?' picked':'')),'bee:'+t.id);
    b.dataset.id=t.id;b.style.setProperty('--accent',ROLES[role][2]);b.style.setProperty('--delay',(-i*.32)+'s');
    const cell=element('span','hex'),im=portrait(role);cell.append(im,badge(t));
    const marker=element('span','marker',stalled?'?':({done:'✓',running:'•',starting:'•',failed:'!',blocked:'!',queued:'◷',stopped:'Ⅱ'})[status]||'·');cell.append(marker);
    // The short ID is the name members use for each other; the role is in the label.
    b.append(cell,element('b','beeRole',handle(t.id)),element('span','beeTask',t.title));
    b.title=ROLES[role][0]+' · '+t.title+' · '+(stalled?'可能停滞':statuses[status]||status);
    b.setAttribute('aria-label',handle(t.id)+'，'+b.title);
    root.append(b);
  }
  placeBees();
}
function showFlight(e,index){
  const flightKey=[graphMode,index,e?.at,e?.kind].join('|');
  if(lastFlight!==flightKey){lastFlight=flightKey;fly(e);}
}
function placeBees(){
  if(view!=='map')return;
  if(graphMode!=='hive'){drawNetwork(team(),posts(entries().slice(0,frame()+1)),entries()[frame()]);return;}
  const box=$('stage'),w=box.clientWidth;if(!w)return;
  const {coords,height:h}=memberLayout(currentRoster(),w,true);
  box.style.height=h+'px';
  const loc=new Map();
  for(const node of $('nodes').children){
    const [x,y]=coords.get(node.dataset.id);
    node.style.left=x+'px';node.style.top=y+'px';
    loc.set(node.dataset.id,[x,y-15]);
  }
  dependencyLines(sizeCanvas(w,h),team(),id=>loc.get(id));
}
function fly(e){
  const p=$('pollen');p.getAnimations().forEach(a=>a.cancel());p.hidden=true;
  if(!e?.from||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const ns=[...$('nodes').children],a=ns.find(n=>n.dataset.id===e.from),b=ns.find(n=>n.dataset.id===e.agent.id);
  if(!a||!b)return;
  const x=parseFloat(a.style.left),y=parseFloat(a.style.top)-18,xx=parseFloat(b.style.left),yy=parseFloat(b.style.top)-18;
  const at=(x,y)=>'translate('+x+'px,'+y+'px) translate(-50%,-50%)';
  p.hidden=false;
  const anim=p.animate([{transform:at(x,y),opacity:0},{transform:at(x*.8+xx*.2,y*.8+yy*.2-15),opacity:1,offset:.2},{transform:at(xx,yy),opacity:1}],{duration:stepMs*.85/playbackSpeed(),easing:'ease-in-out'});
  anim.onfinish=()=>p.hidden=true;
}
function choose(t){openDetail(t.id);}

// ── GIF export ───────────────────────────────────────────────────────────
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
    const ids=rosterIds(events,[]);
    const w=480,layout=memberLayout(ids,w,mode==='hive');
    const scaleY=mode==='hive' ? 0.65 : 0.85;
    const pictureHeight=Math.max(230,Math.ceil(layout.height*scaleY));
    const h=pictureHeight+120,canvas=document.createElement('canvas');
    const coord=new Map([...layout.coords].map(([id,[x,y]])=>[id,[x,44+y*scaleY]]));canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true}),people=new Map(),parts=[];
    let first=true;
    const steps=replaySteps(events),stride=Math.max(1,Math.ceil(steps.length/100));
    const selectedSteps=new Set(steps.filter((_,n)=>n%stride===0 || n===steps.length-1));
    const delayMs=stepMs/playbackSpeed();
    let step=0;
    for(let i=0;i<events.length;i++){
      const e=events[i];
      if(e.kind==='removed')people.delete(e.agent.id);else people.set(e.agent.id,e.agent);
      if(!selectedSteps.has(i))continue;
      step++;
      const bees=[...people.values()];
      // Same picture as the panel: the hive shows dependencies, the other modes show arrows.
      const links=mode==='hive'?[]:edges(posts(events.slice(0,i+1)),mode==='mention'?'mention':'flow');
      const moving=e.from&&people.has(e.from)&&people.has(e.agent.id)&&mode!=='mention';
      for(let f=0;f<(moving?3:1);f++){
        ctx.fillStyle='#0c0c10';ctx.fillRect(0,0,w,h);ctx.fillStyle='#f1f1f3';ctx.font='bold 17px system-ui';ctx.fillText(title,14,28,w-28);
        if(mode==='hive'){
          ctx.drawImage(meadow,0,44,w,pictureHeight);
          dependencyLines(ctx,bees,id=>people.has(id)?[coord.get(id)[0],coord.get(id)[1]-8]:null);
        }
        for(const l of links){const a=coord.get(l.from),b=coord.get(l.to);if(people.has(l.from)&&people.has(l.to))arrow(ctx,a,b,l.count,'#696b78');}
        for(const t of bees){
          const [x,y]=coord.get(t.id),role=roleOf(t);
          if(mode==='hive'){
            ctx.imageSmoothingEnabled=false;ctx.drawImage(portraits.get(role),x-24,y-30,48,44);ctx.textAlign='center';
            ctx.font='bold 12px system-ui';ctx.fillStyle=ROLES[role][2];ctx.fillText(handle(t.id),x,y+24,100);
            ctx.font='10px system-ui';ctx.fillStyle='#fff5c5';ctx.fillText(t.title,x,y+37,100);ctx.textAlign='left';
          }else{
          ctx.fillStyle='#24242b';ctx.fillRect(x-48,y-15,96,30);ctx.imageSmoothingEnabled=false;ctx.drawImage(portraits.get(role),x-46,y-12,25,24);
          ctx.fillStyle=ROLES[role][2];ctx.font='11px system-ui';ctx.fillText(handle(t.id),x-20,y+4,64);}
          const mark=memberMark(t.id,ids);
          if(mark){
            const left=x-(mode==='hive'?28:47),top=y-(mode==='hive'?29:17);
            ctx.fillStyle=mark.color;ctx.fillRect(left,top,16,10);ctx.fillStyle='#16171b';
            ctx.font='bold 9px monospace';ctx.fillText(mark.number,left+2,top+8);
          }
        }
        if(moving){const a=coord.get(e.from),b=coord.get(e.agent.id),k=(f+1)/3;ctx.fillStyle='#ffd56f';ctx.fillRect(a[0]+(b[0]-a[0])*k-3,a[1]+(b[1]-a[1])*k-3,7,6);}
        ctx.fillStyle='#bebfc8';ctx.font='13px system-ui';ctx.fillText(step+' / '+selectedSteps.size+'   '+timeLabel(e.at)+'   '+(kinds[e.kind]||e.kind),14,h-60);
        ctx.fillStyle='#eeeeef';ctx.fillText(describe(e,bees).replace(/\s+/g,' ').slice(0,65),14,h-30,w-28);
        const chunk=gifData(w,h,[{pixels:ctx.getImageData(0,0,w,h).data,delay:Math.max(2,Math.round(delayMs/(moving?30:10)))}]);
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
