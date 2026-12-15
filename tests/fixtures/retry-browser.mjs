// Run against tests/fixtures/preview-server.mjs with Node 22 and Chrome.
// Requests are intercepted in the tab. No Codex process or real actions.
import assert from 'node:assert/strict';
import {launch} from './cdp.mjs';

const base=process.argv[2]||'http://127.0.0.1:4317';
const browser=await launch();
const {evaluate}=browser;
try{
  for(const width of [1180,375]){
    await browser.open(base+'/#demo',width,800);
    await evaluate(`(()=>{
      const task=(id,title,dependencies=[],status='done')=>({
        ...state.tasks[0],id,title,status,dependencies,events:[],result:status==='done'?'PRIVATE_RESULT':''
      });
      state.tasks=[task('a','整理订单'),task('b','生成报表',['a']),
        task('c','生成报表',['a'],'queued'),task('d','检查结果',['b','c']),task('x','仅有留言')];
      state.tasks[1].verdict={kind:'pass'};
      state.messages=[{id:'m1',from:'x',to:'a',body:'PRIVATE_MESSAGE',status:'queued'},
        {id:'m2',from:'b',to:'x',body:'PRIVATE_MESSAGE',status:'handled'}];
      window.original=JSON.stringify(state);
      window.writes=[];
      window.nextSnapshot=null;
      window.fetch=async(path,options)=>{
        if(path==='/state'){
          if(nextSnapshot){const next=nextSnapshot;nextSnapshot=null;return Response.json(next);}
          return new Response(null,{status:304});
        }
        writes.push([path,JSON.parse(options.body)]);
        return Response.json({ok:true});
      };
      window.retryButton=()=>document.querySelector('[data-key="act:retry"]');
      window.choose=async id=>{openDetail(id);retryButton().click();await Promise.resolve();};
      window.preview=()=>$('retryPreview')?.innerText||'';
      window.setTask=async edit=>{
        const next=structuredClone(state);edit(next);next.version++;nextSnapshot=next;await refresh();
      };
      return choose('a');
    })()`);
    assert.ok(await evaluate("$('dialog').open&&!!$('retryPreview')&&!$('retryPreview').hidden"),'retry forecast is missing');
    const text=await evaluate('preview()');
    for(const part of ['@a','@b','@c','@d','直接','间接','已在排队','3 轮','清空结果','清空复核','1 项不重排','1 封','保留'])
      assert.ok(text.includes(part),part+' missing from '+text);
    assert.doesNotMatch(text,/PRIVATE|@x|仅有留言/);
    assert.equal(await evaluate("document.querySelectorAll('#retryPreview .retryRow').length"),4);
    assert.equal(await evaluate("preview().split('@d').length-1"),1);
    assert.deepEqual(await evaluate(`[$('f-model').value,$('f-effort').value,JSON.stringify(state)===original,writes.length]`),['gpt-demo','medium',true,0]);
    await evaluate("$('cancel').click()");
    assert.ok(await evaluate("!$('dialog').open&&JSON.stringify(state)===original&&!writes.length"));
    await evaluate(`(async()=>{
      await choose('a');
      $('f-model').value='gpt-demo-mini';$('f-model').onchange();
      $('f-effort').value='low';$('f-effort').focus();
      await setTask(s=>{s.tasks[3].status='running';});
    })()`);
    assert.match(await evaluate('preview()'),/旧结果/);
    assert.doesNotMatch(await evaluate('preview()'),/3 轮/);
    assert.ok(await evaluate("document.activeElement===$('f-effort')"));
    await evaluate("setTask(s=>{s.tasks[3].status='done';s.messages[0].status='delivering';})");
    assert.match(await evaluate('preview()'),/处理完当前留言/);
    await evaluate("setTask(s=>{s.messages[0].status='queued';s.tasks[1].title='中文很长'.repeat(45)+'<em>完整标题</em>';})");
    assert.match(await evaluate('preview()'),/3 轮/);
    assert.ok(await evaluate("preview().includes('<em>完整标题</em>')&&!$('retryPreview').querySelector('em')"));
    assert.ok(await evaluate(`['dialog','fields','retryPreview'].every(id=>$(id).scrollWidth<=$(id).clientWidth+1)
      && $('submit').getBoundingClientRect().bottom<=innerHeight && $('cancel').getBoundingClientRect().top>=0`));
    // A new blocker must not be hidden below the scroll position of a long list.
    await evaluate("$('retryPreview').scrollTop=300");
    await evaluate("setTask(s=>{s.tasks[2].status='running';})");
    assert.equal(await evaluate("$('retryPreview').scrollTop"),0);
    assert.match(await evaluate("preview()"),/@c/);
    await evaluate("setTask(s=>{s.tasks[2].status='queued';})");
    await evaluate("$('connection').dataset.offline='1';render()");
    assert.match(await evaluate("preview()"),/连接已中断/);
    assert.doesNotMatch(await evaluate("preview()"),/3 轮/);
    await evaluate("delete $('connection').dataset.offline;render()");
    assert.match(await evaluate("preview()"),/3 轮/);
    await evaluate("$('submit').click()");
    assert.deepEqual(await evaluate("writes"),[['/action',{op:'retry',id:'a',model:'gpt-demo-mini',effort:'low'}]]);
    await evaluate("choose('a')");
    assert.equal(await evaluate("$('retryPreview').scrollTop"),0);
    await evaluate("setTask(s=>{s.tasks=s.tasks.filter(t=>t.id!=='a');})");
    assert.match(await evaluate('preview()'),/找不到|无法核对/);
    assert.doesNotMatch(await evaluate('preview()'),/3 轮/);
    await evaluate(`(async()=>{
      $('cancel').click();state=JSON.parse(original);
      Object.assign(state.planner,{status:'failed',streaming:true});
      await choose('@plan');
    })()`);
    assert.match(await evaluate('preview()'),/新计划/);
    assert.match(await evaluate('preview()'),/历史/);
    assert.equal(await evaluate("document.querySelectorAll('#retryPreview .retryRow').length"),6);
    await evaluate(`(async()=>{
      $('cancel').click();state=JSON.parse(original);await choose('a');
      await setTask(s=>{s.viewOnly=true;});
    })()`);
    assert.ok(await evaluate("!$('dialog').open&&!retryButton()"));
    await evaluate("state=JSON.parse(original);cursor=entries().length-1;openDetail('scout')");
    assert.ok(await evaluate("!retryButton()&&writes.length===1"));
    await evaluate("cursor=null;closeDetail();$('limits').click()");
    assert.ok(await evaluate("$('retryPreview').hidden&&!preview()&&$('f-turnBudget')&&$('submit').textContent==='确定'"));
    console.log(width,'retry controls, affected tasks, live updates, cancel, one mock confirmation, watch and replay passed');
  }
}finally{await browser.close();}
