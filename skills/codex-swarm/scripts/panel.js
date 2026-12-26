'use strict';
// panel.js — connection, actions, member detail, dialogs and event wiring.
// Views and state derivation live in hive.js (loaded first).
const $=id=>document.getElementById(id);
const fragment=location.hash.slice(1);
const storageKey='swarm-key:'+location.pathname;
const saved=sessionStorage.getItem(storageKey)||'';
const token=fragment||saved;
if(location.hash){sessionStorage.setItem(storageKey,token);history.replaceState(null,'',location.pathname);}
let state,selected,view='overview',closed=false,modalAction,toastTimer;
const tasks=()=>[state.planner,...state.tasks].filter(Boolean);
const element=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
async function api(path,body){
  const r=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await r.json();if(!r.ok)throw Error(data.error||r.statusText);return data;
}
function problem(msg){$('error').textContent=msg;$('error').hidden=!msg;}
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,2200);}
let validator,refreshId=0,lastSyncAt=0;
function syncLost(){return !!$('connection').dataset.offline||!['ready','idle'].includes(state.connection);}
function syncMessage(){
  const when=lastSyncAt?'最后同步 '+timeLabel(lastSyncAt)+'，下方是上次记录。':'尚未同步。';
  return when+'当前状态待确认，正在等待同步。';
}
async function refresh(){
  const id=++refreshId,headers={Authorization:'Bearer '+token};
  if(validator)headers['If-None-Match']=validator;
  let response,cached,next;
  try{
    response=await fetch('/state',{headers,cache:'no-store'});
    if(closed||id!==refreshId)return;
    // A 304 confirms our cached state, including on the first poll after an outage.
    cached=response.status===304;
    next=cached?state:await response.json();
  }catch(error){
    if(closed||id!==refreshId)return;
    throw error;
  }
  if(closed||id!==refreshId)return;
  if(!cached&&!response.ok)throw Error(next.error||response.statusText);
  if(!next)return;
  const changed=!state||next.version!==state.version||next.connection!==state.connection||approvalKeys(next)!==approvalKeys(state);
  const recovered=!!$('connection').dataset.offline;
  if(changed)state=next;
  delete $('connection').dataset.offline;
  if(!syncLost())lastSyncAt=Date.now();
  if(changed||recovered)render();
  if(!cached)validator=response.headers?.get('ETag');
}
async function action(body){
  await api('/action',body);problem('');await refresh();
}
function button(label,handler,cls=''){const b=element('button',cls,label);b.type='button';b.onclick=()=>Promise.resolve().then(handler).catch(e=>problem(e.message));return b;}
let lastDiagnosis,diagnosisBusy=false;
async function refreshDiagnosis(){
  if(diagnosisBusy)return;
  diagnosisBusy=true;
  $('refreshDiagnosis').disabled=true;
  try{
    // Older listeners count even an unknown authenticated route as activity.
    if(state?.diagnostics!==1)throw Error('此看板没有可用的诊断接口');
    const {diagnostics:d}=await api('/diagnostics');
    if(d?.source!=='live')throw Error('无法确认当前服务');
    const signature=JSON.stringify(d);
    if(signature!==lastDiagnosis?.signature)$('diagnosisReport').replaceChildren(diagnosisContent(d));
    lastDiagnosis={signature,data:d,at:timeLabel(Date.now())};
    $('diagnosisStamp').textContent='本机看板已连接 · '+lastDiagnosis.at;
  }catch{
    const report=$('diagnosisReport');
    report.replaceChildren(element('p','err','无法确认实时状态。看板可能已关闭或版本较旧，请在原聊天查看保存记录。'));
    if(lastDiagnosis){
      lastDiagnosis.signature=null;
      report.append(diagnosisContent(lastDiagnosis.data,true));
    }
    $('diagnosisStamp').textContent=lastDiagnosis?'上次查询 · '+lastDiagnosis.at:'未取得实时数据';
  }finally{
    diagnosisBusy=false;
    $('refreshDiagnosis').disabled=false;
  }
}
$('diagnose').onclick=()=>{
  $('diagnosis').showModal();
  refreshDiagnosis();
};
$('refreshDiagnosis').onclick=refreshDiagnosis;
$('dismissDiagnosis').onclick=()=>$('diagnosis').close();
$('openStorage').onclick=()=>{
  if(!state?.storage||state.viewOnly||cursor!==null)return;
  window.SwarmStorage.mount($('storageDialog'),body=>api('/storage',body),{
    folder:$('folder').textContent,
    onClose:()=>{if($('usageHistory').open)$('usageHistory').ontoggle();}
  });
};
function stopMailButton(t,m){
  const mailId=m.id;
  const b=button(m.stopRequested?'等待回信停止':'停止当前回信',()=>dialog('停止 '+handle(t.id)+' 的当前回信？',()=>{
    $('fields').append(element('p','','这会中断正在处理的回信。只想查看进度，请取消并打开成员详情。'));
    $('submit').textContent='确认停止';
  },()=>{
    const current=state.messages?.find(x=>x.to===t.id&&x.status==='delivering'&&!x.inline);
    if(syncLost())throw Error('回信状态待确认，请恢复连接后重试。');
    if(!current||current.id!==mailId||current.stopRequested)throw Error('回信状态已变化，请关闭后重新查看。');
    return action({op:'stop_mail',id:t.id});
  }));
  b.disabled=!!m.stopRequested;return b;
}
function approvalKeys(s){return (s.approvals||[]).map(c=>c.key).join(',');}
function showReviewQueue(manage){
  const box=$('reviewQueue');
  if(!box)return;
  const cards=manage?state.approvals||[]:[];
  const waits=cursor===null?state.tasks.filter(t=>t.environmentWait&&t.status==='queued'):[];
  const key=JSON.stringify([state.paused,cards,waits.map(t=>[t.id,t.environmentWait])]);
  if(box.dataset.key===key)return;
  box.dataset.key=key;box.replaceChildren();box.hidden=!cards.length&&!waits.length;
  if(cards.length)box.append(element('strong','','命令待审批 · '+cards.length));
  const visible=value=>String(value).replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  for(const c of cards){
    const row=element('div','approvalRow');
    row.append(element('span','','@'+c.member+' · '+visible(c.title)),
      button('核对命令',()=>dialog('单次审批 · @'+c.member,()=>{
        $('fields').append(element('p','err','命令可能在沙箱外运行，可影响本机文件或网络。请核对完整命令，只批准可信操作。'),
          element('p','info','工作目录 '+visible(c.cwd)),element('pre','result',visible(c.command)),
          element('p','result approvalReason','工蜂说明 · '+visible(c.reason||'未提供')),
          element('p','info','仅限当前命令，'+new Date(c.expires).toLocaleTimeString()+' 到期'));
        $('submit').textContent='仅批准这一次';
      },async()=>{
        if(state.viewOnly||cursor!==null||state.paused||Date.now()>=c.expires||
          !state.approvals?.some(x=>x.key===c.key))throw Error('任务暂停或申请失效，请核对最新状态');
        await action({op:'command_decision',key:c.key,decision:'accept'});
      })),button('拒绝',()=>action({op:'command_decision',key:c.key,decision:'decline'}),'danger'));
    box.append(row);
  }
  for(const t of waits){
    const w=t.environmentWait;
    box.append(element('p','info','@'+t.id+' · '+w.reason+'。尚未执行 · '+
      (state.paused?'调度已暂停':'环境复查 '+w.attempts+'/3，最早 '+new Date(w.next).toLocaleTimeString())));
  }
}
function render(){
  $('folder').textContent=state.cwd.split('/').pop()||state.cwd;$('folder').title=state.cwd;
  $('permission').textContent=state.viewOnly?'观看链接 · 只能查看':state.mode==='read-only'?'只读工作区':'可编辑工作区';
  $('connection').textContent=state.connection==='ready'?'Codex 在线':state.connection==='idle'?'后端休眠 · 追问时唤醒':state.connection;
  $('connection').title=state.connection==='idle'?'查看记录不会启动 Codex，继续执行时自动连接。':'';
  if($('connection').dataset.offline)$('connection').textContent='连接中断 · 显示上次记录';
  const notice=$('syncNotice');
  notice.hidden=cursor!==null||!syncLost();
  const message=notice.hidden?'':syncMessage();
  if(notice.textContent!==message)notice.textContent=message;
  $('light').classList.toggle('on',state.connection==='ready'&&!$('connection').dataset.offline);
  if(state.projectReview){
    const box=$('projectGate');box.hidden=cursor!==null;
    const a=state.projectAudit||{},issues=a.alignment?.issues||[];
    const stages={discover:'独立拆题',relocate:'重新核对引文',replan:'修正分工',align:'核对分工',working:'分项执行',clarify:'部分岗位暂停',final:'全局验收',passed:'全部通过',blocked:'未通过'};
    box.replaceChildren(element('strong','','项目审查 · '+(stages[a.state]||'等待分工')));
    for(const message of [a.error,a.reading?.impact,a.alignment?.interfaces,a.final?.summary,...issues.map(x=>x.question+' · '+x.reason)])
      if(message)box.append(element('p','',message));
    const pending=issues.filter(x=>x.status==='ask');
    if(!state.viewOnly&&cursor===null&&a.state==='clarify'&&pending.length)box.append(button('回答项目问题',async()=>{
      const answers={},version=state.version;
      for(const x of pending){
        const text=window.prompt(x.question);
        if(!text?.trim())return;
        answers[x.id]=text;
      }
      await action({op:'project_answer',version,answers});
    }));
  }
  const empty=!state.goal;
  const manage=!state.viewOnly && cursor===null;
  const retry=$('retryPreview');
  if(!retry.hidden&&$('dialog').open){
    if(!manage||empty)$('dialog').close();
    else renderRetry(retry);
  }
  showReviewQueue(manage);
  $('openStorage').hidden=!manage||!state.storage;
  $('tabs').hidden=empty;
  const queen=state.queenSettings;
  // Settings are live configuration; a history frame does not know them.
  $('queenSettings').hidden=!queen||cursor!==null||view==='usage';
  if(queen){
    const source={chat:'沿用当前聊天模型',default:'使用 Swarm 默认模型',manual:'手动选择模型'}[queen.modelSource];
    const effortSource=queen.effortSource==='default'?'（模型默认）':'';
    const actual=state.planner?.effectiveModel;
    $('queenSettings').textContent='蜂后 · '+source+' · '+queen.model+' · 推理 '+(queen.effort||'默认')+effortSource+
      (actual && actual!==queen.model?' · 实际模型 '+actual:'');
  }
  $('close').hidden=!!state.viewOnly;
  $('limits').hidden=!manage;
  $('dispatchBar').hidden=cursor!==null;
  const used=state.turnsUsed||0;
  const text=['自动派工',state.parallelLimit?'并发上限 '+state.parallelLimit:'按需启动',
    '已派 '+used+(state.turnBudget?' / '+state.turnBudget:'')+' 轮'];
  if(state.routing)text.push((state.routing.selected==='swarm'?'蜂后分工':'独立验收')+' · '+state.routing.reason+(state.routing.expectedWriters?' · 预计并发开发 '+state.routing.expectedWriters+' 岗':''));
  else if(state.independent)text.push('单人开发 → 独立盲审 → 固定回归');
  if(state.planner?.corrections?.length)text.push('规划纠错 '+state.planner.corrections.length+' / '+state.planRepairLimit);
  if(state.planner?.streaming){
    text.push(['failed','stopped'].includes(state.planner.status)?'分工中断，已保留只读记录':
      '蜂后仍在分工 · 已确认 '+state.tasks.length+' 项独立只读任务');
  }
  if(state.pendingProgress?.length)text.push('暂存 '+state.pendingProgress.length+' 封，等待确认');
  if(state.cooldownUntil>Date.now())text.push('限流中，暂缓新任务');
  else if(state.recoveryLimit)text.push('逐步恢复 · 并发 '+state.recoveryLimit);
  const reserved=reservedRechecks(state.tasks||[]);
  if(state.turnBudget&&reserved)text.push('复验预留 '+reserved+' 轮');
  if(state.mailBudget)text.push('处理 '+state.mailBudget.pending+' 封回信还差 '+state.mailBudget.needed+' 轮'+(manage?'，请打开用量保护':'，等待调整预算'));
  else if(state.turnBudget&&used>=state.turnBudget)text.push('轮次已用完');
  if(view!=='usage'&&state.usage?.total.totalTokens)text.push(usageLabel(state.usage.total));
  $('dispatchText').textContent=text.join(' · ');
  $('pause').hidden=!state.goal||!manage;$('pause').textContent=state.paused?'继续调度':'暂停调度';
  $('pause').classList.toggle('attention',!!state.paused);
  $('add').hidden=!manage||!!state.independent||state.planner?.status!=='done';
  $('batch').hidden=$('add').hidden;
  if(empty){
    stopFlight();$('jumpSteps').hidden=true;
    $('heading').textContent=state.initialGoal?'正在准备蜂群任务':'等待聊天派发任务';
    $('flag').textContent=(state.panelVersion||state.swarmVersion)?'Swarm v'+(state.panelVersion||state.swarmVersion):'Swarm';
    for(const id of ['overview','browse','graph','detail','usage'])$(id).hidden=true;
    return;
  }
  hiveRender();detail();
}
async function openReview(t){
    const delivery=state.messages?.some(m=>m.to===t.id && m.status==='delivering');
    const review=await api('/action',{op:'worktree_diff',id:t.id});
    const canApply=review.canApply!==false && review.files.length && !delivery && !['running','starting','stopping'].includes(t.status);
    dialog(canApply?'审阅并合回主工作区':'工作树改动',()=>{
      if(review.canApply===false)$('fields').append(element('p','err','当前版本还未通过全部验收。可查看改动，复验通过后再手动合回。'));
      if(review.revision)$('fields').append(element('p','info','版本 '+review.revision.slice(0,12)));
      $('fields').append(element('p','info',review.files.join('、')||'没有待合回改动'),element('pre','result diff',review.diff));
      $('submit').textContent=canApply?'合回已审阅的改动':'关闭';
    },()=>canApply?action({op:'worktree_apply',id:t.id,revision:review.revision}):undefined);
}

