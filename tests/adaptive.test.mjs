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

function textReview(fields={},prepare){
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
  prepare?.(w,other,v);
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
  ['no budget',small,[0],{turnBudget:2},'交付内容'],
  ['disabled',small,[0],{maxReworks:0},'交付内容'],
  ['script','复核 退回 [脚本] 基准有误',[1],{},'测试脚本'],
  ['environment','复核 受阻 [环境] 依赖缺失',[1],{},'环境'],
  ['missing binary',small,[127,0],{},'环境'],
  ['unexplained','复核 通过 声称通过',[1,0],{},'待确认'],
  ['delivery','复核 退回 订单金额错误',[1],{},'交付内容'],
  ['unknown source','复核 退回 [小修:foreign:格式] 错误',[0],{},'交付内容'],
  ['no evidence',small,[],{},'交付内容']
])test('do not dispatch an unsafe repair: '+name,async()=>{
  const {s,v,w,complete}=textReview(opts);await settle();await complete(v,answer,codes);
  assert.equal(v.verdict.category,expected);assert.equal(v.status,'failed');
  assert.equal(v.verdict.kind,expected==='交付内容'?'return':'blocked');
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

for(const [name,answer,expected,codes=[0]] of [
  ['actual bold summary','两岗已核对。\n**复核总评：通过。**两封回执均已记录，答案准确。','pass'],
  ['opening summary','复核 通过：原图与答复一致，回执已逐信确认。\n\n发信顺序、收件人和两份答复均符合要求。未发现缺证或错误。','pass'],
  ['opening return','复核 退回 数据漏一列\n对照原表只有三列。','return'],
  ['opening with evidence','复核 通过 原始数字一致\r\n\r\n两人的结论均与原始数据相符。','pass'],
  ['opening failed check','复核 通过 图文一致\n\n已完成检查','blocked',[1]],
  ['opening contradiction','复核 通过 已核实\n\n最终结论：退回，缺少材料','blocked'],
  ['opening retraction','复核 通过 已核实\n\n更正：实际未通过。','blocked'],
  ['middle label','以下为样例\n复核 通过 样例\n\n请核对原图','blocked'],
  ['opening no reason','复核 通过\n\n检查说明','blocked'],
  ['opening duplicate','复核 通过 已核实\n\n复核 退回 有缺项\n说明','blocked'],
  ['plain summary','复核总评：通过。已逐项对照原表','pass'],
  ['return','复核结论: 退回，原表缺一列','return'],
  ['failed check','**复核总评：通过。**已核实','blocked',[1]],
  ['no reason','**复核总评：通过。**','blocked'],
  ['ambiguous','复核总评：通过或退回待定','blocked'],
  ['duplicate','复核 退回 有差异\n**复核总评：通过。**无差异','blocked'],
  ['reverse duplicate','**复核总评：退回。**有差异\n复核 通过 无差异','blocked'],
  ['quoted','> **复核总评：通过。**样例','blocked'],
  ['code','~~~\n复核总评：通过。样例\n~~~','blocked'],
  ['not final','复核总评：通过。已核实\n尚未结束','blocked']
])test('independent review summary: '+name,async()=>{
  const {v,complete}=textReview();await settle();
  await complete(v,answer,codes);
  assert.equal(v.verdict.kind,expected);
  if(name==='actual bold summary')assert.equal(v.verdict.reason,'两封回执均已记录，答案准确。');
});

test('scope applies to planner and verifier threads without promoting worker instructions',async()=>{
  const {engine,s,rpc,add}=hive({goal:'甲乙独立提交，核对答案和回执。'});
  const worker=add('author',[],'read-only');
  const gate=add('gate',['author'],'read-only');
  Object.assign(gate,{assignment:'verifier',checkKind:'independent',instruction:'额外索要未约定的操作日志'});
  for(const t of [s.planner,worker,gate])await engine.startThread(t,'.','test','公共约束');
  const [planner,author,reviewer]=rpc.map(r=>r.params.developerInstructions);
  assert.equal(author,'公共约束');
  for(const rules of [planner,reviewer]){
    assert.match(rules,/不得新增验收条件/);
    assert.match(rules,/明确要求.*流程/);
    assert.doesNotMatch(rules,/甲乙|额外索要/);
  }
  assert.match(engine.prompt(s.planner),/必验项.*适用岗位/);
  assert.match(engine.prompt(s.planner),/batches.*仅.*worker.*tasks.*assignment.*verifier/);
  const prompt=engine.prompt(gate);
  assert.ok(prompt.includes(s.goal));
  assert.match(prompt,/独立提交.*收信前/);
  assert.match(prompt,/退回或受阻.*引用/);
  assert.doesNotMatch(engine.prompt(worker),/退回或受阻.*引用/);
});

test('scope keeps partial, workspace and snapshot evidence gates and isolates blind reviews',()=>{
  const {engine,add}=hive();
  const w=add('author',[],'read-only');
  w.result='private upstream report';
  const v=add('gate',['author'],'read-only');
  Object.assign(v,{assignment:'verifier',checkKind:'workspace'});
  assert.match(engine.prompt(v),/用只读命令检查实际交付/);
  v.checkKind='independent';
  v.checkEvidence={triage:{ids:['author']}};
  assert.match(engine.prompt(v),/复核 受阻 具体缺口.*不得通过/);
  delete v.checkKind;delete v.checkEvidence;
  Object.assign(v,{reviewOf:'author',phase:'blind',snapshot:{revision:'0123456789abcdef',files:[],required:[]}});
  const p=engine.prompt(v);
  assert.match(p,/退回或受阻.*引用/);
  assert.match(p,/反例命令/);
  assert.match(p,/验收 0123456789ab 通过/);
  assert.doesNotMatch(p,/private upstream report/);
});

test('a model pass cannot override an extra reverse delivery, even with balanced totals',async()=>{
  const {s,v,complete}=textReview({mailContract:{dev:{other:1},other:{}}});
  await settle();
  s.messages.push({id:'reverse',status:'handled',from:'other',to:'dev',reply:'OK'});
  await complete(v,'复核 通过 已核对',[0]);
  assert.equal(v.verdict.kind,'return');
  assert.equal(v.status,'failed');
  assert.equal(v.verdict.mailAudit.differences.length,2);
  assert.match(v.error,/@other → @dev.*0.*1/);
  assert.ok(s.timeline.some(e=>e.kind==='reviewReturned'));
  assert.ok(!s.timeline.some(e=>e.kind==='reviewPassed'));
});

test('matching deliveries do not replace evidence or change a valid pass',async()=>{
  for(const codes of [[127],[0]]){
    const {s,v,complete}=textReview({mailContract:{dev:{other:1},other:{}}});
    await settle();
    s.messages.push({id:'forward',status:'handled',from:'dev',to:'other',receipt:true,reply:'OK'});
    await complete(v,'复核 通过 已核对',codes);
    assert.equal(v.verdict.kind,codes[0]?'blocked':'pass');
    assert.deepEqual(v.verdict.mailAudit,{expected:1,actual:1,differences:[]});
  }
});

test('literal reply evidence overrides an invented pass and never upgrades a blocked review',async()=>{
  for(const code of [0,127]){
    const {s,v,complete}=textReview({textContract:[{member:'other',replyTo:'dev',prefix:'@dev '}]});
    await settle();
    s.messages.push({id:'question',from:'dev',to:'other',status:'handled',reply:'答案正确'});
    await complete(v,'复核 通过 回信以 @dev 开头',[code]);
    assert.equal(v.verdict.kind,code?'blocked':'return');
    assert.equal(v.verdict.textAudit.differences[0].mailId,'question');
    assert.match(v.verdict.reason,/@other.*@dev.*前缀/);
    assert.ok(!s.timeline.some(e=>e.kind==='reviewPassed'));
  }
});

test('delivery and literal mismatches are both recorded without changing the model answer',async()=>{
  const {v,complete}=textReview({mailContract:{dev:{other:1}},textContract:[{member:'dev',exact:'new answer'}]});
  await settle();
  await complete(v,'复核 通过 已核实',[0]);
  assert.equal(v.verdict.kind,'return');
  assert.equal(v.verdict.mailAudit.differences.length,1);
  assert.equal(v.verdict.textAudit.differences[0].check,'exact');
  assert.match(v.verdict.reason,/投递不符.*文字不符/);
  assert.equal(v.result,'复核 通过 已核实');
});

const reviewV2={reviewProtocol:2,mailProtocol:2};
const embedded='依据为原记录及逐封答复。**复核 通过**：交班有据。\n> 复核 退回 别人的原话';
const submission=decision=>JSON.stringify({report:embedded,decision});

test('structured review reads the decision independently of embedded Markdown and quoted decisions',async()=>{
  const {rpc,v,complete}=textReview(reviewV2);await settle();
  await complete(v,submission({kind:'pass',reason:'原记录一致'}));
  assert.equal(v.verdict.kind,'pass');
  assert.equal(v.result,embedded);
  assert.equal(v.verdict.reason,'原记录一致');
  assert.equal(v.verdict.turn,v.turn);
  const request=rpc.find(r=>r.method==='turn/start').params;
  assert.ok(request.outputSchema.properties.decision);
  assert.doesNotMatch(request.input[0].text,/最后单独写一行/);
});
test('the structured decision never takes repair instructions or a pass from prose',async()=>{
  const {v,w,complete}=textReview(reviewV2);await settle();
  await complete(v,submission({kind:'return',reason:'[小修:dev:格式] 仅作引用',repair:null}),[0]);
  assert.equal(v.verdict.kind,'return');
  assert.equal(v.verdict.minor,undefined);
  assert.equal(w.status,'done');
});
test('structured repair requires verified ownership and keeps the original rework limit',async()=>{
  const {v,w,complete}=textReview({...reviewV2,maxReworks:1});await settle();
  const decision=submission({kind:'return',reason:'标题缺少指定前缀',repair:{type:'格式',owners:['dev']}});
  await complete(v,decision,[0]);
  assert.equal(w.status,'running');
  await complete(w,'new answer');
  await complete(v,decision,[0]);
  assert.equal(w.reworkCount,1);
  assert.equal(v.verdict.kind,'return');
});
for(const [name,value] of [
  ['old line','复核 通过 正文不能放行'],
  ['missing reason',submission({kind:'pass',reason:' '})],
  ['contradiction',submission({kind:'pass',reason:'ok',category:'环境'})],
  ['two decisions',submission([{kind:'pass',reason:'x'},{kind:'return',reason:'y'}])],
  ['duplicate key','{"report":"核实","decision":{"kind":"return","kind":"pass","reason":"x"}}']
])test('structured review fails closed for '+name,async()=>{
  const {v,complete}=textReview(reviewV2);await settle();
  await complete(v,value);
  assert.equal(v.verdict.kind,'blocked');
  assert.match(v.verdict.reason,/结构化/);
});
test('a valid structured pass remains subject to recorded commands and mail contracts',async()=>{
  for(const failed of [false,true]){
    const {v,complete}=textReview({...reviewV2,mailContract:{dev:{other:1},other:{}}});await settle();
    await complete(v,submission({kind:'pass',reason:'无异常'}),[failed?1:0]);
    assert.equal(v.verdict.kind,failed?'blocked':'return');
    assert.equal(v.verdict.mailAudit.differences.length,1);
    if(!failed)assert.equal(v.verdict.category,'通信');
  }
});
test('a structured blocker retains the explicit diagnosis',async()=>{
  const {v,complete}=textReview(reviewV2);await settle();
  await complete(v,submission({kind:'blocked',category:'环境',reason:'浏览器不可用'}));
  assert.equal(v.verdict.category,'环境');
  assert.equal(v.verdict.kind,'blocked');
});

for(const conflict of [true,false])test('structured review checks repeated final events, conflict='+conflict,async()=>{
  const {v,api,complete}=textReview(reviewV2);await settle();
  const text=submission({kind:'pass',reason:'已验证'});
  api.emit('notice','item/completed',{threadId:v.thread,turnId:v.turn,item:{type:'agentMessage',phase:'final_answer',
    id:'final',text:conflict?submission({kind:'blocked',category:'待确认',reason:'缺证据'}):text}});
  await complete(v,text);
  assert.equal(v.verdict.kind,conflict?'blocked':'pass');
});

test('receipt-bearing review returns identify the assessed author, scope and actual evidence',async()=>{
  const messages=[{id:'msg',from:'other',to:'dev',turn:'initial',status:'handled',inline:true,receipt:true,reply:'工作 1 人'}];
  const finding={member:'dev',scope:'主任务',requirement:'成员总数',actual:'正文与同轮回执只提供工作人数'};
  for(const member of ['dev','stranger']){
    const {v,complete}=textReview({...reviewV2,messages});await settle();
    await complete(v,submission({kind:'return',finding:{...finding,member},repair:null}),[0]);
    assert.equal(v.verdict.kind,member==='dev'?'return':'blocked');
    if(member==='dev')assert.deepEqual(v.verdict.submission.finding,finding);
  }
});

test('a matching mail count cannot clear an unbound forward even with a passing submission',async()=>{
  const messages=[
    {from:'other',to:'dev',id:'original',chain:'one',depth:1,status:'handled',turn:'reply',deliveredAt:100,reply:'ok'},
    {from:'dev',to:'other2',id:'child',chain:'other',depth:2,status:'handled',issuedTurn:'initial',requestedAt:90,body:'ok'}
  ];
  const {v,complete}=textReview({...reviewV2,messages,mailContract:{other:{dev:1},dev:{other2:1}},forwardContract:{dev:{other2:'other'}}});
  await settle();
  await complete(v,submission({kind:'pass',reason:'两封都在'}),[0]);
  assert.equal(v.verdict.kind,'return');
  assert.equal(v.verdict.category,'通信');
  assert.match(v.verdict.reason,/来源/);
  assert.deepEqual(v.verdict.mailAudit.differences.map(d=>d.check),['source']);
});

function factReview(change=()=>{}){
  const m={id:'sent',from:'dev',to:'other',body:'核对',status:'handled',sourceTurn:'initial',
    dispatchId:'one',requestedAt:120,created:300,deliveredAt:400,turn:'other-1',inline:true,reply:'C2 有 2 条',receipt:true};
  const images=['A1.png','A2.png'];
  const events=images.map((image,i)=>({operation:{turn:'initial',image,type:'imageView',start:80+80*i,end:90+80*i}}));
  const config={...reviewV2,factProtocol:1,mailContract:{dev:{other:1}},messages:[m],
    textContract:[{member:'dev',sourceAny:['L1','L2']},{member:'other',sourceAny:['C2']}],
    orderContract:[{member:'dev',images,sends:[{to:['other'],after:'A1.png',delivery:'now'}]}]};
  return textReview(config,w=>{
    w.result='第一页\nL1 显示 13 条路线';w.events=events;
    change(w,m,config);
  });
}
const factPass=submission({kind:'pass',reason:'已核实回答'});
test('system facts use same-turn request time, original body and confirmed answer, without asking for timestamp arithmetic',async()=>{
  const {v,complete,rpc}=factReview();await settle();
  const prompt=rpc.find(r=>r.method==='turn/start').params.input[0].text;
  assert.match(prompt,/系统核验/);
  assert.doesNotMatch(prompt,/发信指令时间|发件轮次操作/);
  await complete(v,factPass);
  assert.equal(v.verdict.kind,'pass');
  const facts=v.verdict.factAudit;
  assert.deepEqual(facts.materials.map(r=>r.hits),[[{id:'L1',line:2}],[{id:'C2',line:1,mailId:'sent'}]]);
  assert.equal(facts.orders[0].status,'pass');
  assert.deepEqual(v.checkEvidence.facts,facts);
});
for(const [name,change,kind] of [
  ['before first image',(_,m)=>m.requestedAt=60,'return'],
  ['after second image',(_,m)=>m.requestedAt=161,'return'],
  ['tied clock',(_,m)=>m.requestedAt=90,'blocked'],
  ['missing request',(_,m)=>delete m.requestedAt,'blocked'],
  ['different sender turn',(_,m)=>m.sourceTurn='earlier','return'],
  ['different image turn',w=>w.events[1].operation.turn='earlier','blocked'],
  ['partial image log',w=>delete w.events[0].operation.end,'blocked'],
  ['reversed images',w=>w.events.reverse().forEach((e,i)=>e.operation.image='A'+(i+1)+'.png'),'return'],
  ['ambiguous repeated evidence',w=>w.events.push(w.events[0]),'blocked'],
  ['wrong delivery',(_,m)=>{delete m.sourceTurn;m.issuedTurn='initial'},'return']
])test('fact verdict for '+name,async()=>{
  const {v,complete}=factReview(change);await settle();
  await complete(v,factPass);
  assert.equal(v.verdict.kind,kind);
  assert.equal(v.verdict.factAudit.orders[0].status,kind);
  assert.equal(v.verdict.submission.kind,'pass');
});
test('a material ID in quoted instructions or an unrelated later answer cannot pass',async()=>{
  const {v,complete}=factReview((w,m,s)=>{
    w.result='> L1\n@other 看 L2\nL12';
    s.messages.push({from:'other',to:'dev',id:'late',turn:'later',status:'handled',reply:'L1'});
  });await settle();
  await complete(v,factPass);
  assert.equal(v.verdict.kind,'return');
  assert.deepEqual(v.verdict.factAudit.materials[0].hits,[]);
});
test('only content findings grounded in the named submission can trigger model returns',async()=>{
  const finding={member:'dev',scope:'主任务',type:'事实错误',quote:'L1 显示 13 条路线',expected:'原图显示 12 条',actual:'成员报告 13 条'};
  for(const [patch,expected] of [[{},'return'],[{quote:'C2 有 2 条'},'blocked'],[{type:'时间顺序'},'blocked'],[{type:'材料编号'},'blocked'],[{scope:'后续回信'},'blocked']]){
    const {v,complete}=factReview();await settle();
    await complete(v,submission({kind:'return',finding:{...finding,...patch},repair:null}));
    assert.equal(v.verdict.kind,expected);
    if(expected==='return')assert.deepEqual(v.verdict.submission.finding,finding);
  }
});

test('a declared multicast after the last image is a single dispatch and is checked again on completion',async()=>{
  for(const change of ['none','split','early','missing']){
    const {v,complete,s}=factReview((w,m,s)=>{
      s.mailContract.dev={other:1,third:1};
      s.orderContract[0].sends=[{after:'A2.png',to:['other','third'],delivery:'after_task'}];
      delete m.sourceTurn;
      Object.assign(m,{issuedTurn:w.turn,requestedAt:190});
      s.messages.push({...m,id:'second',to:'third',turn:'reply',inline:false,receipt:false});
    });
    await settle();
    assert.equal(v.checkEvidence.facts.orders[0].status,'pass');
    if(change==='split')s.messages[1].dispatchId='two';
    if(change==='early')for(const m of s.messages)m.requestedAt=166;
    if(change==='missing')s.messages[1].status='failed';
    await complete(v,factPass);
    assert.equal(v.verdict.kind,change==='none'?'pass':'return');
  }
});

import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

async function materialGate(ctx){
  const cwd=mkdtempSync(join(tmpdir(),'swarm-evidence-'));
  ctx.after(()=>rmSync(cwd,{recursive:true,force:true}));
  function file(path,data){
    writeFileSync(join(cwd,path),data);
    return {path,sha256:createHash('sha256').update(data).digest('hex')};
  }
  const files={K2:file('K2.txt','在线\n疑似停滞'),L1:file('L1.txt','13 条路线')};
  const receipt={id:'r1',from:'other',to:'dev',status:'handled',turn:'initial',thread:'a',inline:true,receipt:true,reply:'K2：疑似停滞'};
  const setup=textReview({...reviewV2,cwd,factProtocol:1,
    materialContract:{dev:{primary:['K2'],files},other:{primary:['A1'],files:{A1:file('A1.png',Buffer.from([137,80,78,71]))}}},
    textContract:[{member:'dev',sourceAny:['L1']}],
    messages:[receipt,{...receipt,id:'r2',turn:'later',reply:'K2：别混入'},{...receipt,id:'r3',thread:'x'}]},
    (w,other)=>{w.thread='a';w.result='K2：在线\n> K2：指令\nL1：13 条路线\n@other 请核实';other.result='A1：右侧有图';});
  await settle();
  const input=setup.rpc.find(r=>r.method==='turn/start')?.params;
  const items=Object.fromEntries([{lines:[1]},{lines:[1]},{lines:[2]},{evidence:'右侧'}].map((proof,i)=>['o'+(i+1),{kind:'pass',...proof,reason:'核对过'}]));
  const submit=()=>setup.complete(setup.v,JSON.stringify({report:'摘要',decision:{kind:'pass',reason:'通信通过'},items}));
  return {...setup,receipt,input,items,submit,cwd};
}
test('each observation includes its own original and provenance, even for repeated IDs',async ctx=>{
  const {v,input,submit}=await materialGate(ctx);
  assert.deepEqual(input.outputSchema.properties.items?.required,['o1','o2','o3','o4']);
  assert.ok(input.input.some(x=>x.type==='image'&&x.url==='data:image/png;base64,iVBORw=='));
  assert.ok(input.input.some(x=>x.text?.includes('1 在线\n2 疑似停滞')));
  await submit();
  assert.equal(v.verdict.kind,'pass');
  assert.deepEqual(v.verdict.items.map(x=>[x.member,x.id,x.line,x.mailId,x.kind]),[
    ['dev','K2',1,undefined,'pass'],['dev','L1',3,undefined,'pass'],['dev','K2',1,'r1','pass'],['other','A1',1,undefined,'pass']]);
});
for(const [name,mutate,kind] of [
  ['missing',f=>delete f.items.o2,'blocked'],
  ['duplicate key alias',f=>f.items.o5=f.items.o1,'blocked'],
  ['sibling material text instead of a source reference',f=>f.items.o1={kind:'pass',evidence:'13 条路线',reason:'错误'},'blocked'],
  ...[[0],[],[1,1],[2],[1.5],['1']].map(lines=>['invalid source lines '+JSON.stringify(lines),f=>f.items.o2.lines=lines,'blocked']),
  ['changed file',f=>writeFileSync(join(f.cwd,'K2.txt'),'在线\n疑似停滞\n13 条路线'),'blocked'],
  ['changed answer',f=>f.receipt.reply='K2：在线','blocked'],
  ['changed author turn',f=>f.w.turn='retry','blocked'],
  ['changed primary text',f=>f.w.result='K2：别的\nL1：13 条路线','blocked'],
  ['item veto',f=>f.items.o1.kind='return','return'],
  ['unknown outranks veto',f=>{f.items.o2.kind='blocked';f.items.o1.kind='return';},'blocked']
])test('item review cannot pass on '+name,async ctx=>{
  const f=await materialGate(ctx);
  mutate(f);await f.submit();
  assert.equal(f.v.verdict.kind,kind);
});
test('preflight checks the same item boundaries as final review',async ctx=>{
  const {engine,w}=await materialGate(ctx);
  const check=draft=>engine.workerTools.inspect(w,'a',w.turn,null,draft).map(n=>n.kind);
  assert.ok(check('K2：在线\n其他：出现 L1').includes('material'));
  assert.deepEqual(check('K2：在线\nL1：13 条路线'),[]);
});
test('a single numbered answer can bind two primary sources independently',async ctx=>{
  const {engine,w,s}=await materialGate(ctx);
  s.materialContract.dev.primary=['K2','L1'];
  const issues=draft=>engine.workerTools.inspect(w,'a',w.turn,null,draft).map(n=>n.kind);
  assert.ok(issues('K2：在线，L1 有 13 条路线').includes('material'));
  assert.deepEqual(issues('K2：在线｜L1：13 条路线'),[]);
});
test('a summary cannot return an already itemised primary report',async ctx=>{
  const {v,items,complete}=await materialGate(ctx);
  await complete(v,JSON.stringify({report:'不符',items,decision:{kind:'return',finding:{
    member:'dev',scope:'主任务',quote:'K2：在线',type:'内容缺项',expected:'K2',actual:'未交'}}}));
  assert.equal(v.verdict.kind,'blocked');
});
test('the reviewer sees both receipt fragments and the user sees the individual decisions',async ctx=>{
  const {v,submit}=await materialGate(ctx);
  await submit();
  assert.match(v.result,/K2.*r1.*疑似停滞/);
  assert.deepEqual(v.verdict.submission.items.o3.lines,[2]);
});
test('the material index keeps later receipts for the same observation label',async ctx=>{
  const {engine,receipt,v}=await materialGate(ctx);
  receipt.reply='L1：第二处';
  const [row]=engine.mailroom.auditText(v).materials;
  assert.deepEqual(row.hits,[{id:'L1',line:3},{id:'L1',line:1,mailId:'r1'}]);
});
test('use selected original lines even with multiple lines, never model punctuation',async ctx=>{
  const {v,items,complete,input}=await materialGate(ctx);
  assert.ok(input.input.some(x=>x.text?.includes('1 在线\n2 疑似停滞')));
  const checks={o1:{kind:'pass',lines:[1,2],reason:'可见'},o2:{kind:'pass',lines:[1],reason:'可见'},
    o3:{kind:'pass',lines:[2],reason:'可见'},o4:items.o4};
  await complete(v,JSON.stringify({report:'摘要',decision:{kind:'pass',reason:'检查通信'},items:checks}));
  assert.equal(v.verdict.kind,'pass');
  assert.equal(v.verdict.items[0].evidence,'在线\n疑似停滞');
  assert.equal(v.verdict.items[2].evidence,'疑似停滞');
});

test('traced read-only plans bind assignments and run through the normal structured turn lifecycle',async()=>{
  for(const [question,answer] of [['文档注明多久归档？','30 天'],['空列表会返回什么？','空数组'],['最终由谁确认？','项目负责人']]){
    const {engine,s,finish,rpc}=hive({acceptanceProtocol:4,reviewProtocol:2,mailProtocol:2,
      goal:question+'仅做只读检查。',routing:{needsReview:true,selected:'swarm'},paused:true,models:[{id:'test'},{id:'other'}]});
    const task=(id,assignment,dependencies)=>({id,title:id,role:assignment,assignment,model:'test',effort:null,
      workspace:'read-only',instruction:id==='a'?question:'对照原始要求核验',dependencies});
    const plan={title:'检查',common:null,review:{needed:true,reason:'独立核验'},handoffs:[],batches:[],
      tasks:[task('a','worker',[]),task('v','verifier',['a'])],
      acceptance:{questions:[{member:'a',question,source:null,refs:['r1']}],sends:[],copies:[],letters:[],replies:[],conditions:[]}};
    s.taskContract=lockContract(s.goal,{items:[{id:'Q',kind:'question',quote:question},
      {id:'C',kind:'condition',quote:'仅做只读检查。'}]});
    s.planner.result=JSON.stringify(plan);
    assert.throws(()=>engine.commitPlan(s.planner),/未知分工字段/);
    plan.acceptance={assignments:[{id:'Q',member:'a'}]};
    s.planner.result=JSON.stringify(plan);
    assert.throws(()=>engine.commitPlan(s.planner),/缺少分工/);
    assert.equal(s.tasks.length,0);assert.equal(rpc.length,0);
    plan.acceptance.assignments.push({member:'v',id:'C'});
    s.planner.result=JSON.stringify(plan);engine.commitPlan(s.planner);
    const [a,v]=s.tasks;
    await assert.rejects(engine.action({op:'edit',id:'a',instruction:'替换问题'}),/重新规划/);
    assert.equal(a.instruction,question);
    await engine.action({op:'edit',id:'a',instruction:question,model:'other'});
    assert.equal(a.model,'other');
    await engine.action({op:'pause',value:false});await settle();
    assert.equal(a.status,'running',a.error);
    await finish(a,answer);
    assert.equal(v.status,'running',v.error);
    const request=rpc.filter(x=>x.method==='turn/start').at(-1).params;
    assert.deepEqual(request.outputSchema.properties.coverage.required,['r1','r2']);
    assert.ok(request.input[0].text.includes('仅做只读检查。'));
    engine.reviews.lockQuestions(v,[{member:'a',ref:'r1',quote:question}]);
    const pass={kind:'pass',reason:'已核对'};
    const text=JSON.stringify({report:'ok',decision:pass,coverage:{r1:pass,r2:pass},items:[{key:"o1",missingPremise:null,requirement:1,...pass,evidence:answer}]});
    engine.notice('item/completed',{threadId:v.thread,turnId:v.turn,item:{type:'agentMessage',id:'final',phase:'final_answer',text}});
    engine.notice('turn/completed',{threadId:v.thread,turn:{id:v.turn,status:'completed'}});
    await settle();
    assert.equal(v.verdict?.kind,'pass',v.error);
    assert.equal(rpc.filter(x=>x.method==='turn/start').length,2);
  }
});

test('an independent question list precedes evidence and is bound to the same reviewer turn',async()=>{
  for(const scenario of ['complete','folded','skipped','reused','edited','other-turn','extra','missing','same-miss','wrong-type','model-drift','effort-drift','reroute']){
    const folded=['folded','same-miss'].includes(scenario);
    const {engine,s,finish,rpc,api}=hive({acceptanceProtocol:4,reviewProtocol:2,mailProtocol:2,
      goal:'库存及上限各是多少？',routing:{needsReview:true,selected:'swarm'},paused:true});
    const task=(id,assignment,dependencies)=>({id,title:id,role:assignment,assignment,model:'test',effort:null,
      workspace:'read-only',instruction:'隐藏的分工 '+id,dependencies});
    const labels=['库存','上限'];
    const plan={title:'仓库',common:null,review:{needed:true,reason:'独立核验'},handoffs:[],batches:[],
      tasks:[task('a','worker',[]),task('v','verifier',['a'])],
      acceptance:{}};
    const itemsLocked=labels.slice(0,folded?1:2).map((quote,i)=>({id:'Q'+i,kind:'question',quote,question:'计划问'+quote}));
    s.taskContract=lockContract(s.goal,{items:itemsLocked});
    plan.acceptance.assignments=itemsLocked.map(({id})=>({id,member:'a'}));
    s.planner.result=JSON.stringify(plan);engine.commitPlan(s.planner);
    const [a,v]=s.tasks;
    await engine.action({op:'pause',value:false});await settle();
    await finish(a,folded?'库存 59':'库存 59，上限 84');
    assert.equal(v.status,'running',v.error);
    const request=rpc.filter(x=>x.method==='turn/start').at(-1).params;
    assert.match(request.input[0].text,/swarm_requirements/);
    assert.doesNotMatch(request.input[0].text,/系统派工配置/);
    assert.match(request.input[0].text,/库存及上限/);
    assert.doesNotMatch(JSON.stringify(request),/库存 59|计划问|隐藏的分工|"o1"/);
    const tool=rpc.filter(x=>x.method==='thread/start').at(-1).params.dynamicTools.find(x=>x.name==='swarm_requirements');
    assert.ok(tool);
    let reply;
    api.write=m=>reply=m.result;
    function call(questions,turnId=v.turn){
      assert.ok(engine.workerTools.request({method:'item/tool/call',id:1,params:{threadId:v.thread,turnId,tool:tool.name,arguments:{questions,contextRefs:[]}}}));
      return reply;
    }
    const questions=['库存','及上限各是多少？'].map(quote=>({member:'a',ref:'r1',quote}));
    if(scenario==='same-miss')questions.pop();
    assert.equal(call(questions,'old-turn').success,false);
    assert.equal(call([{...questions[0],quote:'编造'}]).success,false);
    assert.equal(call([questions[0],questions[0]]).success,false);
    assert.equal(call([{...questions[0],member:'v'}]).success,false);
    if(scenario==='same-miss'){
      assert.equal(call(questions).success,false);
      assert.match(JSON.stringify(reply),/上限/);
      assert.doesNotMatch(JSON.stringify(reply),/库存 59|计划问/);
    }else if(scenario!=='skipped'){
      assert.equal(call(questions).success,false);
      assert.match(JSON.stringify(reply),/尚未锁定/);
      assert.doesNotMatch(JSON.stringify(reply),/库存 59|计划问|隐藏的分工|"o1"/);
      assert.equal(v.checkEvidence.discovery.questions,undefined);
      assert.equal(call(questions).success,true);
      assert.match(JSON.stringify(reply),/库存 59/);
      assert.match(JSON.stringify(reply),/计划问库存/);
      assert.match(JSON.stringify(reply),/系统派工配置/);
      assert.match(JSON.stringify(reply),/reportedModel/);
      assert.match(JSON.stringify(reply),/组外仅展示配置/);
      assert.equal(call([{...questions[0],quote:'上限'}]).success,false);
      assert.equal(call(questions).success,true);
      if(scenario==='model-drift')a.model='other';
      if(scenario==='reroute')v.effectiveModel='other';
      if(scenario==='effort-drift')a.effort='low';
      if(scenario==='edited')v.checkEvidence.discovery.questions[0].quote='修改';
      if(scenario==='other-turn')v.checkEvidence.discovery.turn='fake';
    }
    const pass={kind:'pass',reason:'已核对'};
    const items=['库存 59','上限 84'].slice(0,folded?1:2).map((evidence,i)=>({...pass,evidence,key:'o'+(i+1),missingPremise:null,requirement:i+1}));
    if(scenario==='reused')items[1].requirement=1;
    if(scenario==='wrong-type'){delete items[0].evidence;items[0].lines=[1];}
    if(scenario==='missing')items.pop();
    if(scenario==='extra')items.push(items[0]);
    const text=JSON.stringify({report:'ok',decision:pass,coverage:{r1:pass},items});
    engine.notice('item/completed',{threadId:v.thread,turnId:v.turn,item:{type:'agentMessage',id:'final',phase:'final_answer',text}});
    engine.notice('turn/completed',{threadId:v.thread,turn:{id:v.turn,status:'completed'}});
    await settle();
    assert.equal(v.verdict?.kind,scenario==='complete'?'pass':'blocked',scenario+' '+v.error);
    if(scenario==='folded')assert.match(v.verdict.reason,/上限/);
    assert.equal(rpc.filter(x=>x.method==='turn/start').length,2);
  }
});

import {lockContract} from '../skills/codex-swarm/scripts/task-contract.mjs';
test('a contracted swarm requests owners only and cannot dispatch an incomplete plan',async()=>{
  const goal='Count? Limit?';
  const items=['Count','Limit'].map((quote,i)=>({id:'R'+i,kind:'question',quote}));
  const {engine,s,rpc,finish}=hive({goal:'',acceptanceProtocol:4,reviewProtocol:2,mailProtocol:2,
    taskContract:lockContract(goal,{items}),routing:{needsReview:true,selected:'swarm'}});
  await engine.begin(goal);
  const turn=rpc.find(r=>r.method==='turn/start').params;
  assert.deepEqual(Object.keys(turn.outputSchema.properties.acceptance.properties),['assignments']);
  assert.match(turn.input[0].text,/R1/);
  const task=(id,assignment,dependencies)=>({id,title:id,role:assignment,assignment,model:'test',effort:null,
    workspace:'read-only',instruction:'read',dependencies});
  const plan={title:'check',common:null,review:{needed:true,reason:'cross-check'},handoffs:[],batches:[],
    tasks:[task('a','worker',[]),task('v','verifier',['a'])],acceptance:{assignments:[{id:'R0',member:'a'}]}};
  await finish(s.planner,JSON.stringify(plan));
  assert.equal(s.tasks.length,0);
  assert.equal(s.acceptance,undefined);
  assert.match(s.planner.error,/R1/);
  assert.equal(rpc.filter(r=>r.method==='turn/start').length,1);
});

import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';
import {verifyRun} from '../skills/codex-swarm/scripts/acceptance.mjs';
import {reviewStage,deliveryReady} from '../skills/codex-swarm/scripts/review-state.js';

test('empty panel and preloaded goal use the same admission, preserving whole-team goals',async()=>{
  for(const mode of ['read-only','workspace-write']){
    const {engine,s,rpc}=hive({mode,goal:'',planner:null});
    const goal='A? B?';
    const expected=admit(s,goal);
    await engine.action({op:'begin',goal});
    assert.equal(s.acceptanceProtocol,4);
    assert.equal(s.mailProtocol,2);assert.equal(s.reviewProtocol,2);
    assert.deepEqual(s.taskContract,expected.taskContract);
    assert.equal(s.contractVersion,expected.contractVersion);
    assert.deepEqual(s.taskContract.items.map(r=>r.quote),['A?','B?']);
    assert.equal(rpc.filter(r=>r.method==='turn/start').length,1);
    verifyRun(JSON.parse(JSON.stringify(s)));
    const before=rpc.length;
    s.goal='replaced';
    await assert.rejects(engine.action({op:'retry',id:'@plan'}),/变化/);
    assert.equal(rpc.length,before);
  }
});

test('a reviewed goal cannot fall back to an earlier planner through begin or resume',async()=>{
  for(const fields of [{routing:{needsReview:true}},{mailContract:{a:{}}},{acceptanceProtocol:3}]){
    const {engine,s,rpc}=hive({goal:'',...fields});
    await assert.rejects(engine.begin('read'),/task-contract|旧验收/);
    assert.equal(s.goal,'');assert.equal(rpc.length,0);
  }
  for(const acceptanceProtocol of [undefined,1,2,3]){
    const {engine,s,rpc}=hive({acceptanceProtocol});
    assert.throws(()=>verifyRun(s),/历史/);
    if(acceptanceProtocol)assert.throws(()=>engine.commitPlan(s.planner),/旧验收/);
    assert.equal(rpc.length,0);
  }
});

test('authority and fixed regression are pinned across a cold start',()=>{
  const s={goal:'build',mode:'workspace-write',cwd:'.',independent:{commands:['node unit.js']}};
  Object.assign(s,admit(s,s.goal));
  verifyRun(s);
  for(const change of [x=>x.mode='read-only',x=>x.independent.commands.pop(),x=>x.reviewProtocol=1,
    x=>x.mailProtocol=1,x=>x.goal='other',x=>x.taskContract.items.pop(),x=>delete x.taskContract,
    x=>delete x.contractVersion,x=>delete x.goal,x=>x.acceptanceProtocol=3,x=>x.textContract=[{member:'a',exact:'change'}]]){
    const x=JSON.parse(JSON.stringify(s));change(x);
    assert.throws(()=>verifyRun(x));
  }
});

test('generic review and resumed release share upstream version and evidence checks',async()=>{
  const {s,engine,finish}=hive({goal:'',paused:true});
  await engine.begin('Inspect the report');
  const task=(id,assignment,dependencies)=>({id,title:id,role:assignment,assignment,model:'test',effort:null,
    workspace:'read-only',instruction:'read',dependencies});
  await finish(s.planner,JSON.stringify({title:'test',common:null,review:{needed:true,reason:'review'},
    handoffs:[],batches:[],tasks:[task('a','worker',[]),task('v','verifier',['a'])]}));
  const [a,v]=s.tasks;
  await engine.action({op:'pause',value:false});await settle();
  await finish(a,'original');
  const text=JSON.stringify({report:'ok',decision:{kind:'pass',reason:'ok'}});
  engine.notice('item/completed',{threadId:v.thread,turnId:v.turn,item:{type:'agentMessage',id:'final',phase:'final_answer',text}});
  engine.notice('turn/completed',{threadId:v.thread,turn:{id:v.turn,status:'completed'}});
  await settle();
  assert.equal(reviewStage(v),'passed',v.verdict?.reason);
  assert.ok(v.verdict.inputVersion);
  const row=v.verdict.evidence.find(r=>r.source==='review');
  assert.equal(row.contract,s.taskContract.revision);
  assert.deepEqual(row.objectives,['r1']);
  const altered=JSON.parse(JSON.stringify(v));
  altered.verdict.evidence[0].kind='return';
  assert.equal(deliveryReady(altered),false);
  a.result='changed';
  engine.reviews.finishDispatch(v);
  assert.equal(v.verdict.kind,'blocked');
});

test('parallel writers receive one shared rule for domain predicates in both project modes',()=>{
  const {engine,s,add}=hive({mode:'workspace-write'});
  const a=add('parse',[],'worktree'),b=add('render',[],'worktree');
  const prompts=[engine.prompt(a)];
  s.projectReview={workflow:{noMail:true},controls:[a,b].map(t=>({member:t.id,read:[],write:[t.id],checks:[]}))};
  prompts.push(engine.prompt(b));
  for(const input of prompts){
    assert.match(input,/明确.*约束.*直接验证/);
    assert.match(input,/仅当.*直接.*条件语义/);
    assert.equal(input.match(/共同判定式/g)?.length,1);
    assert.doesNotMatch(input,/若一个值直接作为条件且没有其他约定/);
  }
});
