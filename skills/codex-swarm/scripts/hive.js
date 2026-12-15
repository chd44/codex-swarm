'use strict';
// hive.js — vocabulary, pure state derivation, and the panel views.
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
const statuses={returned:'退回修改',reviewBlocked:'复核受阻',passed:'复核通过',rechecked:'复验通过',queued:'等待调度',starting:'启动中',running:'运行中',stopping:'正在停止',stopped:'已停止',failed:'失败',done:'完成',blocked:'等上游重跑'};
// One tone per status; CSS maps tones to colours so status reads the same everywhere.
const TONE={returned:'bad',reviewBlocked:'bad',passed:'done',rechecked:'done',done:'done',running:'busy',starting:'busy',stopping:'busy',queued:'wait',blocked:'bad',failed:'bad',stopped:'idle'};
const reviewTransfers=['snapshotSent','reviewPassed','reviewReturned','reviewBlocked'];
const kinds={snapshotSent:'交接代码快照',reviewCheck:'执行验收检查',reviewReturned:'退回修改',reviewPassed:'复核通过',
  reviewBlocked:'验收受阻',reviewHold:'等待人工处理',rework:'开始返工',reviewReady:'验收通过 · 等待合回',userMessage:'你发的消息',removed:'移除成员',stalled:'可能停滞',workspace:'工作树',mailQueued:'工蜂寄信',mailRead:'已送达',mailReply:'工蜂回信',mailUnconfirmed:'已送达 · 未回执',mailFailed:'投递失败',mailLimited:'通信已收束',assign:'派发任务',handoff:'成果交接',start:'开始工作',done:'交付完成',failed:'任务失败',stopped:'任务停止',stopping:'正在停止',activity:'工作动态',retry:'重新调度',edit:'分工调整',snapshot:'已有进度',error:'连接异常'};
const WAIT_ICON={review:'◎',blocked:'!',paused:'Ⅱ',task:'⧗',mail:'✉',schedule:'…',stalled:'?',replying:'✉'};
const timeLabel=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const handle=id=>id==='@plan'?'@coordinator':id==='@user'?'你':'@'+id;
const addressed=e=>reviewTransfers.includes(e.kind)||e.kind==='assign'||e.kind==='handoff'||e.kind==='mailQueued';

// ── Replay cursor ─────────────────────────────────────────────────────────
// cursor===null is the live view. Any number is a history frame: everything
// drawn must then come from the timeline up to that frame, never from live state.
let cursor=null, playing=false, replayTimer, lastScene='', lastFlight='';
// Early 1.4 builds could log the actual snapshot turn start without its
// transfer. Use that same event and timestamp for playback, never a queued
// dependency. Keep the saved log untouched and skip already recorded flights.
const replayCache=new WeakMap();
function entries(){
  const history=state?.timeline||[],cached=replayCache.get(history);
  if(cached?.length===history.length)return cached;
  const delivered=new Map();
  const rows=history.map(e=>{
    const {id,reviewOf,snapshotTag,status,reviewRound}=e.agent;
    if(e.kind==='snapshotSent')delivered.set(id,e.revision?.slice(0,12)||snapshotTag);
    if(e.kind!=='start')return e;
    const already=delivered.get(id)===snapshotTag;
    delivered.delete(id);
    if(already||status!=='running'||!reviewOf||!/^[a-f0-9]{12}$/.test(snapshotTag))return e;
    return {...e,kind:'snapshotSent',from:reviewOf,round:reviewRound,fromStart:true,
      message:'已启动快照验收 '+snapshotTag+'（据启动记录）'};
  });
  replayCache.set(history,rows);
  return rows;
}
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
  if(typeof flightBeats==='function'&&typeof view!=='undefined'&&view==='map'&&graphMode==='hive'){
    return flightBeats(data,tracking).map(b=>b.last);
  }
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
// Only describe what the current panel snapshot can prove. Never pass the
// return value into the engine: Swarm.action('retry') checks live state again.
function retryPreview(s,id){
  const tasks=s?.tasks, planner=s?.planner;
  const unknown=reason=>({kind:'unknown',target:null,direct:[],indirect:[],unaffected:null,
    queued:null,extraTurns:null,messages:null,blockers:[reason],cautions:[]});
  const finished=t=>['done','failed','stopped'].includes(t.status);
  const active=t=>['starting','running','stopping'].includes(t.status);
  const valid=t=>typeof t?.id==='string'&&t.id.trim()&&typeof t.title==='string'&&t.title.trim()&&
    (finished(t)||active(t)||t.status==='queued');
  if(!Array.isArray(tasks)||tasks.some(t=>!valid(t)||t.id==='@plan'||!Array.isArray(t.dependencies))||
      (planner&&(!valid(planner)||planner.id!=='@plan')))
    return unknown('任务信息不完整，请刷新后再看。');
  const members=new Map(tasks.map(t=>[t.id,t]));
  const plan=id==='@plan', target=plan?planner:members.get(id);
  if(!target)return unknown('找不到这项任务，请重新选择。');
  const row=t=>({id:t.id,title:t.title,status:t.status,clearsResult:!!t.result,clearsReview:!!(t.verdict||t.acceptance)});
  const label=t=>t.title+'（'+handle(t.id)+'）';
  const blockers=[],cautions=[];
  if(s.viewOnly)blockers.push('观看链接只能查看。');
  if(!finished(target))blockers.push('任务状态已变化，请重新选择。');
  if(s.connection==='idle')cautions.push('执行后端正在休眠。查看预览不会唤醒它，实际轮次需等恢复后核对。');
  else if(s.connection!=='ready')cautions.push('还不能确认连接状态，请刷新后再看。');
  const mail=Array.isArray(s.messages)&&s.messages.every(m=>m?.id&&m.from&&m.to&&
    ['queued','delivering','delivered','handled','failed','superseded'].includes(m.status))?s.messages:null;
  if(!mail)cautions.push('缺少完整的留言状态，暂时无法核对投递。');

  if(plan){
    if(tasks.length&&!planner.streaming)blockers.push('已有执行计划，不能直接重新分工。');
    const retired=planner.streaming?tasks:[];
    for(const t of retired)if(active(t))blockers.push(label(t)+'还在执行，请等它结束或先停止。');
    if(mail?.some(m=>m.status==='delivering'&&(planner.streaming||m.to===id||m.from===id)))
      blockers.push('请等相关成员处理完当前留言。');
    cautions.push('重新分工可能再次消耗额度。新计划会安排谁、跑几轮，现在还不知道。');
    return {kind:'plan',target:row(target),retired:retired.map(row),blockers,cautions,extraTurns:null};
  }
  if(planner?.streaming)blockers.push('蜂后还在分工，请等计划确定。');

  // Resolve dependencies before classifying. A diamond or an out-of-order
  // roster must neither double count a task nor mistake a missing edge for zero.
  const seen=new Set(),affected=new Set([id]);
  for(let i=0;i<tasks.length;i++)for(const t of tasks){
    if(!seen.has(t.id)&&t.dependencies.every(d=>seen.has(d))){
      if(t.dependencies.some(d=>affected.has(d)))affected.add(t.id);
      seen.add(t.id);
    }
  }
  if(seen.size!==tasks.length)return unknown('任务编号或依赖关系无法核对，请刷新后再看。');
  const direct=[],indirect=[];
  for(const t of tasks){
    if(t===target||!affected.has(t.id))continue;
    (t.dependencies.includes(id)?direct:indirect).push(row(t));
    if(active(t))blockers.push(label(t)+'还在使用旧结果，请等它结束或先停止。');
  }

  let messages=null;
  if(mail){
    const chain=m=>m.chain||m.id;
    const stale=new Set(mail.filter(m=>m.status!=='superseded'&&affected.has(m.from)).map(chain));
    const busy=mail.some(m=>m.status==='delivering'&&
      (affected.has(m.to)||affected.has(m.from)||stale.has(chain(m))));
    if(busy)blockers.push('请等相关成员处理完当前留言。');
    messages={superseded:0,retained:0};
    for(const m of mail){
      if(m.status==='superseded'||m.status==='delivering')continue;
      if(stale.has(chain(m))||(affected.has(m.to)&&m.status!=='queued'))messages.superseded++;
      else if(affected.has(m.to))messages.retained++;
    }
  }

  if(mail?.some(m=>['delivered','failed'].includes(m.status)&&(affected.has(m.to)||affected.has(m.from))))
    cautions.push('有留言失败或未收到回执，请先核对。查看预览不会补发。');
  if(target.reviewOf){
    const owner=members.get(target.reviewOf);
    if(!owner)return unknown('找不到这次验收对应的任务。');
    const group=new Set([owner.id,...tasks.filter(t=>t.reviewOf===owner.id).map(t=>t.id)]);
    if(owner.worktreeDiscarded)blockers.push(label(owner)+'的工作树已处理，请重新派工。');
    if(tasks.some(t=>!group.has(t.id)&&t.status!=='queued'&&t.dependencies.some(d=>group.has(d))))
      blockers.push('已有后续任务使用了旧结果，请先检查相关任务。');
    cautions.push('重跑复核可能重新打开「'+label(owner)+'」的验收，提交时还要核对工作树。');
  }
  const reset=tasks.filter(t=>affected.has(t.id));
  const queued=reset.filter(t=>t.status==='queued').length;
  const turns=reset.length-queued;
  const trees=reset.filter(t=>t.worktree);
  if(trees.length)cautions.push(trees.map(label).join('、')+'涉及独立工作树，提交时还要检查文件和提交记录。');
  const prerequisites=new Set(reset.flatMap(t=>t.dependencies).filter(d=>!affected.has(d)));
  const waiting=[...prerequisites].map(d=>members.get(d)).filter(t=>t.status!=='done'||t.worktreeDiscarded);
  if(waiting.length)cautions.push('重做前还要等这些前置任务就绪。'+waiting.map(label).join('、'));
  if(s.paused)cautions.push(s.pausedBeforeClose===false?'上次关闭时暂停，空闲蜂巢确认后可能恢复调度。':'当前暂停调度。重新排队不等于立即开工。');
  // Retry releases reservations on reset members. Remaining reservations are
  // not available to ordinary workers (see Dispatch.available).
  const reserved=tasks.filter(t=>t.status==='queued'&&t.recheckReserved&&!affected.has(t.id)).length;
  if(reset.some(t=>t.recheckReserved))cautions.push('重排会取消这些任务原有的复验预留。');
  const overBudget=s.turnBudget!=null&&(!Number.isSafeInteger(s.turnBudget)||!Number.isSafeInteger(s.turnsUsed)||
    s.turnsUsed<0||s.turnBudget-s.turnsUsed-reserved<reset.length);
  if(overBudget)cautions.push('剩余预算可能不够完成这些任务，请核对轮次上限。');
  const uncertain=blockers.length||!mail||s.connection!=='ready'||trees.length||target.reviewOf||target.checkKind==='combined'||waiting.length||overBudget;
  const extraTurns=uncertain?null:turns;
  cautions.push('按需要重做的任务各跑一轮估算，已排队的不重复计入。额外回信、返工和复验另算。');
  return {kind:'tasks',target:row(target),direct,indirect,unaffected:tasks.length-reset.length,
    queued,extraTurns,messages,blockers,cautions};
}