async function openRecheck(t,count,recover){
  const review=await api('/action',{op:'worktree_diff',id:t.id});
  if(!review.files.length)throw Error('工作树没有待验收的改动');
  dialog(recover?'保留改动并重新验收':'重新验收',()=>{
    if(recover)$('fields').append(element('p','info','请先检查未完成的返工。确认后按当前文件重新交付，不会重跑上次写入。'));
    $('fields').append(element('p','info','交给 '+count+' 个只读成员重新检查。复验计入总轮数，已用返工次数保留。退回后仍按剩余额度返工，通过后等待你手动合回。'),
      element('p','info','版本 '+review.revision.slice(0,12)+' · '+review.files.join('、')),element('pre','result diff',review.diff));
    $('submit').textContent='确认重新验收';
  },()=>action({op:'recheck',id:t.id,revision:review.revision}));
}

// ── Member detail ────────────────────────────────────────────────────────
// A bottom sheet in a narrow sidebar, a sticky column on a wide screen. It never
// moves in the DOM, so a draft being typed keeps focus while the views refresh.
let returnTo=null,detailKey='';
function openDetail(id){
  if(selected!==id)returnTo=document.activeElement?.dataset?.key||returnTo;
  selected=id;render();
  $('detailTitle').focus({preventScroll:true});
  if(!matchMedia('(max-width: 999px)').matches)$('detail').scrollIntoView({behavior:reducedMotion()?'auto':'smooth',block:'nearest'});
}
function closeDetail(){
  selected=null;render();
  const back=returnTo;returnTo=null;
  // Hidden views keep their last cards, so only a visible match can take focus.
  if(back)[...document.querySelectorAll('[data-key="'+CSS.escape(back)+'"]')].find(el=>el.checkVisibility())?.focus({preventScroll:true});
}
const drafts=new Map(),sending=new Set();
function chatForm(t){
  const form=$('memberChat');
  const mail=state.messages?.find(m=>m.to===t.id && m.status==='delivering' && !m.inline);
  const turn=mail?.turn || (t.status==='running'?t.turn:null);
  form.hidden=!!t.phase || !!state.viewOnly || cursor!==null || !turn;
  form.dataset.turn=turn||'';
  if(form.dataset.member!==t.id){
    form.dataset.member=t.id;$('memberMessage').value=drafts.get(t.id)||'';setSendState('');
  }
  $('messageLabel').textContent='给 '+handle(t.id)+' 发消息';
  $('memberMessage').placeholder='会送进它正在进行的这一轮'+(mail?'（正在处理来信）':'');
  $('sendMember').disabled=sending.has(t.id)||!$('memberMessage').value.trim();
  $('sendMember').textContent=sending.has(t.id)?'发送中…':'发送';
  if(sending.has(t.id))setSendState('正在送入当前轮次…','busy');
}
function setSendState(text,tone=''){$('sendState').textContent=text;$('sendState').className='sendState'+(tone?' tone-'+tone:'');}
$('memberMessage').oninput=()=>{
  drafts.set(selected,$('memberMessage').value);if(!sending.has(selected))setSendState('');
  $('sendMember').disabled=sending.has(selected)||!$('memberMessage').value.trim();
};
$('memberMessage').onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();$('memberChat').requestSubmit();}};
$('memberChat').onsubmit=async event=>{
  event.preventDefault();
  const form=$('memberChat'),id=form.dataset.member,text=$('memberMessage').value;
  if(form.hidden||sending.has(id)||!text.trim())return;
  sending.add(id);if(selected===id){detailKey='';detail();}
  try{
    await action({op:'steer',id,turn:form.dataset.turn,text});
    if(drafts.get(id)===text){
      drafts.delete(id);if(selected===id)$('memberMessage').value='';
    }
    if(selected===id)setSendState('已送入当前轮次','done');
  }catch(e){
    // Keep the draft and say why, next to the box the user is looking at.
    if(selected===id)setSendState('没有送达：'+e.message+'。草稿已保留。','bad');
  }
  finally{sending.delete(id);detailKey='';detail();}
};
function infoChips(t,{status},station){
  const row=element('div','chips');
  const {tone,label}=displayStatus(station,status.get(t.id));
  row.append(pill(tone,label));
  for(const text of [t.effectiveModel||t.model,(t.effort||cursor===null)&&'推理 '+(t.effort||'默认')])if(text)row.append(element('span','chip',text));
  return row;
}
function dependencyChips(t,{byId,status}){
  if(!t.dependencies?.length)return null;
  const row=element('div','chips');row.append(element('span','chipLabel','依赖'));
  for(const id of t.dependencies){
    const d=byId.get(id);
    const chip=d?button(handle(id),()=>openDetail(id),'chip link tone-'+(TONE[status.get(id)]||'idle')):element('span','chip',handle(id)+'（已移除）');
    if(d)chip.title=d.title;row.append(chip);
  }
  return row;
}
function detail(){
  const bees=team(),t=bees.find(x=>x.id===selected);
  $('detail').hidden=!t;document.body.classList.toggle('sheetOpen',!!t);
  if(!t){detailKey='';return;}
  chatForm(t);
  const live=cursor===null;
  const mail=live?(state.messages||[]).filter(m=>m.from===t.id||m.to===t.id):[];
  // Skip identical rebuilds: each poll used to reset focus, open logs and the result's scroll.
  const station=currentStations(bees).find(b=>b.id===t.id);
  const stale=live&&syncLost();
  const key=JSON.stringify([stale,station.label,t,live&&memberUsage(t.id),live&&state.planner?.streaming,live?null:frame(),mail,state.viewOnly,state.paused,live&&state.maxReworks,live&&bees.map(x=>[x.id,x.status,x.title,x.dependencies,x.verdict,x.snapshot?.commands?.length,x.acceptance])]);
  if(key===detailKey)return;detailKey=key;
  const who=$('detailWho');who.replaceChildren(avatar(t),element('b','',handle(t.id)),element('span','role',roleLabel(t)));
  $('detailTitle').textContent=t.title;
  const b=$('detailBody'),active=document.activeElement,focusKey=b.contains(active)?active.dataset.key:null;
  const openLogs=new Set([...b.querySelectorAll('details[open]')].map(d=>d.dataset.key));
  const scroll=b.querySelector('.result')?.scrollTop||0;
  const log=(name,summary)=>{const d=element('details');d.dataset.key=name;d.open=openLogs.has(name);d.append(keyed(element('summary','',summary),'summary:'+name));return d;};
  const roster=memberView(bees,live);
  b.replaceChildren(infoChips(t,roster,station));
  if(live){
    if(stale)b.append(element('p','historyNote',syncMessage()));
    const usage=memberUsage(t.id);
    if(usage)b.append(element('p','usageLine',usageLabel(usage)),usageMetrics(usage));
  }else b.append(element('p','historyNote','历史画面：只显示截至 '+timeLabel(entries()[frame()]?.at)+' 的记录。'));
  const deps=dependencyChips(t,roster);if(deps)b.append(deps);
  if(!live){
    const past=entries().slice(0,frame()+1).filter(e=>e.agent.id===t.id);
    b.append(element('span','sectionLabel','当时最近的动态'),...past.slice(-5).reverse().map(e=>element('p','event',timeLabel(e.at)+'　'+(eventLabel(e)||e.kind)+'　'+postText(e))));
    return;
  }
  const w=waitInfo(t,roster,state.paused);
  if(t===state.planner&&t.review)b.append(element('p','info',(t.review.needed?'需要独立复核 · ':'复核判断 · ')+t.review.reason));
  const joint=tasks().filter(x=>x.checkKind==='combined'&&x.dependencies.includes(t.id));
  for(const x of joint)b.append(element('p','info','联合复核 · @'+x.id+' · '+
    statuses[memberStatus(x)]));
  if(t.checkKind){
    const title=t.checkKind==='combined'?'联合复核':t.checkKind==='workspace'?'共享目录复核（仅本轮）':'独立复核';
    const verdict=executionStatus(t)==='unknown'?'复核受阻，旧记录无法确认执行结果':statuses[memberStatus(t)];
    const grade={advisory:'建议，不触发返工',defect:'明确缺陷',blocked:'暂不放行'}[t.verdict?.severity];
    b.append(element('p','info',title+' · '+(verdict||'尚未通过')+(grade?' · '+grade:'')+
      ' · 检查命令 '+(t.snapshot?.commands||t.checkEvidence?.commands||[]).length+' 条'+(t.verdict?.category?' · '+t.verdict.category:'')+(t.verdict?.reason?' · '+t.verdict.reason:'')));
  }
  const partialIds=t.waiting?.partial||t.checkEvidence?.triage?.ids;
  if(partialIds?.length)b.append(element('p','info','部分成果复核 · 仍待补测 '+partialIds.map(handle).join('、')+'，补齐前不能通过'));
  if(t.evidenceCorrection?.turn&&t.evidenceCorrection.turn===t.turn)
    b.append(element('p','info','补测证据见原答复第 '+t.evidenceCorrection.line+' 行 · 已自动定位，正文未改动'));
  if(t.partialReport)b.append(element('p','info',(state.viewOnly?'待补测 · ':'选择重跑可补测缺项 · ')+t.partialReport.gap));
  const wtask=t.reviewOf?tasks().find(x=>x.id===t.reviewOf):t;
  const checks=wtask?tasks().filter(x=>x.reviewOf===wtask.id):[];
  if(checks.length)b.append(reviewCard(wtask,checks,true));
  if(t.snapshot)b.append(element('p','info','只读快照 '+t.snapshot.revision.slice(0,12)+' · 改动文件 '+t.snapshot.files.join('、')));
  if(t.status!=='failed'&&t.error&&(!t.verdict||reviewStage(t)==='failed'))b.append(element('p','err',t.error));
  const delivery=mail.find(m=>m.to===t.id&&m.status==='delivering'&&!m.inline);
  const advice=recoveryAdvice(t,w,delivery);
  if(advice)b.append(element('p',t.status==='failed'?'err':'info',advice));
  if(!stale&&(activeTask(t)&&t.stalled||delivery?.stalled)){
    const at=delivery?.stalled?delivery.lastActivityAt:t.lastActivityAt;
    b.append(element('p','err','可能停滞'+(at?'，最近活动 '+timeLabel(at):'')));
  }
  if(t.result && (t!==state.planner || t.status==='failed')){
    const box=element('div','result',t.result);
    b.append(element('span','sectionLabel',t.partialReport?'部分报告':t.verdict||t.status==='done'?'执行结果':stale?'上次输出':'实时输出'),box);
    requestAnimationFrame(()=>{box.scrollTop=scroll;});
  }
  b.append(element('span','sectionLabel','任务要求'),element('p','instruction',t.instruction||t.title));
  if(mail.length){
    const box=log('mail','成员通信（'+mail.length+'）');
    for(const m of mail.slice().reverse()){
      const item=element('div','mailItem tone-'+mailTone(m));
      item.append(element('small','',(m.from==='@user'?'你':handle(m.from))+' → '+handle(m.to)+'　'+mailStatus(m.id)),element('p','event',m.body+(m.reply?'\n'+(m.inline&&!m.receipt?'旧版轮次结果：':'答复：')+m.reply:'')+(m.error?'\n'+m.error:'')));
      item.append(timingView(m,'member'));
      box.append(item);
    }
    b.append(box);
  }
  if(t.worktree)b.append(element('p','info','独立工作树：'+t.worktree.path));
  if(t.mailThreadEffectiveModel)b.append(element('p','info','实际回信模型：'+t.mailThreadEffectiveModel));
  if(t.worktreeDiscarded)b.append(element('p','info','工作树已丢弃，原交付已作废。重跑可从当前 HEAD 重建。'));
  if(t.worktree&&t.reviewRequired&&!checks.length&&t.acceptance?.stage!=='applied')
    b.append(element('p','err','请添加一只只读复核蜂，职责选“独立验证其他成员成果”，只依赖此成员。'));
  if(t.mailModel)b.append(element('p','info','后续回信模型：'+t.mailModel));
  const a=element('div','actions');
  const add=(label,fn,key)=>a.append(keyed(button(label,fn),'act:'+key));
  const provisional=state.planner?.streaming&&t!==state.planner;
  if(!state.viewOnly){
    if(delivery&&!stale)a.append(keyed(stopMailButton(t,delivery),'act:stopmail'));
    if(t.worktree)add('查看改动 / Diff',()=>openReview(t),'diff');
    const recover=t.reworkCount>0&&t.acceptance?.stage==='blocked'&&['failed','stopped'].includes(t.status);
    if(t===wtask&&t.worktree&&!delivery&&(t.status==='done'||recover)&&checks.length&&checks.every(x=>['done','failed','stopped'].includes(x.status))&&
        t.acceptance?.stage!=='applied')
      add(recover?'保留改动并重新验收':'重新验收当前版本',()=>openRecheck(t,checks.length,recover),'recheck');
    if(!(state.independent&&t===state.planner)&&!provisional&&['done','stopped','failed'].includes(t.status) && !(t===state.planner&&state.tasks.length&&!t.streaming))
      add('选择模型并重跑',()=>openRetry(t),'retry');
    if(state.retryConfirmation&&!provisional&&t!==state.planner&&!t.reviewOf&&!t.phase&&!t.checkKind&&
       t.assignment!=='verifier'&&t.role!=='verifier'&&['failed','stopped'].includes(t.status))
      add('保留进度继续',()=>openRetry(t,true),'continue');
    if(!state.independent&&!provisional&&t.status==='queued'&&!t.continuation)add('修改分工',()=>openTask(t),'edit');
    if(!stale&&['running','queued'].includes(t.status))add('停止此项',()=>action({op:'stop',id:t.id}),'stop');
    if(!state.independent&&!provisional&&t.status==='done')add('回信模型',()=>dialog('修改后续回信模型',()=>modelSelect(t.mailModel||t.effectiveModel||t.model),
      data=>action({op:'mail_model',id:t.id,model:data.model})),'mailmodel');
  }
  // Copying only reads what is already on screen, so the view link may do it too.
  if(t.result&&t!==state.planner)add('复制结果',async()=>{await navigator.clipboard.writeText(t.result);toast('已复制');},'copy');
  if(!provisional&&!state.viewOnly&&!delivery&&!['running','starting','stopping'].includes(t.status)){
    if(t.worktree)a.append(keyed(button('丢弃工作树',()=>dialog('丢弃工作树',()=>$('fields').append(element('p','','删除 '+t.worktree.path+' 及其中所有未合回的改动。')),()=>action({op:'worktree_discard',id:t.id})),'danger'),'act:discard'));
    if(!state.independent&&t!==state.planner)a.append(keyed(button('移除成员',()=>dialog('移除 '+handle(t.id),()=>$('fields').append(element('p','','待收留言将标记失败，历史记录保留。')),()=>action({op:'remove',id:t.id})),'danger'),'act:remove'));
  }
  if(a.children.length)b.append(a);
  const events=log('events','活动记录（'+t.events.length+'）');
  for(const e of [...t.events].reverse())events.append(element('div','event',timeLabel(e.at)+'　'+e.msg));
  b.append(events);
  if(focusKey)b.querySelector('[data-key="'+CSS.escape(focusKey)+'"]')?.focus({preventScroll:true});
}

