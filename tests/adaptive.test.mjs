import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

const settle=()=>new Promise(done=>setImmediate(done));
function hive(fields={}){
  const api=new EventEmitter(), rpc=[];
  api.call=async(method,params)=>{
    const n=rpc.push({method,params});
    return {thread:{id:'thread-'+n},turn:{id:'turn-'+n},model:params.model};
  };
  const s={tasks:[],timeline:[],cwd:'.',models:[{id:'test'}],connection:'ready',mode:'read-only',
    paused:false,goal:'independent review',version:0,...fields};
  const engine=new Swarm(api,s,()=>{});
  function add(id,deps=[],workspace='inherit'){
    const item=engine.task({id,model:'test',dependencies:deps,title:id,instruction:id,workspace});
    if(id==='@plan')s.planner=item;else s.tasks.push(item);
    return item;
  }
  add('@plan').status='done';
  async function finish(t,text='complete',error=null){
    const threadId=t.thread;
    api.emit('notice','item/completed',{threadId,item:{type:'agentMessage',text}});
    api.emit('notice','turn/completed',{threadId,turn:{id:t.turn,status:error?'failed':'completed',error}});
    await settle();
  }
  return {engine,s,api,rpc,add,finish};
}

test('skill passes scope and explicit staffing choices to the queen without a minimum-team bias',()=>{
  const skill=readFileSync(new URL('../skills/codex-swarm/SKILL.md',import.meta.url),'utf8');
  assert.doesNotMatch(skill,/smallest useful team/i);
  assert.match(skill,/independent deliverables/i);
  assert.match(skill,/explicit staffing/i);
});

test('initial planning distinguishes useful parallel work from headcount in both modes',async()=>{
  for(const mode of ['read-only','workspace-write']){
    const {s,engine,rpc}=hive({mode,goal:'',turnBudget:5,turnsUsed:1,parallelLimit:2});
    const goal='只派两人，按原授权范围核对安装和测试。';
    await engine.begin(goal);
    const prompt=rpc.find(r=>r.method==='turn/start').params.input[0].text;
    assert.match(prompt,/独立交付/);
    assert.match(prompt,/高风险.*独立复核/);
    assert.match(prompt,/单人/);
    assert.match(prompt,/用户明确指定的分工和人数/);
    assert.match(prompt,/剩余工蜂与回信轮数预算 4/);
    assert.ok(prompt.endsWith('用户目标 '+goal));
    assert.equal(prompt.includes('快照中读取实际文件'),mode==='workspace-write');
    assert.equal(s.parallelLimit,2);
  }
});

test('plan the slowest deliverable first without charging for an extra planning turn',async()=>{
  const {engine,s,rpc}=hive({goal:'',mode:'workspace-write',turnBudget:7,parallelLimit:2});
  await engine.begin('接口已定，完成订单 API、页面和测试');
  const turns=rpc.filter(r=>r.method==='turn/start');
  assert.equal(turns.length,1);
  const ask=turns[0].params.input[0].text;
  assert.match(ask,/最耗时.*再拆/);
  assert.match(ask,/文件.*唯一/);
  assert.match(ask,/接口.*测试/);
  assert.match(ask,/worktree.*HEAD/);
  assert.match(ask,/共享.*串行/);
  assert.match(ask,/并发上限 2/);
  assert.equal(s.turnsUsed,0);
  assert.equal(s.tasks.length,0);
});
test('shared behavior reaches each independent writer before implementation',async()=>{
  const {engine,s,rpc,finish}=hive({goal:'',mode:'workspace-write'});
  await engine.begin('分开实现过滤和统计，沿用统一数据规则');
  assert.match(rpc.find(r=>r.method==='turn/start').params.input[0].text,/common.*共同.*边界/);
  const contract='取消订单不计入任何统计，示例输入给出同一结果';
  const tasks=['filter','total'].map(id=>({id,title:id,instruction:'仅改 '+id+'.mjs',workspace:'inherit',model:'test',dependencies:[]}));
  await finish(s.planner,JSON.stringify({title:'统一口径',common:contract,tasks}));
  assert.equal(s.tasks.length,2);
  for(const t of s.tasks)assert.ok(engine.prompt(t).includes(contract));
  await finish(s.tasks[0]);
  const prompts=rpc.filter(r=>r.method==='turn/start').slice(1).map(r=>r.params.input[0].text);
  assert.equal(prompts.length,2);
  assert.ok(prompts.every(p=>p.includes(contract)));
});

