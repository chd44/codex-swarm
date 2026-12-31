// Compatibility viewer only, by explicit user request. Runs in the Codex chat tool host. No OS opener, HTTP client, imports, or credentials on disk.
async function startSwarm(tools,{workspace,cli,plan,run,args=[],noPanel=false}) {
  if(!cli?.startsWith('/')||!workspace?.startsWith('/')||!!plan===!!run)
    throw Error('Use an absolute trusted launcher and workspace, plus one plan or existing run.');
  const q=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
  const cmd=(parts,extra={})=>tools.exec_command({
    cmd:['python3','-IB',cli,...parts].map(q).join(' '),workdir:workspace,...extra
  });
  const read=r=>{
    if(r.exit_code!==0)throw Error('Launcher did not return a successful result.');
    return JSON.parse(r.output);
  };
  const result=run?{run,panel:noPanel?null:'codex'}:read(await cmd(
    ['--workspace',workspace,'--plan',plan,...args,...(noPanel?['--no-panel']:['--browser-panel'])]
  ));
  if(!result.run||result.panel!=='codex')return {...result,ui:{status:'disabled'}};
  const ui={status:'unavailable',stage:'host'};
  const out={...result,ui};
  if(typeof tools.mcp__codex_app__open_in_codex!=='function')return out;
  let started=false,opened=false;
  try{
    const service=['--run',result.run,'--serve'];
    const options={yield_time_ms:650,tty:true};
    ui.stage='listener';
    let r=await cmd(service,options);
    if(!r.session_id&&r.exit_code!==0&&/Operation not permitted|Permission denied/.test(r.output||'')){
      r=await cmd(service,{...options,sandbox_permissions:'require_escalated',
        justification:'仅为当前蜂巢任务在 127.0.0.1 启动只读像素看板，供 Codex 内置浏览器显示，不启动外部浏览器。'});
    }
    if(r.session_id)ui.session=r.session_id;
    if(!r.output?.trim()&&ui.session&&tools.write_stdin){
      r=await tools.write_stdin({session_id:ui.session,chars:'',yield_time_ms:1000});
    }
    if(!ui.session&&r.exit_code!==0)return out;
    const x=JSON.parse(r.output.trim());
    if(x.reused){
      ui.status=Number.isInteger(x.rendered)?'reused':'pending';
      if(Number.isInteger(x.rendered))ui.rendered=x.rendered;
      ui.port=x.port;
      return out;
    }
    const match=typeof x.watch==='string'&&/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/#view-[0-9a-f]{64}$/.exec(x.watch);
    if(!match||Number(match[1])>65535||!ui.session)return out;
    ui.port=Number(match[1]);
    started=true;
    ui.stage='browser';
    const response=await tools.mcp__codex_app__open_in_codex({target:{type:'browser',url:x.watch},placement:'right'});
    if(response?.isError)return out;
    opened=true;
    ui.status='pending';
    ui.stage='render';
    for(let i=0;i<14;i++){
      const s=read(await cmd(['--run',result.run,'--panel-status']));
      if(s.port===ui.port&&Number.isInteger(s.rendered)){
        ui.status='rendered';ui.rendered=s.rendered;break;
      }
      await new Promise(resolve=>setTimeout(resolve,400));
    }
    return out;
  }catch{
    // A panel failure must never repeat a plan or trigger an external browser.
    return out;
  }finally{
    if(started&&!opened&&tools.write_stdin){
      try{
        const stopped=await tools.write_stdin({session_id:ui.session,chars:'\x03',yield_time_ms:1000});
        if(stopped?.exit_code!=null)delete ui.session;
      }catch{} // The listener still has its own idle deadline.
    }
  }
}
if(typeof module!=='undefined')module.exports=startSwarm;
startSwarm;