// ── Dialogs ──────────────────────────────────────────────────────────────
function field(tag,name,label,val,required){
  const el=element(tag);el.name=name;el.id='f-'+name;el.value=val??'';el.required=!!required;
  if(tag==='textarea')el.rows=4;
  const l=element('label','',label);l.htmlFor=el.id;$('fields').append(l,el);return el;
}
function modelSelect(chosen,chosenEffort){
  const select=field('select','model','执行模型','',true);
  for(const m of state.models)select.add(new Option(m.id,m.id));
  select.value=chosen||state.models.find(m=>m.id===state.defaultModel)?.id||state.models.find(m=>m.default)?.id||state.models[0]?.id;
  if(arguments.length<2)return; // The mail dialog changes only the reply model.
  const levels=field('select','effort','推理强度','');
  const populate=()=>{
    const model=state.models.find(m=>m.id===select.value);
    levels.replaceChildren(new Option('模型默认',''));
    for(const value of model?.efforts||[])levels.add(new Option(value,value));
    if(select.value===chosen && model?.efforts?.includes(chosenEffort))levels.value=chosenEffort;
  };
  select.onchange=populate;populate();
}
function dialog(title,build,submit){
  const retry=$('retryPreview');
  retry.hidden=true;retry.replaceChildren();delete retry.previewKey;delete retry.proof;
  $('submit').textContent='确定';$('dialogTitle').textContent=title;$('fields').replaceChildren();$('dialogError').textContent='';modalAction=submit;build();$('dialog').showModal();
}
// Only the projection refreshes on polling. Keep the two live form controls,
// their focus and the original retry action independent of the forecast.
function retryRow(t,relation,retire=false,keep=false){
  const row=element('div','retryRow');
  const name=element('div','retryName');
  name.append(element('b','',t.title),element('span','',handle(t.id)));
  row.append(element('span','retryRelation',relation),name,pill(t.status,t.status==='queued'?'已排队':undefined));
  const changes=[];
  if(retire)changes.push('移入历史');
  else{
    if(t.status!=='queued')changes.push(keep?'保留进度继续':'重复执行');
    if(t.clearsResult)changes.push('清空结果');
    if(t.clearsReview)changes.push('清空复核');
  }
  if(changes.length)row.append(element('span','retryLoss',changes.join(' · ')));
  return row;
}
function renderRetry(box){
  const offline=!!$('connection').dataset.offline;
  const p=retryPreview(state,box.dataset.target);
  const proof=box.proof;
  const key=JSON.stringify([offline,p,state.version,proof?.confirmation,proof?.error]);
  if(proof&&(offline||proof.version!==state.version))proof.error='状态已变化，请关闭后重新打开预览并重新确认。';
  if(box.previewKey===key)return;
  const content=document.createDocumentFragment();
  if(offline)content.append(element('p','retryAlert','连接已中断。以下是上次收到的状态，请等重新连接后再确认。'));
  else if(box.previewKey)content.append(element('p','retryUpdate','任务状态有变化，已更新预览。'));
  if(proof){
    if(proof.error)content.append(element('p','retryAlert',proof.error));
    else if(!proof.confirmation)content.append(element('p','info','正在核实记录和文件，请稍候…'));
    else if(proof.keep){
      content.append(element('p','info','将在新会话中核对旧记录并继续，保留已有文件。下游按新结果重新验证。'));
      content.append(element('pre','result',proof.diff||'没有待显示的文件差异，仅参考保存的记录。'));
    }
  }
  if(p.blockers.length){
    const warning=element('div','retryAlert');
    warning.append(element('b','',p.kind==='unknown'?'暂时无法核对范围':'暂时无法重跑'));
    for(const reason of p.blockers)warning.append(element('div','',reason));
    content.append(warning);
  }
  if(p.kind==='tasks'){
    const group=[[p.target,'所选任务'],...p.direct.map(t=>[t,'直接依赖']),...p.indirect.map(t=>[t,'间接依赖'])];
    const summary=element('div','retrySummary');
    const metric=(label,value)=>{
      const item=element('div');
      item.append(element('span','',label),element('strong','',value));
      summary.append(item);
    };
    metric('重排范围',group.length+' 项');
    metric('清空旧结果',group.filter(([t])=>t.clearsResult).length+' 项');
    metric('预计新增',offline||p.extraTurns===null?'暂无法估算':p.extraTurns+' 轮');
    content.append(summary);
    const repeat=group.filter(([t])=>t.status!=='queued'&&!(proof?.keep&&t===p.target));
    content.append(element('p','info','若全部启动，按每项一轮新增 '+(group.length-p.queued)+' 轮。'+
      (repeat.length?repeat.length+' 项将重新执行，可能重复写入或外部操作。':'')+
      '请先核实已完成的操作和投递状态，未知投递不会自动重发。'));
    for(const [t,label] of group)if(t.status!=='queued')content.append(retryRow(t,label,false,proof?.keep&&t===p.target));
    if(p.queued){
      content.append(element('div','retryQueue',p.queued+' 项已在排队，不重复计入新增轮次'));
      for(const [t,label] of group)if(t.status==='queued')content.append(retryRow(t,label));
    }
    content.append(element('p','retryScope','另有 '+p.unaffected+' 项不重排。留言和复核仍可能受影响。'));
    const mail=p.messages;
    if(mail&&(mail.superseded||mail.retained))
      content.append(element('p','retryScope','预计 '+mail.superseded+' 封旧留言失效，保留 '+mail.retained+' 封排队来信。'));
  }else if(p.kind==='plan'){
    content.append(retryRow(p.target,'重新分工'));
    if(p.retired.length){
      content.append(element('p','retryScope','原计划的 '+p.retired.length+' 项任务将移入历史记录。'));
      for(const t of p.retired)content.append(retryRow(t,'原计划',true));
    }
  }
  for(const note of p.cautions)content.append(element('p','info',note));
  content.append(element('p','info','预览依据当前看板，确认时会再次检查。'));
  box.replaceChildren(content);
  // A new warning must be visible even after reading the bottom of a long list.
  box.scrollTop=0;box.previewKey=key;
}
function openRetry(t,keep=false){
  let modelSelected=false,effortSelected=false;
  if(state.viewOnly||cursor!==null)return;
  const proof=state.retryConfirmation?{version:state.version,keep}:null;
  dialog(keep?'保留进度继续':'重新运行任务',()=>{
    const box=$('retryPreview');
    box.dataset.target=t.id;box.hidden=false;box.proof=proof;
    if(proof)api('/action',{op:'retry_preview',id:t.id,version:proof.version,keep})
      .then(data=>Object.assign(proof,data),e=>{proof.error=e.message;})
      .then(()=>{if(box.proof===proof&&$('dialog').open)renderRetry(box);});
    renderRetry(box);
    modelSelect(t.model,t.effort);
    if(t.id==='@plan'){
      const fields=$('dialogForm').elements;
      fields.namedItem('model').addEventListener('change',()=>{modelSelected=true;effortSelected=false;});
      fields.namedItem('effort').addEventListener('change',()=>{effortSelected=true;});
    }
    $('submit').textContent=keep?'确认保留进度继续':t.id==='@plan'?'确认重新分工':'确认重跑';
  },data=>{
    if(state.viewOnly||cursor!==null||!$('dialog').open)throw Error('请回到管理看板。');
    if(proof){
      if(proof.error||proof.version!==state.version||$('connection').dataset.offline)
        throw Error(proof.error||'状态已变化，请重新打开预览并重新确认');
      if(!proof.confirmation)throw Error('请等待核实完成');
      if(retryPreview(state,t.id).blockers.length)throw Error('请先处理预览中的问题');
      if(proof.sent)throw Error('已提交，请刷新核实结果后再操作');
      proof.sent=true;
    }
    return action({op:'retry',id:t.id,model:data.model,
      ...(t.id==='@plan'&&modelSelected?{modelSelected:true}:{}),
      ...(t.id!=='@plan'||effortSelected||data.model!==t.model?{effort:data.effort}:{}),
      ...(proof?{keep,confirmation:proof.confirmation}:{})}).catch(e=>{
      throw Error(e.message+'。请核对最新状态，重新打开预览并重新确认。');
    });
  });
}
function openTask(t,batch=false){
  dialog(batch?'批量派发':t?'修改任务':'添加任务',()=>{
    if(batch){
      field('input','prefix','成员 ID 前缀','shard',true);
      field('textarea','goals','子目标（每行一项），或在下方填写数量','',false);
      const count=field('input','count','分片数量','',false);count.type='number';count.min=1;count.max=20-state.tasks.length;
    }else if(!t){field('input','title','任务名称','',true);field('input','id','可点名短 ID（留空自动生成）','',false);}
    const workspace=field('select','workspace','工作区','',true);
    workspace.add(new Option('只读分析','read-only'));workspace.add(new Option('共享当前目录','inherit'));workspace.add(new Option('独立 Git 工作树（可写仓库）','worktree'));
    workspace.value=t?.workspace||'inherit';workspace.disabled=state.mode!=='workspace-write';
    field('textarea','instruction',batch?'按数量分片时的共同要求（留空沿用总目标）':'交给代理的具体要求',t?.instruction,!batch);modelSelect(t?.model,t?.effort);
    const assignment=field('select','assignment','工作分工','',true);assignment.add(new Option('执行任务','worker'));assignment.add(new Option('独立验证其他成员成果','verifier'));assignment.value=t?.assignment||(t?.role==='verifier'?'verifier':'worker');
    const role=field('select','role','像素形象','',true);for(const [key,meta] of Object.entries(ROLES))if(key!=='queen')role.add(new Option(meta[0]+' · '+meta[1],key));role.value=t?.role||'worker';
    if(state.mode==='workspace-write')$('fields').append(element('p','info','选择只读分析和独立验证，只依赖一个独立工作树，即可验收该成员未合回的实际代码。每个工作树单独设置验收。'));
    const others=state.tasks.filter(x=>x.id!==t?.id);
    if(others.length)$('fields').append(element('label','','等待以下任务完成后再执行'));
    for(const x of others){const l=element('label','check'),c=element('input');c.type='checkbox';c.name='dependency';c.value=x.id;c.checked=!!t?.dependencies.includes(x.id);l.append(c,document.createTextNode(' '+handle(x.id)+' '+x.title));$('fields').append(l);}
  },(data,form)=>{
    if(batch){
      if(!data.goals.trim())delete data.goals;
      if(data.count)data.count=Number(data.count);else delete data.count;
    }
    // Checkbox order follows the roster, not necessarily the reviewed snapshot.
    const deps=form.getAll('dependency');
    if(!t?.dependencies||deps.length!==t.dependencies.length||deps.some(id=>!t.dependencies.includes(id)))data.dependencies=deps;
    return action({op:batch?'add_batch':t?'edit':'add',id:t?.id,...data});
  });
}
$('dialogForm').onsubmit=async e=>{e.preventDefault();$('submit').disabled=true;const form=new FormData(e.target);
  try{await modalAction(Object.fromEntries(form),form);$('dialog').close();}catch(err){$('dialogError').textContent=err.message;}
  finally{$('submit').disabled=false;}
};