test('small edits get coding tools and file checks without changing explicit model choices',async()=>{
  const {engine,s,add,rpc}=hive({goal:'',mode:'workspace-write'});
  await engine.begin('仅改一行。沿用指定模型 test。');
  const plan=rpc.find(r=>r.method==='turn/start').params.input[0].text;
  assert.match(plan,/尊重用户指定的模型和推理强度/);
  assert.match(plan,/少量.*编程模型.*工具|少量.*工具.*编程模型/);
  for(const mode of ['inherit','worktree']){
    const w=add('edit-'+mode,[],mode);
    assert.match(engine.prompt(w),/实际写入.*文件差异.*新增文件.*未完成/);
    assert.equal(w.model,'test');
  }
  assert.doesNotMatch(engine.prompt(add('read',[],'read-only')),/实际写入/);
  const v=add('verify',[],'inherit');
  v.assignment='verifier';
  assert.doesNotMatch(engine.prompt(v),/实际写入/);
  assert.equal(s.turnsUsed,0);
});

test('read-only goals do not receive the writer prompt',()=>{
  const {engine,add}=hive();
  assert.doesNotMatch(engine.prompt(add('inspect')),/实际写入/);
});

test('shared predicates use one expression and distinguishing examples even after an ambiguous plan',async()=>{
  const {engine,s,rpc,finish}=hive({goal:'',mode:'workspace-write'});
  await engine.begin('分开完成筛选和展示，遵循现有配置约定。');
  const plan=rpc.find(r=>r.method==='turn/start').params.input[0].text;
  assert.match(plan,/判定式.*正反例/);
  const common='只有开关为真时展示。';
  const tasks=['filter','render'].map(id=>({id,title:id,instruction:'实现 '+id,workspace:'inherit',model:'test',dependencies:[]}));
  await finish(s.planner,JSON.stringify({title:'同一开关',common,tasks}));
  await finish(s.tasks[0]);
  const prompts=rpc.filter(r=>r.method==='turn/start').slice(1).map(r=>r.params.input[0].text);
  assert.equal(prompts.length,2);
  for(const prompt of prompts){
    assert.ok(prompt.includes(common));
    assert.match(prompt,/已有类型.*共同判定式/);
    assert.match(prompt,/条件语义.*严格相等/);
    assert.doesNotMatch(prompt,/void|订单|rank[.]mjs/);
  }
});

test('a single writer with read-only peers gets no multi-writer instructions',()=>{
  const {engine,add}=hive({mode:'workspace-write'});
  const task=add('single',[],'worktree');
  const read=add('inspect',[],'read-only');
  assert.doesNotMatch(engine.prompt(task),/共同判定式/);
  add('another',[],'worktree');
  assert.match(engine.prompt(task),/共同判定式/);
  assert.doesNotMatch(engine.prompt(read),/共同判定式/);
});

test('read-only planning separates primary findings from duplicate checks',async()=>{
  const {engine,rpc}=hive({goal:''});
  await engine.begin('检查不同模块的业务逻辑。');
  const ask=rpc.find(r=>r.method==='turn/start').params.input[0].text;
  assert.match(ask,/审查.*模块/);
  assert.match(ask,/独立复核.*证据/);
  assert.doesNotMatch(ask,/并发上限 \d|共享写入串行/);
});
test('ordinary results need no coordinator ping, explicit collaboration stays available',()=>{
  const {engine,add}=hive();
  const t=add('build');
  const body=engine.prompt(t);
  assert.match(body,/普通交付.*无需点名/);
  assert.match(body,/发送 @实际成员名/);
  assert.match(body,/@coordinator 请求增援/);
  assert.equal(engine.s.messages.length,0);
});
test('skill preserves contract and separates delivery counts from verification',()=>{
  const skill=readFileSync(new URL('../skills/codex-swarm/SKILL.md',import.meta.url),'utf8');
  assert.match(skill,/interface contracts/i);
  assert.match(skill,/primary deliverables/i);
  assert.match(skill,/verification separately/i);
});

