'use strict';
// panel.js — read-only connection, detail and replay controls.
// Views and state derivation live in hive.js (loaded first).
const $=id=>document.getElementById(id);
const archive=document.getElementById('saved-view')?.textContent;
const side=window.swarmBridge;
const fragment=side||archive?'':location.hash.slice(1);
const storageKey=side||archive?'':'swarm-key:'+location.pathname;
const saved=side||archive?'':sessionStorage.getItem(storageKey)||'';
const token=fragment||saved;
if(!side&&!archive&&location.hash){sessionStorage.setItem(storageKey,token);history.replaceState(null,'',location.pathname);}
let state,selected,view='overview',closed=false,toastTimer;
const tasks=()=>[state.planner,...state.tasks].filter(Boolean);
const element=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function problem(msg){$('error').textContent=msg;$('error').hidden=!msg;}
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,2200);}
let drawnVersion=null;
let validator,refreshId=0,lastSyncAt=0;
function syncLost(){return !!$('connection').dataset.offline||!['ready','idle'].includes(state.connection);}
function syncMessage(){
  const when=lastSyncAt?'最后同步 '+timeLabel(lastSyncAt)+'，下方是上次记录。':'尚未同步。';
  return when+'当前状态待确认，正在等待同步。';
}
async function refresh(){
  const id=++refreshId,headers={Authorization:'Bearer '+token};
  if(drawnVersion!==null)headers['X-Swarm-Rendered']=String(drawnVersion);
  if(validator)headers['If-None-Match']=validator;
  let response,cached,next;
  try{
    response=side?await side.read(drawnVersion):await fetch('/state',{headers,cache:'no-store'});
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
  if(!next||next.viewOnly!==true)throw Error('拒绝载入具有管理权限的快照');
  const changed=!state||next.version!==state.version||next.connection!==state.connection;
  const recovered=!!$('connection').dataset.offline;
  if(changed)state=next;
  delete $('connection').dataset.offline;
  if(!syncLost())lastSyncAt=Date.now();
  if(changed||recovered||drawnVersion!==state.version){
    if(side){
      problem('');
      if(drawnVersion===null)await loadFlightArt();
      if(closed||!side.paintable||side.ended||id!==refreshId)return;
    }
    render();
    if(side){
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if(closed||!side.paintable||side.ended||id!==refreshId)return;
    }
    drawnVersion=state.version;
  }
  if(!cached)validator=response.headers?.get('ETag');
}
function button(label,handler,cls=''){const b=element('button',cls,label);b.type='button';b.onclick=()=>Promise.resolve().then(handler).catch(e=>problem(e.message));return b;}
function render(){
  $('folder').textContent=state.cwd.split('/').pop()||state.cwd;$('folder').title=state.cwd;
  $('permission').textContent=archive?'本机回放 · 只读':side?.version?'看板 '+side.version+' · 只读':side?'对话侧栏 · 只读':state.viewOnly?'观看链接 · 只能查看':state.mode==='read-only'?'只读工作区':'可编辑工作区';
  $('connection').textContent=archive?'离线回放':state.connection==='ready'?'本地记录已同步':state.connection==='idle'?'已暂停':state.connection;
  $('connection').title=state.connection==='idle'?'查看记录不会启动 Codex。':'';
  if($('connection').dataset.offline)$('connection').textContent='连接中断 · 显示上次记录';
  const notice=$('syncNotice');
  notice.hidden=cursor!==null||!syncLost();
  const message=notice.hidden?'':syncMessage();
  if(notice.textContent!==message)notice.textContent=message;
  $('light').classList.toggle('on',state.connection==='ready'&&!$('connection').dataset.offline);

  $('tabs').hidden=false;
  $('dispatchBar').hidden=cursor!==null;
  const status=[archive?'已存档':state.paused?'暂停新派工':'由聊天指挥',
    state.parallelLimit?'并发上限 '+state.parallelLimit:'按需派工',
    '已派 '+state.turnsUsed+(state.turnBudget?' / '+state.turnBudget:'')+' 轮'];
  if(state.usage?.total.totalTokens)status.push(usageLabel(state.usage.total));
  $('dispatchText').textContent=status.join(' · ');
  hiveRender();
  detail();
}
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

function detail(){
  const t=team().find(row=>row.id===selected);
  $('detail').hidden=!t;
  if(!t)return;
  const key=JSON.stringify([t,cursor,memberUsage(t.id),state.version]);
  if(detailKey===key)return;
  detailKey=key;
  $('detailTitle').textContent=t.title;
  $('detailWho').replaceChildren(avatar(t),element('b','',handle(t.id)));
  const box=$('detailBody');
  box.replaceChildren();
  const add=text=>box.append(element('p','instruction',text));
  add((statuses[memberStatus(t)]||t.status)+' · 第 '+(t.round||1)+' 轮');
  if(t.dependencies?.length)add('依赖 '+t.dependencies.map(handle).join('、'));
  if(t.checkCount)add('核实检查 '+(t.verifiedChecks||0)+' / '+t.checkCount+(t.invalidCheck?' · 受阻':''));
  if(t.coverage?.length)add('交付要求 '+t.coverage.join('、'));
  if(cursor===null){
    if(t.elapsedMs)add('本轮已记录 '+Math.round(t.elapsedMs/1000)+' 秒');
    if(t.instruction)add(t.instruction);
    if(t.result)add(t.result);
    if(t.error)add(t.error);
    if(t.acceptance?.stage)add('验收进度 '+({checking:'待核对',passed:t.workspace==='read-only'?'已验收':'通过，待合回',applied:'已合回',blocked:'受阻',reworking:'返工'}[t.acceptance.stage]||t.acceptance.stage));
    const u=memberUsage(t.id);
    if(u?.totalTokens)add(usageLabel(u));
  }
  for(const e of entries().slice(0,frame()+1).filter(e=>e.agent.id===t.id).reverse())
    box.append(element('p','info',timeLabel(e.at)+' · '+e.message));
}
$('dismiss').onclick=closeDetail;
$('detail').onkeydown=e=>{if(e.key==='Escape')closeDetail();};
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
let coldStart=!!side;
async function poll(){
  if(closed||side?.ended)return;
  if(document.hidden&&!coldStart){
    document.addEventListener('visibilitychange',poll,{once:true});
    return;
  }
  if(coldStart){
    coldStart=false;
    // Decode bundled art while the host handshake and first read are in flight.
    loadFlightArt().catch(()=>{});
  }
  const firstPaint=drawnVersion===null;
  try{await refresh();}
  catch(e){
    if(side&&e.clearBoard){
      if(state){stopReplay();state=null;selected=null;cursor=null;drawnVersion=null}
      for(const name of ['tabs','dispatchBar','overview','graph','usage','browse','detail','syncNotice'])$(name).hidden=true;
      $('heading').textContent='Swarm';$('flag').textContent='';$('folder').textContent='';
      problem(e.message);
    }else if(side&&!state)problem('看板连接失败，正在重试。任务结束后可在原聊天索取离线回放。');
    const first=!$('connection').dataset.offline;
    $('connection').dataset.offline='1';
    $('light').classList.remove('on');
    $('connection').textContent=side&&e.clearBoard?'等待绑定':'连接中断 · '+(state?'显示上次记录':'等待同步');
    $('connection').title=e.message;
    if(first&&state)render();
  }finally{
    if(side&&!side.ended){
      // Resume immediately when a background tab becomes visible, with one polling chain.
      const wake=()=>{if(!document.hidden){clearTimeout(alarm);document.removeEventListener('visibilitychange',wake);poll()}};
      const delay=firstPaint&&drawnVersion!==null?0:side.delay;
      const alarm=setTimeout(()=>{document.removeEventListener('visibilitychange',wake);poll()},delay);
      document.addEventListener('visibilitychange',wake);
    }else if(!side)setTimeout(poll,850);
  }
}
if(archive){
  state=JSON.parse(archive);
  if(state.viewOnly!==true)throw Error('回放记录无效');
  document.documentElement.style.setProperty('--hive-meadow','url("'+window.swarmArt.meadow+'")');
  render();
  loadFlightArt().then(()=>{render();resumeScene()}).catch(()=>problem('回放图像无法加载'));
}else poll();
