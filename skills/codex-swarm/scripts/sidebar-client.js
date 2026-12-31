// This bridge is included only in the MCP App. It never reads a URL or local storage.
window.swarmBridge=(()=>{
  document.documentElement.style.setProperty('--hive-meadow','url("'+window.swarmArt.meadow+'")');
  const version=document.documentElement.dataset?.swarmRelease||'3.5.8';
  const mount=Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');
  const pending=new Map();
  let board='',signal;
  const inputReady=new Promise(resolve=>{signal=resolve});
  let seq=0,expanded=false,session,key='',last=0,stable=0,disabled=false,delay=1800,stopped=false;
  const send=p=>window.parent.postMessage({jsonrpc:'2.0',...p},'*');
  function call(method,params){
    if(stopped)return Promise.reject(Error('侧栏已关闭'));
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timeout=setTimeout(()=>{pending.delete(id);reject(Error('同步超时'))},30000);
      pending.set(id,{resolve,reject,timeout});
      send({id,method,params});
    });
  }
  // Some hosts return a closed tab to the transcript. Never render or
  // send a read/paint acknowledgement there. Resume the same poll on reopen.
  const waiting=new Set();
  let mode;
  function wake(){
    for(const resolve of waiting)resolve();
    waiting.clear();
  }
  function context(c){
    if(stopped||!c?.displayMode||c.displayMode===mode)return;
    mode=c.displayMode;
    expanded=mode==='fullscreen';
    document.documentElement.toggleAttribute('data-hive-open',expanded);
    if(expanded)wake();
    else send({method:'ui/notifications/size-changed',params:{height:1}});
  }
  document.addEventListener?.('visibilitychange',wake);
  async function waitForPanel(visible=false){
    while(!stopped&&(!expanded||(visible&&document.hidden)))await new Promise(resolve=>waiting.add(resolve));
    if(stopped)throw Error('侧栏已关闭');
  }
  window.addEventListener('message',({source,data})=>{
    if(source!==window.parent||data?.jsonrpc!=='2.0')return;
    if(window.swarmFile&&data.method==='ui/notifications/tool-input'){
      const name=data.params?.arguments?.file?.name;
      if(typeof name==='string'&&!board){board=name;signal()}
    }
    if(data.method==='ui/notifications/host-context-changed')context(data.params);
    if(data.method==='ui/resource-teardown'){
      stopped=true;
      expanded=false;
      document.documentElement.toggleAttribute('data-hive-open',false);
      wake();
      for(const job of pending.values()){clearTimeout(job.timeout);job.reject(Error('侧栏已关闭'))}
      pending.clear();send({id:data.id,result:{}});return;
    }
    if(data.method||!pending.has(data.id))return;
    const job=pending.get(data.id);
    pending.delete(data.id);clearTimeout(job.timeout);
    if(data.error)job.reject(Error('未能连接本机蜂巢'));else job.resolve(data.result);
  });
  async function init(){
    const r=await call('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'Codex Swarm',version},
      appCapabilities:{availableDisplayModes:['fullscreen']}});
    send({method:'ui/notifications/initialized',params:{}});
    if(!mode)context(r.hostContext);
  }
  // Finish the host handshake even if the first document is hidden.
  // Keep the rejection observable by read(). Swallowing it here used to
  // strand the very first read inside waitForPanel with no retry scheduled.
  session=init();
  session.catch(()=>{session=null});
  async function read(seen){
    if(disabled||stopped)throw Error('本次展示已结束');
    try{
      await (session??=init().catch(e=>{session=null;throw e}));
      if(window.swarmFile&&!board)await Promise.race([inputReady,new Promise(resolve=>setTimeout(resolve,900))]);
      // A fullscreen host can initialize its document before making it visible.
      // Fetch at most one initial snapshot in that gap. Never send a paint
      // acknowledgement until the panel is visible and has drawn the frame.
      await waitForPanel(!!key);
      const args={mount,expanded,key,seen:seen??0};
      if(window.swarmFile)args.board=board;
      const fetchView=()=>call('tools/call',{name:'read_hive',arguments:args});
      let reply=await fetchView();
      if(!expanded||document.hidden){
        const received=Date.now();
        await waitForPanel(true);
        if(!key&&Date.now()-received>=2200){
          reply=await fetchView();
          await waitForPanel(true);
        }
      }
      const row=reply?.structuredContent;
      if(!row||reply.isError)throw Error('数据暂不可用');
      if(row.status==='same'&&key&&key===row.key&&seen===last){
        delay=++stable>8?8000:2200;
        return {status:304,ok:true};
      }
      if(row.status!=='ready'||row.view?.viewOnly!==true||!row.key||key&&key!==row.key){
        const msg={empty:'当前聊天还没有蜂巢任务。启动计划后再查看。',legacy:'此连接暂不支持任务版本。请在原聊天索取离线回放。',replaced:'本次展示已结束。请重新打开当前蜂巢。',unavailable:'无法核对当前聊天与任务，请在原聊天检查绑定。'};
        if(key||['legacy','replaced'].includes(row.status))disabled=true;
        const error=Error(msg[row.status]||'蜂巢暂不可用');
        error.clearBoard=true;
        throw error;
      }
      if(!Number.isSafeInteger(row.view.version)||row.view.version<last)throw Error('进度异常，保留上次记录');
      key=row.key;last=row.view.version;stable=0;delay=700;
      return {status:200,ok:true,json:async()=>row.view};
    }catch(e){delay=Math.min(30000,Math.max(5000,delay*2));throw e}
  }
  async function download(file,name){
    if(file.size>8388608)throw Error('回放超过侧栏下载上限。请用兼容看板导出。');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const parts=[];
    for(let start=0;start<bytes.length;start+=16384)parts.push(String.fromCharCode(...bytes.subarray(start,start+16384)));
    const resource={uri:'ui://codex-swarm/'+encodeURIComponent(name),mimeType:'image/gif',blob:btoa(parts.join(''))};
    const r=await call('ui/download-file',{contents:[{type:'resource',resource}]});
    if(r?.isError)throw Error('侧栏下载未完成，可用兼容看板导出。');
  }
  return {read,download,version,get delay(){return delay},get ended(){return stopped||disabled},
    get paintable(){return expanded&&!document.hidden&&!stopped}};
})();