for(const count of [1,6,15,20])test('queen starts '+count+' independent branches without a preset',async()=>{
  const {s,engine,finish}=hive({goal:'',maxConcurrency:3});
  await engine.begin('review');
  const tasks=Array.from({length:count},(_,i)=>({id:'w-'+i,title:'分工',instruction:'只读',model:'test',dependencies:[]}));
  await finish(s.planner,JSON.stringify({title:'test',tasks}));
  assert.equal(s.tasks.length,count);
  assert.equal(s.tasks.filter(t=>t.status==='running').length,count);
  assert.equal(new Set(s.tasks.map(t=>t.thread)).size,count);
});
test('only eligible branches launch; independent work does not wait for a batch',async()=>{
  const {add,engine,finish}=hive();
  const a=add('a'),b=add('b'),c=add('c',['a']),d=add('d',['a','b']);
  engine.tick();await settle();
  assert.deepEqual([a,b,c,d].map(t=>t.status),['running','running','queued','queued']);
  await finish(a);
  assert.equal(c.status,'running');assert.equal(d.status,'queued');
  await finish(b);assert.equal(d.status,'running');
});
test('shared writers serialize without blocking a read-only worker in a writable run',async()=>{
  const {add,engine,finish,rpc}=hive({mode:'workspace-write'});
  const a=add('a'),b=add('b'),c=add('reader',[],'read-only');
  engine.tick();await settle();
  assert.equal(b.status,'queued');assert.equal(b.waiting.kind,'workspace');
  assert.deepEqual(b.waiting.targets,['a']);
  assert.equal(c.status,'running');
  assert.equal(rpc.filter(x=>x.method==='thread/start').at(-1).params.sandbox,'read-only');
  await finish(a);assert.equal(b.status,'running');
});
test('workers and restored replies keep the hive tool path without changing sandbox access',async()=>{
  const {add,s,engine,rpc}=hive({mode:'workspace-write'});
  add('writer');add('reviewer',[],'read-only');
  engine.tick();await settle();
  engine.mailroom.followup(s.planner,'check progress');await settle();
  const starts=rpc.filter(x=>x.method==='thread/start').map(x=>x.params);
  assert.deepEqual(starts.map(x=>x.sandbox),['workspace-write','read-only','read-only']);
  for(const x of starts)assert.equal(x.config?.allow_login_shell,false);
});
test('a restored writer reply gets the same workspace lock as a primary task',async()=>{
  const {add,engine,finish}=hive({mode:'workspace-write'});
  const a=add('a'),b=add('b');a.status='done';
  engine.tick();await settle();
  engine.mailroom.followup(a,'check');await settle();
  assert.equal(engine.s.messages[0].status,'queued');
  await finish(b);
  assert.equal(engine.s.messages[0].status,'delivering');
});
test('custom simultaneous limit and total attempt budget cover workers and replies',async()=>{
  const {add,s,engine,finish}=hive({parallelLimit:2,turnBudget:3});
  const a=add('a'),b=add('b'),c=add('c'),recipient=add('reader');recipient.status='done';
  engine.mailroom.followup(recipient,'test');await settle();
  assert.equal(a.status,'running');assert.equal(b.status,'queued');
  await finish(a);assert.equal(b.status,'running');
  await finish(b);assert.equal(c.status,'queued');assert.equal(c.waiting.kind,'budget');
  assert.equal(s.turnsUsed,3);
  await assert.rejects(engine.action({op:'limits',parallelLimit:-1,turnBudget:4}));
  assert.equal(s.turnBudget,3);
  await engine.action({op:'limits',parallelLimit:null,turnBudget:4});await settle();
  assert.equal(c.status,'running');assert.equal(s.turnsUsed,4);
});
test('a worker retry spends one more attempt only when it can launch',async()=>{
  const {add,s,engine,finish,rpc}=hive({turnBudget:1});
  const a=add('a');
  engine.tick();await settle();
  const first=a.turn;
  await finish(a);
  assert.equal(s.turnsUsed,1);
  await engine.action({op:'retry',id:a.id});await settle();
  assert.equal(a.status,'queued');assert.equal(a.waiting.kind,'budget');
  assert.equal(s.turnsUsed,1);
  assert.equal(rpc.filter(c=>c.method==='turn/start').length,1);
  await engine.action({op:'limits',turnBudget:2});await settle();
  assert.equal(a.status,'running');assert.notEqual(a.turn,first);
  assert.equal(s.turnsUsed,2);
  await engine.action({op:'limits',turnBudget:1});await settle();
  assert.equal(a.status,'running');assert.equal(s.turnsUsed,2);
  await finish(a);assert.equal(a.status,'done');
  assert.equal(rpc.filter(c=>c.method==='turn/start').length,2);
});
test('429 pauses new dispatch then probes with one turn; no failed turn is silently retried',async()=>{
  const {engine,add,s,finish}=hive({parallelLimit:2});
  const a=add('a'),b=add('b'),c=add('c'),d=add('d'),e=add('e');
  engine.tick();await settle();
  await finish(a,'',{message:'429 Too Many Requests'});
  assert.equal(c.status,'queued');assert.equal(c.waiting.kind,'rate');
  await finish(b);assert.equal(c.status,'queued');
  s.cooldownUntil=Date.now()-1;engine.tick();await settle();
  assert.equal(c.status,'running');assert.equal(d.status,'queued');
  await finish(c);assert.equal(d.status,'running');assert.equal(e.status,'running');
  assert.equal(a.status,'failed');
});
test('queen-approved assistance is read-only, unique and feeds the original downstream',async()=>{
  const {add,engine,finish,s,rpc}=hive({mode:'workspace-write'});
  const a=add('audit',[],'read-only'),summary=add('summary',['audit']);
  engine.tick();await settle();
  await finish(a,'@coordinator 请求增援 核实数据');
  assert.equal(summary.status,'queued');
  const job=engine.mailroom.jobs.get('@plan');assert.ok(job);
  await finish(job,'增援 核查数据来源');
  assert.equal(s.tasks.length,3);
  const helper=s.tasks[2];
  assert.equal(helper.status,'running');assert.equal(summary.status,'queued');
  assert.equal(rpc.filter(r=>r.method==='thread/start').at(-1).params.sandbox,'read-only');
  await finish(helper,'已复核');
  assert.equal(summary.status,'running');
  assert.match(rpc.at(-1).params.input[0].text,/已复核/);
});
test('ordinary mail cannot create helpers, even if it quotes the control line',async()=>{
  const {engine,finish,s}=hive();
  engine.mailroom.followup(s.planner,'what does this mean?');await settle();
  await finish(engine.mailroom.jobs.get('@plan'),'增援 误触发');
  assert.equal(s.tasks.length,0);
});
test('failures with only a structured rate-limit code still defer new work',async()=>{
  const {engine,add,s}=hive({parallelLimit:1});
  const a=add('a'),b=add('b');
  engine.api.call=async()=>{throw Object.assign(Error('busy'),{data:{codexErrorInfo:'usageLimitExceeded'}});};
  engine.tick();await settle();
  assert.equal(a.status,'failed');assert.equal(b.status,'queued');
  assert.equal(b.waiting.kind,'rate');assert.ok(s.cooldownUntil>Date.now());
});
test('a released one-turn ceiling does not discard the stored budget',async()=>{
  const {engine,add,s}=hive({parallelLimit:1,turnBudget:2});
  add('a');add('b');add('c');engine.tick();await settle();
  await engine.action({op:'limits',parallelLimit:null});await settle();
  assert.equal(s.turnBudget,2);assert.equal(s.turnsUsed,2);
});

