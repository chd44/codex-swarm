import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { Mailroom } from './messages.mjs';
import { taskCwd, reviewFileCount, worktreeDiff, applyWorktree, discardWorktree, requireClean, restoreCleanWorkspace } from './worktrees.mjs';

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
        if (m.error) job.reject(new Error(m.error.message));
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
    await this.call('initialize',{clientInfo:{name:'codex_swarm_panel',version:'1.2.0'}});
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
const active = t => ['starting','running','stopping'].includes(t.status);
const planSchema={type:'object',additionalProperties:false,properties:{title:{type:'string'},tasks:{type:'array',items:{
  type:'object',additionalProperties:false,properties:{
    id:{type:'string'},title:{type:'string'},assignment:{type:'string',enum:['worker','verifier']},role:{type:'string',enum:['scout','builder','verifier','scribe','worker']},instruction:{type:'string'},model:{type:'string'},effort:{type:['string','null']},
    workspace:{type:['string','null'],enum:['inherit','worktree',null]},dependencies:{type:'array',items:{type:'string'}}
  },required:['id','title','assignment','role','instruction','model','effort','dependencies','workspace']
}}},required:['title','tasks']};

function validateMember(id,workspace){
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id)||['all','coordinator'].includes(id))
    throw Error('成员编号只能包含英文、数字、下划线和连字符；all 和 coordinator 为保留名称');
  if(workspace!=null&&!['inherit','worktree'].includes(workspace))throw Error('未知工作区类型');
}
export function validatePlan(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length>maxTasks) throw Error('任务数量须为 1–20 项');
  const ids=new Set(tasks.map(t=>t.id));
  if(ids.size!==tasks.length) throw Error('任务编号重复');
  for(const t of tasks) {
    if(typeof t.id!=='string'||!t.id.trim()||typeof t.title!=='string'||!t.title.trim()||typeof t.instruction!=='string'||!t.instruction.trim()||!Array.isArray(t.dependencies)) throw Error('任务缺少编号、标题、要求或依赖');
    if(t.dependencies.some(d=>!ids.has(d))) throw Error('依赖指向不存在的任务');
  }
  const ready=new Set();
  for(let i=0;i<tasks.length;i++) for(const t of tasks) if(t.dependencies.every(d=>ready.has(d))) ready.add(t.id);
  if(ready.size!==ids.size) throw Error('任务依赖形成循环');
}
export class Swarm {
  constructor(api,state,save,checkpoint=save) {
    this.api=api; this.s=state; this.save=save; this.checkpoint=checkpoint;
    if(!Array.isArray(state.timeline)){
      state.timeline=[];
      for(const t of this.all())this.record(t,'snapshot','打开已有任务');
    }
    state.maxConcurrency=3;
    this.reviewedBaselines=new WeakMap();
    this.startedTurns=new Map();
    this.mailroom=new Mailroom(this);
    api.on('notice',(m,p)=>this.notice(m,p));
    api.on('disconnect',msg=>{
      this.s.connection=msg;this.mailroom.disconnect(msg);
      for(const t of this.all().filter(active)) { t.status='failed';t.stalled=false;t.error=msg;this.record(t,'error',msg); }
      this.changed();
    });
  }
  thawIdle(){
    if(this.s.pausedBeforeClose===false && this.all().every(t=>['done','stopped','failed'].includes(t.status)) &&
       !(this.s.messages||[]).some(m=>['queued','delivering'].includes(m.status))){
      this.s.paused=false;delete this.s.pausedBeforeClose;
    }
  }
  memberFields(fields){
    if(fields.role!=null && !planSchema.properties.tasks.items.properties.role.enum.includes(fields.role))throw Error('未知工蜂形象');
    if(fields.assignment!=null && !['worker','verifier'].includes(fields.assignment))throw Error('未知成员职责');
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
  changed(){
    for(const task of this.s.tasks){
      const unavailable=this.s.connection!=='ready';
      if(unavailable || this.s.paused || task.status!=='queued')task.waitingMail=[];
      const deps=task.dependencies.filter(id=>this.s.tasks.find(t=>t.id===id)?.status!=='done');
      const blocked=deps.filter(id=>['stopped','failed'].includes(this.s.tasks.find(t=>t.id===id)?.status));
      const mail=task.waitingMail||[];
      const kind=task.status!=='queued'?'none':unavailable?'disconnected':this.s.paused?'paused':
        blocked.length?'blocked':deps.length?'dependency':mail.length?'mail':'slot';
      task.waiting={kind,targets:kind==='blocked'?blocked:kind==='dependency'?deps:kind==='mail'?mail:[]};
      const tree=task.worktree;
      if(!tree)continue;
      if(this.busy(task)){
        this.reviewedBaselines.delete(tree);
        delete tree.pendingFiles;
        continue;
      }
      const baseline=tree.appliedTree||tree.base;
      if(this.reviewedBaselines.get(tree)===baseline)continue;
      try{tree.pendingFiles=reviewFileCount(this.s,task);this.reviewedBaselines.set(tree,baseline);}
      catch{tree.pendingFiles=null;}
    }
    this.s.version++;this.save();
  }
  record(t,kind,message,from=null,extra={}){
    const agent={id:t.id,title:t.title,assignment:t.assignment||(t.role==='verifier'?'verifier':'worker'),role:t.id==='@plan'?'queen':(t.role||'worker'),model:t.effectiveModel||t.model,effort:t.effort,status:t.status,dependencies:[...t.dependencies]};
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
    await this.launch(this.s.planner);
  }
  prompt(t) {
    if(t===this.s.planner)return [
      '你是 Codex Swarm 调度员。根据用户目标返回合乎 schema 的 JSON 计划，使用用户的语言。顶层 title 给整场任务起一个简洁具体的名称。选择必要数量的独立任务，可并行的任务不加依赖。任务 id 使用仅由英文小写字母、数字、连字符构成的简短可点名名称，保留 coordinator。复杂任务最后安排一个依赖各分支的汇总交付节点，简单任务可只有一个节点。每项要求要能独立执行，写入工作按不同文件分开。根据每项任务难度选择模型和推理强度，尊重用户点名的配置。普通任务优先基础模型和较低推理，复杂分析或验收按需提高。仅选择该型号支持的 effort；没有列出档位时填 null。标题写成简短具体的职责（不超过12个汉字）。assignment 表示是否承担独立验收：负责复查其他成员成果时用 verifier，其余用 worker。role 只选适合工作的像素形象：scout 调研或勘察，builder 构建或实现，verifier 验证或审校，scribe 写作或汇总，worker 其他。需要验证时分配明确验收职责。只能选择下列可用 ID。此轮只制定计划。',
      'workspace 在调研、验收及共享工作目录时选择 inherit。可并行的文件实现任务可选择 worktree，从 Git HEAD 开始，改动由用户审阅合回。',
      '默认模型 '+this.defaultModel(),'当前模式 '+this.s.mode,'可用模型 '+JSON.stringify(this.s.models.map(m=>({model:m.id,label:m.label,efforts:m.efforts||[],defaultEffort:m.defaultEffort}))),'用户目标 '+this.s.goal
    ].join('\n');
    return [this.mailroom.roster(t),'总目标\n'+this.s.goal,'本项职责\n'+t.instruction,...t.dependencies.map(id=>{
      const d=this.s.tasks.find(n=>n.id===id);return '上游任务 '+d.title+' 的结果\n'+d.result;
    }),'上游已处理的成员留言\n'+this.mailroom.history(t.dependencies)].join('\n\n');
  }
  async launch(t) {
    this.startedTurns.delete(t.id);
    t.lastActivityAt=Date.now();t.stalled=false;t.status='starting';t.error='';t.result='';t.thread=null;t.turn=null;
    this.log(t,'正在连接 Codex');this.changed();
    try {
      const planner=t===this.s.planner;
      const cwd=taskCwd(this.s,t);if(t.worktree)this.checkpoint();
      const r=await this.api.call('thread/start',{cwd,model:t.model,
        sandbox:planner?'read-only':this.s.mode,approvalPolicy:'never',ephemeral:true,
        developerInstructions:'只执行分配给你的任务。由面板安排并行工作，不再派生子代理。请用最后一条消息交付完整结果给下游任务。'});
      t.thread=r.thread.id;t.mailThread=null;this.mailroom.threads.add(t.thread);t.effectiveModel=r.model;
      t.effort=this.effort(r.model||t.model,t.effort,t.model);
      const start=await this.api.call('turn/start',{threadId:t.thread,...(t.effort?{effort:t.effort}:{}),input:textInput(this.prompt(t)),...(planner?{outputSchema:planSchema}:{})});
      if(t.status==='starting'){ t.turn=start.turn.id;t.status='running';this.changed();this.tick(); }
    } catch(e){t.stalled=false;t.status='failed';t.error=e.message;this.log(t,e.message);this.changed();queueMicrotask(()=>this.tick());}
  }
  tick(){
    if(this.s.paused || this.s.connection!=='ready')return;
    let slots=this.mailroom.dispatch(this.s.maxConcurrency-this.s.tasks.filter(active).length-this.mailroom.jobs.size);
    const waits=new Map(this.s.tasks.map(t=>[t.id,new Set(t.dependencies)]));
    for(const t of this.s.tasks){
      if(t.status!=='queued')continue;
      const ready=t.dependencies.every(id=>this.s.tasks.some(d=>d.id===id&&d.status==='done'));
      const blockers=new Set();
      if(ready)this.mailroom.pendingFor(t,waits,blockers);
      const waitingMail=[...blockers];
      if(!t.waitingMail || waitingMail.length!==t.waitingMail.length || waitingMail.some((id,i)=>t.waitingMail[i]!==id)){
        t.waitingMail=waitingMail;this.changed();
      }
      if(!ready || blockers.size || slots<=0)continue;
      slots--;void this.launch(t);
    }
  }
  notice(method,p) {
    if(this.mailroom.notice(method,p))return;
    const t=this.all().find(x=>x.thread && x.thread===p.threadId);
    if(!t||!active(t))return;
    if(method==='turn/started'||method.startsWith('item/')||method.endsWith('/delta')){t.lastActivityAt=Date.now();t.stalled=false;this.changed();}
    if(method==='turn/started'){
      if(this.startedTurns.get(t.id)===p.turn.id)return;
      this.startedTurns.set(t.id,p.turn.id);
      t.turn=p.turn.id;t.status='running';this.log(t,'开始执行','start');this.tick();
      for(const id of t.dependencies)this.record(t,'handoff','接收上游结果',id);}
    else if(method==='model/rerouted'){t.effectiveModel=p.toModel||t.effectiveModel;this.log(t,'实际模型 '+t.effectiveModel);}
    else if(method==='item/agentMessage/delta'){t.result+=p.delta;}
    else if(method==='item/completed' && p.item.type==='agentMessage'){t.result=p.item.text || t.result;if(t!==this.s.planner)this.mailroom.progress(t,t.result,t.turn);}
    else if(method==='item/started'){
      if(p.item.type==='agentMessage')t.result='';
      else if(!['reasoning','userMessage'].includes(p.item.type))this.log(t,p.item.type==='commandExecution'?'执行命令':p.item.type);
    } else if(method==='turn/completed') {
      t.stalled=false;t.status=({completed:'done',interrupted:'stopped'})[p.turn.status] || 'failed';
      t.error=p.turn.error?.message || '';
      if(t!==this.s.planner)this.log(t,t.status==='done'?(t.result.trim()||'已完成'):(t.error||'已停止'),t.status);
      this.mailroom.endTurn(t,t.turn,p.turn.status,t.result);
      // A handoff after a letter injected into this turn continues that letter's chain.
      if(t!==this.s.planner && t.status==='done')this.mailroom.route(t,this.mailroom.finalText(t,t.result,t.turn),to=>this.mailroom.inbound(t,t.turn,to));
      if(t===this.s.planner && t.status==='done'){
        try {
          const plan=JSON.parse(t.result);const tasks=plan.tasks;validatePlan(tasks);
          for(const x of tasks)validateMember(x.id,x.workspace);
          this.s.tasks=tasks.map(x=>this.task({...x,workspace:this.memberFields(x),...this.memberSettings(x.model,x.effort)}));this.s.title=plan.title||this.s.goal.split('\n')[0];
          this.log(t,'分工完成','done');
          for(const x of this.s.tasks)this.log(x,x.instruction,'assign',t.id);
        } catch(e){t.status='failed';t.error='拆分结果无效：'+e.message;this.log(t,t.error,'failed');}
      }
      if(t===this.s.planner && p.turn.status!=='completed')this.log(t,t.error||'已停止',t.status);
      this.tick();
    } else return;
    this.changed();
  }
  async action(a){
    if(a.op==='begin')return this.begin(a.goal,a.chatProfile);
    if(a.op==='pause'){delete this.s.pausedBeforeClose;this.s.paused=!!a.value;this.changed();this.tick();return;}
    if(a.op==='add' || a.op==='add_batch'){
      if(this.s.planner?.status!=='done')throw Error('请等任务拆分完成');
      const used=new Set([...this.s.tasks.map(t=>t.id),...(this.s.removedIds||[])]);
      let specs;
      if(a.op==='add_batch'){
        validateMember(a.prefix,a.workspace);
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
        validateMember(spec.id,a.workspace);
        if(used.has(spec.id))throw Error('成员编号已使用：'+spec.id);
        return this.task({...spec,workspace:this.memberFields(a),assignment:a.assignment||'worker',
          role:a.role||'worker',dependencies:a.dependencies||[],...this.memberSettings(a.model,a.effort)});
      });
      const previous=this.s.tasks, next=[...previous,...additions];
      validatePlan(next);
      const length=this.s.timeline.length, version=this.s.version;
      try{
        this.thawIdle();
        this.s.tasks=next;
        for(const task of additions)this.log(task,task.instruction,'assign','@plan');
        this.changed();this.checkpoint();
      }catch(error){
        this.s.tasks=previous;this.s.timeline.length=length;this.s.version=version;throw error;
      }
      this.tick();return;
    }
    const t=this.all().find(t=>t.id===a.id);
    if(!t)throw Error('找不到任务');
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
        if(!this.busy(t)){t.worktree.pendingFiles=review.files.length;this.changed();}
        return review;
      }
      if(this.busy(t))throw Error('成员正在执行任务或处理来信');
      if(a.op==='remove'){
        if(t===this.s.planner)throw Error('协调者不可移除');
        if(this.s.tasks.some(other=>other.dependencies.includes(t.id)))throw Error('仍有任务依赖此成员');
        if(t.worktree)this.resetWorkspace(t,false);
        for(const m of this.s.messages)if(m.to===t.id&&m.status==='queued'){
          m.status='failed';m.error='收件成员已移除';m.ended=Date.now();this.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
        }
        this.record(t,'removed','已移除成员');(this.s.removedIds??=[]).push(t.id);
        this.s.tasks=this.s.tasks.filter(other=>other!==t);
      }else if(a.op==='worktree_apply'){
        applyWorktree(this.s,t,a.revision);this.record(t,'workspace','改动已合回主工作区');
      }else{
        this.resetWorkspace(t,true);t.worktreeDiscarded=true;this.record(t,'workspace','已丢弃工作树');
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
      if(!['inherit','worktree'].includes(workspace))throw Error('未知工作区类型');
      if(t.worktree && workspace!==t.workspace)throw Error('请先处理已有工作树');
      Object.assign(t,{workspace:this.memberFields({...a,workspace}),instruction:a.instruction,...settings,assignment:a.assignment||t.assignment||(t.role==='verifier'?'verifier':'worker'),role:a.role||t.role,dependencies:deps});this.log(t,t.instruction,'edit');this.changed();this.tick();return;
    }
    if(a.op==='steer' && a.text?.trim()){
      const active=this.mailroom.activeTurn(t);
      if(!active || (a.turn && a.turn!==active.turn))throw Error('这一轮已经结束，请检查成员状态');
      await this.api.call('turn/steer',{threadId:active.thread,expectedTurnId:active.turn,input:textInput(a.text.trim())});
      this.log(t,'你 → '+t.title+' · '+a.text.trim(),'userMessage');this.changed();return;
    }
    if(a.op==='stop' && t.status==='queued'){t.status='stopped';this.log(t,'已停止','stopped');this.changed();this.tick();return;}
    if(a.op==='stop' && t.status==='running'){
      t.status='stopping';this.log(t,'正在停止','stopping');this.changed();
      try{await this.api.call('turn/interrupt',{threadId:t.thread,turnId:t.turn});}
      catch(e){if(t.status==='stopping')t.status='running';this.changed();throw e;}
      return;
    }
    if(a.op==='retry' && ['failed','stopped','done'].includes(t.status)){
      if(t===this.s.planner && this.s.tasks.length)throw Error('已有执行计划');
      const downstream=new Set([t.id]);
      for(let i=0;i<this.s.tasks.length;i++)for(const x of this.s.tasks)if(x.dependencies.some(d=>downstream.has(d)))downstream.add(x.id);
      if(this.s.tasks.some(x=>x!==t&&downstream.has(x.id)&&active(x)))throw Error('请先停止正在使用旧结果的下游任务');
      // Chains a rerun member took part in as a sender are the old run's conversations, including
      // later hops between other members and replies still coming back.
      const chainOf=m=>m.chain||m.id;
      const staleChains=new Set(this.s.messages.filter(m=>m.status!=='superseded'&&downstream.has(m.from)).map(chainOf));
      if([...this.mailroom.jobs.values()].some(j=>downstream.has(j.t.id)||downstream.has(j.m.from))||
         [...this.mailroom.injections.values()].some(m=>downstream.has(m.to)||downstream.has(m.from)||staleChains.has(chainOf(m)))||
         this.s.messages.some(m=>m.status==='delivering'&&(downstream.has(m.to)||downstream.has(m.from)||staleChains.has(chainOf(m)))))
        throw Error('请等相关成员处理完当前留言');
      const model=this.model(a.model||t.model);
      const settings=this.memberSettings(model,a.effort===undefined?this.effort(model,t.effort):a.effort);
      const isolated=this.s.tasks.filter(x=>downstream.has(x.id)&&x.worktree);
      for(const x of isolated)requireClean(this.s,x);
      const snapshots=isolated.map(x=>({task:x,tree:x.worktree}));
      try{
        for(const x of isolated)this.resetWorkspace(x,false);
      }catch(error){
        for(const {task,tree} of snapshots)if(!task.worktree)restoreCleanWorkspace(this.s,task,tree);
        this.checkpoint();throw error;
      }
      if(t===this.s.planner){
        const prior=this.s.queenSettings||{};
        this.s.queenSettings={...settings,
          modelSource:model===t.model?(prior.modelSource||'default'):'manual',
          effortSource:a.effort==='' || a.effort===null?'default':settings.effort===t.effort?(prior.effortSource||'default'):'manual'};
        Object.assign(t,this.s.queenSettings);
      }else Object.assign(t,settings);
      for(const m of this.s.messages){
        if(!['queued','handled','failed'].includes(m.status))continue;
        // Letters a newer, unrelated chain addressed to a rerun member stay queued for its new run.
        const staleReply=downstream.has(m.to) && m.status!=='queued';
        if(staleChains.has(chainOf(m)) || staleReply)m.status='superseded';
      }
      this.thawIdle();
      for(const x of this.all())if(downstream.has(x.id)){
        this.mailroom.threads.delete(x.thread);this.mailroom.threads.delete(x.mailThread);
        delete x.worktreeDiscarded;delete x.mailModel;delete x.mailThreadEffectiveModel;delete x.mailThreadModel;x.mailThread=null;
        x.status='queued';x.result='';x.error=''; x.thread=null;x.turn=null;x.effectiveModel=null;
        this.log(x,'已重新排队','retry');
      }
      if(t===this.s.planner)await this.launch(t);
      else {this.changed();this.tick();}return;
    }
    throw Error('当前状态无法执行此操作');
  }
}
