// Use tests/fixtures/preview-server.mjs. The page receives synthetic requests only.
import assert from 'node:assert/strict';
import {launch,sleep} from './cdp.mjs';

const browser=await launch();
const e=browser.evaluate;
try{
  for(const width of [375,1180]){
    await browser.open((process.argv[2]||'http://127.0.0.1:4317')+'/#demo',width,800);
    await e(`(()=>{
      window.decisions=[];
      window.fetch=async(u,o)=>{
        if(u==='/state')return new Response(null,{status:304});
        decisions.push(JSON.parse(o.body));return Response.json({ok:true});
      };
      state.approvals=[{key:'demo',member:'dev',title:'开发',cwd:'/tmp/sample',command:'echo <em>demo</em> '+'x'.repeat(190),
        reason:'x'.repeat(1500)+'风险尾部',expires:Date.now()+60000}];
      state.tasks[0].environmentWait={attempts:1,reason:'无法监听',next:Date.now()+15000};
      state.tasks[0].status='queued';
      showReviewQueue(true);
    })()`);
    assert.match(await e("$('reviewQueue').innerText"),/尚未执行/);
    const open=async()=>{await e("$('reviewQueue').querySelector('button').click()");await sleep(60);};
    await open();
    assert.ok(await e(`$('dialog').open&&$('fields').innerText.includes('风险尾部')&&$('fields').innerText.includes('<em>demo</em>')&&!$('fields').querySelector('em')
      &&$('dialog').scrollWidth<=$('dialog').clientWidth+1&&$('submit').getBoundingClientRect().bottom<=innerHeight`));
    await e("$('cancel').click()");
    assert.deepEqual(await e("decisions"),[]);
    await open();
    await e("$('submit').click()");
    await sleep(80);
    assert.deepEqual(await e("decisions"),[{op:'command_decision',key:'demo',decision:'accept'}]);
    await e("state.approvals[0].key='other';showReviewQueue(true);$('reviewQueue').querySelectorAll('button')[1].click()");
    await sleep(80);
    assert.equal(await e("decisions[1].decision"),'decline');
    await e("showReviewQueue(false)");
    assert.ok(await e("!$('reviewQueue').querySelector('button')"));
    console.log('Manager and viewer controls passed',width);
  }
}finally{await browser.close();}