test('skill routes only new goals before launch and keeps explicit and recovery paths',()=>{
  const skill=readFileSync(new URL('../skills/codex-swarm/SKILL.md',import.meta.url),'utf8');
  const route=skill.split('## Decide before launch')[1].split('## Chat entry')[0];
  for(const phrase of ['before any launcher call','Do not call a separate model','强制启动蜂巢','这次没启动蜂巢','Complete the work now','No hive','follow-ups'])assert.ok(route.includes(phrase));
  for(const flag of ['--resume-chat','--open-history','--diagnose','--goal-file'])assert.ok(skill.includes(flag));
});

test('one planner turn gets available role preferences and dispatch preserves its explicit settings',async()=>{
  const ids=['gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna','gpt-6.3-astra'];
  const models=[...ids,'gpt-6.1-sol'].reverse().map(id=>({id,efforts:['medium','high'],defaultEffort:'medium'}));
  const {s,engine,rpc,finish}=hive({goal:'',models,chatProfile:{model:ids[3],effort:'high'}});
  await engine.begin('代码、截图、整理、推理。另指定第五岗用 Astra medium。');
  const calls=rpc.filter(r=>r.method==='turn/start');
  assert.equal(calls.length,1);
  const text=calls[0].params.input[0].text;
  for(const [i,id] of ids.entries())assert.ok(text.includes('优先 '+id+(i===2?' medium':' high')));
  assert.ok(!text.includes('优先 gpt-6.1-sol'));
  const tasks=[...ids,ids[3]].map((model,i)=>({id:'w'+i,title:'职责',instruction:'核对',model,effort:i===2||i===4?'medium':'high',dependencies:[]}));
  await finish(s.planner,JSON.stringify({title:'分配',tasks}));
  assert.deepEqual(s.tasks.map(t=>[t.model,t.effort]),tasks.map(t=>[t.model,t.effort]));
  assert.equal(s.planner.model,ids[3]);
  assert.equal(s.planner.effort,'high');
});