function posts(data){
  const out=[];
  data.forEach((e,i)=>{
    if(![...reviewTransfers,'assign','handoff','done','mailQueued','mailReply','mailUnconfirmed','mailFailed','mailLimited','userMessage'].includes(e.kind) || e.kind==='done' && e.agent.id==='@plan')return;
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
    else dest=[...reviewTransfers,'assign','handoff'].includes(p.e.kind)&&p.to?[p.to]:[];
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
// The envelope owns the route. A reply updates its original letter, even if
// it mentions someone else or a second letter shares the same chain.
function mailbox(rows,letters,ids,member='',query=''){
  const indexed=new Map(),people=new Set(),items=[];
  for(const post of rows){
    const {kind,mailId}=post.e;
    if(kind!=='mailQueued'&&kind!=='userMessage'){
      if(indexed.has(mailId)&&['mailReply','mailFailed','mailUnconfirmed'].includes(kind))indexed.get(mailId).reply=post;
      continue;
    }
    if(mailId&&indexed.has(mailId))continue;
    const mail=letters.get(mailId),from=mail?.from||post.sender,to=mail?.to||post.to;
    people.add(from);people.add(to);
    const item={post,mail,from,to};
    items.push(item);
    if(mailId)indexed.set(mailId,item);
  }
  const q=query.toLowerCase().trim(),number=q.match(/^#?(\d+)$/)?.[1];
  const numbered=number&&Number(number)>0?ids[Number(number)]:null;
  const matches=({from,to,post,reply,mail})=>{
    if(!q)return true;
    if(numbered||(number&&q.startsWith('#')))return from===numbered||to===numbered;
    return [handle(from),handle(to),postText(post.e),reply?.e.message,mail?.reply,mail?.error].join(' ').toLowerCase().includes(q);
  };
  const direct=items.filter(x=>!member||x.from===member||x.to===member);
  const latest=x=>(x.reply||x.post).i;
  return {
    total:items.length,
    people:[...new Set([...ids.filter(id=>people.has(id)),...people])],
    received:direct.filter(x=>x.to===member).length,sent:direct.filter(x=>x.from===member).length,
    items:direct.filter(matches).sort((a,b)=>Number(b.to===member)-Number(a.to===member)||latest(b)-latest(a))
  };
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
function memberStatus(t){
  const stage=reviewStage(t);
  if(stage==='passed')return t.verdict?.recheck||t.reviewRecheck?'rechecked':'passed';
  if(stage==='returned'||stage==='failed'||stage==='stopped')return stage;
  if(stage==='blocked')return 'reviewBlocked';
  return t.status;
}
function eventLabel(e){
  if(e.kind==='reviewPassed'&&e.agent.reviewRecheck)return '复验通过';
  if((e.kind==='failed'||e.kind==='done')&&reviewStage(e.agent))return statuses[memberStatus(e.agent)];
  return kinds[e.kind];
}
// "queued" behind a failed or stopped upstream will never start on its own.
function effectiveStatus(t,members,seen=new Set()){
  if(t.status!=='queued'||seen.has(t.id))return memberStatus(t);
  seen.add(t.id);
  return (t.dependencies||[]).some(id=>{
    const d=members.find(n=>n.id===id);
    return d&&['failed','stopped','blocked','returned','reviewBlocked'].includes(effectiveStatus(d,members,new Set(seen)));
  })?'blocked':'queued';
}
// Why a queued member has not started. The first reason is the one to act on.
//   blocked  – an upstream task failed or stopped; it needs a rerun
//   paused   – the user paused scheduling
//   task     – an upstream task is still running or queued
//   mail     – the scheduler is holding it for a reply another member owes
//   schedule – no specific blocker yet
function waitInfo(t,members,paused){
  if(t.status!=='queued')return null;
  if(t.waiting?.kind==='disconnected'){
    const reason={kind:'schedule',ids:[],text:'等待 Codex 重新连接'};
    return {kind:reason.kind,reasons:[reason],text:reason.text};
  }
  const deps=(t.dependencies||[]).filter(id=>!deliveryReady(members.find(d=>d.id===id)));
  const broken=deps.filter(id=>{const d=members.find(x=>x.id===id);return d&&['failed','stopped','blocked','returned','reviewBlocked'].includes(effectiveStatus(d,members));});
  const names=ids=>ids.map(handle).join('、');
  const reasons=[];
  if(t.waiting?.kind==='discarded'){
    const ids=t.waiting.targets||[];
    reasons.push({kind:'blocked',ids,text:'上游 '+names(ids)+' 的工作树已丢弃，需重跑或修改依赖'});
  }else if(broken.length)reasons.push({kind:'blocked',ids:broken,text:'上游 '+names(broken)+' 没有完成，需先重跑'});
  if(paused)reasons.push({kind:'paused',ids:[],text:'调度已暂停'});
  const pending=deps.filter(id=>!broken.includes(id));
  if(pending.length)reasons.push({kind:'task',ids:pending,text:'等 '+names(pending)+' 的任务完成'});
  else if(!reasons.length&&t.waiting?.mailTurns)reasons.push({kind:'budget',ids:t.waiting.targets,text:'处理回信还差 '+t.waiting.mailTurns+' 轮，请打开用量保护'});
  else if(!reasons.length&&t.waitingMail?.length)reasons.push({kind:'mail',ids:t.waitingMail,text:'等 '+names(t.waitingMail)+' 回信'});
  if(!reasons.length){
    const why=t.waiting?.kind,ids=t.waiting?.targets||[];
    const text={review:ids.some(id=>members.find(m=>m.id===id)?.reviewRequired)?'请为 '+names(ids)+' 添加只读验收成员':'等 '+names(ids)+' 完成验收',budget:'当前轮次预算不足，请核对复验预留和用量保护',workspace:'等 '+names(ids)+' 完成共享目录写入',
      rate:'服务限流，等待恢复派单',limit:'等待自设并发上限腾出位置'}[why];
    reasons.push({kind:text?why:'schedule',ids,text:text||'等待调度'});
  }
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
  if(planner?.streaming&&planner.status==='stopped')add(planner,'bad','蜂后分工中断，已有只读交付可在历史中查看','open',fix);
  if(planner?.status==='failed')add(planner,'bad','分工失败'+(planner.error?'：'+planner.error:''),'open',fix);
  if(paused&&manage){
    const n=workers.filter(t=>t.status==='queued').length;
    add(null,'wait','调度已暂停'+(n?'，'+n+' 项任务在排队':''),'resume','继续调度');
  }
  for(const t of workers){
    if(planner?.streaming&&['stopped','failed'].includes(t.status))continue;
    const delivering=messages.find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
    const status=memberStatus(t);
    if(status==='returned'||status==='reviewBlocked')
      add(t,'bad',statuses[status]+(t.verdict?.reason?'：'+t.verdict.reason:''),'open',fix);
    else if(status==='failed')add(t,'bad','任务失败'+(t.error?'：'+t.error:''),'open',fix);
    else if(status==='stopped')add(t,'idle','任务已停止'+(t.error?'：'+t.error:''),'open',fix);
    else if(t.stalled||delivering?.stalled){
      const at=delivering?.stalled?delivering.lastActivityAt:t.lastActivityAt;
      add(t,'warn','可能停滞'+(at?'，最近活动 '+timeLabel(at):''),'open','查看');
    }
    const files=t.worktree?.pendingFiles;
    const gated=t.reviewRequired||workers.some(x=>x.reviewOf===t.id);
    const jointPending=workers.some(x=>x.checkKind==='combined'&&x.dependencies.includes(t.id)&&
      !deliveryReady(x));
    if(t.acceptance?.stage==='blocked')
      add(t,'warn','验收暂停 · '+t.acceptance.reason,'open','查看原因');
    else if(t.worktree&&!jointPending&&(!gated||t.acceptance?.stage==='passed')&&(files>0||files===null))
      add(t,'review',files===null?'工作树状态待核对':files+' 个文件待审阅合回',manage&&'review',manage&&'查看改动');
  }
  for(const t of [planner,...workers].filter(Boolean)){
    const unconfirmed=messages.filter(m=>m.to===t.id&&m.status==='delivered');
    if(unconfirmed.length)add(t,'warn',unconfirmed.length+' 封已送达，未回执','open','查看来信');
    const failed=messages.filter(m=>m.to===t.id&&m.status==='failed');
    if(failed.length)add(t,'bad',failed.length+' 封通信失败或送达结果未知','open','查看详情');
  }
  const done=workers.filter(deliveryReady).length;
  if((!planner||planner.status==='done')&&workers.length&&done===workers.length&&!messages.some(m=>['queued','delivering'].includes(m.status))){
    const upstream=new Set(workers.flatMap(t=>t.dependencies||[]));
    for(const t of workers.filter(t=>!t.reviewOf&&!t.checkKind&&!upstream.has(t.id)&&t.result))add(t,'done','最终交付：'+t.title,'open','查看交付');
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
function mailTone(m){return ({queued:'wait',delivering:'busy',handled:'done',delivered:'warn',failed:'bad',superseded:'idle'})[m?.status]||'info';}
// 'started' meant a send attempt for inline mail but a turn notification for
// separate replies. Only an explicit confirmation can split these intervals.
function mailTiming(m){
  const {created,readyAt,deliveredAt,ended}=m;
  const answered=m.status==='handled'&&m.reply?.trim()&&(!m.inline||m.receipt);
  const times=[created,readyAt,deliveredAt,ended].filter(t=>t!=null);
  if(times.some((t,i)=>!Number.isSafeInteger(t)||t<0||(i>0&&t<times[i-1])))
    return {recipient:null,delivery:null,reply:null,total:null};
  const elapsed=(a,b)=>a!=null&&b!=null?b-a:null;
  return {recipient:elapsed(created,readyAt),delivery:elapsed(readyAt,deliveredAt),
    reply:answered?elapsed(deliveredAt,ended):null,total:answered?elapsed(created,ended):null};
}
function taskBrief(t,rows){
  return t.instruction||rows.find(p=>p.e.kind==='assign'&&p.to===t.id)?.e.message||t.title;
}
function mailStatus(id){
  const mail=(state.messages||[]).find(m=>m.id===id);
  if(!mail)return '工蜂寄信';
  const early=mail.acceptedDuringPlanning?'定稿前送达':'';
  if(mail.status==='delivered')return (early||'已送达')+' · 未回执';
  if(mail.inline && mail.status==='handled')return mail.receipt?(early?early+' · 已回执':'已回执'):'旧版轮次结果 · 未逐信确认';
  if(mail.inline && mail.status==='delivering')return early||(mail.accepted?'已送入当前轮次':'正在送达');
  if(mail.status==='queued'){
    const target=tasks().find(t=>t.id===mail.to);
    return ['stopped','failed'].includes(target?.status)?'待收件人恢复':'待投递';
  }
  return ({delivering:'投递处理中',handled:'对方已处理',failed:'收件失败',superseded:'旧任务留言'})[mail.status]||mail.status;
}
function diagnosisContent(d,saved=false){
  const root=element('div','diagnosisContent');
  const backend={idle:'已休眠',local:'仅处理本地操作',ready:'Codex 在线',connecting:'正在连接',disconnected:'连接异常'};
  const heading=element('div','diagnosisSummary');
  heading.append(element('b','',saved?'上次保存的情况，当前状态未知':d.reason));
  if(!saved)heading.append(element('p','',d.next));
  const stats=element('dl','diagnosisStats');
  for(const [key,value] of [['执行后端',saved?'未知':backend[d.backend]||'未知'],['共享看板',saved?'未知':d.shared?d.panelCount+' 个':'独立运行'],
    ['看板版本',saved?'未知':d.panelVersion||'未记录'],['已派工蜂轮次',d.turnsUsed+' 轮']]){
    const cell=element('div');
    cell.append(element('dt','',key),element('dd','',value));stats.append(cell);
  }
  root.append(heading,stats);
  if(d.recordVersion&&d.recordVersion!==d.panelVersion)
    root.append(element('p','versionNote','记录来自 v'+d.recordVersion+'，与看板版本不同。历史记录可能缺少部分计时。'));
  const rows=[['任务与异常',d.tasks],['通信',d.mail],['复核',d.reviews],['需核对改动的成员',d.files]];
  for(const [title,items] of rows){
    if(!items.length)continue;
    const section=element('section','diagnosisList');
    section.append(element('h3','',title+' · '+items.length));
    for(const item of items){
      const row=element('div');
      row.append(element('b','',item.id?handle(item.id):handle(item.from)+' → '+handle(item.to)),
        element('span',item.stalled||item.status==='failed'?'diagnosisAlert':'',item.reason||item.count+' 个文件待合回'));
      section.append(row);
    }
    root.append(section);
  }
  if(!saved&&!d.executionPending)root.append(element('p','info','没有待执行的任务、通信或复核。'));
  return root;
}
const openTimings=new Set();
function timingToggle(key,status,compact){
  const section=element('details','mailTiming');
  section.open=openTimings.has(key);
  section.ontoggle=()=>{
    if(!section.isConnected)return;
    if(section.open)openTimings.add(key);else openTimings.delete(key);
  };
  const summary=keyed(element('summary','',compact?status:'通信耗时 · '+status),'timing:'+key);
  if(compact&&status!=='查看原文')summary.setAttribute('aria-label','通信耗时 '+status+'，查看信件详情');
  section.append(summary);
  return section;
}
function mailType(m){return m.from==='@user'?'追问':m.sourceTurn?'进度信':'普通信';}
function timingView(m,where){
  const times=mailTiming(m);
  const format=ms=>ms==null?'未记录':ms<1000?ms+' 毫秒':ms/1000+' 秒';
  const pending=['queued','delivering'].includes(m.status);
  const unconfirmed=m.status==='delivered'||(m.inline&&m.status==='handled'&&!m.receipt);
  const status=times.total!=null?format(times.total):unconfirmed?'未回执':pending?'进行中':
    m.status==='failed'?'未完成':m.status==='superseded'?'旧任务':'未记录';
  const section=timingToggle(where+':'+m.id,status,where==='letter');
  const parts=element('dl','timingParts');
  const lines=[['等收件人',times.recipient],['排队与投递',times.delivery],['等回信',times.reply],['总耗时',times.total]];
  for(const [i,[label,ms]] of lines.entries()){
    const line=element('div');
    const value=ms!=null?format(ms):i>=2&&unconfirmed?'未回执':pending&&m.readyAt!==undefined?'等待中':'未记录';
    line.append(element('dt','',label),element('dd','',value));
    if(i<3&&times.total>0&&ms!=null)line.style.setProperty('--fraction',(100*ms/times.total)+'%');
    parts.append(line);
  }
  section.append(parts);
  const type=mailType(m);
  const hint=unconfirmed?'送达不代表已经答复。':m.readyAt===undefined?'旧记录缺少计时节点，无法补算。':
    m.inline?type+' · 直接送入已有轮次。':type+' · 从入队时算起，暂停和限额可能延长排队时间。';
  section.append(element('p','info',hint));
  return section;
}
function sectionHead(text,count){
  const h=element('h3','sectionHead',text);
  if(count!==undefined)h.append(element('small','',String(count)));
  return h;
}

// ── Member card (overview and member list share it) ──────────────────────
function memberCard(t,rows,full){
  const live=cursor===null,status=live?effectiveStatus(t,tasks()):memberStatus(t);
  const card=element('div','member tone-'+(TONE[status]||'idle'));card.dataset.member=t.id;
  card.style.setProperty('--tint',ROLES[roleOf(t)][2]);
  const open=keyed(button('',()=>choose(t),'memberOpen'),'open:'+t.id);
  if(selected===t.id)open.setAttribute('aria-current','true');
  const main=element('span','memberMain'),head=element('span','memberHead');
  head.append(element('b','handle',handle(t.id)),element('span','role',roleLabel(t)),pill(status));
  main.append(head,element('span','memberTitle',t.title));
  let running=null;
  if(live){
    const usage=memberUsage(t.id);
    if(usage)main.append(element('span','usageLine',usageLabel(usage)));
    const w=waitInfo(t,tasks(),state.paused);if(w)main.append(waitLine(w));
    running=(state.messages||[]).find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
    if(running)main.append(waitLine({kind:'replying',text:'正在处理 '+(running.from==='@user'?'你':handle(running.from))+' 的来信'}));
    if(t.stalled||running?.stalled)main.append(waitLine({kind:'stalled',text:'可能停滞，已有一段时间没有新活动'}));
    if((status==='returned'||status==='reviewBlocked')&&t.verdict?.reason)
      main.append(element('span','memberError',t.verdict.reason));
    else if(t.status==='failed'&&t.error)main.append(element('span','memberError',t.error));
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
    const status=live?effectiveStatus(t,tasks()):memberStatus(t),tone=TONE[status]||'idle';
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
function reviewCard(w,checks,details=false){
  const stage=w.worktreeDiscarded?'discarded':w.acceptance?.stage||w.reviewStage;
  const [tone,label]=({checking:['review',w.reworkCount?'等待复验':'等待验收'],passed:['done','验收通过 · 待手动合回'],
    applied:['done','已合回'],discarded:['idle','工作树已丢弃'],reworking:w.status==='done'?['review','等待复验']:['busy','返工中'],
    blocked:['bad','验收受阻']})[stage]||['info','等待交付'];
  const card=element('div','reviewCard tone-'+tone),head=element('div','reviewHead');
  const link=t=>keyed(button(handle(t.id),()=>choose(t),'reviewWho'),'review:'+w.id+':'+t.id);
  head.append(link(w),pill(tone,label));card.append(head);
  const rev=w.acceptance?.revision?.slice(0,12)||checks.find(x=>x.snapshotTag)?.snapshotTag;
  const round=w.reworkCount||0;
  const limit=cursor===null&&state.maxReworks!=null?' / '+state.maxReworks:'';
  card.append(element('small','reviewMeta',(rev?'快照 '+rev+'　':'')+'返工 '+round+limit+' 次'));
  if(w.acceptance?.stage==='blocked')card.append(element('p','reviewReason',w.acceptance.reason));
  for(const t of checks){
    const row=element('div','reviewRow');
    const past=t.verdict&&stage==='blocked'&&t.verdict.revision!==w.acceptance?.revision;
    const verdict=(past?'上版':'')+(statuses[memberStatus(t)]||'等待');
    const commands=t.snapshot?.commands||[];
    row.append(link(t),element('span','',verdict));
    if(commands.length)row.append(element('small','',commands.length+' 项检查 · 退出码 '+commands.slice(-4).map(c=>c.exitCode).join(' / ')));
    card.append(row);
    if(details&&t.verdict)card.append(element('p','reviewReason',t.verdict.reason));
  }
  return card;
}
function drawOverview(bees,rows){
  const root=$('overview');
  rebuild(root,()=>{
    const goalOpen=root.querySelector('[data-key="goal"]')?.parentElement.open;
    const unsentOpen=root.querySelector('[data-key="unsent"]')?.parentElement.open;
    root.replaceChildren();
    const goal=state.goal;
    if(goal && goal!==$('heading').textContent){
      const card=element('details','overviewGoal');
      card.open=!!goalOpen;card.append(keyed(element('summary','',goal.split('\n')[0]),'goal'),element('p','instruction',goal));root.append(card);
    }
    root.append(comb(bees));
    const workers=bees.filter(t=>t.id!=='@plan'),planner=bees.find(t=>t.id==='@plan');
    const writers=workers.filter(t=>workers.some(x=>x.reviewOf===t.id));
    if(writers.length){
      root.append(sectionHead('代码验收',writers.length));
      for(const w of writers)root.append(reviewCard(w,workers.filter(t=>t.reviewOf===w.id)));
    }
    if(cursor===null){
      const manage=!state.viewOnly;
      const steps=nextSteps({workers,planner,messages:state.messages||[],paused:state.paused,manage});
      if(steps.length){
        root.append(sectionHead(manage?'需要你处理':'需要关注',steps.length));
        const list=element('div','steps');for(const s of steps)list.append(stepRow(s,bees));root.append(list);
      }
      if(state.unsent?.length){
        const box=element('details','overviewGoal');
        box.open=!!unsentOpen;
        box.append(keyed(element('summary','',state.unsent.length+' 封未投递记录 · 仅供核对'),'unsent'));
        for(const [i,m] of state.unsent.entries()){
          box.append(element('p','instruction',handle(m.from)+' → '+handle(m.to)+' · '+m.error+'\n'+m.body),
            keyed(button('复制原文',async()=>{await navigator.clipboard.writeText(m.body);toast('已复制');}),'unsent:'+i));
        }
        root.append(box);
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
function replayLink(p){
  return keyed(button('在回放中查看',()=>{view='map';jump(p.i);$('graph').scrollIntoView({block:'start'});},'locate'),'locate:'+p.i);
}
function postRow(p,byId,letters,showTiming=true){
  const item=element('article','post'+(p.sender==='@user'?' fromUser':'')),head=element('div','postHead');
  const letter=letters.get(p.e.mailId);
  const to=p.to||(p.e.kind==='mailReply'?letter?.from:null);
  head.append(element('b','',handle(p.sender)));
  if(to)head.append(element('span','postTo','→ '+handle(to)));
  head.append(element('small','postMeta','#'+p.no+' '+timeLabel(p.e.at)));
  const body=element('div','postBody');
  const live=cursor===null;
  const label=p.e.kind==='mailQueued'&&live?mailStatus(p.e.mailId):p.e.kind==='mailQueued'&&p.sender==='@user'?'你的追问':eventLabel(p.e);
  const tone=p.e.kind==='mailQueued'&&live?mailTone(letter):({mailFailed:'bad',mailLimited:'idle',done:'done',mailReply:'done',userMessage:'busy'})[p.e.kind]||'info';
  body.append(head,element('span','pill tone-'+tone,label),element('p','message',postText(p.e)),replayLink(p));
  if(live&&letter&&showTiming&&p.e.kind==='mailQueued')body.append(timingView(letter,'post'));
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
    else if(envelopes.some(p=>letters.get(p.e.mailId)?.status==='delivered'))head.append(pill('warn','有信件未回执'));
    else if(lastReply&&letters.get(lastReply.e.mailId)?.inline&&!letters.get(lastReply.e.mailId)?.receipt&&lastReply.e.kind==='mailReply')head.append(pill('idle','旧版轮次结果'));
    else if(lastReply)head.append(pill(lastReply.e.kind==='mailFailed'?'bad':'done',lastReply.e.kind==='mailFailed'?'投递失败':'已答复'));
  }
  card.append(head,element('p','message',first.e.message));
  if(lastReply){
    const reply=element('div','chainReply'+(lastReply.e.kind==='mailFailed'?' failed':''));
    reply.append(element('small','',(lastReply.e.kind==='mailFailed'?'投递失败':letters.get(lastReply.e.mailId)?.receipt?'逐信回执':letters.get(lastReply.e.mailId)?.inline?'旧版轮次结果':'最近答复')+' · '+handle(lastReply.sender)),
      element('p','message',lastReply.e.message));
    card.append(reply);
  }
  const single=cursor===null&&envelopes.length===1&&letters.get(envelopes[0].e.mailId);
  if(single)card.append(timingView(single,'chain'));
  const details=element('details');
  details.open=openChains.has(group.chain);
  const label=cursor===null&&envelopes.length>1?'查看通信经过与逐封耗时':'查看通信经过';
  details.append(keyed(element('summary','',label+'（'+envelopes.length+' 封信）'),'chain:'+group.chain));
  const fill=()=>{
    if(details.open && details.children.length===1)for(const p of group.posts)details.append(postRow(p,byId,letters,!single));
  };
  details.ontoggle=()=>{if(details.isConnected){if(details.open)openChains.add(group.chain);else openChains.delete(group.chain);fill();}};
  fill();card.append(details);return card;
}
let boardMode='letters',boardEdge=null,mailPage=0,previousList=null;
const lettersPerPage=4;
const openChains=new Set();
const queries={board:'',list:''};
let graphMode='hive', memberFilter='';
function resetBoard(){
  memberFilter='';queries.board='';mailPage=0;previousList=null;
  $('who').value='';$('query').value='';
}
function switchBoard(mode){
  if(mode==='time'&&cursor===null)boardEdge=null;
  boardMode=mode;resetBoard();render();
}
function focusMail(id){
  if(id&&!memberFilter)previousList={page:mailPage,query:queries.board,key:document.activeElement?.dataset.key};
  const back=id?null:previousList;
  if(!id)previousList=null;
  memberFilter=id;mailPage=back?.page||0;queries.board=back?.query||'';
  $('query').value=queries.board;$('who').value=id;
  render();
  if(document.activeElement===document.body){
    const target=back?.key&&$('records').querySelector('[data-key="'+CSS.escape(back.key)+'"]');
    (target||$('records').querySelector('.letterFocus')||$('who')).focus({preventScroll:true});
  }
}
function personName(id){return id==='@user'?'你':id==='@plan'?'蜂后':id;}
function letterPerson(id,post){
  const name=personName(id),mark=memberMark(id);
  const el=post?keyed(button('',()=>focusMail(id),'letterPerson'),'person:'+post.i+':'+id):element('b','letterPerson');
  if(mark)el.append(badge({id}));
  el.append(element('span','',name));
  if(post){
    el.dataset.person=id;
    el.setAttribute('aria-label','只看 '+(mark?mark.number+' ':'')+name+' 的收发');
  }
  return el;
}
function letterRow({post,mail,from,to,reply}){
  const row=element('article','letterRow'+(from==='@user'?' fromUser':''));
  const route=element('div','letterRoute'+(memberFilter?' direct':''));
  if(memberFilter){
    const incoming=to===memberFilter;
    route.append(element('span','direction',incoming?'来自':'发给'),letterPerson(incoming?from:to,post));
  }else route.append(letterPerson(from,post),element('span','direction','→'),letterPerson(to,post));
  const details=mail?timingView(mail,'letter'):timingToggle('message:'+post.i,'查看原文',true);
  const answered=mail?.status==='handled'&&!mail.inline&&mail.reply?.trim();
  const status=mail?mailType(mail)+' · '+(answered?'已答复':mailStatus(mail.id)):eventLabel(post.e);
  if(memberFilter)route.append(element('small','letterState',status));
  const part=(p,label,message)=>{
    const head=element('div','letterMeta',label);
    if(p)head.append(element('small','','#'+p.no+' · '+timeLabel(p.e.at)),replayLink(p));
    details.append(head,element('p','message',message));
  };
  part(post,memberFilter?'原文':status,postText(post.e));
  if(reply||mail?.reply||mail?.error){
    const label=reply?.e.kind==='mailUnconfirmed'?'送达记录':mail?.error||reply?.e.kind==='mailFailed'?'投递失败':
      mail?.inline&&!mail.receipt?'旧版轮次结果':'答复';
    part(reply,label,reply?.e.message||mail.reply||mail.error);
  }
  row.append(route,details);
  return row;
}
function drawMail(root,{items,people,received,sent}){
  if(memberFilter){
    const head=element('div','letterFocus');
    head.tabIndex=-1;
    head.append(letterPerson(memberFilter),element('span','','收 '+received+' · 发 '+sent));
    const nav=element('div','letterNav'),i=people.indexOf(memberFilter);
    const step=n=>focusMail(people[(i+n+people.length)%people.length]);
    nav.append(keyed(button('上一位',()=>step(-1),'prevPerson'),'prevPerson'),
      keyed(button('下一位',()=>step(1),'nextPerson'),'nextPerson'),
      keyed(button('返回全部',()=>focusMail(''),'allLetters'),'allLetters'));
    head.append(nav);root.append(head);
  }
  if(!items.length){root.append(element('p','empty','没有匹配的信件，换个关键词或成员试试。'));return;}
  const start=mailPage*lettersPerPage,end=Math.min(start+lettersPerPage,items.length);
  const list=element('div','letterList');
  for(const item of items.slice(start,end))list.append(letterRow(item));
  const foot=element('div','letterFoot');
  const label=element('span','',(start+1)+'–'+end+' / '+items.length+' 封'+(memberFilter?'':' · 最近动态优先'));
  label.setAttribute('role','status');foot.append(label);
  if(!memberFilter)foot.append(element('span','letterHint','点名字看收发，点耗时看原信和答复'));
  if(items.length>lettersPerPage){
    const nav=element('div','letterNav');
    for(const [name,cls,n] of [['上一页','prevPage',-1],['下一页','nextPage',1]]){
      const move=keyed(button(name,()=>{mailPage+=n;render();},cls),cls);
      move.disabled=n<0?!start:end===items.length;nav.append(move);
    }
    foot.append(nav);
  }
  root.append(list,foot);
}
function inspectEdge(from,to){
  stopReplay();boardEdge={from,to,mode:graphMode};view='board';selected=null;
  resetBoard();render();
  $('browse').scrollIntoView({block:'start'});$('clearEdge').focus();
}
function boardControls(mode,inbox,people,total){
  const compact=mode==='letters';
  $('letterMode').hidden=!inbox?.total;
  $('letterCount').textContent=inbox?.total||'';
  $('timeCount').textContent=total;
  for(const [kind,id] of [['letters','letterMode'],['chains','chainMode'],['time','timeMode']]){
    $(id).classList.toggle('current',mode===kind);$(id).setAttribute('aria-pressed',String(mode===kind));
  }
  $('latest').hidden=compact;
  $('query').placeholder=compact?'搜索信件、编号或名字':'搜索消息或 @成员';
  const ids=compact?inbox.people:[...people.keys()];
  const options=JSON.stringify([compact,ids]);
  if($('who').dataset.list!==options){
    $('who').dataset.list=options;
    const label=id=>compact?[memberMark(id)?.number,personName(id)].filter(Boolean).join(' '):handle(id);
    $('who').replaceChildren(new Option('全部成员',''),...ids.map(id=>new Option(label(id),id)));
  }
  if(memberFilter&&!ids.includes(memberFilter)){memberFilter='';previousList=null;mailPage=0;}
  $('who').value=memberFilter;
}
function drawRecords(bees,rows){
  const root=$('records');
  rebuild(root,()=>{
    root.replaceChildren();
    const q=(queries[view]||'').toLowerCase().trim();
    if(view==='board'){
      const byId=new Map(bees.map(t=>[t.id,t]));
      const letters=new Map((state.messages||[]).map(m=>[m.id,m]));
      // Graph edges and old frames must still show their original posts.
      // In particular, do not expose a later answer in a replay frame.
      const member=memberFilter;
      let inbox=cursor===null&&!boardEdge?mailbox(rows,letters,currentRoster(),member,q):null;
      const mode=boardMode==='letters'&&!inbox?.total?(boardEdge?'chains':'time'):boardMode;
      boardControls(mode,inbox,byId,rows.length);
      if(mode==='letters'){
        // The first letter can arrive while the timeline is filtered to a
        // member with no mail. Reapply the now-visible "all members" choice.
        if(member!==memberFilter)inbox=mailbox(rows,letters,currentRoster(),memberFilter,q);
        mailPage=Math.max(0,Math.min(mailPage,Math.ceil(inbox.items.length/lettersPerPage)-1));
        drawMail(root,inbox);return;
      }
      const edgePosts=boardEdge && edgeGroups(rows,boardEdge.mode).find(l=>l.from===boardEdge.from && l.to===boardEdge.to)?.posts;
      const matches=p=>{
        const m=letters.get(p.e.mailId);
        const ids=[p.sender,p.to,m?.from,m?.to,...mentionIds(p,byId.keys())].filter(Boolean);
        return (!memberFilter||ids.includes(memberFilter)) &&
          (ids.map(handle).join(' ')+' '+postText(p.e)+' '+eventLabel(p.e)).toLowerCase().includes(q);
      };
      for(const group of boardGroups(mode==='chains'?rows:[],letters)){
        if(boardEdge && !group.posts.some(p=>edgePosts?.includes(p)))continue;
        if(!group.posts.some(matches))continue;
        root.append(group.chain?chainCard(group,byId,letters):postRow(group.posts[0],byId,letters));
      }
      if(mode==='time')for(const p of (boardEdge?(edgePosts||[]):rows).filter(matches))root.append(postRow(p,byId,letters));
    }else{
      const filtered=bees.filter(t=>[handle(t.id),t.title,roleLabel(t),t.model,t.effectiveModel,statuses[memberStatus(t)]].join(' ').toLowerCase().includes(q));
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
  const data=entries(),i=frame(),bees=team(),rows=posts(data.slice(0,i+1));
  const live=cursor===null;
  $('flag').textContent=live?'Swarm'+((state.panelVersion||state.swarmVersion)?' v'+(state.panelVersion||state.swarmVersion):''):'历史回放';
  $('heading').textContent=(state.title||state.goal||'蜂群工作台').split('\n')[0];
  // In a history frame the counts describe that moment, not the run so far.
  $('postCount').textContent=live?posts(data).length:rows.length;$('memberCount').textContent=bees.length;
  for(const [v,id] of [['overview','overviewTab'],['board','boardTab'],['list','listTab'],['map','mapTab'],['usage','usageTab']]){
    $(id).setAttribute('aria-current',view===v?'page':'false');$(id).classList.toggle('current',view===v);
  }
  $('usage').hidden=view!=='usage';
  $('usageHistory').hidden=!!state.viewOnly;
  $('graph').hidden=view!=='map';$('overview').hidden=view!=='overview';$('browse').hidden=!['board','list'].includes(view);
  $('boardMode').hidden=view!=='board';
  $('clearEdge').hidden=view!=='board'||!boardEdge;
  if(boardEdge)$('clearEdge').textContent='只看 '+handle(boardEdge.from)+' → '+handle(boardEdge.to)+'　显示全部';
  $('who').hidden=view!=='board';
  if(view==='list'){$('latest').hidden=true;$('query').placeholder='搜索成员、职责或模型';}
  const garden=view==='map'&&graphMode==='hive';
  $('followBar').hidden=!garden;
  if(!garden){stopFlight();$('trace').hidden=true;tracking='';}
  if(tracking&&!bees.some(b=>b.id===tracking))tracking='';
  const e=flightCaption(data,i,tracking);
  const key=JSON.stringify([live&&state.usage,view,graphMode,tracking,boardMode,boardEdge,mailPage,selected,cursor,queries[view],memberFilter,state.paused,state.viewOnly,state.maxReworks,
    bees.map(t=>[t.id,t.title,t.model,t.effectiveModel,t.effort,t.waiting,t.status,t.stalled,t.stalled&&t.lastActivityAt,t.error,t.dependencies,t.waitingMail,t.worktree?.pendingFiles,t.acceptance,t.reviewOf,t.verdict,t.snapshot?.commands?.length]),
    (state.messages||[]).filter(m=>view==='board'||['queued','delivering'].includes(m.status)).map(m=>[m.id,m.status,m.accepted,m.stalled,m.stopRequested,m.readyAt,m.deliveredAt,m.ended,m.receipt]),data.length]);
  if(key!==lastScene){
    lastScene=key;
    if(view==='usage')drawUsage();
    else if(view==='overview')drawOverview(bees,rows);
    else if(view==='map'){
      $('view').classList.toggle('network',graphMode!=='hive');
      for(const [v,id] of [['flow','flowMode'],['mention','mentionMode'],['hive','hiveMode']]){$(id).classList.toggle('current',graphMode===v);$(id).setAttribute('aria-pressed',String(graphMode===v));}
      if(graphMode==='hive')drawHive(bees);else drawNetwork(bees,rows,e);
    }else drawRecords(bees,rows);
  }
  $('legend').textContent=graphMode==='hive'?'点一只蜂追踪收发，再点一次回到全景。信封代表派工或通信，蓝色文件夹代表代码，红叉为退回，绿勾为通过。':graphMode==='flow'?'箭头表示派工或成果交接，线宽和数字表示截至此刻的次数。':'箭头只统计已展示消息中对具名成员的 @提及，每条消息对同一人计一次。';
  if(view==='map' && graphMode!=='hive')$('legend').textContent+=' 点连线查看对应留言。';
  const steps=replaySteps(data),position=stepPosition(steps);
  const beat=garden&&!live?flightBeats(data,tracking).find(b=>b.last===i):null;
  const routes=beat&&beat.first!==beat.last?flightPaths(data,beat.first,i,tracking):[];
  const group=routes.length>1?routes.map(p=>handle(p.from)+' → '+handle(p.to)).join('　'):'';
  $('graph').classList.toggle('history',!live);
  $('liveState').textContent=live?'实时':'历史画面';
  $('liveState').className='liveState '+(live?'isLive':'isHistory');
  $('liveNote').textContent=live?'显示当前状态，新记录会自动出现。':'只显示 '+(e?timeLabel(e.at):'')+' 之前发生的事。';
  $('eventLabel').textContent=e?(group?routes.length+' 组同步 · ':'')+(eventLabel(e)||'动态'):'等待记录';
  $('stamp').textContent=e?'第 '+(position+1)+' / '+steps.length+' 步　'+timeLabel(e.at):'';
  $('caption').textContent=group||(e?describe(e,bees):'任务开始后可以逐步复盘。');
  $('scrub').max=Math.max(0,steps.length-1);$('scrub').value=Math.max(0,position);
  $('scrub').setAttribute('aria-valuetext',e?'第 '+(position+1)+' 步，共 '+steps.length+' 步，'+timeLabel(e.at):'没有记录');
  $('play').textContent=playing?'Ⅱ':'▶';$('play').ariaLabel=playing?'暂停复盘':'播放复盘';
  $('play').disabled=!steps.length;$('export').disabled=!steps.length||exporting;
  $('first').disabled=position<=0;$('prev').disabled=position<=0;$('next').disabled=position>=steps.length-1;$('scrub').disabled=!data.length;
  $('live').disabled=live;
}

// ── Relationship map: DOM nodes on top, Canvas for lines underneath ──────
function memberLayout(ids,w){
  const coords=new Map(),cols=Math.max(2,Math.min(4,Math.floor(w/145)));
  let height=235;
  ids.forEach((id,i)=>{
    const x=i?((i-1)%cols+.5)*w/cols:w/2;
    const y=i?128+Math.floor((i-1)/cols)*84:38;
    height=Math.max(height,y+48);coords.set(id,[x,y]);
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
function sizeCanvas(w,h){
  const c=$('lines'),scale=Math.min(devicePixelRatio,2);c.width=w*scale;c.height=h*scale;c.style.width=w+'px';c.style.height=h+'px';
  const ctx=c.getContext('2d');ctx.scale(scale,scale);return ctx;
}
function drawNetwork(bees,rows,e){
  const root=$('nodes');root.replaceChildren();
  const w=$('stage').clientWidth;if(!w)return;
  const {coords,height:h}=memberLayout(currentRoster(),w);$('stage').style.height=h+'px';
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
  const moving=graphMode==='flow'?[...reviewTransfers,'assign','handoff'].includes(e?.kind):e?.kind==='mailQueued';
  showFlight(moving && links.some(l=>l.from===e.from && l.to===e.agent.id)?e:null,frame());
  if(!links.length)root.append(element('small','noEdges',graphMode==='mention'?'截至此刻暂无具名 @提及':'截至此刻暂无交接'));
}
function describe(e,bees){
  const name=id=>{if(id==='@user')return '你';const t=bees.find(t=>t.id===id);return t?(handle(t.id)+' '+t.title):'蜂后';};
  if(reviewTransfers.includes(e.kind)||e.kind==='mailQueued'||e.kind==='mailRead')return name(e.from)+' → '+name(e.agent.id)+'　'+e.message;
  if(e.kind==='handoff')return name(e.from)+' → '+name(e.agent.id)+'，交付上游结果。';
  if(e.kind==='userMessage')return '你 → '+name(e.agent.id)+'　'+postText(e);
  return (e.kind==='assign'?'蜂后 → ':'')+name(e.agent.id)+'　'+e.message;
}
function showFlight(e,index){
  const flightKey=[graphMode,index,e?.at,e?.kind].join('|');
  if(lastFlight!==flightKey){lastFlight=flightKey;fly(e);}
}
function placeBees(){
  if(view!=='map')return;
  if(graphMode!=='hive'){drawNetwork(team(),posts(entries().slice(0,frame()+1)),entries()[frame()]);return;}
  drawHive(team());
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
function paintNetwork(ctx,art,people,ids,layout,links){
  const coords=layout.coords;
  for(const l of links)if(people.has(l.from)&&people.has(l.to))arrow(ctx,coords.get(l.from),coords.get(l.to),l.count,'#9da89c');
  for(const t of people.values()){
    const [x,y]=coords.get(t.id),role=roleOf(t);
    ctx.fillStyle='#28342f';ctx.fillRect(x-48,y-15,96,30);ctx.imageSmoothingEnabled=false;
    ctx.drawImage(art[role],x-46,y-12,25,24);
    ctx.fillStyle=ROLES[role][2];ctx.font='12px system-ui';ctx.fillText(shortText(ctx,handle(t.id),64),x-20,y+4);
    const mark=memberMark(t.id,ids);
    if(mark){
      ctx.fillStyle=ROLES[role][2];ctx.fillRect(x-47,y-17,16,10);ctx.fillStyle='#16171b';
      ctx.font='bold 9px monospace';ctx.fillText(mark.number,x-45,y-9);
    }
  }
}
// Keep the two endpoints and code handoffs when a long run needs summarizing.
// Reserve at most the original 101 beats, even for very large review histories.
function summaryBeats(beats,events,stride){
  if(stride<=1)return beats;
  const keep=new Set([0,beats.length-1]),regular=[],important=[];
  for(let i=1;i<beats.length-1;i++){
    const kind=events[beats[i].last].kind;
    if(reviewTransfers.includes(kind)||['rework','reviewReady','reviewHold'].includes(kind))important.push(i);
    else if(i%stride===0)regular.push(i);
  }
  for(const group of [important,regular]){
    const count=Math.min(101-keep.size,group.length);
    for(let n=0;n<count;n++)keep.add(group[Math.floor((n+.5)*group.length/count)]);
  }
  return beats.filter((_,i)=>keep.has(i));
}
async function exportReplay(){
  if(exporting||!entries().length)return;
  exporting=true;$('export').disabled=true;$('export').textContent='正在导出…';
  try{
    // Freeze inputs before the first await, including focus, dimensions and playback rate.
    const events=entries().slice(),mode=graphMode,title=$('heading').textContent;
    const hive=mode==='hive',focus=hive?tracking:'',speed=playbackSpeed(),ids=rosterIds(events,[]);
    const w=hive?($('stage').clientWidth<452?420:790):580;
    const layout=hive?flightLayout(ids,w,ids.length-1):memberLayout(ids,w);
    const h=layout.height+92,canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true}),people=new Map();
    const beats=hive?flightBeats(events,focus):replaySteps(events).map(i=>({first:i,last:i}));
    const stride=Math.max(1,Math.ceil(beats.length/100));
    const selected=summaryBeats(beats,events,stride);
    if(!selected.length)throw Error('这只蜂还没有可回放的记录');
    const art=await loadFlightArt(),writer=flightGif(w,h);
    let i=0;
    for(const [step,{first,last}] of selected.entries()){
      while(i<=last){
        const e=events[i++];
        if(e.kind==='removed')people.delete(e.agent.id);else people.set(e.agent.id,e.agent);
      }
      const e=events[last],bees=[...people.values()];
      const workers=stations(bees,ids,replyIds(events,last),false);
      const paths=flightPaths(events,first,last,focus);
      const links=hive?[]:edges(posts(events.slice(0,last+1)),mode);
      const duration=stepMs/speed,frames=hive?Math.max(3,Math.min(paths.length?13:6,Math.round(duration/66))):1;
      const label=(paths.length>1?paths.length+' 组同步 · ':'')+(eventLabel(e)||e.kind);
      for(let f=0;f<frames;f++){
        const p=(f+.5)/frames;
        ctx.fillStyle='#10252a';ctx.fillRect(0,0,w,h);
        if(hive)paintFlight(ctx,art,layout,workers,paths.map(l=>({...l,p})),(step+p)*stepMs/1000,focus);
        else paintNetwork(ctx,art,people,ids,layout,links);
        ctx.fillStyle='#ffce77';ctx.fillRect(0,h-92,w*(step+p)/selected.length,3);
        ctx.font='bold 16px system-ui';ctx.fillText(shortText(ctx,title,w-185),16,h-65);
        ctx.textAlign='right';ctx.fillText((focus?handle(focus)+'  ':'')+speed+'×  ·  '+(step+1)+' / '+selected.length,w-16,h-65,166);
        ctx.textAlign='left';ctx.fillStyle='#d7e9e3';ctx.font='14px system-ui';
        ctx.fillText(timeLabel(e.at)+'   '+label,16,h-40);
        const caption=paths.length>1?paths.map(l=>handle(l.from)+' → '+handle(l.to)).join('　'):describe(e,bees);
        ctx.fillText(shortText(ctx,caption,w-32),16,h-16);
        const delay=k=>Math.round((step+k/frames)*duration/10);
        writer.frame(ctx.getImageData(0,0,w,h).data,delay(f+1)-delay(f));
        if(f%4===0){
          $('export').textContent='导出 '+Math.floor((step+p)*100/selected.length)+'%';
          await new Promise(done=>setTimeout(done,0));
        }
      }
    }
    const file=writer.finish(),link=document.createElement('a');
    link.href=URL.createObjectURL(file);link.download='Swarm-'+(focus?'追踪-'+focus:'任务复盘')+'-'+speed+'x.gif';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);toast('已导出'+(stride>1?'摘要':'')+'回放');
  }finally{exporting=false;$('export').textContent='↓ 下载 GIF';render();}
}

// ── Usage (run totals, never projected onto an earlier replay frame) ──
const tokenNumber=new Intl.NumberFormat('en-US');
let usageMode='credits';
function memberUsage(id){return state.usage?.members.find(m=>m.id===id);}
function formatCredits(value){
  if(value>0&&value<.0001)return '<0.0001';
  return value.toLocaleString('en-US',{maximumFractionDigits:value<.1?4:value<1?3:2});
}
function priced(row){return row.totalTokens>row.unpricedTokens;}
function creditLabel(row){
  if(!priced(row))return '暂无单价';
  return (row.unpricedTokens?'已计价部分约 ':'约 ')+formatCredits(row.credits)+' 积分';
}
function usageLabel(row){
  return creditLabel(row)+' · '+tokenNumber.format(row.totalTokens)+' Token';
}
function shareLabel(part,whole){
  if(!whole)return '—';
  if(part===whole)return '100%';
  const pct=100*part/whole;
  if(pct>=99.95)return '>99.9%';
  if(pct>0&&pct<.05)return '<0.1%';
  return pct.toFixed(1)+'%';
}
function usageMetrics(row){
  const box=element('div','usageMetrics');
  for(const [name,value] of [['输入',row.inputTokens],['其中缓存命中',row.cachedInputTokens],
    ['输出',row.outputTokens],['其中推理',row.reasoningOutputTokens]]){
    const stat=element('span','',name);
    stat.append(element('b','',tokenNumber.format(value)));
    box.append(stat);
  }
  return box;
}
function usageDisclosure(key,open,cls){
  const d=element('details',cls);
  d.dataset.key=key;
  d.open=open.has(key);
  d.append(keyed(element('summary'),'heading:'+key));
  return d;
}
function modelLabel(model){
  return (model||'未知模型').replace(/^gpt-([\d.]+)-([a-z])/,(_,version,first)=>'GPT-'+version+' '+first.toUpperCase());
}
function priceDetails(row){
  const block=element('div','priceDetails');
  const caption=element('div','priceCaption');
  caption.append(element('b','',modelLabel(row.model)),element('span','',usageLabel(row)));
  block.append(caption);
  if(!row.rates){
    block.append(element('p','info','缺少该模型的单价，只统计 Token。'));
    return block;
  }
  const table=element('table','priceTable');
  table.append(element('caption','','标准速度 · 每百万 Token 的积分单价'+(row.rateDate?' · '+row.rateDate:'')));
  const head=table.createTHead().insertRow();
  for(const name of ['类型','Token','单价','估算积分'])head.append(element('th','',name));
  const body=table.createTBody();
  const counts=[row.inputTokens-row.cachedInputTokens,row.cachedInputTokens,row.outputTokens];
  for(const [i,label] of ['普通输入','缓存输入','输出'].entries()){
    const tr=body.insertRow(),rate=row.rates[i],count=counts[i];
    const points=(count*rate/1e6).toLocaleString('en-US',{maximumFractionDigits:9});
    tr.append(element('th','',label),element('td','',tokenNumber.format(count)),
      element('td','',tokenNumber.format(rate)),element('td','',String(points)));
  }
  block.append(table,element('p','info','输出含 '+tokenNumber.format(row.reasoningOutputTokens)+' 个推理 Token。三项合计约 '+formatCredits(row.credits)+' 积分。'));
  return block;
}
function usageSummary(u,key,open){
  const total=u.total,summary=element('div','usageSummary');
  const cost=key==='credits',partial=!!total.unpricedTokens;
  const pointTitle=partial?'已计价部分':'本次估算';
  const headline=element('div','usageHeadline');
  const amount=element('div','usageAmount');
  amount.append(element('strong','',cost?formatCredits(total.credits):tokenNumber.format(total.totalTokens)),
    element('span','',cost?'积分':'Token'));
  const secondary=cost?'共 '+tokenNumber.format(total.totalTokens)+' Token':creditLabel(total);
  headline.append(element('span','usageKicker',cost?pointTitle:'本次用量'),amount,element('div','usageSecondary',secondary));
  summary.append(headline);
  const lead=u.members.reduce((best,m)=>!best||m[key]>best[key]?m:best,null);
  if(lead&&total[key]>0){
    const focus=element('div','usageFocus'),ring=element('div','usageRing');
    ring.style.setProperty('--share',100*lead[key]/total[key]+'%');
    ring.setAttribute('aria-hidden','true');
    ring.append(portrait(roleOf(tasks().find(t=>t.id===lead.id)||lead)));
    const title=element('div','usageLeader'),name=lead.id==='@plan'?'蜂后':handle(lead.id);
    const label=cost?(partial?'已估积分':'估算积分'):'Token';
    const other=cost?' Token 总量':partial?'已估积分':'估算积分';
    const comparison=cost?shareLabel(lead.totalTokens,total.totalTokens):shareLabel(lead.credits,total.credits);
    title.append(element('span','usageKicker',label+'占比最高'),
      element('strong','',name+' · '+shareLabel(lead[key],total[key])));
    if(cost||total.credits>0)title.append(element('span','usageSecondary','占'+other+'的 '+comparison));
    focus.append(ring,title);summary.append(focus);
  }
  const explain=usageDisclosure('pricing',open,'usageExplain');
  explain.firstChild.textContent='积分怎么算？';
  const money=element('div','usageNote');
  money.append(element('span','','按标准速度估算，用于比较成本。实际扣费以账单为准。'),explain);
  const body=element('div','usageFormula');
  body.append(element('p','','Token 衡量模型读写了多少内容。不同模型单价不同，用掉的 Token 一样多，积分也可能相差很大。'),
    element('b','','每项积分 = Token 数 × 每百万单价 ÷ 1,000,000'),
    element('p','','普通输入、缓存输入和输出分别计算后相加。缓存命中已经算在输入里，推理已经算在输出里。'));
  const rates=new Map();
  for(const row of u.members.flatMap(m=>m.models))if(row.rates)rates.set(row.model,row.rates[0]);
  const sorted=[...rates].sort((a,b)=>b[1]-a[1]);
  if(sorted.length){
    const examples=sorted.length>1?[sorted[0],sorted.at(-1)]:sorted;
    body.append(element('p','usageExample','以 1 万个普通输入 Token 为例，'+examples.map(([model,rate])=>modelLabel(model)+' 约需 '+formatCredits(rate/100)+' 积分').join('，')+'。'));
  }
  body.append(element('p','','此处仅统计本次蜂群的分工、执行、重跑和回信，不含外层聊天。实际套餐用量和扣费请查看账号账单。'),usageMetrics(total));
  explain.append(body);
  summary.append(money);
  return summary;
}
function usageRow(id,task,member,total,key,open){
  const cost=key==='credits',available=member&&(!cost||priced(member));
  const row=usageDisclosure('member:'+id,open,'usageMember');
  const head=row.firstChild,who=element('span','usageWho'),identity=element('span');
  identity.append(element('b','',id==='@plan'?'蜂后':handle(id)),element('small','usageTask',task?.title||'历史成员'));
  who.append(avatar(task||{id}),identity);
  const models=member?.models||[];
  const model=models.length>1?models.length+' 个模型':modelLabel(models[0]?.model||task?.effectiveModel||task?.model);
  identity.append(element('span','usageMobileModel',model));
  const tokens=member?tokenNumber.format(member.totalTokens):'—';
  const points=member&&priced(member)?(member.unpricedTokens?'部分 ':'')+formatCredits(member.credits):'—';
  const amount=element('span','usageAmountCell',cost?points:tokens);
  if(!available)amount.title=member?'缺少单价，可切换到 Token 查看':'尚未收到数据';
  const other=element('span','usageOther',cost?tokens:points);
  const share=element('span','usageShare'),meter=element('span','usageMeter'),fill=element('i');
  fill.style.width=(available&&total[key]?100*member[key]/total[key]:0)+'%';
  meter.append(fill);
  share.append(meter,element('span','',available?shareLabel(member[key],total[key]):'—'));
  head.append(who,element('span','usageModel',model),other,amount,share);
  const body=element('div','usageBreakdown');
  body.append(element('p','usageMobileTask',task?.title||'历史成员'));
  if(member){
    body.append(usageMetrics(member));
    for(const m of models)body.append(priceDetails(m));
  }else body.append(element('p','info','该成员尚未返回用量数据。'));
  row.append(body);
  return row;
}
function drawUsage(){
  const root=$('usageReport'),u=state.usage;
  if(!u?.total.totalTokens){
    root.replaceChildren(element('p','empty',u?.missing?'等待 Codex 回传用量。':'暂无用量记录。旧版任务无法补算。'));
    return;
  }
  const total=u.total,key=priced(total)?usageMode:'totalTokens',cost=key==='credits';
  const open=new Set([...root.querySelectorAll('details[open]')].map(d=>d.dataset.key));
  rebuild(root,()=>{
    root.replaceChildren();
    root.dataset.metric=key;
    const toolbar=element('div','usageToolbar'),toggle=element('div','usageToggle');
    toggle.setAttribute('role','group');toggle.setAttribute('aria-label','用量展示方式');
    for(const [value,label] of [['credits','积分'],['totalTokens','Token']]){
      const b=keyed(button(label,()=>{usageMode=value;drawUsage();}),'metric:'+value);
      b.setAttribute('aria-pressed',String(key===value));
      b.disabled=value==='credits'&&!priced(total);
      toggle.append(b);
    }
    toolbar.append(element('h2','','用量概览'),toggle);
    root.append(toolbar,usageSummary(u,key,open));
    if(u.legacy)root.append(element('p','usageWarning','旧记录缺少用量，仅汇总升级后收到的数据。'));
    if(u.missing)root.append(element('p','usageWarning',u.missing+' 轮尚未收到用量，当前合计可能偏低。'));
    if(total.unpricedTokens)root.append(element('p','usageWarning',tokenNumber.format(total.unpricedTokens)+' 个 Token 缺少单价，积分和积分占比仅计算有单价的部分。'));
    const current=new Map(tasks().map(t=>[t.id,t]));
    const ids=new Set([...current.keys(),...u.members.map(m=>m.id)]);
    const rows=element('div','usageRows'),labels=element('div','usageColumns');
    for(const label of ['成员与任务','模型',cost?'Token':'估算积分',cost?'估算积分':'Token',cost?'积分占比':'Token 占比'])labels.append(element('span','',label));
    rows.append(labels);
    for(const id of ids)rows.append(usageRow(id,current.get(id),memberUsage(id),total,key,open));
    root.append(sectionHead('成员明细','展开查看计算过程'),rows);
  });
}
