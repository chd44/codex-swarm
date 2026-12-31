import fs from 'node:fs';
import {backend,needWriteSupport} from './isolation.mjs';
import {propose,result as caseResult,execute as runCase,verifyCases,reviewReplacement,confirmReplacement} from './cases.mjs';
import {bindMaterials,excerpts,findings} from './materials.mjs';
import {applyGuard,runGuard,checkGuard,pinChecks} from './guard.mjs';
import {resume} from './resume.mjs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {validateLimits,validateCoverage,requirementsFor,checkCoverage,validateReview,observeCheck} from './gates.mjs';
import {dependencyOrder} from './retry.js';
import {Mailroom} from './messages.mjs';
import {summarizeUsage,observeUsage} from './usage.mjs';
import {taskCwd,worktreeDiff,jointSnapshot,snapshotCwd,applyWorktree,verifyStorageTree,discardStorageTree,verifyParallelBase,requireClean,rejectedTree,discardWorktree} from './worktrees.mjs';
import {identity} from './core-identity.mjs';
function validateMemberId(id){
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id)||['all','coordinator'].includes(id))
    throw Error('成员编号只能包含英文、数字、下划线和连字符；all 和 coordinator 为保留名称');
}
export function validatePlan(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length>20) throw Error('任务数量须为 1–20 项');
  const ids=new Set(tasks.map(t=>t.id));
  if(ids.size!==tasks.length) throw Error('任务编号重复');
  for(const t of tasks) {
    if(typeof t.id!=='string'||!t.id.trim()||typeof t.title!=='string'||!t.title.trim()||typeof t.instruction!=='string'||!t.instruction.trim()||!Array.isArray(t.dependencies)) throw Error('任务缺少编号、标题、要求或依赖');
    if(new Set(t.dependencies).size!==t.dependencies.length)throw Error("重复的依赖");
    if(t.dependencies.some(d=>!ids.has(d))) throw Error('依赖指向不存在的任务');
  }
  if(!dependencyOrder(tasks)) throw Error('任务依赖形成循环');
}

const live=t=>['starting','running','stopping'].includes(t.status);
const stamp=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const strictText=x=>typeof x==='string'&&x.trim().length>0&&x.length<=32000;
const unique=t=>t.assignment==='verifier';
const operations=new Set(['join','send','ack','propose','case_result','deliver','pause','add','review_log',
  'list','resume_preview','resume_fresh','stop','reject','assign','recheck','prune_preview','prune',
  'discard_worktree_preview','discard_worktree','review_replacement','confirm_replacement','run_case','guard','diff','accept','apply','continue','rework','followup']);