// ── Wiring ───────────────────────────────────────────────────────────────
$('cancel').onclick=()=>$('dialog').close();$('dismiss').onclick=closeDetail;
$('detail').onkeydown=e=>{if(e.key==='Escape'&&!$('dialog').open){e.stopPropagation();closeDetail();}};
$('limits').onclick=()=>dialog('自动派工 · 用量保护',()=>{
  $('fields').append(element('p','info','留空由蜂后按需安排。轮数按工蜂任务和独立回信的启动尝试计数，含重跑和增援，不含初始规划与插话。实际费用取决于模型和用量。'));
  for(const [key,name] of [['parallelLimit','同时执行上限'],['turnBudget','本次总轮数上限（已用 '+(state.turnsUsed||0)+'）']]){
    const input=field('input',key,name,state[key],false);
    input.type='number';input.min=1;input.placeholder='自动';
    if(key==='turnBudget'&&state.mailBudget){
      const {pending,reserved,needed,minimum}=state.mailBudget;
      $('fields').append(element('p','info','待处理 '+pending+' 封独立回信，已为复验预留 '+reserved+' 轮。处理回信还差 '+needed+' 轮。填入后需确认才会生效。'),
        button('填入 '+minimum+' 轮',()=>{input.value=minimum;input.focus();}));
    }
  }
  if(state.mode==='workspace-write'){
    const cap=field('input','maxReworks','每个工作树最多自动返工几次（0 关闭）',state.maxReworks??2,true);
    cap.type='number';cap.min=0;cap.step=1;
    $('fields').append(element('p','info','只在收到有效退回时返工。返工和复验都计入总轮数，验收通过后等待手动合回。'));
  }
  $('fields').append(element('p','info','降低上限不打断正在执行的任务。提高或清空上限后，已就绪任务可以继续启动。'));
},data=>action({op:'limits',parallelLimit:Number(data.parallelLimit)||null,turnBudget:Number(data.turnBudget)||null,
  ...(data.maxReworks!=null?{maxReworks:Number(data.maxReworks)}:{})}));
