// Storage is a manager-only dialog. The same view runs against disposable samples
// for acceptance. All titles and messages from disk are inserted as text.
(()=>{
'use strict';
const day=86400000;
const groupNames={history:'历史记录',trees:'工作树',snapshots:'复核快照'};
const sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
function size(bytes){
  if(!bytes)return '0 B';
  const i=Math.min(Math.floor(Math.log2(bytes)/10),4),n=bytes/1024**i;
  return Number(n.toFixed(n<10?2:1))+' '+['B','KB','MB','GB','TB'][i];
}
const date=at=>new Date(at).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
const el=(tag,cls,text)=>{
  const e=document.createElement(tag);
  if(cls)e.className=cls;
  if(text!==undefined)e.textContent=text;
  return e;
};
function block(cls,...children){
  const e=el('div',cls);e.append(...children);return e;
}
function button(id,text,fn,cls=''){
  const b=el('button',cls,text);b.type='button';
  if(id)b.id=id;
  b.onclick=fn;return b;
}
function checkbox(label,checked,fn){
  const e=el('input');e.type='checkbox';e.checked=checked;
  e.setAttribute('aria-label',label);e.onchange=()=>fn(e.checked);return e;
}
function select(id,label,values,current,onChange){
  const e=el('select');e.id=id;e.setAttribute('aria-label',label);
  for(const [v,t] of values)e.add(new Option(t,v));
  e.value=current;e.onchange=()=>onChange(e.value);return e;
}
function due(row,days,now){
  if(row.pinned)return {label:'永久保留',key:'pinned'};
  if(!row.at)return {label:'完成时间未知',key:'unknown'};
  const end=row.at+days*day,left=Math.ceil((end-now)/day);
  if(left<=0)return {key:'expired',label:'已到期',end};
  if(left<=7)return {key:'soon',label:left+' 天后到期',end};
  return {key:'later',label:date(end)+' 到期',end};
}

function mount(dialog,api,{folder='',now=()=>Date.now(),onClose}={}){
  const shell=block('dsShell'),top=block('dsHead'),body=block('dsBody'),foot=block('dsFoot');
  const error=el('div','dsError');
  error.id='storageError';error.setAttribute('role','alert');error.hidden=true;
  shell.append(top,error,body,foot);dialog.replaceChildren(shell);
  const selected=new Set();
  let rows=[],days=30,mode='files',sort='size',filter='all',query='',plan=null,working=false;
  const dismiss=button('dismissStorage','关闭',()=>dialog.close());
  function title(text,extra){
    const h=el('h2','',text);h.id='storageTitle';
    const left=block('dsName',h,el('span','dsFolder',folder));
    top.replaceChildren(left);
    if(extra)top.append(extra);
    top.append(dismiss);
  }
  function failed(msg){error.hidden=!msg;error.textContent=msg||'';}
  async function perform(fn){
    if(working)return;
    working=true;failed('');
    shell.setAttribute('aria-busy','true');
    body.inert=foot.inert=true;
    dismiss.disabled=true;
    try{await fn();}
    catch(e){failed(e.message||'处理未完成，请刷新后核对。');}
    finally{
      body.inert=foot.inert=false;
      shell.setAttribute('aria-busy','false');dismiss.disabled=false;working=false;
    }
  }
  dialog.oncancel=e=>{if(working)e.preventDefault();};
  dialog.onclose=()=>{
    if(plan?.ticket)api({op:'cancel',ticket:plan.ticket}).catch(()=>{});
    plan=null;onClose?.();
  };
  function breakdown(list){
    const total=sum(list,'total');
    const legend=block('dsLegend'),bar=block('dsGraph');
    for(const [k,label] of Object.entries(groupNames)){
      const n=sum(list,k),segment=el('i',k);
      segment.style.width=(total?100*n/total:0)+'%';bar.append(segment);
      legend.append(block('dsKey',el('i',k),el('span','',label),el('b','',size(n))));
    }
    return block('dsSummary',block('dsMeter',el('span','','本项目占用 · '+list.length+' 个蜂巢'),
      el('strong','',size(total))),block('dsParts',bar,legend));
  }
  async function reload(reset=false){
    const data=await api({op:'list'});
    rows=data.rows;days=data.days;
    if(reset)selected.clear();
    for(const id of selected)if(!rows.some(r=>r.id===id))selected.delete(id);
    showList();
  }
  function settings(){
    const input=el('input');input.id='storageDays';input.type='number';input.min='1';input.max='3650';
    input.inputMode='numeric';input.value=days;input.setAttribute('aria-label','保留天数');
    const done=button('saveStorageDays','保存',()=>{
      if(!input.value||!input.checkValidity()){input.reportValidity();return;}
      perform(async()=>{await api({op:'retention',days:input.valueAsNumber});await reload();});
    },'primary');
    input.required=true;
    input.onkeydown=e=>{if(e.key==='Enter')done.click();};
    const edit=block('dsEdit',el('strong','','从完成日起保留'),input,el('span','','天'),done,
      button('','取消',()=>{failed('');showList();}));
    const note=el('p','dsNote','仅预览到期时间，不会自动删除。可设 1–3650 天。没有可靠完成时间的记录不推算。');
    const holder=block('dsPolicy isEditing',edit,note);
    body.querySelector('.dsPolicy').replaceWith(holder);
    input.focus();input.select();
  }
  function mark(r){
    return button('',r.pinned?'取消保留':'永久保留',()=>perform(async()=>{
      const y=body.scrollTop;
      await api({op:'pin',id:r.id,pinned:!r.pinned});
      selected.delete(r.id);await reload();
      body.scrollTop=y;
      body.querySelector('[data-storage-id="'+r.id+'"] [data-pin]')?.focus({preventScroll:true});
    }),r.pinned?'dsPin on':'dsPin');
  }
  function showList(){
    title('数据管理',button('refreshStorage','刷新',()=>perform(()=>reload())));
    const today=now();
    const status=r=>due(r,days,today);
    const blocked=r=>r.reason||(mode==='all'&&r.bound?'仍有聊天绑定':'');
    // A history without copies can still expire or be removed as a whole.
    const skipReason=r=>blocked(r)||(mode==='files'&&!r.trees&&!r.snapshots?'没有可清理的工作树或快照':'');
    const counts=k=>rows.filter(r=>!blocked(r)&&status(r).key===k).length;
    const reminder=block('dsReminder');
    reminder.setAttribute('aria-live','polite');
    const policy=block('dsPolicy',
      button('storageSettings','保留 '+days+' 天  ·  修改',settings),
      reminder,
      el('small','','只预览，不自动删除'));
    const search=el('input');search.type='search';search.value=query;search.placeholder='搜索名称或编号';
    search.setAttribute('aria-label',search.placeholder);search.id='storageSearch';
    const options=[['all','全部状态'],['eligible','可清理'],['protected','受保护'],['pinned','永久保留'],['expired','已到期'],['soon','7 天内到期']];
    const order=[['size','占用从大到小'],['recent','最近完成优先'],['early','最早完成优先']];
    const f=select('storageFilter','筛选状态',options,filter,v=>{filter=v;selected.clear();populate();});
    const sortBy=select('storageSort','排列顺序',order,sort,v=>{sort=v;populate();});
    search.oninput=()=>{query=search.value;selected.clear();populate();};
    const controls=block('dsTools',search,f,sortBy);
    const hiddenCount=el('span');
    hiddenCount.setAttribute('role','status');
    const showAll=button('storageShowAll','查看全部',()=>{
      query=search.value='';filter=f.value='all';
      populate();f.focus({preventScroll:true});
    });
    const visibility=block('dsVisibility',hiddenCount,showAll);
    const table=block('dsTable');
    const files=button('storageFilesMode','仅清大文件',()=>changeMode('files'));
    const all=button('storageAllMode','删除整个蜂巢',()=>changeMode('all'));
    const modes=block('dsModes',files,all);
    modes.setAttribute('role','group');modes.setAttribute('aria-label','清理范围');
    const go=button('previewStorage','预览清理',()=>perform(async()=>{
      const p=await api({op:'preview',mode,ids:[...selected]});
      plan=p;review(p,false);
    }),'primary');
    const selectedCount=el('span','dsSelected');selectedCount.setAttribute('aria-live','polite');
    const note=el('p','dsNote');
    function changeMode(v){mode=v;populate();}
    function selection(){
      selectedCount.textContent='已选 '+selected.size+' 组';go.disabled=!selected.size||selected.size>500;
      if(selected.size>500)selectedCount.textContent='每次最多 500 组';
      const box=table.querySelector('#storageSelectAll');
      if(box){
        box.checked=selected.size>0&&selected.size===table.querySelectorAll('[data-storage-id]').length;
        box.indeterminate=selected.size>0&&!box.checked;
      }
    }
    function populate(){
      files.setAttribute('aria-pressed',mode==='files');all.setAttribute('aria-pressed',mode==='all');
      reminder.replaceChildren(el('span','','已到期 '+counts('expired')),el('span','','7 天内到期 '+counts('soon')));
      note.textContent=mode==='files'?'清理可移除的工作树和复核快照，保留任务、原信、答复和用量。':
        '同时删除历史、原信和答复。受保护或仍有聊天绑定的蜂巢会跳过。';
      note.classList.toggle('dsWarn',mode==='all');
      const filtered=rows.filter(r=>{
        if(!(r.title+' '+r.id).toLowerCase().includes(query.trim().toLowerCase()))return false;
        if(filter==='all')return true;
        if(filter==='protected')return !!blocked(r);
        if(filter==='eligible')return !skipReason(r);
        return (filter==='pinned'||!blocked(r))&&status(r).key===filter;
      }).sort((a,b)=>sort==='size'?b.total-a.total:sort==='recent'?(b.at||0)-(a.at||0):
          (a.at||Infinity)-(b.at||Infinity));
      const hidden=rows.length-filtered.length;
      visibility.hidden=!hidden;
      hiddenCount.textContent=hidden?'已隐藏 '+hidden+' 组 ·':'';
      for(const id of selected)if(!filtered.some(r=>r.id===id))selected.delete(id);
      if(!filtered.length){
        const empty=filter==='eligible'&&!query.trim()?
          (mode==='files'?'当前没有可清理的大文件':'当前没有可整组删除的蜂巢'):'没有符合条件的蜂巢';
        table.replaceChildren(el('p','dsEmpty',empty));
        selection();return;
      }
      const master=checkbox('全选当前列表',false,checked=>{
        selected.clear();
        if(checked)for(const r of filtered.slice(0,500))selected.add(r.id);
        populate();
      });master.id='storageSelectAll';
      const selectAll=el('label','dsCheck');selectAll.append(master,el('span','','全选 · '+filtered.length));
      const header=block('dsGrid dsColumns',selectAll,...Object.values(groupNames).map(k=>el('span','',k)),el('span','','合计'),el('span','','保留设置'));
      table.replaceChildren(header);
      for(const r of filtered){
        const box=checkbox('选择 '+r.title,selected.has(r.id),v=>{
          if(v)selected.add(r.id);else selected.delete(r.id);
          row.classList.toggle('picked',v);selection();
        });
        const label=el('label','dsCheck');label.append(box,el('strong','',r.title));
        const d=status(r),why=skipReason(r);
        const detail=block('dsDetails',el('code','',r.id));
        if(!blocked(r))detail.append(el('span',d.key,d.label));
        if(why){
          const reason=el('span','dsReason '+(r.pinned?'dsSaved':'dsBlocked'),'暂不可清理 · '+why);
          reason.id='storageReason-'+r.id;
          box.setAttribute('aria-describedby',reason.id);
          detail.append(reason);
        }
        const name=block('dsLabel',label,detail);
        if(r.at)name.title='完成于 '+date(r.at);
        const cells=Object.entries(groupNames).map(([k,label])=>{
          const cell=el('span','dsCell',r[k]?size(r[k]):'—');cell.dataset.label=label;return cell;
        });
        const pin=mark(r);pin.dataset.pin='';pin.disabled=!r.valid;
        pin.setAttribute('aria-pressed',r.pinned);pin.setAttribute('aria-label',pin.textContent+' · '+r.title);
        const total=el('strong','dsTotal',size(r.total));
        const row=block('dsGrid dsRow',name,...cells,total,pin);
        row.dataset.storageId=r.id;row.classList.toggle('picked',box.checked);
        table.append(row);
      }
      selection();
    }
    body.replaceChildren(breakdown(rows),policy,controls,visibility,table,
      el('p','dsNote','按本机文件占用估算。共享文件块、链接和无法读取的内容可能影响结果。'));
    foot.replaceChildren(block('dsActions',modes,block('dsGo',selectedCount,go)),note);
    populate();
  }
  function review(p,finished){
    const whole=mode==='all';
    title(finished?'清理结果':'清理预览');
    const targets=p.rows.filter(r=>finished?r.done:!r.reason);
    const main=block('dsReview');
    const label=whole?'删除整个蜂巢':'仅清大文件';
    const summary=block('dsReviewTop',block('dsMeter',el('span','',finished?'已处理的文件占用':'预计释放'),el('strong','',size(p.total))),
      block('dsDecision',el('b','',label),el('span','',(finished?'已完成 ':'可处理 ')+targets.length+' 组 · 跳过 '+(p.rows.length-targets.length)+' 组')));
    const explanation=el('p',whole?'dsWarn':'dsNote',whole?
      '范围包括运行历史、消息、答复、工作树和快照。清理不会改动项目源码。':
      '只移除核对过的工作树和复核快照，保留历史、用量及已合回到主项目的内容。再次编辑需要新建工作树。');
    main.append(summary,explanation);
    for(const r of p.rows){
      const reason=r.reason;
      const item=block('dsReviewItem',block('dsReviewLine',el('strong','',r.title),
        el('b',reason?'dsBlocked':'dsSaved',reason?'跳过':finished?'已清理 '+size(r.bytes):size(r.bytes))),
        el('code','',r.id),el('div','dsNote',reason||[
          whole?'历史 '+size(r.history):'保留历史','工作树 '+size(r.trees),'快照 '+size(r.snapshots)
        ].join('  ·  ')));
      main.append(item);
    }
    body.replaceChildren(main);body.scrollTop=0;
    if(finished){
      const back=button('backStorage','返回列表',()=>perform(async()=>{
        mode='files';filter='all';query='';await reload(true);
      }),'primary');
      foot.replaceChildren(block('dsConfirm',el('span','dsNote','实际释放空间以文件系统为准。'),back));
      return;
    }
    const back=button('cancelStorage',p.ticket?'取消':'返回列表',()=>perform(async()=>{
      const token=plan?.ticket;
      plan=null;
      if(token)await api({op:'cancel',ticket:token}).catch(()=>{});
      showList();
    }));
    const controls=block('dsConfirm',back);
    foot.replaceChildren(controls);
    if(p.ticket){
      const ok=button('confirmStorage',whole?'确认删除 '+targets.length+' 组':'确认清理 '+targets.length+' 组',()=>perform(async()=>{
        if(!plan?.ticket)return;
        const ticket=plan.ticket;plan=null;
        try{review(await api({op:'confirm',ticket}),true);}
        catch(e){ok.disabled=true;back.textContent='返回列表';throw e;}
      }),whole?'dsDanger':'primary');
      let note;
      if(whole){
        ok.disabled=true;
        const consent=checkbox('同意不可撤销的整组删除',false,v=>ok.disabled=!v||!plan);
        consent.id='storageConsent';note=el('label','dsCheck dsWarn');
        note.append(consent,el('span','','我确认删除所列历史，无法撤销'));
      }else note=el('span','dsNote','移除的文件无法撤销，确认前将再次检查。');
      controls.prepend(note);controls.append(ok);
    }else controls.prepend(el('span','dsNote','没有符合条件的记录，未执行清理。'));
  }
  title('数据管理');
  body.append(el('p','dsEmpty','正在核对本项目的文件占用…'));
  const retry=button('retryStorage','重新读取',()=>perform(()=>reload()));
  foot.append(retry);
  dialog.showModal();
  return perform(()=>reload());
}
globalThis.SwarmStorage={mount,due,size};
})();
