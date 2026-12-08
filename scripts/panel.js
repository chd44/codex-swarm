'use strict';
const $=id=>document.getElementById(id);
const fragment=location.hash.slice(1);
const saved=sessionStorage.getItem('swarm-key')||'';
const token=fragment||saved;
if(location.hash){sessionStorage.setItem('swarm-key',token);history.replaceState(null,'',location.pathname);}
let state,selected,view='overview',closed=false,modalAction,busy=false,lastGraph='',toastTimer;
const statuses={queued:'等待调度',starting:'启动中',running:'运行中',stopping:'正在停止',stopped:'已停止',failed:'失败',done:'完成',blocked:'等待上游处理'};
const tasks=()=>[state.planner,...state.tasks].filter(Boolean);
const element=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
function effective(t,seen=new Set()){
  if(t.status!=='queued'||seen.has(t.id))return t.status;
  seen.add(t.id);
  return t.dependencies.some(id=>{const d=state.tasks.find(n=>n.id===id);return d&&['failed','stopped','blocked'].includes(effective(d,new Set(seen)));})?'blocked':'queued';
}
async function api(path,body){
  const r=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await r.json();if(!r.ok)throw Error(data.error||r.statusText);return data;
}
function problem(msg){$('error').textContent=msg;$('error').hidden=!msg;}
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,2200);}
async function refresh(){
  const next=await api('/state');
  if(!state||next.version!==state.version||next.connection!==state.connection){if(state&&!state.goal&&next.goal){stopReplay();cursor=null;selected=null;}state=next;render();}
}
async function action(body){
  await api('/action',body);problem('');await refresh();
}
function button(label,handler,cls=''){const b=element('button',cls,label);b.onclick=()=>Promise.resolve().then(handler).catch(e=>problem(e.message));return b;}
function stopMailButton(t,m){
  const b=button(m.stopRequested?'等待回信停止':'停止当前回信',()=>action({op:'stop_mail',id:t.id}));
  b.disabled=!!m.stopRequested;return b;
}
function render(){
  $('folder').textContent='▱ '+(state.cwd.split('/').pop()||state.cwd);$('folder').title=state.cwd;
  $('permission').textContent=state.viewOnly?'观看链接':state.mode==='read-only'?'只读工作区':'可编辑工作区';
  $('connection').textContent=state.connection==='ready'?'Codex 在线':state.connection;
  $('light').classList.toggle('on',state.connection==='ready');
  const manage=!state.viewOnly && cursor===null;
  $('compose').hidden=!!state.goal||state.viewOnly;$('begin').disabled=state.connection!=='ready'||busy;
  const queen=state.queenSettings;
  $('queenSettings').hidden=!queen;
  if(queen){
    const source={chat:'沿用当前聊天模型',default:'使用 Swarm 默认模型',manual:'手动选择模型'}[queen.modelSource];
    const effortSource=queen.effortSource==='default'?'（模型默认）':'';
    const actual=state.planner?.effectiveModel;
    $('queenSettings').textContent='蜂后 · '+source+' · '+queen.model+' · 推理 '+(queen.effort||'默认')+effortSource+
      (actual && actual!==queen.model?' · 实际模型 '+actual:'');
  }
  $('composeHint').textContent='工蜂的模型和推理强度由蜂后按任务分配';
  $('close').hidden=!!state.viewOnly;
  $('pause').hidden=!state.goal||!manage;$('pause').textContent=state.paused?'继续调度':'暂停调度';
  $('add').hidden=!manage||state.planner?.status!=='done';
  $('batch').hidden=$('add').hidden;
  hiveRender();detail();
}
function detail(){
  const t=team().find(x=>x.id===selected);$('detail').hidden=!t;if(!t)return;
  $('detailTitle').textContent=ROLES[roleOf(t)][0]+' · '+t.title;
  if(cursor!==null||demoMode()){
    const past=entries().slice(0,frame()+1).filter(e=>e.agent.id===t.id);
    const activity=past.slice(-5).reverse();
    $('detailBody').replaceChildren(element('p','info',(statuses[t.status]||t.status)+' · '+(t.model||'')),...activity.map(e=>element('p','event',timeLabel(e.at)+'　'+e.message)));
    return;
  }
  const b=$('detailBody'),wasOpen=b.querySelector('details')?.open||false;
  b.replaceChildren(element('div','info',[statuses[effective(t)],t.effectiveModel||t.model,'推理 '+(t.effort||'默认'),t.dependencies.length?'依赖 '+t.dependencies.map(id=>state.tasks.find(x=>x.id===id)?.title).join('、'):''].filter(Boolean).join(' · ')),element('span','sectionLabel','任务要求'),element('p','instruction',t.instruction));
  if(t.error)b.append(element('p','err',t.error));
  if(t.result && (t!==state.planner || t.status==='failed')){
    b.append(element('span','sectionLabel',t.status==='done'?'执行结果':'实时输出'),element('div','result',t.result));
  }
  const mail=(state.messages||[]).filter(m=>m.from===t.id||m.to===t.id);
  if(mail.length){
    const log=element('details');log.append(element('summary','','成员通信 · '+mail.length));
    for(const m of mail.slice().reverse()){
      log.append(element('p','event',handle(m.from)+' → '+handle(m.to)+' · '+mailStatus(m.id)+'\n'+m.body+(m.reply?'\n对方处理：'+m.reply:'')+(m.error?'\n'+m.error:'')));
    }
    b.append(log);
  }
  const a=element('div','actions');
  const delivery=mail.find(m=>m.to===t.id&&m.status==='delivering');
  if(t.stalled || delivery?.stalled)b.append(element('p','err','可能停滞 · 最近活动 '+timeLabel(delivery?.stalled?delivery.lastActivityAt:t.lastActivityAt)));
  if(delivery)a.append(stopMailButton(t,delivery));
  if(t.worktree)b.append(element('p','info','独立工作树 · '+t.worktree.path));
  if(t.mailModel)b.append(element('p','info','后续回信模型 · '+t.mailModel));
  if(t.status==='done')a.append(button('回信模型',()=>dialog('修改后续回信模型',()=>modelSelect(t.mailModel||t.effectiveModel||t.model),
    data=>action({op:'mail_model',id:t.id,model:data.model}))));
  if(t.worktree)a.append(button('查看改动 / Diff',async()=>{
    const review=await api('/action',{op:'worktree_diff',id:t.id});
    const canApply=review.files.length && !delivery && !['running','starting','stopping'].includes(t.status);
    dialog(canApply?'审阅并合回主工作区':'工作树改动',()=>{
      $('fields').append(element('p','info',review.files.join('、')||'没有待合回改动'),element('pre','result',review.diff));
      $('submit').textContent=canApply?'合回已审阅的改动':'关闭';
    },()=>canApply?action({op:'worktree_apply',id:t.id,revision:review.revision}):undefined);
  }));
  if(!delivery&&!['running','starting','stopping'].includes(t.status)){
    if(t.worktree)a.append(button('丢弃工作树',()=>dialog('丢弃工作树',()=>$('fields').append(element('p','','删除 '+t.worktree.path+' 及其中所有未合回的改动。')),()=>action({op:'worktree_discard',id:t.id}))));
    if(t!==state.planner)a.append(button('移除成员',()=>dialog('移除 '+handle(t.id),()=>$('fields').append(element('p','','待收留言将标记失败，历史记录保留。')),()=>action({op:'remove',id:t.id}))));
  }
  if(t.status==='queued')a.append(button('修改分工',()=>openTask(t)));
  if(t.status==='running')a.append(button('追加要求',()=>dialog('给代理追加要求',()=>{
    field('textarea','text','追加要求','',true);},data=>action({op:'steer',id:t.id,text:data.text}))));
  if(['running','queued'].includes(t.status))a.append(button('停止此项',()=>action({op:'stop',id:t.id})));
  if(['done','stopped','failed'].includes(t.status) && !(t===state.planner&&state.tasks.length))
    a.append(button('选择模型并重跑',()=>dialog('重新运行任务',()=>{
      modelSelect(t.model,t.effort);if(t.status==='done')$('fields').append(element('p','info','依赖此结果的后续任务也会重新排队。'));
    },data=>action({op:'retry',id:t.id,model:data.model,effort:data.effort}))));
  if(t.result&&t!==state.planner)a.append(button('复制结果',async()=>{await navigator.clipboard.writeText(t.result);toast('已复制');}));
  if(!state.viewOnly)b.append(a);
  const log=element('details');log.open=wasOpen;log.append(element('summary','', '活动记录 · '+t.events.length));
  for(const e of [...t.events].reverse())log.append(element('div','event',new Date(e.at).toLocaleTimeString()+'　'+e.msg));
  b.append(log);
}
function field(tag,name,label,val,required){
  const el=element(tag);el.name=name;el.id='f-'+name;el.value=val||'';el.required=!!required;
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
  $('submit').textContent='确定';$('dialogTitle').textContent=title;$('fields').replaceChildren();$('dialogError').textContent='';modalAction=submit;build();$('dialog').showModal();
}
function openTask(t,batch=false){
  dialog(batch?'批量派发':t?'修改任务':'添加任务',()=>{
    if(batch){
      field('input','prefix','成员 ID 前缀','shard',true);
      field('textarea','goals','子目标（每行一项），或在下方填写数量','',false);
      const count=field('input','count','分片数量','',false);count.type='number';count.min=1;count.max=20-state.tasks.length;
    }else if(!t){field('input','title','任务名称','',true);field('input','id','可点名短 ID（留空自动生成）','',false);}
    const workspace=field('select','workspace','工作区','',true);
    workspace.add(new Option('共享当前目录','inherit'));workspace.add(new Option('独立 Git 工作树（可写仓库）','worktree'));
    workspace.value=t?.workspace||'inherit';workspace.disabled=state.mode!=='workspace-write';
    field('textarea','instruction',batch?'按数量分片时的共同要求（留空沿用总目标）':'交给代理的具体要求',t?.instruction,!batch);modelSelect(t?.model,t?.effort);
    const assignment=field('select','assignment','工作分工','',true);assignment.add(new Option('执行任务','worker'));assignment.add(new Option('独立验证其他成员成果','verifier'));assignment.value=t?.assignment||(t?.role==='verifier'?'verifier':'worker');
    const role=field('select','role','像素形象','',true);for(const [key,meta] of Object.entries(ROLES))if(key!=='queen')role.add(new Option(meta[0]+' · '+meta[1],key));role.value=t?.role||'worker';
    const others=state.tasks.filter(x=>x.id!==t?.id);
    if(others.length)$('fields').append(element('label','','等待以下任务完成后再执行'));
    for(const x of others){const l=element('label','check'),c=element('input');c.type='checkbox';c.name='dependency';c.value=x.id;c.checked=!!t?.dependencies.includes(x.id);l.append(c,document.createTextNode(' '+x.title));$('fields').append(l);}
  },(data,form)=>{
    if(batch){
      if(!data.goals.trim())delete data.goals;
      if(data.count)data.count=Number(data.count);else delete data.count;
    }
    return action({op:batch?'add_batch':t?'edit':'add',id:t?.id,...data,dependencies:form.getAll('dependency')});
  });
}
$('dialogForm').onsubmit=async e=>{e.preventDefault();$('submit').disabled=true;const form=new FormData(e.target);
  try{await modalAction(Object.fromEntries(form),form);$('dialog').close();}catch(err){$('dialogError').textContent=err.message;}
  finally{$('submit').disabled=false;}
};
$('cancel').onclick=()=>$('dialog').close();$('dismiss').onclick=()=>{selected=null;render();};
$('begin').onclick=async()=>{if(!$('goal').value.trim())return $('goal').focus();busy=true;$('begin').disabled=true;
  try{await action({op:'begin',goal:$('goal').value});}catch(e){problem(e.message);}finally{busy=false;if(state)render();}
};
$('batch').onclick=()=>openTask(null,true);
$('add').onclick=()=>openTask(null);$('pause').onclick=()=>action({op:'pause',value:!state.paused}).catch(e=>problem(e.message));
function changeView(next){
  stopReplay();cursor=null;selected=null;view=next;lastScene='';$('query').value=queries[next]||'';render();
}
for(const [id,v] of [['overviewTab','overview'],['listTab','list'],['boardTab','board'],['mapTab','map']])$(id).onclick=()=>changeView(v);
$('query').oninput=()=>{queries[view]=$('query').value;lastScene='';render();};
$('who').onchange=()=>{memberFilter=$('who').value;lastScene='';render();};
$('latest').onclick=()=>$('records').lastElementChild?.scrollIntoView({block:'nearest'});
$('first').onclick=()=>jump(0);
for(const [id,v] of [['hiveMode','hive'],['flowMode','flow'],['mentionMode','mention']])$(id).onclick=()=>{graphMode=v;lastScene='';render();};
$('export').onclick=()=>exportReplay().catch(e=>problem(e.message));
$('close').onclick=()=>dialog('关闭本次面板服务',()=>$('fields').append(element('p','','正在执行的任务会停止。已保存的结果可以从 Codex 聊天重新打开。')),async()=>{await api('/action',{op:'close'});closed=true;$('connection').textContent='服务已关闭';$('light').classList.remove('on');document.querySelector('main').inert=true;toast('本次运行已保存');});

$('prev').onclick=()=>jump(frame()-1);$('next').onclick=()=>jump(frame()+1);
$('play').onclick=play;$('speed').onchange=schedule;$('scrub').oninput=e=>jump(+e.target.value);
$('live').onclick=()=>{stopReplay();cursor=null;selected=null;render();};
window.addEventListener('resize',()=>requestAnimationFrame(placeBees));
async function poll(){
  if(closed)return;
  try{await refresh();if($('connection').dataset.offline){delete $('connection').dataset.offline;render();}}
  catch(e){$('connection').textContent=e.message;$('connection').dataset.offline='1';$('light').classList.remove('on');}
  if(!closed)setTimeout(poll,850);
}
fetch('/flight.json').then(r=>r.ok?r.json():null).then(s=>{sample=s;if(state&&!state.goal)render();}).catch(()=>{});
poll();