$('batch').onclick=()=>openTask(null,true);
$('add').onclick=()=>openTask(null);$('pause').onclick=()=>action({op:'pause',value:!state.paused}).catch(e=>problem(e.message));
function changeView(next){
  stopReplay();boardEdge=null;cursor=null;selected=null;view=next;lastScene='';$('query').value=queries[next]||'';render();
}
for(const [id,v] of [['overviewTab','overview'],['listTab','list'],['boardTab','board'],['mapTab','map'],['usageTab','usage']])$(id).onclick=()=>changeView(v);
$('query').oninput=()=>{queries[view]=$('query').value;if(view==='board')mailPage=0;lastScene='';render();};
for(const [id,mode] of [['letterMode','letters'],['chainMode','chains'],['timeMode','time']])$(id).onclick=()=>switchBoard(mode);
$('clearEdge').onclick=()=>changeView('board');
$('who').onchange=()=>{
  if($('letterMode').classList.contains('current'))focusMail($('who').value);
  else{memberFilter=$('who').value;render();}
};
$('latest').onclick=()=>$('records').lastElementChild?.scrollIntoView({block:'nearest'});
$('first').onclick=()=>jumpStep(0);
for(const [id,v] of [['hiveMode','hive'],['flowMode','flow'],['mentionMode','mention']])$(id).onclick=()=>{stopReplay();graphMode=v;routeDemo=false;routePage=0;routeMember='';lastScene='';render();};
function showRoutes(page){
  stopReplay();routePage=page;lastScene='';render();
}
$('ringMode').onclick=()=>{routeLayout='ring';showRoutes(0);};
$('rowsMode').onclick=()=>{routeLayout='rows';showRoutes(0);};
$('routeDemo').onclick=()=>{routeDemo=!routeDemo;showRoutes(routePage);};
$('workingRoutes').onclick=()=>{workingRoutes=!workingRoutes;showRoutes(0);};
$('routeMember').onchange=()=>{routeMember=$('routeMember').value;showRoutes(0);};
$('routePrev').onclick=()=>showRoutes(routePage-1);
$('routeNext').onclick=()=>showRoutes(routePage+1);
$('export').onclick=()=>exportReplay().catch(e=>problem(e.message));
$('close').onclick=()=>dialog('关闭本次看板',()=>$('fields').append(element('p','','本次运行中的任务会停止。其他看板照常运行，已保存的结果可以从 Codex 聊天重新打开。')),async()=>{await api('/action',{op:'close'});closed=true;$('connection').textContent='本次看板已关闭';$('light').classList.remove('on');document.querySelector('main').inert=true;toast('本次运行已保存');});
$('prev').onclick=()=>jumpStep(stepPosition(replaySteps())-1);$('next').onclick=()=>jumpStep(stepPosition(replaySteps())+1);
$('play').onclick=play;$('speed').onchange=schedule;$('scrub').oninput=e=>jumpStep(+e.target.value);
$('live').onclick=()=>{stopReplay();cursor=null;selected=null;render();};
// Stage keys: ←/→ step, Home/End first/live, Space play/pause.
$('view').onkeydown=e=>{
  if(e.target!==$('view'))return;
  const keys={ArrowLeft:()=>$('prev').click(),ArrowRight:()=>$('next').click(),Home:()=>$('first').click(),End:()=>$('live').click(),' ':()=>$('play').click()};
  if(keys[e.key]){e.preventDefault();keys[e.key]();}
};
document.addEventListener('visibilitychange',resumeScene);
window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change',resumeScene);
if(typeof IntersectionObserver==='function'){
  new IntersectionObserver(([entry])=>{
    stageVisible=entry.isIntersecting;
    resumeScene();
  }).observe($('view'));
}
// Opening the detail column also changes the available width without a window resize.
if(typeof ResizeObserver==='function'){
  new ResizeObserver(()=>{
    const width=$('stage').clientWidth;
    if(width&&width!==$('lines').clientWidth)placeBees();
  }).observe($('view'));
}else window.addEventListener('resize',()=>requestAnimationFrame(placeBees));
async function poll(){
  if(closed)return;
  if(document.hidden){
    document.addEventListener('visibilitychange',poll,{once:true});
    return;
  }
  // A diagnostic view must not use the normal keep-alive state poll.
  if($('diagnosis').open){
    await refreshDiagnosis();
    if(!closed)setTimeout(poll,2000);
    return;
  }
  try{await refresh();}
  catch(e){
    const first=!$('connection').dataset.offline;
    $('connection').dataset.offline='1';$('light').classList.remove('on');
    if(first&&state)render();
    $('connection').textContent='连接中断 · '+(state?'显示上次记录':'等待同步');
    $('connection').title=e.message;
    const retry=$('retryPreview');
    if(!retry.hidden&&$('dialog').open)renderRetry(retry);
  }
  if(!closed)setTimeout(poll,850);
}
poll();

// Fetch other runs only on explicit expansion, never on the watch link.
$('usageHistory').ontoggle=async()=>{
  if(!$('usageHistory').open||state.viewOnly)return;
  const list=$('pastUsage');
  list.replaceChildren(element('p','info','正在读取历史记录…'));
  try{
    const rows=await api('/usage-history');
    list.replaceChildren();
    if(!rows.length)list.append(element('p','info','还没有其他任务。'));
    for(const r of rows){
      const row=element('div','pastRun');
      row.append(element('span','',r.title||'未命名任务'),element('small','muted',r.name),
        element('b','',r.total?.totalTokens?(r.partial?'记录不完整 · ':'')+usageLabel(r.total):'未记录用量'));
      list.append(row);
    }
  }catch{list.replaceChildren(element('p','err','无法读取历史记录，请收起后重试。'));}
};
