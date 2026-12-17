import {activeTask as active,dependencyView,dependencyOrder,retryImpact} from './retry.js';
import {deliveryReady} from './review-state.js';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { Usage, modelGuidance } from './usage.mjs';
import { Dispatch, validateLimits } from './dispatch.mjs';
import { planIssues, assertCorrection, planSchema, expandPlan, PlanReader } from './plan.mjs';
import { Mailroom } from './messages.mjs';
import { Reviews, checkReworks, reviewPrompt } from './reviews.mjs';
import { verifyParallelBase, taskCwd, reviewFileCount, worktreeDiff, applyWorktree, discardWorktree, requireClean, restoreCleanWorkspace } from './worktrees.mjs';

const {version}=createRequire(import.meta.url)('../package.json');

// A transport completion only confirms the end of a turn. Reviewers
// have a separate verdict protocol, which must remain authoritative.
function incomplete(text){
  const first=text.trim().split('\n')[0].replace(/^[#*\s]+/,'');
  const tag=first.match(/^[【\[](环境受阻|部分完成|等待协助|执行失败|未完成)[】\]]/);
  if(tag)return tag[1];
  if(/^(?:\[环境\]\s*)?[^。，：:！？]{0,28}(?:盲测|核账|测试|验证|任务|执行|启动)受阻(?:[，。：:*]|$)/.test(first))
    return '环境受阻';
  return '';
}
function browserTask(t){
  return !t.reviewOf&&!t.checkKind&&!t.phase&&t.assignment!=='verifier'&&t.workspace!=='worktree'&&
    /playwright|chromium|浏览器(?:实操|盲测|测试)|启动浏览器/i.test(t.instruction);
}

function skipBrowserPeer(host,peer,probe){
  peer.status='failed';
  peer.error='浏览器预检受阻，未执行。修复环境后重跑。见 '+probe.id;
  host.log(peer,peer.error,'failed');
}

export class Codex extends EventEmitter {
  constructor(cwd) {
    super();
    this.pending = new Map();
    this.sequence = 0;
    this.process = spawn('codex', ['app-server', '--stdio'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.process.stderr.on('data', () => {});
    this.process.stdin.on('error', () => {});
    this.process.on('error', e => this.disconnect(e));
    this.process.on('close', () => this.disconnect(new Error('Codex 连接已断开，请重新打开本次任务。')));
    createInterface({input: this.process.stdout}).on('line', line => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.method && m.id != null) {
        // A headless panel cannot grant additional permissions.
        this.write({id:m.id,error:{code:-32601,message:'Interactive approval unavailable in Swarm'}});
      } else if (m.method) {
        this.emit('notice', m.method, m.params || {});
      } else {
        const job = this.pending.get(m.id);
        if (!job) return;
        this.pending.delete(m.id);
        clearTimeout(job.timer);
        if (m.error) job.reject(Object.assign(new Error(m.error.message),{code:m.error.code,data:m.error.data}));
        else job.resolve(m.result);
      }
    });
  }
  write(message) { this.process.stdin.write(JSON.stringify(message)+'\n'); }
  disconnect(error) {
    if(this.dead) return;
    this.dead = true;
    for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(error); }
    this.pending.clear();
    this.emit('disconnect',error.message);
  }
  call(method,params) {
    if (this.dead) return Promise.reject(new Error('Codex 未连接'));
    const id = ++this.sequence;
    return new Promise((resolve,reject) => {
      const timer=setTimeout(()=>{ this.pending.delete(id); reject(new Error(method+' 请求超时')); },90000);
      this.pending.set(id,{resolve,reject,timer});
      this.write({id,method,params});
    });
  }
  async initialize() {
    await this.call('initialize',{clientInfo:{name:'codex_swarm_panel',version}});
    this.write({method:'initialized'});
    const models=[];
    let cursor;
    do {
      const page=await this.call('model/list',{cursor,limit:100});
      models.push(...page.data.filter(m=>!m.hidden));
      cursor=page.nextCursor;
    } while(cursor);
    return models.map(m=>({id:m.model || m.id,label:m.displayName,default:m.isDefault,
      efforts:(m.supportedReasoningEfforts||[]).map(e=>e.reasoningEffort),defaultEffort:m.defaultReasoningEffort}));
  }
}

const textInput = text => [{type:'text',text}];
const maxTasks = 20;
function validateMemberId(id){
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id)||['all','coordinator'].includes(id))
    throw Error('成员编号只能包含英文、数字、下划线和连字符；all 和 coordinator 为保留名称');
}
export function validatePlan(tasks,partial=false) {
  if (!Array.isArray(tasks) || (!partial&&!tasks.length) || tasks.length>maxTasks) throw Error('任务数量须为 1–20 项');
  const ids=new Set(tasks.map(t=>t.id));
  if(ids.size!==tasks.length) throw Error('任务编号重复');
  if(partial)return; // A streamed plan can still refer to members that haven't arrived.
  for(const t of tasks) {
    if(typeof t.id!=='string'||!t.id.trim()||typeof t.title!=='string'||!t.title.trim()||typeof t.instruction!=='string'||!t.instruction.trim()||!Array.isArray(t.dependencies)) throw Error('任务缺少编号、标题、要求或依赖');
    if(t.dependencies.some(d=>!ids.has(d))) throw Error('依赖指向不存在的任务');
  }
  if(!dependencyOrder(tasks)) throw Error('任务依赖形成循环');
}
export class Swarm {
  constructor(api,state,save,checkpoint=save) {
    this.api=api; this.s=state; this.save=save; this.checkpoint=checkpoint;
    if(!Array.isArray(state.timeline)){
      state.timeline=[];
      for(const t of this.all())this.record(t,'snapshot','打开已有任务');
    }
    state.swarmVersion=version;
    this.usage=new Usage(state,save);
    this.dispatch=new Dispatch(this);
    this.reviewedBaselines=new WeakMap();
    this.startedTurns=new Map();
    this.mailroom=new Mailroom(this);
    this.reviews=new Reviews(this);
    this.early=new Map();
    this.earlyNotices=new WeakMap();
    this.commentary=new WeakSet();
    this.mailroom.resolvePending();
    this.stopPending();
    api.on('notice',(m,p)=>this.notice(m,p));
    api.on('disconnect',msg=>{
      clearTimeout(this.dispatch.timer);
      this.s.connection=msg;this.mailroom.disconnect(msg);
      for(const t of this.all().filter(active)) { t.status='failed';t.stalled=false;t.error=msg;this.record(t,'error',msg); }
      this.mailroom.resolvePending();this.changed();this.checkpoint();
    });
  }
  thawIdle(){
    if(this.s.pausedBeforeClose===false && this.all().every(t=>['done','stopped','failed'].includes(t.status)) &&
       !(this.s.messages||[]).some(m=>['queued','delivering'].includes(m.status))){
      this.s.paused=false;delete this.s.pausedBeforeClose;
    }
  }
  memberFields(fields){
    const allowed=planSchema.properties.tasks.items.properties;
    if(fields.workspace!=null&&!allowed.workspace.enum.includes(fields.workspace))throw Error('未知工作区类型');
    if(fields.role!=null&&!allowed.role.enum.includes(fields.role))throw Error('未知工蜂形象');
    if(fields.assignment!=null&&!allowed.assignment.enum.includes(fields.assignment))throw Error('未知成员职责');
    return this.s.mode==='read-only'?'inherit':fields.workspace||'inherit';
  }
  checkStalls(now=Date.now()){
    const limit=(this.s.stallSeconds??180)*1000;
    const check=(t,obj,extra)=>{
      if(obj.lastActivityAt==null || obj.stalled || now-obj.lastActivityAt<limit)return;
      obj.stalled=true;this.record(t,'stalled','可能停滞：已超过 '+limit/1000+' 秒没有新活动',null,extra);
      this.changed();
    };
    for(const t of this.all())if(active(t))check(t,t,{});
    for(const j of this.mailroom.jobs.values())check(j.t,j.m,{mailId:j.m.id});
  }
  resetTurn(t){
    t.browserProbe=false;delete t.browserReady;delete t.probeBlocked;
    delete t.localRepair;delete t.localRecheck;delete t.scriptRetry;
    this.mailroom.threads.delete(t.thread);
    this.mailroom.threads.delete(t.mailThread);
    delete t.lastActivityAt;delete t.checkEvidence;delete t.recheckReserved;delete t.snapshot;delete t.verdict;
    delete t.mailThreadEffectiveModel;delete t.mailThreadModel;
    Object.assign(t,{status:'queued',result:'',error:'',thread:null,turn:null,mailThread:null,effectiveModel:null,stalled:false});
  }
  resetWorkspace(t,force){
    discardWorktree(this.s,t,force);
    this.mailroom.threads.delete(t.thread);this.mailroom.threads.delete(t.mailThread);t.mailThread=null;
    delete t.mailThreadEffectiveModel;
  }
  all(){return [this.s.planner,...this.s.tasks].filter(Boolean);}
  // Mail sent to t and not yet confirmed (a steer whose response is still pending) counts as work in flight.
  busy(t){
    return active(t)||this.mailroom.jobs.has(t.id)||this.mailroom.injections.has(t.id)||
      this.s.messages.some(m=>m.inline&&m.status==='delivering'&&m.to===t.id);
  }
  // A verifier must wait for any in-flight reply by a source, even after its primary turn.
  busySources(t,byId){
    return t.dependencies.filter(id=>(t.reviewOf===id||t.checkKind)&&byId.has(id)&&this.busy(byId.get(id)));
  }
  changed(){
    this.stopPending();
    const mailBudget=this.s.mailBudget=this.mailroom.budgetBlock();
    const graph=dependencyView(this.s.tasks,deliveryReady);
    const unavailable=this.s.connection!=='ready';
    for(const task of this.s.tasks){
      if(unavailable || this.s.paused || task.status!=='queued')task.waitingMail=[];
      const deps=task.status==='queued'?graph.pending(task):[];
      const blocked=deps.filter(id=>graph.blocked.has(id));
      const busy=task.status==='queued'&&!deps.length?this.busySources(task,graph.byId):[];
      const mail=task.waitingMail||[];
      const discarded=task.status==='queued'?this.reviews.discarded(task):[];
      const replyBlock=mailBudget&&mail.some(id=>mailBudget.recipients.includes(id));
      const reviews=task.status==='queued'?this.reviews.holds(task,discarded):[];
      const kind=task.status!=='queued'?'none':unavailable?'disconnected':this.s.paused?'paused':
        discarded.length?'discarded':blocked.length?'blocked':deps.length?'dependency':busy.length?'busy':reviews.length?'review':
        replyBlock?'budget':mail.length?'mail':this.dispatch.reason(task)||'slot';
      const targets={discarded,blocked,busy,dependency:deps,review:reviews,mail};
      task.waiting={kind,targets:kind==='workspace'?[this.dispatch.writer().id]:targets[kind]||[]};
      if(kind==='budget'&&replyBlock){
        task.waiting.targets=mail;task.waiting.mailTurns=mailBudget.needed;
      }
      this.reviews.interrupted(task);
      const tree=task.worktree;
      if(!tree)continue;
      if(!task.reviewRequired&&this.reviews.required(task))task.reviewRequired=true;
      if(this.busy(task)){
        this.reviewedBaselines.delete(tree);
        delete tree.pendingFiles;
        continue;
      }
      const baseline=tree.appliedTree||tree.base;
      if(this.reviewedBaselines.get(tree)===baseline)continue;
      let issue;
      try{
        // A reply can edit a writer's previous delivery. Invalidate that pass as
        // soon as the writer becomes idle, including on a restored run.
        if(task.acceptance?.stage==='passed'){
          const review=worktreeDiff(this.s,task);
          tree.pendingFiles=review.files.length;
          if(review.revision!==task.acceptance.revision)issue='验收版本已变化，请重新验收';
        }else tree.pendingFiles=reviewFileCount(this.s,task);
        this.reviewedBaselines.set(tree,baseline);
      }catch(e){tree.pendingFiles=null;issue=e.message;}
      if(issue&&['passed','applied'].includes(task.acceptance?.stage))this.reviews.block(task,issue,task.acceptance.revision);
      else if(task.acceptance?.stage==='applied')this.reviews.stillApplied(task,tree.pendingFiles);
    }
    this.s.version++;this.save();
  }
  record(t,kind,message,from=null,extra={}){
    const agent={id:t.id,title:t.title,assignment:t.assignment||(t.role==='verifier'?'verifier':'worker'),role:t.id==='@plan'?'queen':(t.role||'worker'),model:t.effectiveModel||t.model,effort:t.effort,status:t.status,dependencies:[...t.dependencies]};
    if(t.reviewOf)agent.reviewOf=t.reviewOf;
    if(t.checkKind)agent.checkKind=t.checkKind;
    if(t.reworkCount)agent.reworkCount=t.reworkCount;
    if(t.acceptance)agent.reviewStage=t.acceptance.stage;
    if(t.verdict){
      agent.verdictKind=t.verdict.kind;
      if(t.verdict.execution)agent.reviewExecution=t.verdict.execution;
      if(t.verdict.recheck)agent.reviewRecheck=true;
    }
    if(t.snapshot&&t.turn){
      agent.snapshotTag=t.snapshot.revision.slice(0,12);
      agent.reviewRound=t.snapshot.round;
    }
    this.s.timeline.push({at:Date.now(),kind,message,from,agent,...extra});
  }
  log(t,msg,kind='activity',from=null){
    t.events.push({at:Date.now(),msg});if(t.events.length>100)t.events.shift();
    this.record(t,kind,msg,from);
  }
  defaultModel(){return this.s.models.find(m=>m.id===this.s.defaultModel)?.id || this.s.models.find(m=>m.default)?.id || this.s.models[0]?.id;}
  model(value){if(!value){const model=this.defaultModel();if(!model)throw Error('没有可用模型');return model;}if(!this.s.models.some(m=>m.id===value))throw Error('该模型不在当前可用列表');return value;}
  effort(model,value,requested){
    const entry=this.s.models.find(m=>m.id===model)||this.s.models.find(m=>m.id===requested);
    return entry?.efforts?.includes(value)?value:entry?.defaultEffort||null;
  }
  queenSettings(profile=this.s.chatProfile){
    const inherited=this.s.models.some(m=>m.id===profile?.model);
    const model=inherited?profile.model:this.defaultModel();
    return {model,effort:this.effort(model,inherited?profile.effort:null),
      modelSource:inherited?'chat':'default',
      effortSource:inherited && this.s.models.find(m=>m.id===model)?.efforts?.includes(profile.effort)?'chat':'default'};
  }
  memberSettings(model,effort){
    const id=this.model(model);
    if(effort && !this.s.models.find(m=>m.id===id)?.efforts?.includes(effort))throw Error('该模型不支持推理强度 '+effort);
    return {model:id,effort:this.effort(id,effort)};
  }
  task(fields){return {...fields,thread:null,turn:null,status:'queued',events:[],result:'',error:'',effectiveModel:null};}
  async begin(goal,profile=this.s.chatProfile) {
    if(this.s.goal)throw Error('本面板已有任务');
    if(!goal?.trim())throw Error('请输入任务');
    if(!this.s.models.length)throw Error('Codex 模型列表尚未就绪');
    this.thawIdle();
    this.s.queenSettings=this.queenSettings(profile);
    this.s.goal=goal.trim();
    this.s.planner=this.task({id:'@plan',title:'协调与分工',role:'queen',instruction:goal,dependencies:[],...this.s.queenSettings});
    if(this.s.independent){
      const s=this.s,q=s.planner,config=s.independent;
      try{
        if(s.mode!=='workspace-write'||!config.commands?.length)throw Error('独立模式需要写入授权和固定回归');
        const model=this.model(config.model||s.models.find(m=>m.id==='gpt-6.2-sol')?.id||q.model);
        const check=(id,title)=>this.task({id,title,assignment:'verifier',role:'verifier',workspace:'read-only',
          reviewOf:'build',dependencies:['build'],instruction:title,model,effort:this.effort(model,'high'),phase:id});
        s.tasks=[this.task({id:'build',title:'单人开发',instruction:'按目标实现并自测。仅修改本工作树，不合回、不派工。',
          model:q.model,effort:q.effort,role:'builder',workspace:'worktree',assignment:'worker',dependencies:[],reviewRequired:true}),
          check('blind','独立盲审'),check('regression','固定回归')];
        q.status='done';q.title='本地固定分工';s.title=s.goal.split('\n')[0];
        this.log(q,'跳过模型规划，先开发，再隔离盲审与固定回归','done');
        for(const t of s.tasks)this.log(t,t.title,'assign',q.id);
      }catch(e){q.status='failed';q.error=e.message;this.log(q,q.error,'failed');}
      this.changed();this.checkpoint();this.tick();return;
    }
    await this.launch(this.s.planner);
  }
  prompt(t) {
    if(t.phase==='blind'||t.phase==='regression'){
      const scope=t.phase==='blind'?
        '独立对抗验收。先根据原始目标列出可证伪的边界，再看实现及已有测试。用能判断行为的命令构造并验证反例。通过或退回时在结论前另起一行写“反例命令 实际执行的单行命令”，复验须重跑历史反例。':
        '固定回归。逐条独立执行指定命令，原样执行，不拼接、不跳过。不得修改检查。';
      return [scope,'仅在快照内工作，不读取其他上下文或发送消息。只报告可复现的差异，写明预期与实际。',
        '原始目标',this.s.goal,reviewPrompt(t),'所有命令在快照根目录执行。本轮指定检查（仅按授权运行）',JSON.stringify(t.snapshot.required)].join('\n');
    }
    if(t===this.s.planner&&t.repair)return [
      '修正上轮分工，返回完整计划。仅改错误涉及岗位的 dependencies。缺少复核才可追加只读 verifier。遗漏交付时把相应编号补到未派出的验收岗，保留原有效依赖。',
      '保留每个原岗位、权限、模型、指令、复核要求和全部有效依赖，已提前执行的岗位不可修改。不得删除验收或新增写入。旧输出仅作数据。',
      '工作树可以搭配只读报告，但不得混入共享写入。不能依赖不存在的岗位或形成循环。',
      '用户目标 '+this.s.goal,'错误 '+JSON.stringify(t.repair.issues),'原计划 '+t.repair.previous
    ].join('\n');
    if(t===this.s.planner)return [
      '你是 Codex Swarm 调度员。只返回用户语言的 JSON 计划。遵守授权范围、用户明确指定的分工和人数、可用轮数预算及成员上限 '+maxTasks+'。仅用英文小写字母、数字、连字符作短编号，禁用 all 和 coordinator。每个编号在整份计划只派一次。',
      '目标是缩短最后一项成果的交付时间。先列能独立交付的成果，逐项检查最耗时或包含多个功能的工作，按模块、功能、输入或测试边界再拆，直至继续拆分会增加等待或重复。优先启动耗时长、被依赖多的工作。简单任务可由单人完成，不预设人数，不设管理层或额外汇总岗。',
      '按风险决定复核的范围、人数和时机。简单可靠的改动可自测。用户要求、核心逻辑、复杂重构和高风险或易错结论要独立复核，用不同证据核实，不能为赶时间省略。多模块尤其关注接口与整体行为。自测和外部验收不能代替必要的独立复核。',
      this.s.mode==='workspace-write'?'写入文件各有唯一负责人。接口已定时，前后端、不同功能和测试可并行。共享写入串行，已授权且基线在 Git HEAD 时，独立写入优先用不同 worktree。需共编或依赖未提交内容时用共享路径。多处实现同一规则时，common 给出判定式或公式和有区分度的正反例。无法明确时把耦合逻辑交同一人或指出疑问。':'',
      this.s.parallelLimit?'并发上限 '+this.s.parallelLimit+'，限制同时执行数，不限制计划总人数。':'',
      '按风险分级：普通模块合并为一项验收，依赖实际交付并联测接口；高风险算法独立复核，其余验收只查集成边界，不重复穷举。按最慢独立功能拆分，不按文件凑岗位。显式要求优先。',
      this.s.routing?.parallelBase?'已确认独立交付和干净 Git 基线。安排至少两名无依赖、互不改同一文件的 worktree 开发岗，所有开发岗隔离写入。安排一个只读联合验收岗直接依赖全部开发岗，在合成快照核对实际改动和固定测试。':'',
      this.s.routing?.needsReview?'启动前已确定必须安排只读 verifier。review.needed 必须为 true。复核实际交付，联合检查可独立模块的集成边界。':'',
      'review.needed 表示是否需要独立复核，reason 简述依据。需要时安排只读 verifier，能独立开始的可并行。代码审查按模块或行为路径划分，首份调查、写代码和新增测试属于 worker。',
      '按 title、common、review、handoffs、batches、tasks 输出。标题简短。空数组填 []。写完的独立只读分工立即启动，不能改动。每只工蜂会收到完整原目标，不要重抄目标和示例。common 写跨模块共同约定：同一业务条件被多处实现时，按用户目标统一其判定、数据类型和边界示例，要求各岗据此自测。不能擅改需求，关键歧义无法消除时将耦合逻辑交同一人或指出待确认项。无共同约定时填 null。',
      '精简 instruction：若目标已逐一明确编号和职责，独立只读岗直接填 null，本机会按本岗编号提示查阅原目标。必须所有相关编号在原文逐个出现，不能用范围推算引用。其余情况给独立可执行的短指令，写入和依赖岗必须写明。',
      '独立只读工蜂间有明确的进度交接时优先用 handoffs，先安排互相通信的成员。每组只写一次 sender 和 receiver 模板，先写两侧，再按合作关系尽早输出 links。每项 from 是一个或多个发件编号，to 是唯一收件编号。多个发件岗给同一收件岗需合并为一项。系统逐项同时派出收发双方，补入对应编号、交接对象和回执要求。原目标已经指定各编号职责时同侧可以共用模板，即使检查内容不同。不要重复列入其他数组。',
      '原目标已逐个编号的同类独立只读岗可用 batches，共用一份说明，ids 放末尾。其余分工使用明确的独立指令。需要上游结果、写入、交接关系重叠或其他个别分工用 tasks。只为真实前置条件填 dependencies，可引用其他数组的编号。调研和验收选 read-only，共享目录修改选 inherit，独立写入可选 worktree（从 Git HEAD 开始，需审阅合回）。写入分开文件。',
      this.s.mode==='workspace-write'?'检查代码时，verifier 用 read-only，dependencies 列出需要检查的实现岗。依赖同一基线的一个或多个 worktree 时，可在独立快照中读取实际文件并联测，无需逐人配对。共享目录另查。普通跨工作树依赖只传报告。联合验收可同时依赖只读审计报告，但共享写入 inherit 必须分开验收。保持完整依赖，不得形成环路。不要手动合回。':'',
      'assignment 独立验收用 verifier，否则 worker。role 选对应形象。尊重用户指定的模型和推理强度，仅用可用 ID 和支持的档位，无档位填 null。',
      modelGuidance(this.s.models),
      '共用已知环境信息，不把目标兼容版本改成唯一允许的自测版本。部署前置条件与正式验收分开，避免每岗重复找解释器。复核实际实现时依赖对应实现岗，独立推导不能替代代码验收。',
      this.s.mode==='workspace-write'?'未指定时，即使只改少量代码或测试，也优先选擅长使用工具的编程模型，使用可用的中等或以上推理强度。不要把代码写入当成简单的文字整理。':'',
      this.s.turnBudget?'剩余工蜂与回信轮数预算 '+(this.s.turnBudget-this.s.turnsUsed):'',
      '默认模型 '+this.defaultModel(),'当前模式 '+this.s.mode,'可用模型 '+JSON.stringify(this.s.models.map(m=>({model:m.id,label:m.label,efforts:m.efforts||[],defaultEffort:m.defaultEffort}))),'用户目标 '+this.s.goal
    ].join('\n');
    const help=this.s.independent?'':t.helperFor?'只读增援，直接交付结果，不要继续请求增援。':
      '若在执行中发现确实需要额外的独立只读复核，先完成本项，在最终答复末尾另起一行写“@coordinator 请求增援 需要复核的具体事项”。不需要时不要写。';
    const writer=member=>member.workspace!=='read-only' && member.assignment!=='verifier' && !member.reviewOf && !member.helperFor;
    const writing=this.s.mode==='workspace-write' && writer(t);
    const shared=writing && this.s.tasks.some(peer=>peer!==t && writer(peer))
      ?'跨模块规则以用户要求和项目已有类型、接口为准。复用共同判定式和边界示例，避免各自推断。若一个值直接作为条件且没有其他约定，统一使用语言原生的条件语义，不自行改成与布尔常量严格相等。自测能区分两种解释的输入，并说明实际采用的判断。':'';
    const delivery=writing
      ?'本岗如需修改文件，用工具在当前工作目录内实际写入。交付前核对本岗文件差异（含新增文件），仅报告实际执行的检查和结果。没有改动时说明原因，未执行或受阻的工作标明未完成。':'';
    const outcome=t.reviewOf||t.checkKind?'':'若未交付，首行以 [环境受阻]、[部分完成]、[等待协助] 或 [执行失败] 开头，说明原因和缺口。成功时直接写结果。';
    const probe=t.browserProbe?'先在原权限内检查所需工具、临时目录、浏览器启动和必要输出位置。成功后单独发进度 [浏览器预检通过] 再继续本岗，环境不允许则立即按环境受阻交付。':'';
    return [outcome,probe,this.mailroom.roster(t),t.reviewOf||t.checkKind?'':help,delivery,shared,'总目标\n'+this.s.goal,'本项职责\n'+t.instruction,...t.dependencies.map(id=>{
      const d=this.s.tasks.find(n=>n.id===id);return '上游任务 '+d.title+(t.checkKind?' (id='+id+')':'')+' 的结果\n'+d.result+this.reviews.evidence(d);
    }),'上游成员通信记录\n'+this.mailroom.history(t.dependencies),reviewPrompt(t)].filter(Boolean).join('\n\n');
  }
  // Validate each record before exposing it. Only the final validation can
  // authorize dependent work or writes. In-flight task objects own the RPC state.
  // Normalize streaming and final plans identically so an early worker's
  // signature stays stable if the queen changes its review recommendation.
  routedPlan(plan){
    if(!this.s.routing?.needsReview||this.s.routing.selected!=='swarm')return plan;
    return {...plan,review:{needed:true,reason:'启动前已要求独立复核'}};
  }
  planTasks(plan,partial){
    const specs=expandPlan(plan,partial,this.s.goal);
    validatePlan(specs,partial);
    if(this.s.routing?.parallelBase&&!partial){
      verifyParallelBase(this.s);
      const writers=specs.filter(x=>x.assignment!=='verifier'&&x.workspace!=='read-only');
      const count=Math.min(writers.filter(x=>!x.dependencies.length).length,this.s.parallelLimit??Infinity,
        this.s.recoveryLimit??Infinity,this.dispatch.available());
      if(count<2||writers.some(x=>x.dependencies.length))
        throw Error('无法安全并行写入，开发岗需要独立输入，请改用单人开发并独立验收');
      if(specs.filter(x=>!this.early.has(x.id)).length>this.dispatch.available())
        throw Error('轮数不足以覆盖分工和复核，请精简计划或调整预算');
      for(const x of writers)x.workspace='worktree';
      this.s.routing.expectedWriters=count;
    }
    const prepared=specs.map(x=>{
      validateMemberId(x.id);
      const workspace=this.memberFields(x);
      const settings=this.memberSettings(x.model,x.effort);
      // Compare the assignment, not the runtime model/effort after a reroute.
      const signature=JSON.stringify([x.id,x.title,x.instruction,x.role,x.assignment,x.workspace,
        plan.review?.needed,plan.review?.reason,
        x.dependencies,settings.model,settings.effort]);
      const task=this.task({...x,workspace,...settings});
      if(plan.review&&x.assignment==='verifier'){
        if(x.workspace!=='read-only')throw Error('独立复核应使用只读工作区');
        if(partial&&!x.dependencies.length)task.checkKind='independent';
      }
      return {spec:x,signature,task};
    });
    if(!partial){
      const tasks=prepared.map(p=>p.task);
      this.reviews.bind(tasks,!!plan.review);
    }
    return prepared;
  }
  previewPlan(q){
    const draft=this.reader?.read(q.result);
    if(!draft||q.status!=='running'||this.planFault)return;
    let tasks;
    try{tasks=this.planTasks(this.routedPlan(draft),true);}
    catch{this.planFault=true;return;} // Fall back to full validation.
    if(!this.samePlan(tasks)){this.planFault=true;return;}
    let added=false;
    for(const {spec,task,signature} of tasks){
      if(this.early.has(task.id)||spec.dependencies.length||spec.workspace!=='read-only')continue;
      validatePlan([spec]);
      this.early.set(task.id,signature);
      q.streaming=true;
      this.s.tasks.push(task);
      this.log(task,task.instruction,'assign',q.id);
      added=true;
    }
    if(added){this.changed();this.tick();}
  }
  samePlan(tasks){
    return [...this.early].every(([id,sig])=>tasks.some(t=>t.spec.id===id&&t.signature===sig));
  }
  commitPlan(q){
    const plan=this.routedPlan(JSON.parse(q.result));
    if((this.s.planRepairLimit&&plan.review)||q.repair||this.s.routing?.needsReview){
      const specs=expandPlan(plan,false,this.s.goal,true);
      validatePlan(specs,true);
      assertCorrection(q.repair,plan,specs);
      for(const t of specs){
        validateMemberId(t.id);
        this.memberSettings(t.model,t.effort);
        if(t.assignment==='verifier'&&t.workspace!=='read-only')throw Error('独立复核应使用只读工作区');
      }
      const issues=planIssues(specs,plan.review,this.s.routing?.needsReview&&this.s.mode==='workspace-write');
      if(issues.length){
        const error=Error(issues.map(x=>x.join(' ')).join('；'));
        error.repair={issues,contracts:specs,affected:[...new Set(issues.map(x=>x[0]))],review:plan.review,previous:q.result};
        throw error;
      }
    }
    const tasks=this.planTasks(plan,false);
    if(!this.samePlan(tasks))throw Error('最终计划与提前派出的只读任务不一致，未派发其余任务');
    const live=new Map(this.s.tasks.map(t=>[t.id,t]));
    this.s.tasks=tasks.map(({task})=>live.get(task.id)||task);
    if(this.s.routing?.expectedWriters)this.record(q,'activity','预计并发开发 '+this.s.routing.expectedWriters+' 岗 · 独立工作树');
    if(plan.review)q.review=plan.review;
    this.s.title=plan.title||this.s.goal.split('\n')[0];
    delete q.streaming;
    if(q.review)this.record(q,'activity',(q.review.needed?'独立复核 · ':'复核判断 · ')+q.review.reason);
    delete q.repair;
    this.log(q,'分工完成','done');
    for(const t of this.s.tasks)if(t.reportSources)this.log(t,'联合验收 · 代码 '+t.codeSources.join('、')+' · 参考报告 '+t.reportSources.join('、'));
    for(const t of this.s.tasks)if(!live.has(t.id))this.log(t,t.instruction,'assign',q.id);
    // Resolve against the complete roster. Queue all sends before routing final
    // answers (which deduplicate them) and before tick releases downstream work.
    this.mailroom.resolvePending();
    for(const t of live.values())if(t.status==='done')this.routeResult(t);
    this.early.clear();
    this.reader=null;
  }
  routeResult(t){
    this.mailroom.route(t,this.mailroom.finalText(t,t.result,t.turn),to=>this.mailroom.inbound(t,t.turn,to));
  }
  stopPending(){
    const q=this.s.planner;
    if(!q?.streaming||!['failed','stopped'].includes(q.status))return;
    this.mailroom.resolvePending();
    for(const t of this.s.tasks)if(t.status==='queued'){
      t.status='stopped';t.error='蜂后分工未完成，未启动该任务';
      this.log(t,t.error,'stopped');
    }
  }
  resetPartial(){
    if(this.s.tasks.some(t=>this.busy(t)))throw Error('请等已启动的只读成员结束或先停止它们');
    for(const t of this.s.tasks){
      this.mailroom.threads.delete(t.thread);
      this.record(t,'removed','重新规划，旧结果保留在历史记录');
    }
    for(const m of this.s.messages)if(m.to!=='@plan'||m.from!=='@user')m.status='superseded';
    this.s.tasks=[];
    delete this.s.planner.streaming;
  }
  replayStart(t){
    const buffer=this.earlyNotices.get(t);
    if(!buffer)return;
    this.earlyNotices.delete(t);
    this.mailroom.resolvePending();
    for(const [method,p] of buffer.get(t.turn)||[])this.notice(method,p);
    this.checkpoint();
  }
  // Either the RPC response or turn/started can be the first confirmation.
  // Record a real snapshot handoff once, before any buffered activity is replayed.
  confirmStart(t,id){
    if(t.status!=='starting'||!id)return;
    t.turn=id;t.status='running';
    this.mailroom.markReady(t);
    if(t.reviewOf||t.checkKind==='combined')this.reviews.sent(t);
  }
  startThread(t,cwd,model,developerInstructions) {
    const sandbox=t===this.s.planner||t.workspace==='read-only'?'read-only':this.s.mode;
    // Login profiles can reorder the PATH supplied by this hive's launcher.
    return this.api.call('thread/start',{cwd,model,sandbox,approvalPolicy:'never',ephemeral:true,
      config:{allow_login_shell:false},developerInstructions});
  }
  correctPlan(q,error){
    const s=this.s,repair=error.repair;
    if(!repair||!s.planRepairLimit||s.paused||s.connection!=='ready'||s.cooldownUntil>Date.now()||
       this.dispatch.available()<=0||!q.thread||q.status!=='done')return false;
    const history=q.corrections??=[];
    const key=JSON.stringify(repair.issues.map(x=>JSON.stringify(x)).sort());
    if(history.length>=Math.min(2,s.planRepairLimit)||history.some(x=>x.key===key))return false;
    if([...this.early].some(([id])=>!repair.contracts.some(t=>t.id===id)))return false;
    q.repair=repair;
    history.push({key,issues:repair.issues,turn:q.turn,at:Date.now(),retained:this.early.size});
    s.turnsUsed++;
    this.log(q,'规划纠错 '+history.length+'/'+s.planRepairLimit+' · 保留 '+this.early.size+' 项 · '+error.message);
    void this.launch(q);
    return true;
  }
  async launch(t) {
    delete t.browserReady;
    this.earlyNotices.delete(t);this.commentary.delete(t);
    this.startedTurns.delete(t.id);
    t.lastActivityAt=Date.now();t.stalled=false;t.status='starting';t.error='';t.result='';t.thread=null;t.turn=null;
    this.log(t,'正在连接 Codex');this.changed();
    try {
      const planner=t===this.s.planner;
      if(planner){if(!t.repair)this.early.clear();this.planFault=!!t.repair;this.reader=null;this.planItem=null;}
      const cwd=taskCwd(this.s,t);
      if(t.workspace==='worktree'&&!t.worktree&&(this.s.tasks.some(x=>x.reviewOf===t.id)||this.reviews.jointChecks(t).length))
        throw Error('快照验收需要已提交的 Git 仓库，未启用共享写入');
      if(t.repair||t.localRepair||t.worktree||t.reviewOf||t.checkKind||this.s.turnBudget)this.checkpoint();
      const r=await this.startThread(t,cwd,t.model,
        '只执行分配给你的任务。由面板安排并行工作，不再派生子代理。请用最后一条消息交付完整结果给下游任务。');
      t.thread=r.thread.id;t.mailThread=null;this.mailroom.threads.add(t.thread);t.effectiveModel=r.model;
      t.effort=this.effort(r.model||t.model,t.effort,t.model);
      const phase=this.s.independent?(t.phase?(t.snapshot.round?'recheck':'check')+'-'+t.phase:
        t.reworkCount?'repair':'development'):planner&&t.corrections?.length?'planning-repair':null;
      this.usage.start(t.thread,t.id,r.model||t.model,phase);
      const start=await this.api.call('turn/start',{threadId:t.thread,...(t.effort?{effort:t.effort}:{}),input:textInput(this.prompt(t)),...(planner?{outputSchema:planSchema}:{})});
      if(t.status==='starting'&&t.thread===r.thread.id){
        this.confirmStart(t,start.turn.id);
        this.replayStart(t);this.changed();this.tick();
      }
    } catch(e){
      if(t.status!=='starting')return;
      this.dispatch.throttle(e);t.stalled=false;t.status='failed';t.error=e.message;
      this.log(t,e.message,'failed');this.earlyNotices.delete(t);this.mailroom.resolvePending();
      this.changed();this.checkpoint();queueMicrotask(()=>this.tick());
    }
  }
  tick(){
    if(this.s.paused || this.s.connection!=='ready')return;
    if(this.s.planner?.streaming){
      if(this.s.planner.status!=='running'||this.planFault)return;
      this.mailroom.dispatchEarly(this.early);
    }else this.mailroom.dispatch();
    if(!this.s.planner?.streaming)this.reviews.advance();
    const waits=new Map(this.s.tasks.map(t=>[t.id,new Set([...t.dependencies,...this.reviews.holds(t)])]));
    const byId=new Map(this.s.tasks.map(t=>[t.id,t]));
    const verified=new Set();
    for(const t of this.dispatch.launchOrder()){
      if(t.status!=='queued')continue;
      const ready=!this.reviews.holds(t).length&&t.dependencies.every(id=>deliveryReady(byId.get(id)))&&
        !this.busySources(t,byId).length;
      const blockers=new Set();
      if(ready)this.mailroom.pendingFor(t,waits,blockers);
      const waitingMail=[...blockers];
      if(!t.waitingMail || waitingMail.length!==t.waitingMail.length || waitingMail.some((id,i)=>t.waitingMail[i]!==id)){
        t.waitingMail=waitingMail;this.changed();
      }
      if(!ready||blockers.size||this.dispatch.remaining(t)<=0||!this.reviews.current(t,verified))continue;
      if(t.reviewOf||t.checkKind){
        // Snapshot preparation is local and synchronous. A failed export
        // should block the group without purchasing a model turn.
        if(this.dispatch.reason(t))continue;
        try{this.reviews.prepare(t);}
        catch(e){
          t.status='failed';t.error=e.message;
          t.verdict={kind:'blocked',reason:t.error,turn:t.turn,execution:'notStarted'};
          this.log(t,t.error,'reviewBlocked');
          const w=this.reviews.source(t);
          if(w)this.reviews.block(w,t.error,w.acceptance?.revision);
          this.changed();this.checkpoint();continue;
        }
      }
      if(browserTask(t)&&!this.dispatch.reason(t)){
        const peers=this.s.tasks.filter(n=>n!==t&&browserTask(n)&&n.workspace===t.workspace);
        // During streaming the first member may already have failed before
        // the rest of the roster exists. Only block newly assigned peers.
        const blocked=peers.find(n=>n.probeBlocked&&n.status==='failed');
        if(blocked&&t.browserProbe===undefined){
          skipBrowserPeer(this,t,blocked);this.changed();this.checkpoint();continue;
        }
        const probe=peers.find(n=>n.browserProbe&&active(n));
        if(probe&&!probe.browserReady)continue;
        t.browserProbe=!probe&&(!!this.s.planner?.streaming||peers.some(n=>n.status==='queued'))&&!peers.some(n=>n.browserReady&&n.status==='done');
      }
      if(this.dispatch.reserve(t))void this.launch(t);
    }
  }
  notice(method,p) {
    if(p.turnId&&p.turn?.id&&p.turnId!==p.turn.id)return;
    if(method==='thread/tokenUsage/updated'||method==='model/rerouted'){
      this.usage.notice(method,p);
      if(method==='thread/tokenUsage/updated')return;
    }
    if(method==='error'&&p.error)this.dispatch.throttle(p.error);
    if(this.mailroom.notice(method,p))return;
    const t=this.all().find(x=>x.thread && x.thread===p.threadId);
    if(!t||!active(t))return;
    const id=p.turnId||p.turn?.id;
    if(id&&t.turn&&id!==t.turn)return;
    // Notifications can precede both the RPC response and turn/started.
    // An event's ID alone must never authorize a delivery or complete a task.
    if(t.status==='starting'&&!t.turn&&id&&(method.startsWith('item/')||method==='turn/completed')){
      let buffer=this.earlyNotices.get(t);
      if(!buffer)this.earlyNotices.set(t,buffer=new Map());
      if(!buffer.has(id))buffer.set(id,[]);
      buffer.get(id).push([method,p]);
      if(t!==this.s.planner&&method==='item/completed'&&p.item?.type==='agentMessage')
        this.mailroom.progress(t,p.item.text,id,null,true);
      return;
    }
    if(t.reviewOf||t.checkKind)this.reviews.observe(t,method,p);
    if(t===this.s.planner&&this.planItem){
      const id=method==='item/agentMessage/delta'?p.itemId:
        method==='item/completed'&&p.item?.type==='agentMessage'?p.item.id:null;
      if(id&&id!==this.planItem)return;
    }
    if(method==='turn/started'||method.startsWith('item/')||method.endsWith('/delta')){t.lastActivityAt=Date.now();t.stalled=false;this.changed();}
    if(method==='turn/started'){
      if(this.startedTurns.get(t.id)===p.turn.id)return;
      this.startedTurns.set(t.id,p.turn.id);
      this.confirmStart(t,p.turn.id);
      this.log(t,'开始执行','start');
      for(const id of t.dependencies)if(id!==t.reviewOf)this.record(t,'handoff','接收上游结果',id);
      this.replayStart(t);this.tick();
    }
    else if(method==='model/rerouted'){t.effectiveModel=p.toModel||t.effectiveModel;this.log(t,'实际模型 '+t.effectiveModel);}
    else if(method==='item/agentMessage/delta'){
      t.result+=p.delta;
      if(t===this.s.planner&&this.reader)this.previewPlan(t);
    }
    else if(method==='item/completed' && p.item.type==='agentMessage'){
      // A replaced draft is no longer evidence for new deliveries. Reconcile it
      // against the launched assignments only when this planner turn finishes.
      if(t===this.s.planner&&t.streaming&&p.item.text&&!p.item.text.startsWith(t.result))this.planFault=true;
      t.result=p.item.text || t.result;
      if(p.item.phase)(p.item.phase==='commentary'?this.commentary.add(t):this.commentary.delete(t));
      const q=this.s.planner;
      if(t.browserProbe&&p.item.phase==='commentary'&&t.result.trim()==='[浏览器预检通过]'){
        t.browserReady=true;this.tick();
      }
      if(t!==q)this.mailroom.progress(t,t.result,t.turn,null,!!q?.streaming);
    }
    else if(method==='item/started'){
      if(p.item.type==='agentMessage'){
        t.result='';
        if(p.item.phase==='commentary')this.commentary.add(t);else this.commentary.delete(t);
        if(t===this.s.planner){
          if(t.streaming)this.planFault=true;
          this.planItem=p.item.id;
          this.reader=p.item.phase==='final_answer'?new PlanReader():null;
        }
      }
      else if(!['reasoning','userMessage'].includes(p.item.type))this.log(t,p.item.type==='commandExecution'?'执行命令':p.item.type);
    } else if(method==='turn/completed') {
      const stopping=t.status==='stopping';
      t.stalled=false;t.status=({completed:'done',interrupted:'stopped'})[p.turn.status] || 'failed';
      if(stopping&&t===this.s.planner)t.status='stopped';
      if(p.turn.error)this.dispatch.throttle(p.turn.error);
      if(t.status==='done'&&t!==this.s.planner)this.dispatch.success();
      t.error=p.turn.error?.message || '';
      if(t.reviewOf||t.checkKind)this.reviews.finish(t,p.turn,stopping);
      // Report the gate as soon as the first version is submitted, even when
      // pause or budget keeps every verifier from starting this tick.
      if(t.status==='done'&&t.worktree&&!t.acceptance&&this.reviews.group(t).length)
        t.acceptance={stage:'checking'};
      if(t.localRepair){
        if(t.status==='done'&&(!t.result.trim()||t.localRepair.previous===t.result||this.commentary.has(t))){
          t.status='failed';t.error='小修没有交付新的完整答案，保留上次结果';
        }
        if(t.status==='done')delete t.localRepair;
        else t.result=t.localRepair.previous;
      }
      const hasAnswer=!!t.result.trim()&&!this.commentary.has(t);
      if(t!==this.s.planner)t.result=this.mailroom.receipts(t,t.thread,t.turn,t.result,this.commentary.has(t));
      if(t!==this.s.planner&&t.status==='done'&&!t.reviewOf&&!t.checkKind&&!t.phase){
        const reason=!hasAnswer?'缺少最终交付':incomplete(t.result);
        if(reason){
          t.status='failed';t.error=reason+' · '+t.result.trim().slice(0,180);
          if(t.browserProbe&&!t.browserReady&&reason==='环境受阻'){
            t.probeBlocked=true;
            for(const peer of this.s.tasks){
              if(peer.status!=='queued'||peer.workspace!==t.workspace||!browserTask(peer))continue;
              skipBrowserPeer(this,peer,t);
            }
          }
        }else if(t.browserProbe)t.browserReady=true;
      }
      if(t!==this.s.planner)this.log(t,t.status==='done'?(t.result.trim()||'已完成'):(t.error||'已停止'),t.status);
      this.mailroom.endTurn(t,t.turn,p.turn.status);
      // A worktree reviewer may send feedback even when the gate remains closed.
      // A delta-only transport can finish a worker before the roster is complete.
      if(t!==this.s.planner && t.status==='done'&&this.s.planner?.streaming)
        this.mailroom.queueProgress(t,t.result,t.turn,null,true);
      // A handoff after a letter injected into this turn continues that letter's chain.
      if(t!==this.s.planner && t.status==='done'&&!this.s.planner?.streaming)this.routeResult(t);
      if(t===this.s.planner && t.status==='done'){
        try {
          this.commitPlan(t);
        } catch(e){
          if(!stopping&&this.correctPlan(t,e))return;
          t.status='failed';t.error='拆分结果无效：'+e.message;
          if(t.corrections?.length)t.error+='（已纠错 '+t.corrections.length+' 次，不再自动重试）';
          this.log(t,t.error,'failed');
        }
      }
      if(t===this.s.planner && (stopping||p.turn.status!=='completed'))this.log(t,t.error||'已停止',t.status);
      this.stopPending();
      this.reviews.interrupted(t);
      this.checkpoint();
      this.tick();
    } else return;
    this.changed();
  }
  // The queen can approve one bounded, read-only review for a completed branch.
  addReview(m,reply){
    const source=this.s.tasks.find(t=>t.id===m.from);
    if(!source||source.status!=='done'||source.helperFor||m.sourceTurn||
       !/^@coordinator\s+请求增援\s+\S/.test(m.body))return;
    const request=/^增援[ \t]+([^\r\n]{1,500})$/u.exec(reply)?.[1]?.trim();
    if(!request||source.reviewAssigned)return;
    if(this.s.tasks.length>=maxTasks){
      this.log(source,'已到成员上限，未能安排增援','mailLimited');return;
    }
    let n=1;
    while(this.s.tasks.some(t=>t.id==='review-'+n)||this.s.removedIds?.includes('review-'+n))n++;
    const helper=this.task({id:'review-'+n,title:'增援 · '+source.title.slice(0,12),
      instruction:request,role:'verifier',assignment:'verifier',workspace:'read-only',
      helperFor:source.id,dependencies:[source.id],model:source.model,effort:source.effort});
    helper.reviewOf=this.reviews.binding(helper,[source]).reviewOf;
    if(helper.reviewOf){
      if(!source.worktree||this.reviews.consumed(source)||source.acceptance?.stage==='applied'){
        this.log(source,'当前工作树无法追加验收','mailLimited');return;
      }
    }
    source.reviewAssigned=helper.id;
    for(const t of this.s.tasks){
      // Joint dependencies name ordered Git inputs. holds() already waits for this helper.
      if(t.status==='queued'&&t.checkKind!=='combined'&&t.reviewOf!==source.id&&t.dependencies.includes(source.id)){
        t.dependencies=[...t.dependencies,helper.id];
        this.log(t,'等待增援复核结果','edit');
      }
    }
    this.s.tasks.push(helper);this.reviews.reopen(helper);this.log(helper,request,'assign','@plan');
  }
  async action(a){
    if(a.op==='limits'){
      const {parallelLimit=this.s.parallelLimit,turnBudget=this.s.turnBudget}=a;
      validateLimits(parallelLimit,turnBudget);
      this.s.maxReworks=checkReworks(a.maxReworks===undefined?this.s.maxReworks:a.maxReworks);
      this.s.parallelLimit=parallelLimit??null;
      this.s.turnBudget=turnBudget??null;
      this.changed();this.checkpoint();this.tick();return;
    }
    if(this.s.independent){
      const member=this.s.tasks.find(x=>x.id===a.id);
      if(['add','add_batch','edit','remove'].includes(a.op)||a.id==='@plan'||
         member?.phase&&['steer','followup','mail_model'].includes(a.op))
        throw Error('独立验收分工固定，验收员不接收外部上下文');
    }
    if(a.op==='begin')return this.begin(a.goal,a.chatProfile);
    if(a.op==='pause'){delete this.s.pausedBeforeClose;this.s.paused=!!a.value;this.changed();this.tick();return;}
    if(a.op==='add' || a.op==='add_batch'){
      if(this.s.planner?.status!=='done')throw Error('请等任务拆分完成');
      const used=new Set([...this.s.tasks.map(t=>t.id),...(this.s.removedIds||[])]);
      let specs;
      if(a.op==='add_batch'){
        validateMemberId(a.prefix);
        if(a.goals!=null && a.count!=null)throw Error('请选择多行子目标或数量');
        const goals=typeof a.goals==='string'?a.goals.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):a.goals;
        if(goals!=null && (!Array.isArray(goals)||goals.some(g=>typeof g!=='string'||!g.trim())))
          throw Error('子目标须为非空文本');
        const count=goals?.length??a.count;
        if(!Number.isSafeInteger(count)||count<1||this.s.tasks.length+count>maxTasks)
          throw Error('分片数量须为正整数，成员总数最多 '+maxTasks+' 个');
        specs=Array.from({length:count},(_,i)=>{
          const id=a.prefix+'-'+(i+1), part='分片 '+(i+1)+'/'+count;
          return {id,title:goals?.[i]?.trim()||id,instruction:goals?.[i]?.trim()||[a.instruction||this.s.goal,part].join('\n')};
        });
      }else{
        let id=a.id;
        if(id==null||id===''){
          let n=1;while(used.has('bee-'+n))n++;
          id='bee-'+n;
        }
        specs=[{id,title:a.title,instruction:a.instruction}];
      }
      const additions=specs.map(spec=>{
        validateMemberId(spec.id);
        if(used.has(spec.id))throw Error('成员编号已使用：'+spec.id);
        return this.task({...spec,workspace:this.memberFields(a),assignment:a.assignment||'worker',
          role:a.role||'worker',dependencies:a.dependencies||[],...this.memberSettings(a.model,a.effort)});
      });
      const previous=this.s.tasks, next=[...previous,...additions];
      validatePlan(next);
      for(const task of additions){
        task.reviewOf=this.reviews.binding(task,next).reviewOf;this.reviews.checkBinding(task);
      }
      // Stage reopened approvals on copies. Keep live task identities for in-flight work.
      const before={...this.s},length=this.s.timeline.length;
      const sources=new Set(additions.map(t=>t.reviewOf).filter(Boolean));
      try{
        this.thawIdle();
        this.s.tasks=next.map(t=>sources.has(t.id)?{...t}:t);
        for(const task of additions){
          this.reviews.reopen(task);this.log(task,task.instruction,'assign','@plan');
        }
        this.checkpoint();
      }catch(error){
        Object.assign(this.s,before);this.s.timeline.length=length;throw error;
      }
      this.s.tasks.forEach((t,i)=>{if(t!==next[i])Object.assign(next[i],t);});
      this.s.tasks=next;
      this.changed();this.tick();return;
    }
    const t=this.all().find(t=>t.id===a.id);
    if(!t)throw Error('找不到任务');
    if(this.s.planner?.streaming&&t!==this.s.planner&&!['stop','steer'].includes(a.op))throw Error('请等蜂后完成分工');
    if(a.op==='recheck')return this.reviews.recheck(t,a.revision);
    if(a.op==='followup')return this.mailroom.followup(t,a.text);
    if(a.op==='stop_mail')return this.mailroom.stop(t);
    if(a.op==='mail_model'){
      if(t.status!=='done')throw Error('仅已完成成员可切换回信模型');
      if(!a.model?.trim())throw Error('请选择回信模型');
      t.mailModel=this.model(a.model);this.log(t,'后续回信模型 '+t.mailModel,'edit');this.changed();return;
    }
    if(['worktree_diff','worktree_apply','worktree_discard','remove'].includes(a.op)){
      if(a.op==='worktree_diff'){
        const review=worktreeDiff(this.s,t);
        if(!this.busy(t)){
          t.worktree.pendingFiles=review.files.length;
          this.reviews.stillApplied(t,review.files.length);this.changed();
        }
        if(t.acceptance?.stage==='passed'&&t.acceptance.revision!==review.revision)
          this.reviews.block(t,'验收版本已变化，请重新验收',t.acceptance.revision);
        return {...review,canApply:this.reviews.permits(t,review.revision)};
      }
      if(this.busy(t))throw Error('成员正在执行任务或处理来信');
      if(a.op==='remove'){
        if(t===this.s.planner)throw Error('协调者不可移除');
        if(t.checkKind&&t.dependencies.some(id=>{
          const source=this.s.tasks.find(x=>x.id===id);
          return source&&!source.worktreeDiscarded&&!(source.worktree?.appliedTree&&source.worktree.pendingFiles===0);
        }))throw Error('请保留关联交付的独立复核记录');
        const writer=t.reviewOf&&this.reviews.source(t);
        if(writer?.worktree&&(this.busy(writer)||!this.reviews.stillApplied(writer)))
          throw Error('请先完成验收并处理工作树，再移除验收成员');
        if(this.s.tasks.some(other=>other.dependencies.includes(t.id)))throw Error('仍有任务依赖此成员');
        if(t.worktree)this.resetWorkspace(t,false);
        for(const m of this.s.messages)if(m.to===t.id&&m.status==='queued'){
          m.status='failed';m.error='收件成员已移除';m.ended=Date.now();this.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
        }
        this.record(t,'removed','已移除成员');(this.s.removedIds??=[]).push(t.id);
        this.s.tasks=this.s.tasks.filter(other=>other!==t);
      }else if(a.op==='worktree_apply'){
        if(this.dispatch.writer())throw Error('请等共享目录写入完成再合回');
        if(!this.reviews.permits(t,a.revision))throw Error('当前改动尚未验收通过，请先完成复验');
        try{applyWorktree(this.s,t,a.revision);}
        catch(e){
          if(e.code==='REVISION_CHANGED'&&t.acceptance?.stage==='passed')
            this.reviews.block(t,'验收版本已变化，请重新验收',t.acceptance.revision);
          throw e;
        }
        if(t.acceptance)t.acceptance.stage='applied';
        this.record(t,'workspace','改动已合回主工作区');
      }else{
        if([...this.reviews.group(t),...this.reviews.jointChecks(t)].some(x=>this.busy(x)))throw Error('请先停止正在验收的成员');
        this.resetWorkspace(t,true);
        delete t.acceptance;t.worktreeDiscarded=true;
        this.reviews.stopQueued(t,'工作树已丢弃');
        this.mailroom.expireDiscarded();
        this.record(t,'workspace','已丢弃工作树，本次交付已作废');
      }
      this.changed();this.checkpoint();this.tick();return;
    }
    if(a.op==='edit' && t.status==='queued'){
      if(!a.instruction?.trim())throw Error('任务要求不能为空');
      const model=this.model(a.model||t.model);
      const settings=this.memberSettings(model,a.effort===undefined?this.effort(model,t.effort):a.effort);
      const deps=a.dependencies??t.dependencies;
      validatePlan(this.s.tasks.map(x=>x===t?{...x,dependencies:deps}:x));
      const workspace=a.workspace??t.workspace??'inherit';
      if(t.worktree && workspace!==t.workspace)throw Error('请先处理已有工作树');
      const edit={...t,workspace:this.memberFields({...a,workspace}),instruction:a.instruction,...settings,
        assignment:a.assignment||t.assignment||(t.role==='verifier'?'verifier':'worker'),role:a.role||t.role,dependencies:deps};
      const updated=this.s.tasks.map(x=>x===t?edit:x);
      this.reviews.checkEdit(t,edit);
      const links=updated.map(x=>this.reviews.binding(x,updated).reviewOf);
      const link=links[updated.indexOf(edit)];
      if(t.reviewOf!==link){
        if(t.reviewOf)throw Error('已派工的验收不能脱离原工作树');
        this.reviews.checkBinding({...edit,reviewOf:link});
      }
      Object.assign(t,edit);
      this.s.tasks.forEach((x,i)=>{if(x.status==='queued')x.reviewOf=links[i];});
      this.reviews.reopen(t);this.log(t,t.instruction,'edit');this.changed();this.tick();return;
    }
    if(a.op==='steer' && a.text?.trim()){
      const active=this.mailroom.activeTurn(t);
      if(!active || (a.turn && a.turn!==active.turn))throw Error('这一轮已经结束，请检查成员状态');
      await this.api.call('turn/steer',{threadId:active.thread,expectedTurnId:active.turn,input:textInput(a.text.trim())});
      this.log(t,'你 → '+t.title+' · '+a.text.trim(),'userMessage');this.changed();return;
    }
    if(a.op==='stop' && t.status==='queued'){delete t.recheckReserved;t.status='stopped';this.log(t,'已停止','stopped');this.changed();this.tick();return;}
    if(a.op==='stop' && t.status==='running'){
      t.status='stopping';this.log(t,'正在停止','stopping');this.changed();
      try{await this.api.call('turn/interrupt',{threadId:t.thread,turnId:t.turn});}
      catch(e){if(t.status==='stopping')t.status='running';this.changed();throw e;}
      return;
    }
    if(a.op==='retry' && ['failed','stopped','done'].includes(t.status)){
      if(t===this.s.planner && this.s.tasks.length&&!t.streaming)throw Error('已有执行计划');
      if(t.reviewOf)this.reviews.checkBinding(t);
      // Recompute against live state, including RPCs not visible in a saved panel.
      const impact=retryImpact(this.s.tasks,t,this.s.messages);
      if(!impact)throw Error('任务编号或依赖关系无法核对');
      const {reset,running,involved,delivering,superseded}=impact;
      if(running.length)throw Error('请先停止正在使用旧结果的下游任务');
      if(delivering||[...this.mailroom.jobs.values()].some(j=>involved(j.m))||
         [...this.mailroom.injections.values()].some(involved))
        throw Error('请等相关成员处理完当前留言');
      const model=this.model(a.model||t.model);
      const settings=this.memberSettings(model,a.effort===undefined?this.effort(model,t.effort):a.effort);
      if(t===this.s.planner&&t.streaming)this.resetPartial();
      const isolated=reset.filter(x=>x.worktree);
      for(const x of isolated)requireClean(this.s,x);
      const snapshots=isolated.map(x=>({task:x,tree:x.worktree}));
      try{
        for(const x of isolated)this.resetWorkspace(x,false);
      }catch(error){
        for(const {task,tree} of snapshots)if(!task.worktree)restoreCleanWorkspace(this.s,task,tree);
        this.checkpoint();throw error;
      }
      if(t===this.s.planner){
        delete t.repair;delete t.corrections;
        const prior=this.s.queenSettings||{};
        this.s.queenSettings={...settings,
          modelSource:model===t.model?(prior.modelSource||'default'):'manual',
          effortSource:a.effort==='' || a.effort===null?'default':settings.effort===t.effort?(prior.effortSource||'default'):'manual'};
        Object.assign(t,this.s.queenSettings);
      }else Object.assign(t,settings);
      for(const m of superseded)m.status='superseded';
      this.thawIdle();
      for(const x of reset){
        this.resetTurn(x);
        delete x.acceptance;delete x.worktreeDiscarded;delete x.mailModel;
        this.log(x,'已重新排队','retry');
      }
      this.reviews.reopen(t);
      if(t===this.s.planner)await this.launch(t);
      else {this.changed();this.tick();}return;
    }
    throw Error('当前状态无法执行此操作');
  }
}