test('unavailable specialists and unsupported efforts never enter recommendations',()=>{
  const {s,engine}=hive({models:[{id:'gpt-6-luna',efforts:['low'],defaultEffort:'low'}]});
  const prompt=engine.prompt(s.planner);
  assert.match(prompt,/优先 gpt-6-luna/);
  assert.doesNotMatch(prompt,/gpt-6-luna medium|gpt-6\.1-terra|gpt-6\.2-sol|gpt-6\.3-astra/);
  assert.equal(engine.memberSettings(null,null).effort,'low');
  assert.throws(()=>engine.memberSettings('gpt-6.2-sol','high'),/可用列表/);
});

function textReview(fields={}){
  const f=hive(fields);
  const {add,api,engine}=f;
  const w=add('dev'),other=add('other'),v=add('gate',['dev','other'],'read-only');
  Object.assign(w,{status:'done',turn:'initial',result:'old answer'});
  Object.assign(other,{status:'done',turn:'other-1',result:'independent'});
  Object.assign(v,{assignment:'verifier',checkKind:'independent'});
  const complete=async(t,text,codes=[])=>{
    const id=t.turn,threadId=t.thread;
    const item=item=>api.emit('notice','item/completed',{threadId,turnId:id,item});
    codes.forEach((exitCode,i)=>item({type:'commandExecution',id:'cmd'+i,status:exitCode?'failed':'completed',exitCode}));
    item({type:'agentMessage',id:'final',phase:'final_answer',text});
    api.emit('notice','turn/completed',{threadId,turn:{id,status:'completed'}});
    await settle();
  };
  engine.tick();
  return {...f,w,v,other,complete};
}
const small='复核 退回 [小修:dev:命名] 缺少前缀';
test('graded review repairs only the named contributor and reruns the dependent check',async()=>{
  const {engine,s,v,w,other,complete}=textReview({turnBudget:3});await settle();
  assert.match(engine.prompt(s.planner),/普通模块合并.*高风险算法独立/);
  await complete(v,small,[0]);
  assert.equal(w.status,'running');assert.equal(w.reworkCount,1);
  assert.match(engine.prompt(w),/old answer/);assert.equal(v.recheckReserved,true);
  await complete(w,'fixed answer');
  assert.equal(v.status,'running');assert.match(engine.prompt(v),/fixed answer/);
  assert.match(engine.prompt(v),/只复验/);
  await complete(v,'复核 通过 复验成功',[0]);
  assert.equal(s.turnsUsed,3);assert.equal(other.turn,'other-1');
  assert.equal(v.verdict.kind,'pass');assert.equal(v.verdict.recheck,true);
});
for(const [name,answer,codes,opts,expected] of [
  ['no budget',small,[0],{turnBudget:2},'交付代码'],
  ['disabled',small,[0],{maxReworks:0},'交付代码'],
  ['script','复核 退回 [脚本] 基准有误',[1],{},'测试脚本'],
  ['environment','复核 受阻 [环境] 依赖缺失',[1],{},'环境'],
  ['missing binary',small,[127,0],{},'环境'],
  ['unexplained','复核 通过 声称通过',[1,0],{},'待确认'],
  ['delivery','复核 退回 订单金额错误',[1],{},'交付代码'],
  ['unknown source','复核 退回 [小修:foreign:格式] 错误',[0],{},'交付代码'],
  ['no evidence',small,[],{},'交付代码']
])test('do not dispatch an unsafe repair: '+name,async()=>{
  const {s,v,w,complete}=textReview(opts);await settle();await complete(v,answer,codes);
  assert.equal(v.verdict.category,expected);assert.equal(v.status,'failed');
  assert.equal(v.verdict.kind,expected==='交付代码'?'return':'blocked');
  assert.equal(w.result,'old answer');assert.equal(s.turnsUsed,1);
});
test('stale input, consumed output and changed source cannot trigger automatic repair',async()=>{
  for(const which of ['stale','consumed','usedReview']){
    const {w,v,complete,add}=textReview();await settle();
    if(which==='stale')w.turn='changed';
    else add('downstream',[which==='consumed'?w.id:v.id]).status='done';
    await complete(v,small,[0]);assert.equal(w.status,'done');assert.equal(v.status,'failed');
  }
});
test('no command cannot approve a text recheck and a no-op answer never passes',async()=>{
  for(const unchanged of [false,true]){
    const {v,w,complete}=textReview();await settle();await complete(v,small,[0]);
    await complete(w,unchanged?'old answer':'new answer');
    if(unchanged){assert.equal(w.status,'failed');assert.equal(w.result,'old answer');}
    else{await complete(v,'复核 通过 信任结果');assert.equal(v.verdict.kind,'blocked');}
  }
});