function reviewView(t){
  if(!unique(t))return undefined;
  const stage=t.probe?.invalid&&t.status==='done'&&t.decision?.kind==='pass'?'blocked':
    ({pass:'passed',return:'returned',blocked:'blocked'})[t.decision?.kind]||
    (t.status==='failed'?'blocked':t.status==='stopped'?'stopped':null);
  return {stage,execution:t.status,ready:t.status==='done'&&stage==='passed'};
}
function normalize(t,write){
  validateMemberId(t.id);
  const allowed=['id','title','instruction','dependencies','assignment','workspace','model','effort','checks','counterexamples'];
  if(Object.keys(t).some(k=>!allowed.includes(k)))throw Error('未接入的岗位字段，拒绝忽略');
  if(t.effort&&!['low','medium','high','xhigh','max','ultra'].includes(t.effort))throw Error('推理设置无效');
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(t.id))throw Error('请使用可作原生工蜂名称的小写编号');
  const {id,title,instruction,dependencies,workspace='read-only',assignment='worker',model,effort}=t;
  if(!['worker','verifier'].includes(assignment))throw Error('未知成员职责');
  if(workspace!=='read-only'&&!(write&&workspace==='worktree'&&assignment==='worker'))
    throw Error('未授权工作区或共享写入');
  if(assignment==='verifier'&&!dependencies.length)throw Error('复核需要明确的上游');
  if(t.counterexamples!==undefined&&(typeof t.counterexamples!=='boolean'||assignment!=='verifier'||!t.checks?.length))
    throw Error('反例需要有固定检查的独立验收岗');
  return {id,title,instruction,dependencies,assignment,workspace,model,effort,checks:t.checks,counterexamples:t.counterexamples,
    checkKind:assignment==='verifier'?'independent':undefined,
    role:assignment==='verifier'?'verifier':workspace==='worktree'?'builder':'scout',
    status:'queued',round:0,result:'',events:[],usage:{},turns:[],seen:[]};
}
function validateRoster(tasks){
  validatePlan(tasks);
  const byId=new Map(tasks.map(t=>[t.id,t]));
  function needsAppliedWriter(t){
    const pending=new Set(t.dependencies);
    for(const id of pending){
      const upstream=byId.get(id);
      if(upstream.workspace==='worktree')return true;
      // Reviewers see snapshots before application. Ordinary readers see applied files.
      if(!unique(upstream))for(const dep of upstream.dependencies)pending.add(dep);
    }
    return false;
  }
  for(const t of tasks){
    validateReview(t,tasks);
    // All writers start from one clean commit. Applied files are not part of that commit.
    if(t.workspace==='worktree'&&needsAppliedWriter(t))
      throw Error('独立工作树不能依赖另一写入岗，请在合回并提交新基线后另建计划');
    if(unique(t)&&t.dependencies.some(id=>unique(tasks.find(x=>x.id===id))))throw Error('不允许复核岗互相背书');
    if(t.workspace==='worktree'&&!tasks.some(r=>unique(r)&&r.dependencies.includes(t.id)))
      throw Error('开发岗必须有独立复核');
  }
}
export class Swarm {
  static create(spec){
    if(!spec.owner||!strictText(spec.goal))throw Error('必须绑定蜂后及任务');
    const fields=new Set(['owner','goal','cwd','runDir','tasks','maxReworks','turnBudget','parallelLimit','routing','write','requirements','materials']);
    if(Object.keys(spec).some(k=>!fields.has(k)))throw Error('不支持旧授权、邮件约束或未知字段，禁止忽略');
    validateLimits(spec.parallelLimit,spec.turnBudget);
    validatePlan(spec.tasks);
    const tasks=spec.tasks.map(t=>normalize(t,spec.write));
    validateRoster(tasks);
    validateCoverage(spec.requirements,tasks);
    const isolation=spec.write?needWriteSupport():undefined;
    const materials=bindMaterials(spec,tasks);
    const {goal,cwd,runDir,owner,requirements=[],turnBudget,parallelLimit,routing}=spec;
    const s={goal,title:goal.split('\n')[0],cwd,runDir,owner,native:3,runtime:identity,swarmVersion:identity.version,
      isolation,mode:spec.write?'workspace-write':'read-only',connection:'ready',viewOnly:true,version:1,
      requirements,materials,tasks,timeline:[],messages:[],paused:false,turnsUsed:0,
      parallelLimit,turnBudget,routing,maxReworks:spec.maxReworks??2,models:[],approvals:[],planner:null};
    if(!Number.isSafeInteger(s.maxReworks)||s.maxReworks<0)throw Error('返工限制无效');
    if(spec.routing?.needsReview&&!tasks.some(unique))throw Error('明确要求独立复核但未提供复核员');
    return s;
  }
  constructor(api,state){
    if(state?.native!==3||state.runtime?.coreId!==identity.coreId)throw Error('停用旧执行器，请用原版本打开既有运行');
    if(state.mode==='workspace-write'||state.tasks.some(t=>t.workspace==='worktree'||t.worktree||t.snapshot)){
      if(!backend||state.mode!=='workspace-write'||state.isolation!==backend)throw Error('写入记录与当前系统隔离方式不符');
    }
    this.s=state;
    this.mailroom=new Mailroom(this);
  }
  all(){return this.s.tasks;}
  task(id){
    const t=this.all().find(t=>t.id===id);
    if(!t)throw Error('找不到任务');
    return t;
  }
  record(t,kind,message,from=null,extra={}){
    const at=Date.now();
    const {id,title,role,status,assignment,model,effort,dependencies,round}=t;
    const agent={id,title,role,status,assignment,model,effort,dependencies,round,workspace:t.workspace,reviewView:reviewView(t),reviewStage:t.acceptance?.stage};
    if(unique(t)&&t.decision)agent.verdictKind=t.decision.kind;
    this.s.timeline.push({at,kind,message,from,agent,...extra});
    t.events.push({at,msg:message});
    if(t.events.length>100)t.events.shift();
    this.s.version++;
  }
  revision(t){
    if(t.applied){if(!t.pruned)verifyStorageTree(this.s,t);return t.applied;}
    return t.worktree&&!t.applied?worktreeDiff(this.s,t).revision:stamp([t.id,t.round,t.result,t.applied]);
  }
  deps(t){return t.dependencies.map(id=>this.task(id));}
  ready(t){
    return t.status==='queued'&&this.upstreamReady(t);
  }
  upstreamReady(t){
    // A finished review can be a rejection. A writer's patch is only
    // visible to ordinary readers after it has been explicitly applied.
    return this.deps(t).every(d=>{
      if(d.status!=='done'||unique(d)&&!reviewView(d).ready)return false;
      if(unique(t))return !d.applied;
      if(d.workspace==='worktree')return !!d.applied&&t.workspace==='read-only';
      return !['blocked','reworking'].includes(d.acceptance?.stage);
    });
  }
  checkCapacity(replaced=null){
    const s=this.s;
    if(s.paused)throw Error('已暂停新派工');
    if(this.all().filter(t=>t!==replaced&&live(t)).length>=(s.parallelLimit??Infinity))throw Error('并发已满');
    if(s.turnsUsed>=(s.turnBudget??Infinity))throw Error('已到轮数上限');
  }
  prepare(t){
    if(!t.round&&t.worktree){
      verifyParallelBase(this.s,t);
      requireClean(this.s,t);
      verifyStorageTree(this.s,t);
    }
    const deps=this.deps(t),writers=deps.filter(d=>d.worktree);
    t.sources=Object.fromEntries(deps.map(d=>[d.id,this.revision(d)]));
    if(unique(t)&&writers.length){
      t.snapshot=jointSnapshot(this.s,writers);
      return snapshotCwd(this.s,t);
    }
    const cwd=taskCwd(this.s,t);
    if(t.workspace==='worktree'&&!t.worktree)throw Error('无法建立独立工作树，拒绝共享写入');
    return cwd;
  }
  verify(t){
    if(!unique(t)&&!this.upstreamReady(t))throw Error('上游尚未完成或复核未通过');
    excerpts(this.s,t,t.snapshot?snapshotCwd(this.s,t):undefined);
    if(t.snapshot){
      checkGuard(this.s,t);
      verifyCases(t,'pass');
      if(t.probe?.invalid||t.probe?.seen.length!==t.checks?.length)throw Error('缺少匹配当前快照的成功检查，或有未解决的失败');
    }
    for(const d of this.deps(t)){
      if(d.status!=='done'||this.revision(d)!==t.sources?.[d.id])throw Error('上游版本已变化，必须重新复核');
    }

  }
  next(t,op,text){
    const resume=op!=='assign';
    this.checkCapacity();
    if(!resume&&!this.ready(t))throw Error('成员忙或上游尚未完成');
    if(resume&&(!t.path||live(t)||unique(t)||t.applied||!strictText(text)))throw Error('不能在现有轮次追加');
    if(t.workspace==='worktree')needWriteSupport();
    const cwd=this.prepare(t);
    const inputs=excerpts(this.s,t,cwd);
    let path=t.path;
    if(!resume){
      const reserved=new Set(this.all().flatMap(d=>[
        d.id!==t.id?'/root/'+d.id:null,d.path,d.lease?.path,...d.turns.map(r=>r.path)]));
      let suffix=t.round+1;
      do{
        path='/root/'+t.id+(suffix===1?'':'_r'+suffix);
        suffix++;
      }while(reserved.has(path));
    }
    const nonce=randomUUID();
    const upstream=unique(t)?[]:this.deps(t).map(d=>({id:d.id,result:d.result}));
    const message=JSON.stringify({role:t.id,goal:this.s.goal,instruction:text||t.instruction,cwd,upstream,
      excerpts:inputs,returnTargets:unique(t)?t.dependencies:undefined,
      workspace:t.workspace,checks:t.checks,counterexamples:t.counterexamples,requirements:requirementsFor(t,this.s),join:{op:'join',id:t.id,nonce},run:this.s.runDir,
      delivery:unique(t)?'复核只读，提交 pass 或 return、依据及退回对象，不看作者说明':'仅限指定工作目录，结束前提交交付记录'});
    delete t.discard;
    delete t.rejectedStart;
    t.lease={nonce,path,op,requested:Date.now()};
    t.status='starting';
    this.s.turnsUsed++;
    this.record(t,'assign',op+' · 等待原生线程登记','@plan');
    const args=resume?{target:path,message}:{task_name:path.slice(6),fork_turns:'none',message,
      ...(t.model?{model:t.model}:{}),...(t.effort?{reasoning_effort:t.effort}:{})};
    return {tool:resume?'followup_task':'spawn_agent',args,nonce,cwd};
  }
  join(t,c,who){
    if(this.s.paused)throw Error('已暂停，恢复后再登记');
    const l=t.lease;
    if(!l||l.nonce!==c.nonce||who.parent!==this.s.owner||who.path!==l.path||!who.thread||!who.turn||
       t.status!=='starting'||this.all().some(a=>a.turns.some(r=>r.thread===who.thread&&r.turn===who.turn)))throw Error('派工编号、父会话或轮次不符');
    if(l.op!=='assign'&&t.thread!==who.thread)throw Error('续做需要同一个子线程');
    if(l.op==='assign'&&this.all().some(a=>a.turns.some(r=>r.thread===who.thread)))throw Error('要求全新线程');
    if(l.resumeRevision&&this.revision(t)!==l.resumeRevision)throw Error('恢复登记前进度已变化');
    if(t.round){
      const previous=t.turns.at(-1);
      previous.usage=t.usage;
      t.usage={};
    }
    t.round++;
    t.turns.push({thread:who.thread,turn:who.turn,path:who.path,op:l.op});
    Object.assign(t,{path:who.path,thread:who.thread,turn:who.turn,status:'running',result:'',error:'',lastActivityAt:Date.now()});
    t.startedAt=t.lastActivityAt;delete t.finishedAt;
    delete t.lease;
    delete t.submission;
    delete t.decision;
    if(t.snapshot)t.probe={seen:[],invalid:false};
    if(l.guard)applyGuard(t,l.guard);
    this.record(t,'start','原生工蜂已登记 · 第 '+t.round+' 轮');
    for(const id of t.dependencies)this.record(t,'handoff',unique(t)?'接收待验收版本':'接收上游交付',id);
    return {joined:t.id,round:t.round};
  }
  worker(who){
    const t=this.all().find(d=>d.path===who.path&&d.thread===who.thread&&d.turn===who.turn);
    if(!t||who.parent!==this.s.owner||t.status!=='running')throw Error('非当前工蜂轮次');
    return t;
  }
  verifyReturn(t){
    snapshotCwd(this.s,t);
    for(const d of this.deps(t))
      if(d.status!=='done'||this.revision(d)!==t.sources?.[d.id])throw Error('送审版本已变更');
    if(checkGuard(this.s,t,{allowFailure:true}))verifyCases(t,'return');
  }
  submit(t,c){
    excerpts(this.s,t,t.worktree?taskCwd(this.s,t):undefined);
    if(t.submission||!strictText(c.text))throw Error('交付为空或已提交');
    if(unique(t)){
      if(!['pass','return','blocked'].includes(c.verdict))throw Error('复核缺少结论');
      if(c.verdict==='return'&&!t.dependencies.includes(c.target))throw Error('退回对象无效，target 必须是岗位编号 '+t.dependencies.join('、')+'，不能使用要求编号');
      if(t.snapshot&&c.revision!==undefined&&c.revision!==t.snapshot.revision)throw Error('送审版本不符');
      if(c.verdict==='pass'&&(Object.hasOwn(c,'product')&&c.product!=='passed'||c.target!=null))
        throw Error('复核结论与产品结果或退回对象冲突');
      if(t.counterexamples&&c.verdict==='return')this.verifyReturn(t);
      if(c.verdict==='pass')this.verify(t);
    }
    if(!unique(t)||c.verdict==='pass')checkCoverage(this.s,t,c.covers);
    const evidence=!unique(t)||c.verdict==='pass'?findings(this.s,t,c.findings):[];
    t.submission={findings:evidence,covers:c.covers,text:c.text,verdict:unique(t)?c.verdict:null,target:c.target,revision:t.worktree?this.revision(t):null};
    this.record(t,'activity','已收到交付，等待原生轮次结束');
    return {submitted:t.id};
  }
  updateDecision(gate){
    // A second reviewer cannot clear a refusal. Only a new review of that
    // revision can clear its own hold, including during a pending recheck.
    for(const d of this.deps(gate)){
      if(d.applied||gate.decision?.kind==='return'&&gate.decision.target!==d.id)continue;
      const revision=gate.sources[d.id];
      const reviews=this.all().filter(r=>unique(r)&&r.dependencies.includes(d.id)&&r.sources?.[d.id]===revision);
      const returned=reviews.some(r=>r.decision?.kind==='return'&&r.decision.target===d.id);
      const blocked=reviews.some(r=>['failed','stopped'].includes(r.status)||r.rechecking||
        r.decision?.kind==='blocked'||r.decision?.kind==='pass'&&!reviewView(r).ready);
      d.acceptance={stage:returned?'reworking':blocked?'blocked':'checking',revision};
      this.record(d,'activity','独立复核 · '+(gate.decision?.kind||gate.status),gate.id);
    }
  }
  settle(t,aborted){
    t.finishedAt=t.lastActivityAt;
    const x=t.submission;
    this.mailroom.end(t);
    if(aborted||t.status==='stopping'||!x){
      t.status=aborted?'stopped':'failed';
      t.error=aborted?'原生轮次中断，需另核对命令和文件':'未确认本轮交付';
    }else{
      t.result=x.text;
      t.status='done';
      try{
        excerpts(this.s,t,t.worktree?taskCwd(this.s,t):undefined);
        if(!unique(t)&&/^(?:\[|【)(环境受阻|部分完成|等待协助|执行失败|未完成)(?:\]|】)/u.test(x.text.trimStart()))
          throw Error('交付明确标为未完成，不能放行下游');
        if(!unique(t)&&t.dependencies.length)this.verify(t);
        if(x.revision&&this.revision(t)!==x.revision)throw Error('交付后文件已变化');
        if(x.verdict==='pass')this.verify(t);
        if(t.counterexamples&&x.verdict==='return')this.verifyReturn(t);
        if(x.verdict){
          t.decision={kind:x.verdict,reason:x.text,target:x.target};
          if(x.verdict==='blocked')t.status='failed';
        }
      }catch(e){t.status='failed';t.error=e.message;}
    }
    if(unique(t)){
      delete t.rechecking;
      this.updateDecision(t);
    }
    if(t.probe?.cases?.length)t.turns.at(-1).caseHistory=structuredClone({
      cases:t.probe.cases,replacements:t.probe.replacements||[],round:t.round,revision:t.snapshot.revision});
    this.record(t,t.status,t.error||t.result);
  }
  observe(id,e){
    const t=this.task(id);
    if(e.thread!==t.thread)throw Error('观察到未绑定的线程');
    const key=JSON.stringify([e.thread,e.turn,e.kind,e.key]);
    if(t.seen.includes(key))return;
    t.seen.push(key);
    if(e.kind==='usage'){
      const r=t.turns.find(x=>x.thread===e.thread&&x.turn===e.turn);
      if(!r)return;
      const usage=t.turn===e.turn?t.usage:(r.usage??={});
      observeUsage(usage,e);
      this.s.version++;
      return;
    }
    if(t.turn!==e.turn||!['running','stopping'].includes(t.status)){
      // An old turn cannot supply or invalidate evidence for a fresh review.
      if(e.kind==='command'){
        if(e.turn===t.turn&&t.probe&&e.check!==false){
          t.probe.invalid=true;
          if(t.decision?.kind==='pass')this.updateDecision(t);
        }
        this.record(t,'activity','迟到的命令结果，不归入本轮');
      }
      return;
    }
    t.lastActivityAt=e.at;
    if(e.kind==='end'||e.kind==='abort')this.settle(t,e.kind==='abort');
    // Never infer a passing check from a registration, a receipt or an
    // unscoped command. Keep only the outcome, never the command or its output.
    if(t.probe&&e.kind==='command'&&e.check!==false)
      observeCheck(t,e,path.join(this.s.runDir,t.snapshot.key));
    if(e.kind==='command')this.record(t,'activity','本机命令结束 · 退出码 '+(e.exit??'未知'),null,{observedAt:e.at});
    if(e.kind==='interaction')this.record(t,'activity','原生互动 · 未据此确认送达',null,{observedAt:e.at});
  }
  affected(t){
    const affected=new Set([t.id]);
    for(const id of affected)for(const d of this.all())if(d.dependencies.includes(id))affected.add(d.id);
    return affected;
  }
  invalidate(t,op){
    const affected=this.affected(t);
    for(const id of affected){
      const d=this.task(id);
      if(live(d)||d.applied||d!==t&&d.worktree)throw Error('下游仍在运行或已有独立写入，需先人工核实');
      if(unique(d)&&this.deps(d).some(x=>x.applied))
        throw Error('联合复核已有成员合回，不能使该复核失效。请按原版本完成验收或另建计划');
    }
    for(const id of affected){
      const d=this.task(id);
      delete d.acceptance;
      delete d.decision;
      if(d===t)continue;
      delete d.submission;delete d.probe;delete d.rechecking;
      d.status='queued';d.result='';
      this.record(d,'retry','上游变化，旧结果作废',t.id);
    }
    if(op==='resume')this.mailroom.end(t);
    if(op!=='followup')this.mailroom.invalidate(affected);
  }
  accept(t,apply,confirmation){
    const gates=this.all().filter(d=>unique(d)&&d.dependencies.includes(t.id));
    if(t.applied||!gates.length||t.status!=='done')throw Error('缺少可验收的交付');
    for(const gate of gates){
      if(gate.status!=='done'||gate.decision?.kind!=='pass')throw Error('尚有未通过的复核');
      this.verify(gate);
    }
    const revision=this.revision(t);
    if(apply){
      if(!t.worktree||t.acceptance?.stage!=='passed'||confirmation!==revision||
         t.acceptance.revision!==revision)throw Error('需先验收并明确确认原版本');
      needWriteSupport();
      applyWorktree(this.s,t,revision);
      t.applied=revision;
    }
    t.acceptance={stage:apply?'applied':'passed',revision};
    this.record(t,'workspace',apply?'已按确认合回':'蜂后已核对独立复核和版本');
    return t.acceptance;
  }
  run(c,who){
    if(!operations.has(c?.op))throw Error('不支持的聊天指令');
    const {op,id,text}=c,s=this.s;
    if(['apply','guard','run_case'].includes(op)&&s.mode!=='workspace-write')throw Error('只读计划不能执行隔离验收和合回');
    const owner=who.thread===s.owner;
    if(op==='join')return this.join(this.task(id),c,who);
    if(!owner){
      const worker=this.worker(who);
      if(op==='send')return this.mailroom.send(worker,this.task(id),text);
      if(worker.id!==id)throw Error('禁止代交');
      if(op==='ack')return this.mailroom.acknowledge(worker,c);
      if(op==='propose')return propose(this,worker,c);
      if(op==='case_result')return caseResult(this,worker,c);
      if(op==='deliver')return this.submit(worker,c);
      throw Error('仅蜂后可执行此操作');
    }
    if(op==='pause'){
      if(typeof c.value!=='boolean')throw Error('暂停需要布尔值');
      s.paused=c.value;s.version++;
      return {paused:s.paused,running:this.all().filter(live).map(t=>t.id)};
    }
    if(op==='add'){
      const task=normalize(c.task,s.mode==='workspace-write');
      validateRoster([...s.tasks,task]);
      pinChecks([task],s.cwd);
      if(task.dependencies.some(id=>this.task(id).applied))throw Error('上游已合回');
      s.tasks.push(task);this.record(task,'assign',task.instruction,'@plan');
      return {added:task.id};
    }
    if(op==='review_log'){
      const gate=this.task(id);
      if(!unique(gate))throw Error('仅限独立验收');
      const receipts=this.mailroom.primaryReceipts(gate.dependencies);
      return {reports:this.deps(gate).map(d=>this.mailroom.reviewReport(d,receipts.get(d.id))),
        required:requirementsFor(gate,s),checks:gate.checks?.length??0,verified:gate.probe?.seen.length??0};
    }
    if(op==='list')return {tool:'list_agents',args:{},ready:this.all().filter(t=>this.ready(t)).map(t=>t.id)};
    const t=this.task(id);
    if(op==='resume_preview'||op==='resume_fresh')return resume(this,t,c);
    if(op==='send')return this.mailroom.send({id:'@user'},t,text);
    if(op==='stop'){
      if(t.status!=='running')throw Error('未绑定活动轮次');
      t.status='stopping';this.record(t,'stopping','已请求中断，等待原生确认');
      return {tool:'interrupt_agent',args:{target:t.path}};
    }
    if(op==='reject'){
      if(!t.lease||t.status!=='starting'||!c.nonce||c.nonce!==t.lease.nonce||c.confirmed!==true)
        throw Error('reject 需要待登记的派工、对应 nonce 和 confirmed=true');
      // Only explicit evidence of non-submission releases a pending reservation.
      t.status=t.round===0?'queued':'failed';
      if(!t.round){
        s.turnsUsed--;
        if(t.worktree)t.rejectedStart=t.lease.nonce;
      }
      delete t.lease;
      this.record(t,t.round?'failed':'retry','蜂后确认派工未受理，不自动重发');
      return {status:t.status};
    }
    if(op==='assign')return this.next(t,op);
    if(op==='recheck'){
      if(!unique(t)||!['failed','stopped'].includes(t.status))throw Error('仅可重新派发已阻塞或中断的复核');
      this.checkCapacity();
      if(this.deps(t).some(d=>d.applied||d.status!=='done'||this.revision(d)!==t.sources?.[d.id]))
        throw Error('来源已变化，需重新确认交付');
      const pending={...t,status:'queued',rechecking:true};
      const request=this.next(pending,'assign');
      Object.assign(t,pending);
      return request;
    }
    if(op==='discard_worktree_preview'||op==='discard_worktree'){
      const preview=op==='discard_worktree_preview';
      const allowed=preview?['op','id']:['op','id','ticket','confirmed'];
      if(Object.keys(c).some(k=>!allowed.includes(k)))throw Error('丢弃工作树参数无效');
      const saved=t.discard;
      if(!preview&&(!saved||!saved.ticket||c.ticket!==saved.ticket||c.confirmed!==true||
         saved.version!==s.version||!Number.isSafeInteger(saved.until)||Date.now()>=saved.until))
        throw Error('请先用 discard_worktree_preview 预览，再在有效期内明确确认');
      const facts=rejectedTree(s,t);
      if(preview){
        t.discard={ticket:randomUUID(),version:s.version,revision:facts.revision,until:Date.now()+60000};
        return {id,...facts,...t.discard,warning:'将删除整个工作树，含未跟踪及忽略文件。请先另存需要的内容'};
      }
      if(facts.revision!==saved.revision||Date.now()>=saved.until)
        throw Error('文件、登记或预览已变化，请重新执行 discard_worktree_preview');
      discardWorktree(s,t,true);
      delete t.discard;
      delete t.rejectedStart;
      this.record(t,'workspace','蜂后确认丢弃未启动的工作树，等待重新派工');
      return {id,removed:true,status:t.status};
    }
    if(op==='prune_preview'||op==='prune'){
      if(!t.applied||!t.worktree?.appliedTree||s.tasks.some(x=>live(x)||x.worktree&&!x.applied))
        throw Error('只允许在写入全部合回且无执行中的任务时清理');
      verifyStorageTree(s,t);
      if(op==='prune_preview'){
        t.prune={ticket:randomUUID(),revision:t.applied,version:s.version,until:Date.now()+60000};
        return {id,remove:t.worktree.path,retain:'项目文件、验收记录和事件',...t.prune};
      }
      const saved=t.prune;
      if(c.confirmed!==true||!saved||saved.ticket!==c.ticket||saved.revision!==t.applied||
          saved.version!==s.version||Date.now()>=saved.until)throw Error('清理需在预览有效期内明确确认');
      discardStorageTree(s,t);
      t.pruned=true;
      delete t.prune;
      this.record(t,'workspace','已清理核对无误的已合回副本');
      return {id,removed:true};
    }
    if(op==='review_replacement')return reviewReplacement(this,t,c);
    if(op==='confirm_replacement')return confirmReplacement(this,t,c);
    if(op==='run_case')return runCase(this,t,c);
    if(op==='guard')return runGuard(this,t,c);
    if(op==='diff')return worktreeDiff(s,t);
    if(op==='accept'||op==='apply')return this.accept(t,op==='apply',c.revision);
    if(['continue','rework','followup'].includes(op)){
      this.checkCapacity();
      if(!strictText(text)||live(t)||unique(t)||t.applied||!t.path)throw Error('无法继续当前任务');
      if(op==='continue'){
        if(!['stopped','failed'].includes(t.status)||c.confirmed!==true)throw Error('必须先核实残留命令和文件');
        if(t.worktree&&c.revision!==this.revision(t))throw Error('需要当前工作树版本');
      }else if(t.status!=='done')throw Error('任务尚未完成');
      if(op==='followup'&&t.worktree)throw Error('已交付的工作树需走核对后的返工流程');
      if(op==='followup'&&['blocked','reworking'].includes(t.acceptance?.stage))
        throw Error('复核未通过，请使用受返工上限约束的 rework');
      if(!this.upstreamReady(t))throw Error('上游尚未完成或复核未通过');
      if(op==='rework'){
        if((t.reworkCount||0)>=s.maxReworks)throw Error('已达返工上限');
      }
      if(t.worktree&&t.submission?.revision&&this.revision(t)!==t.submission.revision&&op!=='continue')
        throw Error('上次交付已变化，拒绝自动重跑');
      this.invalidate(t,op);
      const request=this.next(t,op,text);
      if(op==='rework')t.reworkCount=(t.reworkCount||0)+1;
      return request;
    }
    throw Error('不支持的聊天指令');
  }
  view(){return publicView(this.s)}
}
// Projection has no transitions. The viewer can also display the preceding release.
export function publicView(s){
    const tasks=s.tasks.map(t=>{
      const {id,title,instruction,assignment,workspace,role,status,dependencies,round,result,events,error,
        acceptance,model,effort,reworkCount}=t;
      return {id,title,instruction,assignment,workspace,role,status,dependencies,round,result,events,error,
        acceptance,model,effort,reworkCount,
        worktreeDiscarded:!!t.pruned,reviewView:reviewView(t),reviewRequired:workspace==='worktree',reviewOf:unique(t)&&dependencies.length===1?dependencies[0]:undefined,
        checkCount:t.checks?.length,verifiedChecks:t.probe?.seen.length,invalidCheck:t.probe?.invalid,
        restricted:t.probe?.guard?.ok===true,
        cases:t.probe?.cases?.map(c=>({key:c.key.slice(0,10),status:c.receipt?.status||'pending',
          superseded:!!t.probe.replacements?.some(r=>r.from===c.key),replaces:c.replaces?.slice(0,10)})),
        evidenceCount:t.submission?.findings?.reduce((n,row)=>n+row.count,0),
        coverage:t.submission?.covers,elapsedMs:Math.max(0,(t.finishedAt||t.lastActivityAt||0)-(t.startedAt||0)),
        verdictKind:t.decision?.kind};
    });
    const messages=s.messages.map(({thread,turn,sourceTurn,issuedTurn,...m})=>m);
    const {title,goal,mode,version,swarmVersion,connection,paused,parallelLimit,turnBudget,turnsUsed,timeline}=s;
    return {title,goal,mode,version,swarmVersion,connection,paused,parallelLimit,turnBudget,turnsUsed,
      tasks,messages,timeline,planner:null,cwd:'本地隔离任务',viewOnly:true,models:[],approvals:[],
      usage:summarizeUsage(s.tasks)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {spec,state,events=[],command,who}=JSON.parse(fs.readFileSync(0,'utf8'));
    const h=new Swarm(null,state||Swarm.create(spec));
    if(spec)pinChecks(h.s.tasks,spec.cwd);
    for(const e of events)h.observe(e.id,e);
    const result=command?h.run(command,who):null;
    console.log(JSON.stringify({state:h.s,result,view:h.view()}));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
