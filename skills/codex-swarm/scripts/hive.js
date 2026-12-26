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
const statuses={partial:'部分完成',returned:'退回修改',reviewBlocked:'复核受阻',passed:'复核通过',rechecked:'复验通过',queued:'等待调度',starting:'启动中',running:'运行中',stopping:'正在停止',stopped:'已停止',failed:'失败',done:'完成',blocked:'等上游重跑'};
// One tone per status; CSS maps tones to colours so status reads the same everywhere.
const TONE={partial:'wait',returned:'bad',reviewBlocked:'bad',passed:'done',rechecked:'done',done:'done',running:'busy',starting:'busy',stopping:'busy',queued:'wait',blocked:'bad',failed:'bad',stopped:'idle'};
const reviewTransfers=['snapshotSent','reviewPassed','reviewReturned','reviewBlocked'];
const kinds={snapshotSent:'交接代码快照',reviewCheck:'执行验收检查',reviewReturned:'退回修改',reviewPassed:'复核通过',
  reviewBlocked:'验收受阻',reviewHold:'等待人工处理',rework:'开始返工',reviewReady:'验收通过 · 等待合回',userMessage:'你发的消息',removed:'移除成员',stalled:'可能停滞',workspace:'工作树',mailQueued:'工蜂寄信',mailRead:'已送达',mailReply:'工蜂回信',mailUnconfirmed:'已送达 · 未回执',mailFailed:'投递失败',mailLimited:'通信已收束',assign:'派发任务',handoff:'成果交接',start:'开始工作',done:'交付完成',failed:'任务失败',stopped:'任务停止',stopping:'正在停止',activity:'工作动态',retry:'重新调度',edit:'分工调整',snapshot:'已有进度',error:'连接异常'};
const WAIT_ICON={review:'◎',blocked:'!',paused:'Ⅱ',task:'⧗',mail:'✉',schedule:'…',stalled:'?',replying:'✉'};
const timeLabel=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const addressed=e=>reviewTransfers.includes(e.kind)||e.kind==='assign'||e.kind==='handoff'||e.kind==='mailQueued';