test('all checks consuming the changed reply are revalidated, unrelated results stay valid',async()=>{
  const {s,add,w,v,complete}=textReview();await settle();
  const second=add('second',['dev']);Object.assign(second,{checkKind:'independent',assignment:'verifier'});
  const independent=add('unrelated',['other']);Object.assign(independent,{status:'done',turn:'keep'});
  await complete(v,'复核 通过 证据',[0]);await complete(second,small,[0]);
  assert.equal(w.status,'running');assert.ok(v.recheckReserved&&second.recheckReserved);
  await complete(w,'new answer');
  assert.equal(v.status,'running');assert.equal(second.status,'running');assert.equal(independent.turn,'keep');
  assert.equal(s.turnsUsed,5);
});
test('unchanged text stops the recheck and frees its reserved turn',async()=>{
  const {engine,v,w,complete}=textReview({turnBudget:3});await settle();
  await complete(v,small,[0]);await complete(w,'old answer');
  assert.equal(v.status,'stopped');assert.equal(engine.dispatch.available(),1);
});
test('a second return cannot exceed the writer cap',async()=>{
  const {s,v,w,complete}=textReview({maxReworks:1});await settle();
  await complete(v,small,[0]);await complete(w,'new answer');await complete(v,small,[0]);
  assert.equal(v.status,'failed');assert.equal(w.reworkCount,1);assert.equal(s.turnsUsed,3);
});

test('two independent naming returns share one recheck under a single execution slot',async()=>{
  const {w,other,v,s,complete}=textReview({parallelLimit:1,turnBudget:4});await settle();
  await complete(v,'复核 退回 [小修:dev,other:命名] 两个导入均缺少各自的前缀',[0]);
  assert.equal(w.status,'running');assert.equal(other.status,'queued');assert.equal(v.status,'queued');
  await complete(w,'prefix dev');assert.equal(other.status,'running');
  await complete(other,'prefix other');assert.equal(v.status,'running');
  await complete(v,'复核 通过 两岗前缀已修正',[0]);
  assert.equal(v.verdict.kind,'pass');assert.equal(v.verdict.recheck,true);
  assert.equal(s.turnsUsed,4);assert.equal(w.reworkCount,1);assert.equal(other.reworkCount,1);
});
for(const [owners,limit] of [['dev,foreign',6],['other,dev',3],['dev,dev',5]])
  test('multi-owner return is all or nothing '+owners,async()=>{
    const {w,other,v,s,complete}=textReview({turnBudget:limit});await settle();
    await complete(v,'复核 退回 [小修:'+owners+':格式] 样例',[0]);
    assert.equal(s.turnsUsed,1);assert.equal(v.status,'failed');assert.equal(w.status,'done');assert.equal(other.status,'done');
  });