// ── Replay cursor ─────────────────────────────────────────────────────────
// cursor===null is the live view. Any number is a history frame: everything
// drawn must then come from the timeline up to that frame, never from live state.
let cursor=null, playing=false, replayTimer, lastScene='';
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
    return {...e,kind:'snapshotSent',from:reviewOf,round:reviewRound,
      message:'已启动快照验收 '+snapshotTag+'（据启动记录）'};
  });
  replayCache.set(history,rows);
  return rows;
}
function frame(){return cursor===null?entries().length-1:Math.min(cursor,entries().length-1);}
function recordedAgent(e){
  // Older snapshots recorded stalls as events only.
  return e.kind==='stalled'?{...e.agent,stalled:true}:e.agent;
}
function team(){
  if(cursor===null)return tasks();
  const people=new Map();
  for(const e of entries().slice(0,frame()+1)){
    if(e.kind==='removed')people.delete(e.agent.id);else people.set(e.agent.id,recordedAgent(e));
  }
  return [...people.values()];
}
function stopReplay(){playing=false;clearTimeout(replayTimer);}
function jump(n){stopReplay();cursor=Math.max(0,Math.min(n,entries().length-1));selected=null;render();}
// Keep the raw timeline for member state and the live view. Only collaboration
// milestones get a playback stop; other records still contribute to each snapshot.
function replaySteps(data=entries()){
  if(typeof flightBeats==='function'&&typeof view!=='undefined'&&showsHive()){
    return flightBeats(data,tracking).map(b=>b.last);
  }
  return flightSteps(data);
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
  const valid=t=>typeof t?.id==='string'&&t.id.trim()&&typeof t.title==='string'&&t.title.trim()&&
    (finished(t)||activeTask(t)||t.status==='queued');
  if(!Array.isArray(tasks)||tasks.some(t=>!valid(t)||t.id==='@plan'||!Array.isArray(t.dependencies))||
      (planner&&(!valid(planner)||planner.id!=='@plan')))
    return unknown('任务信息不完整，请刷新后再看。');
  const members=new Map(tasks.map(t=>[t.id,t]));
  const plan=id==='@plan', target=plan?planner:members.get(id);
  if(!target)return unknown('找不到这项任务，请重新选择。');
  const row=t=>({id:t.id,title:t.title,status:memberStatus(t),clearsResult:!!t.result,clearsReview:!!(t.verdict||t.acceptance)});
  const label=t=>t.title+'（'+handle(t.id)+'）';
  const blockers=[],cautions=[];
  if(target.partialReport)cautions.push('保留旧报告供参考，仅补测：'+target.partialReport.gap,'漏写证据行时，预算允许会再用一轮整理原答复。');
  if(s.viewOnly)blockers.push('观看链接只能查看。');
  if(!finished(target))blockers.push('任务状态已变化，请重新选择。');
  if(s.connection==='idle')cautions.push('执行后端正在休眠。查看预览不会唤醒它，实际轮次需等恢复后核对。');
  else if(s.connection!=='ready')cautions.push('还不能确认连接状态，请刷新后再看。');
  const mail=Array.isArray(s.messages)&&s.messages.every(m=>m?.id&&m.from&&m.to&&
    ['queued','delivering','delivered','handled','failed','superseded'].includes(m.status))?s.messages:null;
  if(!mail)cautions.push('缺少完整的留言状态，暂时无法核对投递。');

  const impact=retryImpact(tasks,target,mail||[],s.fixedPlan?.groups);
  if(!impact)return unknown('任务编号或依赖关系无法核对，请刷新后再看。');
  const risk=retryRisk(s,plan?[target,...tasks]:impact.reset);
  if(risk.length)cautions.push('原请求的结果和费用待核对，重新提交可能再次扣费。涉及 '+risk.map(i=>label(i===target.id?target:members.get(i))).join('、'));
  if(impact.delivering)blockers.push('请等相关成员处理完当前留言。');
  if(plan){
    if(tasks.length&&!planner.streaming)blockers.push('已有执行计划，不能直接重新分工。');
    const retired=planner.streaming?tasks:[];
    for(const t of retired)if(activeTask(t))blockers.push(label(t)+'还在执行，请等它结束或先停止。');
    cautions.push('重新分工可能再次消耗额度。新计划会安排谁、跑几轮，现在还不知道。');
    return {kind:'plan',target:row(target),retired:retired.map(row),blockers,cautions,extraTurns:null};
  }
  if(planner?.streaming)blockers.push('蜂后还在分工，请等计划确定。');

  const {affected,reset,running,superseded,retained}=impact;
  const direct=[],indirect=[];
  for(const t of reset)if(t!==target)(t.dependencies.includes(id)?direct:indirect).push(row(t));
  for(const t of running)if(t!==target)blockers.push(label(t)+'还在使用旧结果，请等它结束或先停止。');
  const messages=mail?{superseded:superseded.length,retained:retained.length}:null;

  if(mail?.some(m=>['delivered','failed'].includes(m.status)&&(affected.has(m.to)||affected.has(m.from))))
    cautions.push('有留言失败或未收到回执，请先核对。查看预览不会补发。');
  if(target.reviewOf){
    const owner=members.get(target.reviewOf);
    if(!owner)return unknown('找不到这次验收对应的任务。');
    if(owner.worktreeDiscarded)blockers.push(label(owner)+'的工作树已处理，请重新派工。');
    if(reviewConsumed(tasks,owner))
      blockers.push('已有后续任务使用了旧结果，请先检查相关任务。');
    cautions.push('重跑复核可能重新打开「'+label(owner)+'」的验收，提交时还要核对工作树。');
  }
  const queued=reset.filter(t=>t.status==='queued').length;
  const turns=reset.length-queued;
  const trees=reset.filter(t=>t.worktree);
  if(trees.length)cautions.push(trees.map(label).join('、')+'涉及独立工作树，提交时还要检查文件和提交记录。');
  const prerequisites=new Set(reset.flatMap(t=>t.dependencies).filter(d=>!affected.has(d)));
  const waiting=[];
  for(const id of prerequisites){
    const source=members.get(id);
    if(deliveryReady(source)&&!source.worktreeDiscarded)continue;
    const consumers=reset.filter(t=>t.dependencies.includes(id));
    const early=partialSource(source)&&!source.worktreeDiscarded?consumers.filter(t=>triageReviewer(s,t)):[];
    if(early.length)cautions.push(label(source)+'部分完成，'+early.map(label).join('、')+'可先复核，补测后才能通过。');
    if(early.length<consumers.length)waiting.push(source);
  }
  if(waiting.length)cautions.push('重做前还要等这些前置任务就绪。'+waiting.map(label).join('、'));
  if(s.paused)cautions.push(!s.retryConfirmation&&s.pausedBeforeClose===false?'上次关闭时暂停，空闲蜂巢确认后可能恢复调度。':'当前暂停调度。重新排队不等于立即开工。');
  // Retry releases reservations on reset members. Remaining reservations are
  // not available to ordinary workers (see Dispatch.available).
  const reserved=reservedRechecks(tasks,affected);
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
  // Keep one clickable post per envelope. Only the visible timeline prefix
  // can confirm its arrival, never a later status from the live mailbox.
  const out=[],queued=new Map();
  data.forEach((e,i)=>{
    if(e.kind==='mailRead'){
      const post=queued.get(e.mailId);
      if(post&&post.sender===e.from&&post.to===e.agent.id){
        post.readIndex=i;
        queued.delete(e.mailId);
      }
      return;
    }
    if(![...reviewTransfers,'assign','handoff','done','mailQueued','mailReply','mailUnconfirmed','mailFailed','mailLimited','userMessage'].includes(e.kind) || e.kind==='done' && e.agent.id==='@plan')return;
    // A message typed into a running member's turn is logged against that member.
    const fromUser=e.kind==='userMessage';
    const sender=fromUser?'@user':addressed(e)&&e.from?e.from:e.agent.id;
    out.push({e,i,no:out.length+1,sender,to:fromUser||addressed(e)?e.agent.id:null});
    if(e.kind==='mailQueued'&&e.mailId)queued.set(e.mailId,out.at(-1));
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
    const chain=m?chainOf(m):null;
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
  if(t.status==='failed'&&(t.partialReport||t.partial))return 'partial';
  const stage=reviewStage(t);
  if(stage==='passed')return t.verdict?.recheck||t.reviewRecheck?'rechecked':'passed';
  if(stage==='returned'||stage==='failed'||stage==='stopped')return stage;
  if(stage==='blocked')return 'reviewBlocked';
  return t.status;
}
function eventLabel(e){
  if(e.agent.partial)return statuses.partial;
  if(e.kind==='reviewPassed'&&e.agent.reviewRecheck)return '复验通过';
  if((e.kind==='failed'||e.kind==='done')&&reviewStage(e.agent))return statuses[memberStatus(e.agent)];
  return kinds[e.kind];
}
// Display compact passes in replay. They never authorize a live dispatch.
function memberView(members,propagate=true){
  const status=new Map(members.map(t=>[t.id,memberStatus(t)]));
  const graph=dependencyView(members,t=>['done','passed','rechecked'].includes(status.get(t.id)),propagate,(t,id)=>t.waiting?.partial?.includes(id));
  for(const id of graph.blocked)if(status.get(id)==='queued')status.set(id,'blocked');
  return {...graph,status};
}
// What a member most recently handed over: its own completions and replies only.
// (mailFailed is recorded against the recipient, so it must not count as theirs.)
function latestDelivery(id,rows){
  const p=rows.filter(p=>p.sender===id&&['done','mailReply'].includes(p.e.kind)).at(-1);
  return p?{no:p.no,kind:p.e.kind,text:p.e.message,at:p.e.at}:null;
}
// Live-only: things the user can do something about, most urgent first.
function nextSteps({workers,planner,messages=[],paused,manage,stale=false}){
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
      add(t,'bad',statuses[status]+(t.verdict?.category?' · '+t.verdict.category:'')+(t.verdict?.reason?'：'+t.verdict.reason:''),'open',fix);
    else if(status==='partial')add(t,'warn','待补测 · '+t.partialReport.gap,'open',manage?'查看并补测':'查看');
    else if(status==='failed')add(t,'bad','任务失败'+(t.error?'：'+t.error:''),'open',fix);
    else if(status==='stopped')add(t,'idle','任务已停止'+(t.error?'：'+t.error:''),'open',fix);
    else if(!stale&&(t.stalled||delivering?.stalled)){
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
    const followup=messages.filter(m=>m.to===t.id&&m.status==='handled'&&m.reply&&!m.inline).at(-1);
    if(followup)add(t,'info','后续回信（保留原验收）：'+followup.reply.slice(0,120),'open','查看详情');
    const unconfirmed=messages.filter(m=>m.to===t.id&&m.status==='delivered');
    if(unconfirmed.length)add(t,'warn',unconfirmed.length+' 封已送达，未回执，重跑前请核对成果','open','查看来信');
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
function displayStatus(b,status,t){
  const kind=cursor===null && t?.status==='queued' && t.waiting?.kind;
  if(kind==='projectBlocked')return {tone:'bad',label:'项目复核受阻'};
  if(kind==='projectClarify')return {tone:'wait',label:'待确认'};
  if(kind==='projectReview')return {tone:'wait',label:'项目复核中'};
  const tone=b.active?'busy':b.stalled?'bad':b.hold?'wait':TONE[status]||'idle';
  const label=b.active||b.hold?b.label:statuses[status]||status;
  return {tone,label};
}
function memberCard(t,rows,full,roster,b){
  const live=cursor===null,status=roster.status.get(t.id);
  const {tone,label}=displayStatus(b,status,t);
  const stale=live&&syncLost();
  const card=element('div','member tone-'+tone);card.dataset.member=t.id;
  card.style.setProperty('--tint',ROLES[roleOf(t)][2]);
  const open=keyed(button('',()=>choose(t),'memberOpen'),'open:'+t.id);
  if(selected===t.id)open.setAttribute('aria-current','true');
  const main=element('span','memberMain'),head=element('span','memberHead');
  head.append(element('b','handle',handle(t.id)),element('span','role',roleLabel(t)),pill(tone,label));
  main.append(head,element('span','memberTitle',t.title));
  let running=null;
  if(live){
    const usage=memberUsage(t.id);
    if(usage)main.append(element('span','usageLine',usageLabel(usage)));
    const w=waitInfo(t,roster,state.paused);
    if(w)main.append(waitLine({...w,text:recoveryAdvice(t,w)}));
    if(!stale)running=(state.messages||[]).find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
    if(running)main.append(waitLine({kind:'replying',text:'正在处理 '+(running.from==='@user'?'你':handle(running.from))+' 的来信'}));
    if(!stale&&(activeTask(t)&&t.stalled||running?.stalled))main.append(waitLine({kind:'stalled',text:recoveryAdvice(t,w,running)}));
    if((status==='returned'||status==='reviewBlocked')&&t.verdict?.reason)
      main.append(element('span','memberError',t.verdict.reason));
    else if(t.status==='failed')main.append(element('span','memberError',recoveryAdvice(t)));
  }
  const latest=latestDelivery(t.id,rows);
  if(latest){
    const line=element('span','latest');
    line.append(element('small','',(stale?'上次同步 · ':'')+(latest.kind==='mailReply'?'最新回信':'最新交付')+' #'+latest.no),element('span','',latest.text));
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
  open.setAttribute('aria-label',handle(t.id)+'，'+roleLabel(t)+'，'+label+'。'+t.title);
  card.append(open);
  if(live&&running&&!state.viewOnly){
    const row=element('div','memberActions');row.append(keyed(stopMailButton(t,running),'stopmail:'+t.id));card.append(row);
  }
  return card;
}

// ── Overview ──────────────────────────────────────────────────────────────
// A honeycomb row: one cell per member, coloured by status, in roster order.
function comb(bees,roster,people){
  const box=element('section','comb');box.setAttribute('aria-label','成员状态一览');
  const cells=element('div','cells'),tally={done:0,busy:0,wait:0,bad:0,idle:0};
  const workers=bees.filter(t=>t.id!=='@plan');
  for(const t of bees){
    const b=people.get(t.id),status=roster.status.get(t.id);
    const {tone,label}=displayStatus(b,status,t);
    if(t.id!=='@plan')tally[tone]++;
    const mark=memberMark(t.id);
    const cell=keyed(button('',()=>choose(t),'cell tone-'+tone+(selected===t.id?' chosen':'')),'cell:'+t.id);
    cell.append(portrait(roleOf(t)),element('small','',mark?mark.number:'后'));
    cell.classList.toggle('working',b.active);
    cell.title=handle(t.id)+' · '+label+' · '+t.title;
    cell.setAttribute('aria-label',handle(t.id)+'，'+label);
    cells.append(cell);
  }
  const sum=element('p','tally');
  const part=(tone,text)=>{if(text){const s=element('span','tone-'+tone);s.append(element('i'),document.createTextNode(text));sum.append(s);}};
  if(workers.length){
    part('done',tally.done+' / '+workers.length+' 已交付');
    part('busy',tally.busy&&tally.busy+' 进行中');
    part('wait',tally.wait&&tally.wait+' 等待');
    part('bad',tally.bad+tally.idle&&(tally.bad+tally.idle)+' 需处理');
  }else if(people.has('@plan'))part('idle','蜂后 · '+people.get('@plan').label);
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
  const stage=w.worktreeDiscarded&&w.acceptance?.stage!=='applied'?'discarded':w.acceptance?.stage||w.reviewStage;
  const [tone,label]=({checking:['review',w.reworkCount?'等待复验':'等待验收'],passed:['done','验收通过 · 待手动合回'],
    applied:['done',w.worktreeDiscarded?'已合回 · 副本已清理':'已合回'],discarded:['idle','工作树已丢弃'],reworking:w.status==='done'?['review','等待复验']:['busy','返工中'],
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
    const commands=t.snapshot?.commands||t.checkEvidence?.commands||[];
    row.append(link(t),element('span','',verdict));
    if(commands.length)row.append(element('small','',commands.length+' 项检查 · 退出码 '+commands.slice(-4).map(c=>c.exitCode).join(' / ')));
    card.append(row);
    if(details&&t.verdict)card.append(element('p','reviewReason',t.verdict.reason));
  }
  return card;
}
function drawOverview(bees,rows,people){
  const overview=$('overview');
  rebuild(overview,()=>{
    const root=element('div','brief'),rail=element('div','roster');
    const goalOpen=overview.querySelector('[data-key="goal"]')?.parentElement.open;
    const unsentOpen=overview.querySelector('[data-key="unsent"]')?.parentElement.open;
    overview.replaceChildren(root,rail);
    const goal=state.goal;
    if(goal && goal!==$('heading').textContent){
      const card=element('details','overviewGoal');
      card.open=!!goalOpen;card.append(keyed(element('summary','',goal.split('\n')[0]),'goal'),element('p','instruction',goal));root.append(card);
    }
    const roster=memberView(bees,cursor===null);
    root.append(comb(bees,roster,people));
    const workers=bees.filter(t=>t.id!=='@plan'),planner=bees.find(t=>t.id==='@plan');
    const writers=workers.filter(t=>workers.some(x=>x.reviewOf===t.id));
    if(writers.length){
      root.append(sectionHead('代码验收',writers.length));
      for(const w of writers)root.append(reviewCard(w,workers.filter(t=>t.reviewOf===w.id)));
    }
    if(cursor===null){
      const manage=!state.viewOnly;
      const steps=nextSteps({workers,planner,stale:syncLost(),messages:state.messages||[],paused:state.paused,manage});
      const jump=$('jumpSteps'),title=manage?'需要你处理':'需要关注';
      jump.hidden=!steps.length;
      if(steps.length){
        const heading=sectionHead(title,steps.length);
        heading.id='attentionList';heading.tabIndex=-1;
        root.append(heading);
        jump.textContent=title+' '+steps.length+' ↓';
        jump.onclick=()=>{heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});};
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
      const mail=state.connection==='ready'&&!$('connection').dataset.offline?mailActivity(state.messages||[],tasks()):[];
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
    const title=element('h2','rosterTitle','成员与进度');
    title.append(keyed(button('全部成员',()=>changeView('list'),'seeAll'),'seeAll'));
    rail.append(title);
    const list=element('div','members');
    for(const t of [planner,...workers].filter(Boolean))list.append(memberCard(t,rows,false,roster,people.get(t.id)));
    rail.append(list);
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
function drawRecords(bees,rows,people){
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
      const roster=memberView(bees,cursor===null);
      const filtered=bees.filter(t=>[handle(t.id),t.title,roleLabel(t),t.model,t.effectiveModel,people.get(t.id).label,statuses[roster.status.get(t.id)]].join(' ').toLowerCase().includes(q));
      for(const [label,members] of [['协调者',filtered.filter(t=>t.id==='@plan')],['工作成员',filtered.filter(t=>t.id!=='@plan')]]){
        if(!members.length)continue;
        root.append(sectionHead(label,members.length));
        const list=element('div','members');members.forEach(t=>list.append(memberCard(t,rows,true,roster,people.get(t.id))));root.append(list);
      }
    }
    if(!root.children.length)root.append(element('p','empty',q||memberFilter?'没有匹配的记录，换个关键词或成员试试。':'还没有记录。'));
  });
}

// ── Frame renderer ───────────────────────────────────────────────────────
// One canvas and one replay clock. Only the full map has network modes and tracking.
function showsHive(){return view==='overview'||view==='map'&&graphMode==='hive';}
// A worker can be busy without a single route. Keep the full roster above
// every map, independent of the selected member, route page and animation.
function drawWorkNow(people,live,unknown){
  const root=$('workNow'),active=people.filter(b=>b.active);
  const pending=people.filter(b=>b.hold&&b.hold!=='unknown');
  const title=unknown?(state.connection==='正在连接'?'正在连接':'连接中断')+' · 工作状态待确认':active.length?
    (live?'正在工作':'当时在工作')+' · '+active.length:(live?'当前无人工作':'这一步无人工作');
  const rows=unknown?[]:[...active,...pending];
  const key=JSON.stringify([title,rows.map(b=>[b.id,b.n,b.role,b.label,b.title,b.active])]);
  if(root.dataset.key===key)return;
  root.dataset.key=key;
  root.className=unknown?'uncertain':active.length?'occupied':'';
  rebuild(root,()=>{
    root.replaceChildren(element('strong','',title));
    if(!rows.length)return;
    const list=element('div','workList');
    for(const b of rows){
      const item=keyed(button('',()=>openDetail(b.id),b.active?'working':'onHold'),'work:'+b.id);
      item.dataset.id=b.id;
      item.title=handle(b.id)+' · '+b.label+' · '+b.title;
      item.append(avatar(b),element('b','',handle(b.id)),element('span','',b.label),element('small','',b.title));
      list.append(item);
    }
    root.append(list);
  });
}
function hiveRender(){
  const data=entries(),i=frame(),bees=team(),rows=posts(data.slice(0,i+1));
  const live=cursor===null;
  $('flag').textContent=live?'Swarm'+((state.panelVersion||state.swarmVersion)?' v'+(state.panelVersion||state.swarmVersion):''):'历史回放';
  $('heading').textContent=(state.title||state.goal||'蜂群工作台').split('\n')[0];
  // In a history frame the counts describe that moment, not the run so far.
  $('postCount').textContent=rows.length;$('memberCount').textContent=bees.length;
  for(const [v,id] of [['overview','overviewTab'],['board','boardTab'],['list','listTab'],['map','mapTab'],['usage','usageTab']]){
    $(id).setAttribute('aria-current',view===v?'page':'false');$(id).classList.toggle('current',view===v);
  }
  $('usage').hidden=view!=='usage';
  $('usageHistory').hidden=!!state.viewOnly;
  if(view!=='overview'||!live)$('jumpSteps').hidden=true;
  $('graph').hidden=view!=='map'&&view!=='overview';$('overview').hidden=view!=='overview';$('browse').hidden=!['board','list'].includes(view);
  $('boardMode').hidden=view!=='board';
  $('clearEdge').hidden=view!=='board'||!boardEdge;
  if(boardEdge)$('clearEdge').textContent='只看 '+handle(boardEdge.from)+' → '+handle(boardEdge.to)+'　显示全部';
  $('who').hidden=view!=='board';
  if(view==='list'){$('latest').hidden=true;$('query').placeholder='搜索成员、职责或模型';}
  const garden=showsHive();
  $('graph').classList.toggle('inlineHive',view==='overview');
  const offline=!!$('connection').dataset.offline;
  const unknown=live&&syncLost();
  if(!live||garden||view!=='map'||unknown)routeDemo=false;
  $('routeBar').hidden=view!=='map'||garden;
  $('followBar').hidden=!garden||view==='overview';
  if($('graph').hidden)stopFlight();
  if(!garden||view==='overview'){$('trace').hidden=true;tracking='';}
  if(tracking&&!bees.some(b=>b.id===tracking))tracking='';
  const beats=garden?flightBeats(data,tracking):null;
  const beat=beats&&!live?beats.find(b=>b.last===i):null;
  const e=flightCaption(data,i,tracking);
  const key=JSON.stringify([offline,state.connection,approvalKeys(state),live&&state.usage,view,graphMode,tracking,boardMode,boardEdge,mailPage,selected,cursor,queries[view],memberFilter,state.paused,state.viewOnly,state.maxReworks,
    bees.map(t=>[t.id,t.title,t.model,t.effectiveModel,t.effort,t.waiting,t.awaitingApproval,t.status,t.stalled,t.stalled&&t.lastActivityAt,t.error,t.dependencies,t.waitingMail,t.worktree?.pendingFiles,t.acceptance,t.reviewOf,t.verdict,t.snapshot?.commands?.length]),
    (state.messages||[]).filter(m=>view==='board'||['queued','delivering'].includes(m.status)).map(m=>[m.id,m.to,m.inline,m.status,m.accepted,m.stalled,m.stopRequested,m.readyAt,m.deliveredAt,m.ended,m.receipt]),data.length]);
  if(key!==lastScene){
    lastScene=key;
    const staff=$('graph').hidden&&view!=='list'?[]:currentStations(bees);
    const people=new Map(staff.map(b=>[b.id,b]));
    if(!$('graph').hidden)drawWorkNow(staff,live,unknown);
    if(view==='usage')drawUsage();
    else if(view==='overview'){
      $('view').classList.remove('network');
      drawOverview(bees,rows,people);
      drawHive(bees,beat,staff);
    }
    else if(view==='map'){
      $('view').classList.toggle('network',graphMode!=='hive');
      for(const [v,id] of [['flow','flowMode'],['mention','mentionMode'],['hive','hiveMode']]){$(id).classList.toggle('current',graphMode===v);$(id).setAttribute('aria-pressed',String(graphMode===v));}
      if(garden)drawHive(bees,beat,staff);else drawNetwork(bees,rows,people);
    }else drawRecords(bees,rows,people);
  }
  $('legend').textContent=garden?'点一只蜂追踪收发，再点一次回到全景。信封代表派工或通信，蓝色文件夹代表代码，红叉为退回，绿勾为通过。':graphMode==='flow'?'文件包表示派工或交接。':'线路按寄信计数，确认送达才飞出气泡。';
  if(view==='map' && graphMode!=='hive')$('legend').textContent+=(routeDemo?'正在演示历史路线。':'')+($('view').classList.contains('ring')?'线越粗，次数越多。悬停突出相关路线，点线查看留言。':'数字为累计次数，点连线查看留言。')+(unknown?'当前工作成员待确认。':'绿色标记表示'+(live?'现在':'当时')+'正在工作。');
  const steps=beats?beats.map(b=>b.last):replaySteps(data),position=stepPosition(steps);
  const routes=beat&&beat.first!==beat.last?flightPaths(data,beat.first,i,tracking):[];
  const group=routes.length>1?routes.map(p=>handle(p.from)+' → '+handle(p.to)).join('　'):'';
  $('graph').classList.toggle('history',!live);
  $('liveState').textContent=unknown?'待同步':live?'实时':'历史画面';
  $('liveState').className='liveState '+(live&&!unknown?'isLive':'isHistory');
  $('liveNote').textContent=unknown?'当前状态待确认。':live?'显示当前状态，新记录会自动出现。':'只显示 '+(e?timeLabel(e.at):'')+' 之前发生的事。';
  $('eventLabel').textContent=e?(unknown?'上次记录 · ':'')+(group?routes.length+' 组同步 · ':'')+(eventLabel(e)||'动态'):'等待记录';
  $('stamp').textContent=e?(unknown?'记录时间 · ':'')+'第 '+(position+1)+' / '+steps.length+' 步　'+timeLabel(e.at):'';
  $('caption').textContent=group||(e?describe(e,bees):'任务开始后可以逐步复盘。');
  $('scrub').max=Math.max(0,steps.length-1);$('scrub').value=Math.max(0,position);
  $('scrub').setAttribute('aria-valuetext',e?'第 '+(position+1)+' 步，共 '+steps.length+' 步，'+timeLabel(e.at):'没有记录');
  $('play').textContent=playing?'Ⅱ':'▶';$('play').ariaLabel=playing?'暂停复盘':'播放复盘';
  $('play').disabled=!steps.length;$('export').disabled=!steps.length||exporting;
  $('first').disabled=position<=0;$('prev').disabled=position<=0;$('next').disabled=position>=steps.length-1;$('scrub').disabled=!data.length;
  $('live').textContent=syncLost()?'回到上次记录':'回到实时';
  $('live').disabled=live;
}

// ── Relationship map: DOM nodes on top, Canvas for lines underneath ──────
// One stable position per roster id. Walk down one half, then mirror it.
// Stretch only gaps where neighbouring names or status tags would overlap.
function ringLayout(ids,w){
  const n=ids.length,coords=new Map();
  const card=Math.min(166,Math.max(78,Math.floor((w-30)*2.45/(n+3))));
  const rx=(w-card)/2-14,ry=Math.min(258,Math.max(135,w*.20,n*12));
  const side=[[0,0]];
  for(let i=1;i<=n/2;i++){
    const angle=i*2*Math.PI/n;
    const x=i*2===n?0:Math.max(card/2+8,rx*Math.sin(angle));
    const [px,py]=side[i-1];
    const gap=ry*(Math.cos((i-1)*2*Math.PI/n)-Math.cos(angle));
    side.push([x,py+Math.max(gap,Math.abs(x-px)<card+14?65:24)]);
  }
  ids.forEach((id,i)=>{
    const [dx,dy]=side[Math.min(i,n-i)];
    coords.set(id,[w/2+(i>n/2?-dx:dx),n===1?96:53+dy]);
  });
  return {coords,w,card,height:n===1?192:side.at(-1)[1]+104};
}
// Bow adjacent chords into the ring. Reciprocal arrows take opposite sides.
// Trim the curve at the cards so the arrow, parcel and hit area agree.
function ringRoute([x,y],[u,v],{card,w,height},reciprocal){
  const dx=u-x,dy=v-y,len=Math.hypot(dx,dy)||1;
  const bend=reciprocal?Math.min(32,len*.19):0;
  const pull=Math.min(.34,116/len);
  const cx=(x+u)/2+(w-x-u)*pull/2-dy/len*bend;
  const cy=(y+v)/2+(height-y-v)*pull/2+dx/len*bend;
  function at(t){
    const a=1-t;
    return [a*a*x+2*t*a*cx+t*t*u,a*a*y+2*t*a*cy+t*t*v];
  }
  function trim(start,end,a,b){
    for(let i=0;i<10;i++){
      const t=(start+end)/2,[px,py]=at(t);
      if(Math.abs(px-a)<card/2+5&&Math.abs(py-b)<24)start=t;
      else end=t;
    }
    return end;
  }
  const first=trim(0,1,x,y),last=trim(1,0,u,v);
  return t=>at(first+(last-first)*t);
}
function ringLinks(links,layout){
  const {coords,card}=layout,labels=[];
  const pairs=new Set(links.map(l=>l.from+'>'+l.to));
  for(const l of links){
    l.point=ringRoute(coords.get(l.from),coords.get(l.to),layout,pairs.has(l.to+'>'+l.from));
    l.ring=true;
    if(l.count<2)continue;
    for(const t of [.68,.32,.55,.82,.18,.45]){
      const [x,y]=l.point(t);
      if(labels.some(([u,v])=>Math.hypot(x-u,y-v)<24))continue;
      if([...coords.values()].some(([u,v])=>Math.abs(x-u)<card/2+9&&Math.abs(y-v)<32))continue;
      l.label=[x,y];labels.push(l.label);break;
    }
  }
}
function memberLayout(ids,w){
  const coords=new Map(),cols=Math.max(2,Math.min(4,Math.floor(w/145)));
  let height=235;
  ids.forEach((id,i)=>{
    const x=i?((i-1)%cols+.5)*w/cols:w/2;
    const y=i?160+Math.floor((i-1)/cols)*116:48;
    height=Math.max(height,y+62);coords.set(id,[x,y]);
  });
  return {coords,height};
}
// Keep the visible route, the clickable area and the exported path on the same curve.
function deliveryRoute([x,y],[u,v]){
  const dx=u-x,dy=v-y;
  const cx=(x+u)/2+(dy===0?0:Math.sign(dy)*Math.min(45,Math.abs(dy)*.32));
  const cy=(y+v)/2-(dy===0?Math.sign(dx)*76:Math.min(42,Math.abs(dx)*.18));
  return t=>{
    const a=1-t;
    return [a*a*x+2*t*a*cx+t*t*u,a*a*y+2*t*a*cy+t*t*v];
  };
}
function deliveryLinks(rows,mode,layout,people){
  return edgeGroups(rows,mode).filter(l=>people.has(l.from)&&people.has(l.to)).map(({from,to,posts})=>{
    const indices=mode==='mention'?posts.map(p=>p.readIndex).filter(Number.isInteger).sort((a,b)=>a-b):posts.map(p=>p.i);
    return {from,to,count:posts.length,index:indices.at(-1)??-1,indices,
      point:layout.card?null:deliveryRoute(layout.coords.get(from),layout.coords.get(to))};
  });
}
function parcel(ctx,mention,x,y,p){
  ctx.save();ctx.translate(x,y);
  ctx.rotate((p-.5)*.32);
  const rect=(x,y,w,h,c)=>{ctx.fillStyle=c;ctx.fillRect(x,y,w,h)};
  const flap=Math.sin(10*Math.PI*p);
  for(const side of [-1,1]){
    ctx.save();ctx.scale(side,1);ctx.translate(10,-2);ctx.rotate(-.4+flap*.55);
    rect(0,-5,12,8,'#446474');rect(2,-7,8,2,'#446474');rect(2,-5,8,5,'#fffefa');
    rect(0,0,8,5,'#446474');rect(1,1,5,2,'#97e4ff');ctx.restore();
  }
  if(mention){
    const ink='#16435c';
    rect(-12,-10,24,19,ink);rect(-10,-12,20,23,ink);rect(-7,9,6,5,ink);
    rect(-10,-8,20,15,'#cbf6ff');rect(-8,-10,16,19,'#cbf6ff');rect(-5,7,3,5,'#cbf6ff');
    ctx.textAlign='center';ctx.fillStyle=ink;ctx.font='bold 16px monospace';ctx.fillText('@',0,4);
  }else{
    const ink='#683a1b';
    rect(-13,-8,26,18,ink);rect(-12,-11,12,5,ink);rect(-11,-7,22,15,'#e88d29');
    rect(-10,-9,8,3,'#ffd258');rect(-8,-12,17,13,ink);rect(-6,-10,13,11,'#fffce8');
    rect(-4,-8,9,1,'#a16b33');rect(-4,-5,6,1,'#a16b33');
    rect(-13,-3,26,12,ink);rect(-11,-1,22,9,'#ffbc36');rect(-11,-1,22,2,'#fff197');
    rect(-2,1,5,5,'#c05425');rect(-1,1,3,3,'#fffbee');
  }
  ctx.restore();
}
// Only the ring overlays paths. Keep isolated lanes and the current delivery solid.
function routeOpacity(link,total,{busy,highlight,focused,focus}){
  if(!link.ring||highlight||focused)return 1;
  if(focus)return .08;
  const density=Math.min(1,Math.max(0,(total-5)/20));
  return busy ? .32-.19*density : .65-.39*density;
}
function paintRoutes(ctx,links,mode,moving,dark=false,focus=null){
  const mention=mode==='mention';
  const ink=mention?'#176699':'#a35c14',accent=mention?'#4fcef6':'#ffbb34';
  ctx.save();
  for(const link of links){
    const {point,count}=link,highlight=moving.find(f=>f.link===link);
    const focused=focus&&(focus===link.source||focus===link.target||focus===link.hit);
    const color=highlight||focused?(dark?accent:ink):dark?'#81a49e':link.ring?'#7e908b':mention?'#7aaabd':'#c5a674';
    ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;
    ctx.globalAlpha=routeOpacity(link,links.length,{busy:moving.length,highlight,focused,focus});
    ctx.lineWidth=(highlight||focused?2.5:1.35)+Math.min(3,Math.log2(count));
    ctx.setLineDash(link.ring&&!highlight?[]:mention?[3,5]:[7,4]);ctx.lineDashOffset=highlight?-highlight.p*44:0;
    ctx.beginPath();ctx.moveTo(...point(0));
    for(let i=1;i<=24;i++)ctx.lineTo(...point(i/24));
    ctx.stroke();
    const [x,y]=point(link.ring?1:.61),[tx,ty]=point(link.ring?1.01:.63);
    ctx.translate(x,y);ctx.rotate(Math.atan2(ty-y,tx-x));
    ctx.beginPath();ctx.moveTo(link.ring?0:6,0);ctx.lineTo(link.ring?-9:-4,-5);ctx.lineTo(link.ring?-9:-4,5);ctx.fill();ctx.restore();
    if(count>1&&(!link.lane||dark)&&(!link.ring||link.label||focused)){
      const [x,y]=link.label||point(.40);
      ctx.fillStyle=dark?'#23444e':'#fff';ctx.beginPath();ctx.arc(x,y,10,0,Math.PI*2);ctx.fill();
      ctx.fillStyle=dark?accent:ink;ctx.textAlign='center';ctx.font='bold 12px monospace';ctx.fillText(String(count),x,y+4,19);
    }
  }
  for(const {link:active,p} of moving){
    const t=Math.min(1,p/.8),q=t*t*(3-2*t);
    if(t<1){
      for(let i=1;i<=5;i++){
        const [x,y]=active.point(Math.max(0,q-i*.032));
        ctx.fillStyle=accent;ctx.fillRect(x,y,6-i,6-i);
      }
      const [x,y]=active.point(q);
      ctx.save();
      ctx.globalAlpha=Math.min(1,t*10,(1-t)*10);
      parcel(ctx,mention,x,y,q);ctx.restore();
    }
    if(p>receiveAt&&p<1){
      const [x,y]=active.lane?[active.lane.right,active.lane.y]:active.point(1),bounce=Math.sin(Math.PI*(p-receiveAt)/(1-receiveAt));
      ctx.fillStyle=accent;
      for(const side of [-1,1]){
        const xx=x+side*(21+8*bounce),yy=y-22-10*bounce;
        ctx.fillRect(xx-5,yy-1,11,3);ctx.fillRect(xx-1,yy-5,3,11);
      }
      ctx.fillStyle=dark?accent:ink;ctx.textAlign='center';ctx.font='bold 16px monospace';
      ctx.fillText(mention?'!':'+',x,y-23-8*bounce);
    }
  }
  ctx.restore();
}

function sizeCanvas(w,h){
  const c=$('lines'),scale=Math.min(devicePixelRatio,2,Math.sqrt(2400000/(w*h)));
  const width=Math.round(w*scale),height=Math.round(h*scale);
  if(c.width!==width)c.width=width;
  if(c.height!==height)c.height=height;
  c.style.width=w+'px';c.style.height=h+'px';
  const ctx=c.getContext('2d');ctx.setTransform(width/w,0,0,height/h,0,0);return ctx;
}
const routesPerPage=5,laneHeight=84;
let routeLayout='',routeMember='',routePage=0,routeDemo=false,workingRoutes=false;
function crowdedRoutes(links,layout,people,w){
  if(!links.length)return false;
  if(links.length>6||people.size>7||w<500&&links.length>2)return true;
  // Even a sparse map can run a long diagonal directly through a third card.
  for(const link of links){
    for(const id of people.keys()){
      if(id===link.from||id===link.to)continue;
      const [x,y]=layout.coords.get(id);
      for(let i=1;i<20;i++){
        const [u,v]=link.point(i/20);
        if(Math.abs(x-u)<(id==='@plan'?78:65)&&Math.abs(y-v)<30)return true;
      }
    }
  }
  return false;
}
function routeRows(links,w,member='',requested=0){
  const matching=links.filter(l=>!member||l.from===member||l.to===member).sort((a,b)=>b.index-a.index);
  const pages=Math.max(1,Math.ceil(matching.length/routesPerPage)),page=Math.max(0,Math.min(requested,pages-1));
  const card=Math.max(68,Math.min(152,Math.floor((w-100)/2))),pad=w<440?5:20;
  const inset=pad+card/2,edge=pad+card+2;
  const visible=matching.slice(page*routesPerPage,(page+1)*routesPerPage).map((link,i)=>{
    const y=laneHeight*(i+.5)+4;
    return {...link,lane:{card,left:inset,right:w-inset,y},point:t=>[edge+t*(w-2*edge),y]};
  });
  return {visible,total:matching.length,page,pages,height:Math.max(1,visible.length)*laneHeight};
}
function routeControls(bees,total,pages){
  const filter=$('routeMember');
  filter.replaceChildren(new Option('全部成员',''),...bees.map(t=>new Option(handle(t.id),t.id)));
  filter.value=routeMember;
  $('routeCount').textContent=total+' 条路线'+(pages>1?' · '+(routePage+1)+' / '+pages:'');
  $('routePrev').hidden=$('routeNext').hidden=pages===1;
  $('routePrev').disabled=routePage===0;$('routeNext').disabled=routePage+1>=pages;
}
function routeNode(t,x,y,key,b,width){
  const node=keyed(button('',()=>choose(t),'netNode'+(b.active?' working':b.hold&&b.hold!=='unknown'?' onHold':'')+(selected===t.id?' picked':'')),key);
  if(t.id==='@plan')node.classList.add('queenNode');
  if(width)node.style.width=width+'px';
  node.dataset.id=t.id;node.style.left=x+'px';node.style.top=y+'px';
  const name=t.id==='@plan'&&width<137?'蜂后':handle(t.id).slice(1);
  node.append(portrait(roleOf(t)),badge(t),element('span','',name));
  if(b.active||b.hold&&b.hold!=='unknown')node.append(element('small','workBadge',b.label));
  node.title=handle(t.id)+' · '+b.label+' · '+t.title;node.setAttribute('aria-label',node.title);
  return node;
}
function routeButton(l,hitRadius=11){
  const hit=keyed(button('',()=>inspectEdge(l.from,l.to),'edgeHit'),'edge:'+l.from+'>'+l.to);
  hit.title=handle(l.from)+' → '+handle(l.to)+' · 查看 '+l.count+' 条相关留言';
  if(l.indices.length<l.count)hit.title+=' · 已确认送达 '+l.indices.length+' 条';
  hit.setAttribute('aria-label',hit.title);
  if(l.lane){
    hit.classList.add('laneHit');hit.style.top=(l.lane.y-4-laneHeight/2)+'px';
    hit.append(element('span','laneCount',l.count+' 次'));
  }else{
    const upper=[],lower=[];
    for(let i=0;i<=20;i++){
      const t=i/20,[x,y]=l.point(t),[u,v]=l.point(t+.01),angle=Math.atan2(v-y,u-x);
      const side=k=>(x-k*Math.sin(angle))+'px '+(y+k*Math.cos(angle))+'px';
      upper.push(side(hitRadius));lower.unshift(side(-hitRadius));
    }
    hit.style.clipPath='polygon('+upper.concat(lower).join(',')+')';
  }
  return hit;
}
const routeDuration=2250;
// The last 28% is the receiving gesture. Give each recipient one gesture
// at a time, including flights retained from a previous poll.
const receiveAt=.72,arrivalGap=Math.round(routeDuration*(1-receiveAt))+30;
// The edge count is cumulative. Only newly appended timeline positions fly.
// Rebind by endpoints after paging or layout changes, preserving elapsed time.
function routeFlights(previous,links,last,now){
  const flights=[],incoming=[],nextArrival=new Map();
  for(const f of previous){
    if(f.start+routeDuration<=now)continue;
    const link=links.find(l=>l.from===f.link.from&&l.to===f.link.to);
    if(!link)continue;
    flights.push({...f,link});
    nextArrival.set(link.to,Math.max(nextArrival.get(link.to)??0,f.start+arrivalGap));
  }
  for(const link of links)for(const index of link.indices){
    if(index>last)incoming.push({link,index});
  }
  incoming.sort((a,b)=>a.index-b.index);
  for(const [i,{link,index}] of incoming.entries()){
    const start=Math.max(now+i*85,nextArrival.get(link.to)??0);
    flights.push({link,index,start});
    nextArrival.set(link.to,start+arrivalGap);
  }
  return flights;
}
// Multiple routes can share an endpoint in a sparse map.
function routeHighlights(){
  const previous=new Map();
  function update(name,nodes){
    const before=previous.get(name)||new Set();
    for(const node of before)if(!nodes.has(node))node.classList.remove(name);
    for(const node of nodes)if(!before.has(node))node.classList.add(name);
    previous.set(name,nodes);
  }
  return moving=>{
    const linked=new Set(),sending=new Set(),receiving=new Set();
    for(const {link,p} of moving){
      linked.add(link.source);linked.add(link.target);
      if(p<.25)sending.add(link.source);
      if(p>receiveAt&&p<1)receiving.add(link.target);
    }
    update('linked',linked);update('sending',sending);update('receiving',receiving);
  };
}
function drawNetwork(bees,rows,people){
  const root=$('nodes'),w=$('stage').clientWidth;if(!w)return;
  const mode=graphMode,ids=currentRoster();
  const lanes=routeLayout?routeLayout==='rows':w<500&&ids.length>4;
  const layout=lanes?memberLayout(ids,w):ringLayout(ids,w);
  $('view').classList.toggle('ring',!lanes);
  for(const [key,pressed] of [['rowsMode',lanes],['ringMode',!lanes]]){
    $(key).setAttribute('aria-pressed',String(pressed));
    $(key).classList.toggle('current',pressed);
  }
  const lookup=new Map(bees.map(t=>[t.id,t])),nodes=new Map();
  if(!lookup.has(routeMember))routeMember='';
  const routes=deliveryLinks(rows,mode,layout,lookup);
  const all=workingRoutes?routes.filter(l=>people.get(l.from).active||people.get(l.to).active):routes;

  const last=frame(),live=cursor===null,now=performance.now();
  if(playing||cursor!==null&&scene?.last!==last)routePage=0;
  const page=lanes?routeRows(all,w,routeMember,routePage):null;
  routePage=page?.page??0;
  const links=page?.visible??all.filter(l=>!routeMember||l.from===routeMember||l.to===routeMember);
  routeControls(bees,page?.total??links.length,page?.pages??1);
  if(!lanes)ringLinks(links,layout);
  const h=page?.height??layout.height;
  const newestIndex=links.reduce((max,l)=>Math.max(max,l.index),-1);
  $('workingRoutes').setAttribute('aria-pressed',String(workingRoutes));
  $('routeDemo').hidden=!live||syncLost();
  const playable=links.filter(l=>l.indices.length);
  $('routeDemo').disabled=!playable.length&&!routeDemo;
  $('routeDemo').setAttribute('aria-pressed',String(routeDemo));
  $('routeDemo').textContent=routeDemo?'停止演示':'演示旧路线';
  const online=state.connection==='ready'&&!$('connection').dataset.offline;
  const demo=routeDemo,still=reducedMotion();
  const sameMode=scene?.mode===mode&&scene.live===live&&scene.demo===demo&&scene.online===online;
  const same=sameMode&&(live?scene.newestIndex===newestIndex:scene.last===last);
  const start=same?scene.start:now;
  // Establish a baseline on first load, returning to live, and reconnecting.
  const follow=live&&online&&sameMode&&!demo&&!still&&last>=scene.last;
  const flights=follow?routeFlights(scene.flights,links,scene.last,now):[];
  if(follow&&page?.pages>1){
    const elsewhere=all.filter(l=>l.index>scene.last&&
      (!routeMember||l.from===routeMember||l.to===routeMember)&&
      !links.some(v=>v.from===l.from&&v.to===l.to)).length;
    if(elsewhere)toast('其他页有 '+elsewhere+' 条路线更新');
  }
  stopFlight();
  $('stage').style.height=h+'px';
  $('view').classList.toggle('mention',mode==='mention');
  const ctx=sizeCanvas(w,h);
  ctx.clearRect(0,0,w,h);
  rebuild(root,()=>{
    root.replaceChildren();
    if(!lanes)for(const t of bees){
      const [x,y]=layout.coords.get(t.id);
      const node=routeNode(t,x,y,'node:'+t.id,people.get(t.id),layout.card);
      if((routeMember||workingRoutes)&&routeMember!==t.id&&!people.get(t.id).active&&!links.some(l=>l.from===t.id||l.to===t.id))node.classList.add('unrelated');
      nodes.set(t.id,node);
    }
    // Place short edges above long ones where they share an endpoint.
    const span=l=>{
      const [x,y]=l.point(0),[u,v]=l.point(1);
      return Math.hypot(x-u,y-v);
    };
    for(const l of lanes?links:[...links].sort((a,b)=>span(b)-span(a))){
      // A wide hit area on each spoke can completely mask its neighbour.
      const hit=l.hit=routeButton(l,links.length>12?5:11);
      root.append(hit);
      if(lanes){
        const {left,right,y,card}=l.lane;
        l.source=routeNode(lookup.get(l.from),left,y,hit.dataset.key+':from',people.get(l.from),card);
        l.target=routeNode(lookup.get(l.to),right,y,hit.dataset.key+':to',people.get(l.to),card);
        root.append(l.source,l.target);
      }else{
        l.source=nodes.get(l.from);l.target=nodes.get(l.to);
      }
    }
    for(const node of nodes.values())root.append(node);
    if(!links.length)root.append(element('small','noEdges',workingRoutes?'所选范围内暂无工作成员相关路线':routeMember?'该成员在此时没有相关记录':mode==='mention'?'截至此刻暂无具名 @提及':'截至此刻暂无交接'));
  });
  // Animate recorded routes only. Pointer movement must not teleport a parcel.
  const first=playable.findIndex(l=>l.index===newestIndex);
  const event=!live&&newestIndex===last?playable[first]:null;
  const duration=live?routeDuration:stepMs/playbackSpeed();
  const highlight=routeHighlights();
  let focus=null;
  const s=scene={mode,start,last,live,newestIndex,flights,demo,online,still,draw(time){
    const moving=[];
    if(demo&&playable.length){
      const cycle=Math.max(0,time-start)/duration;
      moving.push({link:playable[(first+Math.floor(cycle))%playable.length],p:s.still ? .5:cycle%1});
    }else if(event){
      moving.push({link:event,p:s.still ? .5:Math.min(1,(time-start)/duration)});
    }else{
      s.flights=s.still?[]:s.flights.filter(f=>time<f.start+duration);
      for(const f of s.flights)if(time>=f.start)moving.push({link:f.link,p:(time-f.start)/duration});
    }
    highlight(moving);
    ctx.clearRect(0,0,w,h);
    paintRoutes(ctx,links,mode,moving,false,focus);
    return s.flights.length>0||!!moving.length&&(demo||moving[0].p<1);
  }};
  if(!lanes){
    // Highlight without rebuilding the graph or starting another animation clock.
    const select=node=>{
      if(scene!==s||focus===node)return;
      focus=node;s.draw(performance.now());
    };
    for(const node of root.querySelectorAll('.netNode,.edgeHit')){
      node.onmouseenter=node.onfocus=()=>select(node);
      node.onmouseleave=node.onblur=()=>select(null);
    }
  }
  animateScene(s,now);
}

function describe(e,bees){
  const name=id=>{if(id==='@user')return '你';const t=bees.find(t=>t.id===id);return t?(handle(t.id)+' '+t.title):'蜂后';};
  if(reviewTransfers.includes(e.kind)||e.kind==='mailQueued'||e.kind==='mailRead')return name(e.from)+' → '+name(e.agent.id)+'　'+e.message;
  if(e.kind==='handoff')return name(e.from)+' → '+name(e.agent.id)+'，交付上游结果。';
  if(e.kind==='userMessage')return '你 → '+name(e.agent.id)+'　'+postText(e);
  return (e.kind==='assign'?'蜂后 → ':'')+name(e.agent.id)+'　'+e.message;
}
function placeBees(){
  if(!state?.goal||$('graph').hidden)return;
  const bees=team();
  if(!showsHive()){drawNetwork(bees,posts(entries().slice(0,frame()+1)),new Map(currentStations(bees).map(b=>[b.id,b])));return;}
  drawHive(bees,cursor===null?null:flightBeats(entries(),tracking).find(b=>b.last===frame()));
}
function choose(t){openDetail(t.id);}

// ── GIF export ───────────────────────────────────────────────────────────
let exporting=false;
function paintNetwork(ctx,art,people,ids,layout,links,mode,active,p){
  const coords=layout.coords;
  paintRoutes(ctx,links,mode,active?[{link:active,p}]:[],true);
  const positions=links[0]?.lane?links.flatMap(({from,to,lane})=>[[people.get(from),lane.left,lane.y],[people.get(to),lane.right,lane.y]]):
    Array.from(people.values(),t=>[t,...coords.get(t.id)]);
  for(const [t,x,y] of positions){
    const role=roleOf(t);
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
    const events=entries().slice(),mode=showsHive()?'hive':graphMode,title=$('heading').textContent;
    const hive=mode==='hive',focus=hive?tracking:'',speed=playbackSpeed(),ids=rosterIds(events,[]);
    const w=hive?($('stage').clientWidth<452?420:790):580;
    const layout=hive?flightLayout(ids,w,ids.length-1):memberLayout(ids,w);
    const compact=!hive&&ids.length>7;
    const h=(hive?layout.height:Math.max(routesPerPage*laneHeight,compact?0:layout.height))+92,canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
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
        if(e.kind==='removed')people.delete(e.agent.id);else people.set(e.agent.id,recordedAgent(e));
      }
      const e=events[last],bees=[...people.values()];
      const workers=stations(bees,ids,replyIds(events,last),false);
      const paths=flightPaths(events,first,last,focus);
      const all=hive?[]:deliveryLinks(posts(events.slice(0,last+1)),mode,layout,people);
      const links=!hive&&(compact||crowdedRoutes(all,layout,people,w))
        ?routeRows(all,w).visible:all;
      const active=links.find(l=>l.index===last);
      const duration=stepMs/speed,frames=hive||active?Math.max(3,Math.min(paths.length||active?13:6,Math.round(duration/66))):1;
      const label=(paths.length>1?paths.length+' 组同步 · ':'')+(eventLabel(e)||e.kind);
      for(let f=0;f<frames;f++){
        const p=(f+.5)/frames;
        ctx.fillStyle='#10252a';ctx.fillRect(0,0,w,h);
        if(hive)paintFlight(ctx,art,layout,workers,paths.map(l=>({...l,p})),(step+p)*stepMs/1000,focus);
        else if(compact&&!links.length){
          ctx.fillStyle='#d7e9e3';ctx.font='14px system-ui';
          ctx.fillText(mode==='mention'?'截至此刻暂无具名 @提及':'截至此刻暂无交接',24,40);
        }else paintNetwork(ctx,art,people,ids,layout,links,mode,active,p);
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
  const labels={development:'开发','check-blind':'独立盲审','check-regression':'固定回归',repair:'开发返工',
    'recheck-blind':'盲审复验','recheck-regression':'回归复验','planning-repair':'规划纠错'};
  for(const [phase,row] of Object.entries(u.phases||{}))
    body.append(element('p','usageExample',(labels[phase]||phase)+' · '+usageLabel(row)));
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
  const pending=(u?.cursors||[]).filter(c=>c.request?.state==='unknown');
  const warning=()=>{
    const checks=(u?.cursors||[]).filter(c=>c.request?.provider);
    const conflicts=(u?.cursors||[]).filter(c=>c.request?.conflict);
    if(conflicts.length)root.append(element('p','usageWarning','响应编号或用量冲突，请核对 '+conflicts.map(c=>c.id).join('、')));
    if(checks.length){
      const details=element('details','usageWarning');
      details.append(element('summary','','已核对 '+checks.length+' 个原请求。会话估算不代表实际扣费次数'));
      const labels={unavailable:'未返回',completed:'已结束',failed:'失败',inProgress:'执行中',interrupted:'中断',
        mismatch:'不匹配',ambiguous:'无法确定',invalid:'数据异常'};
      for(const c of checks){
        const {status,account}=c.request.provider;
        const cost=account.status==='estimate'?'估算 '+account.creditsMicros/1e6+' 积分'+
          (account.comparison==='different'?'，用量与本地不一致':''):'用量'+(labels[account.status]||'未知');
        details.append(element('p','',c.id+' · 轮次'+(labels[status]||'未确认')+' · '+cost));
      }
      root.append(details);
    }
    if(!pending.length)return;
    const empty=pending.filter(c=>c.waiting).length;
    root.append(element('p','usageWarning','中断待核对 '+pending.length+' 轮，其中 '+empty+' 轮暂无用量，'+
      (pending.length-empty)+' 轮仅有部分用量。重跑可能再次扣费。岗位 '+pending.map(c=>c.id).join('、')));
  };
  if(!u?.total.totalTokens){
    root.replaceChildren(element('p','empty',u?.missing?'等待 Codex 回传用量。':'暂无用量记录。旧版任务无法补算。'));
    warning();return;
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
    warning();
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
