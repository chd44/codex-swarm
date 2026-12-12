import { randomUUID } from 'node:crypto';
import { taskCwd } from './worktrees.mjs';
import recipients from './mentions.cjs';

export { recipients };

export const address = t => t.id === '@plan' ? '@coordinator' : t.id === '@user' ? '用户' : '@'+t.id;
const maxHops=6, maxChainMessages=24;

export class Mailroom {
  constructor(swarm){
    this.host=swarm;this.jobs=new Map();this.injections=new Map();this.threads=new Set();
    // Turns already finished in this process. A reused thread can still deliver their late notices.
    this.endedTurns=new Set();
    this.mail=swarm.s.messages??=[];
    // A process restart can leave an unconfirmed turn. Do not replay its side effects automatically.
    for(const m of this.mail)if(m.status==='delivering'){
      m.status='failed';m.stalled=false;delete m.stopRequested;m.error='服务重开，上一轮送达结果未知';m.ended=Date.now();
      const t=this.member(m.to);if(t)this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
    }
  }
  member(id){return this.host.all().find(t=>t.id===id);}
  roster(t){
    return '你是 '+address(t)+'。成员：'+this.host.all().map(n=>address(n)+'（'+n.title+'）').join('、')+
      '。工作途中可在进度消息中单独写一行“发送 @实际成员名 消息正文”，发完可继续工作。常规交付时仍可在最终答复中写“@实际成员名 具体问题或答复”，用一行写全一条留言。调度器在本轮结束后真实投递。已解决时直接结束，避免反复致谢。引用其他人的提及请使用引用行或代码块。';
  }
  // parent may be a letter or a function choosing the letter per recipient.
  route(sender,text,parent=null,liveTurn=null,onlyTo=null){
    let fresh;
    for(const {to,body} of recipients(text,this.host.all(),sender.id)){
      if(onlyTo && to!==onlyTo)continue;
      const p=typeof parent==='function'?parent(to):parent;
      const chain=p?.chain||(fresh??=randomUUID()),depth=(p?.depth||0)+1;
      if(liveTurn && this.mail.some(m=>m.sourceTurn===liveTurn && m.from===sender.id && m.to===to && m.body===body))continue;
      const related=this.mail.filter(m=>m.chain===chain);
      if(depth>maxHops || related.length>=maxChainMessages ||
         related.some(m=>m.from===sender.id&&m.to===to&&m.body===body)){
        this.host.record(sender,'mailLimited','已结束重复或超出链路预算的留言：'+address(this.member(to)),null,{chain,to});
        continue;
      }
      const m={id:randomUUID(),chain,depth,from:sender.id,to,body,status:'queued',created:Date.now()};
      if(liveTurn)m.sourceTurn=liveTurn;
      this.mail.push(m);this.host.record(this.member(to),'mailQueued',body,sender.id,{mailId:m.id});
    }
  }
  followup(t,text){
    if(!text?.trim())throw Error('请输入追问内容');
    if(['stopping','stopped','failed'].includes(t.status))throw Error('成员已停止或失败，请先恢复该成员');
    if(t.worktreeDiscarded)throw Error('成员工作树已丢弃，请显式重跑以重建');
    this.host.thawIdle();
    const id=randomUUID();
    const m={id,chain:id,depth:1,from:'@user',to:t.id,body:text.trim(),status:'queued',created:Date.now()};
    this.mail.push(m);this.host.record(t,'mailQueued',m.body,m.from,{mailId:id});
    this.host.changed();this.host.checkpoint();this.host.tick();
    return {id,status:m.status,paused:this.host.s.paused};
  }
  finalText(t,text,turn){
    if(!turn)return text;
    return text.split('\n').filter(line=>!this.mail.some(m=>m.sourceTurn===turn && m.from===t.id &&
      (line.trim()===m.body || line.trim()==='发送 '+m.body))).join('\n');
  }
  activeTurn(t){
    const job=this.jobs.get(t.id);
    // A reply turn the user asked to stop no longer accepts new input.
    if(job)return job.turn && !job.m.stopRequested?{thread:job.thread,turn:job.turn}:null;
    if(t.status==='running' && t.thread && t.turn)return {thread:t.thread,turn:t.turn};
    return null;
  }
  // The letter injected into this turn that a new message continues: the sender's own, else the latest one.
  inbound(t,turn,to){
    if(!turn)return null;
    const live=this.mail.filter(m=>m.to===t.id && m.inline && m.turn===turn && !['failed','superseded'].includes(m.status));
    return live.findLast(m=>m.from===to) || live.at(-1) || null;
  }
  progress(sender,text,turn,parent){
    if(!turn || !text)return;
    // An explicit send line opts in. Quoted text, code blocks and ordinary mentions stay inert.
    for(const {to,body} of recipients(text,this.host.all(),sender.id)){
      const lines=body.split('\n').filter(line=>line.trimStart().startsWith('发送 '+address({id:to})+' '));
      for(const line of lines){
        const prior=parent||this.inbound(sender,turn,to);
        this.route(sender,line.trimStart().slice(3),prior,turn,to);
      }
    }
    this.host.tick();
  }
  inject(m,t,active){
    // Reserve the letter before sending. An ended turn and its RPC response can cross.
    this.injections.set(t.id,m);m.inline=true;m.thread=active.thread;m.turn=active.turn;
    m.status='delivering';m.started=Date.now();this.host.checkpoint();
    const text='来自 '+address({id:m.from})+' 的工作留言：'+m.body;
    this.host.api.call('turn/steer',{threadId:m.thread,expectedTurnId:m.turn,input:[{type:'text',text}]})
      .then(()=>{
        if(m.status!=='delivering')return;
        if(this.member(t.id)!==t){m.status='failed';m.error='收件成员已移除';m.ended=Date.now();return;}
        m.accepted=true;
        this.host.record(t,'mailRead',m.body,m.from,{mailId:m.id});
        if(m.turnOutcome)this.completeInline(m,t);
      }).catch(error=>{
        if(m.status!=='delivering')return;
        // Not accepted: the turn output is not this letter's reply. The user decides whether to resend.
        delete m.turnResult;delete m.reply;
        m.status='failed';m.error='本轮未确认送达：'+error.message;m.ended=Date.now();
        if(this.member(t.id)===t)this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
      }).finally(()=>{
        if(this.injections.get(t.id)===m)this.injections.delete(t.id);
        this.host.changed();this.host.checkpoint();this.host.tick();
      });
  }
  endTurn(t,turn,status,result){
    if(turn)this.endedTurns.add(turn);
    for(const m of this.mail)if(m.inline && m.to===t.id && m.turn===turn && m.status==='delivering'){
      m.turnOutcome=status;
      // Held until the steer is confirmed; an unaccepted letter must not show this output as its reply.
      if(status==='completed')m.turnResult=result?.trim();
      if(m.accepted)this.completeInline(m,t);
    }
  }
  completeInline(m,t){
    m.status=m.turnOutcome==='completed'?'handled':'failed';m.ended=Date.now();
    if(m.status==='handled')m.reply=m.turnResult||'收件人的执行轮次已结束';
    else m.error='收件人的执行轮次中断或失败';
    delete m.turnResult;
    if(this.member(t.id)===t)this.host.record(t,m.status==='handled'?'mailReply':'mailFailed',m.reply||m.error,null,{mailId:m.id});
  }
  // Ordinary handoffs wait for the recipient's normal task to finish. It can then continue in the same thread.
  // Queued/stopped workers never bypass dependencies or the user's explicit stop.
  ready(m){return m.status==='queued' && this.member(m.to)?.status==='done';}
  dispatch(){
    for(const m of this.mail){
      const recipient=this.member(m.to);
      const allowInline=m.sourceTurn || (m.from==='@user' && (recipient!==this.host.s.planner || this.jobs.has(m.to)));
      const active=allowInline && m.status==='queued' && recipient && this.activeTurn(recipient);
      if(active && !this.injections.has(m.to)){this.inject(m,recipient,active);continue;}
      if(!this.ready(m)||this.jobs.has(m.to))continue;
      if(this.host.dispatch.reserve(recipient))void this.deliver(m);
    }
  }
  relatedChains(ids) {
    const members = new Set(ids);
    return new Set(this.mail.filter(m => m.status !== 'superseded' &&
      (members.has(m.from) || members.has(m.to))).map(m => m.chain || m.id));
  }
  pendingFor(t, waits, blockers) {
    if (!t.dependencies.length) return false;
    const related = this.relatedChains(t.dependencies);
    let pending = false;
    for (const m of this.mail) {
      if (!related.has(m.chain || m.id) || !['queued','delivering'].includes(m.status)) continue;
      const recipient = this.member(m.to);
      // Only terminal states release waiters; a recipient that is still stopping may resume and read its mail.
      if (!recipient || ['stopped','failed'].includes(recipient.status)) continue;
      if (recipient.status === 'queued') {
        // Include communication waits already accepted this tick. Two recipients can
        // share an upstream and each need the other one's slot to read their mail.
        const visit = [recipient.id], seen = new Set();
        let blocked = false;
        while (visit.length && !blocked) {
          const id = visit.pop();
          if (seen.has(id)) continue;
          seen.add(id);
          const other = this.member(id);
          blocked = id === t.id || !other || ['stopped','failed'].includes(other.status);
          if (!blocked && other.status === 'queued') visit.push(...(waits.get(id) || []));
        }
        if (blocked) continue;
        waits.get(t.id).add(recipient.id);
      }
      blockers?.add(recipient.id);
      pending = true;
    }
    return pending;
  }
  history(ids){
    if (!ids.length) return '';
    const related = this.relatedChains(ids);
    return this.mail.filter(m=>m.status==='handled' && related.has(m.chain || m.id))
      .map(m=>address({id:m.from})+' → '+address({id:m.to})+'：'+m.body+'\n处理结果：'+m.reply).join('\n');
  }
  async deliver(m){
    const t=this.member(m.to);
    const model=t.mailModel||t.model;
    const job={m,t,model,thread:null,turn:null,result:''};
    m.model=model;m.lastActivityAt=Date.now();m.stalled=false;
    this.jobs.set(t.id,job);m.status='delivering';this.host.changed();this.host.checkpoint();
    try{
      let actualModel=t.mailThreadEffectiveModel||t.effectiveModel||model;
      let thread=t.mailThread||t.thread;
      // Ephemeral sessions belong to the live App Server. Across restarts restore saved context.
      // The planner's original turn used a structured plan schema; use a separate dialog for its mail.
      const currentModel=(t.mailThread && t.mailThreadModel)||t.model;
      const restore=model!==currentModel||!this.threads.has(thread)||(t===this.host.s.planner&&!t.mailThread);
      if(restore){
        const cwd=taskCwd(this.host.s,t);if(t.worktree)this.host.checkpoint();
        const r=await this.host.api.call('thread/start',{cwd,model,
          sandbox:t===this.host.s.planner||t.workspace==='read-only'?'read-only':this.host.s.mode,approvalPolicy:'never',ephemeral:true,
          developerInstructions:'你是已有 Swarm 的成员，按原任务范围处理队友来信。'});
        thread=r.thread.id;actualModel=r.model||model;job.restoring=true;
      }
      if(this.jobs.get(t.id)!==job)return;
      job.thread=thread;m.thread=thread;m.effectiveModel=actualModel;
      const context=restore?'从保存的任务记录恢复。总目标：'+this.host.s.goal+'\n原分工：'+t.instruction+
        '\n此前交付：'+(t===this.host.s.planner?this.planContext():t.result)+'\n相关通信：'+this.history([t.id])+'\n':'';
      const replyInstruction=m.from==='@user'?'这是当前聊天的追问。直接给用户答复；需要协作时可点名具体成员。':'请在原授权范围内处理。如果对方问了问题，请另起一行用对方的 @名字 回复具体答案。仅知会、无需回信时直接结束。';
      const deliveries=t===this.host.s.planner && m.from==='@user'
        ?this.host.s.tasks.filter(n=>n.result).map(n=>address(n)+'：'+n.result.slice(0,2000)).join('\n'):'';
      const review=t===this.host.s.planner&&!m.sourceTurn&&/^@coordinator\s+请求增援\s+\S/.test(m.body)
        ?'成员请求增援。判断原目标范围内是否确需独立只读复核。批准时只输出一行“增援 具体复核任务”，不要带引号或点名。否则说明无需增援的原因。没有执行代码或写入文件的权限。\n':'';
      const msg=review+context+(deliveries?'成员当前交付摘要：\n'+deliveries+'\n':'')+this.roster(t)+'\n收到来自 '+address({id:m.from})+' 的工作留言：\n'+m.body+
        '\n'+replyInstruction;
      job.startRequested=true;
      const effort=this.host.effort(actualModel,t.effort,model);m.effort=effort;
      const r=await this.host.api.call('turn/start',{threadId:thread,...(effort?{effort}:{}),input:[{type:'text',text:msg}]});
      if(this.jobs.get(t.id)!==job)return;
      this.acceptThread(job);job.turn=r.turn.id;m.turn=job.turn;this.host.changed();
      this.replayEarly(job);
      if(this.jobs.get(t.id)!==job)return;
      if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});
      // Letters that arrived while the turn was starting can now join it.
      this.host.tick();
    }catch(e){if(this.jobs.get(t.id)===job){this.host.dispatch.throttle(e);this.dropThread(job);this.finish(job,'failed',e.message);}}
  }
  planContext(){
    const assignments=this.host.s.tasks.map(t =>
      address(t)+' · '+t.title+' ['+t.status+']\n'+t.instruction);
    return [this.host.s.title,...assignments].join('\n');
  }
  acceptThread(job){
    if(!job.restoring)return;
    job.t.mailThread=job.thread;job.t.mailThreadModel=job.model;job.t.mailThreadEffectiveModel=job.m.effectiveModel;
    this.threads.add(job.thread);
    job.restoring=false;job.restored=true;
  }
  // Forget a session whose state is unknown, so the next letter restores the saved context.
  dropThread(job){
    if(!job.thread)return;
    this.threads.delete(job.thread);
    if(job.t.mailThread===job.thread){job.t.mailThread=null;delete job.t.mailThreadModel;delete job.t.mailThreadEffectiveModel;}
  }
  async stop(t){
    const job=this.jobs.get(t.id);
    if(!job)throw Error('没有正在处理的来信');
    job.m.stopRequested=true;this.host.changed();
    if(!job.startRequested){this.finish(job,'failed','用户手动停止本次通信');return;}
    if(job.turn)await this.interrupt(job);
  }
  async interrupt(job){
    if(job.interrupting || this.jobs.get(job.t.id)!==job)return;
    job.interrupting=true;
    try{
      await this.host.api.call('turn/interrupt',{threadId:job.thread,turnId:job.turn});
      if(this.jobs.get(job.t.id)===job)this.finish(job,'failed','用户手动停止本次通信');
    }catch(e){
      if(this.jobs.get(job.t.id)!==job)return;
      job.m.stopRequested=false;job.interrupting=false;
      this.host.record(job.t,'error','中断回信失败：'+e.message);this.host.changed();throw e;
    }
  }
  notice(method,p){
    const job=[...this.jobs.values()].find(j=>j.thread && j.thread===p.threadId);
    if(!job)return false;
    const id=p.turnId||p.turn?.id;
    if(id && this.endedTurns.has(id))return true;
    if(job.turn && id && id!==job.turn)return true;
    if(method==='model/rerouted' && p.toModel){
      job.m.effectiveModel=p.toModel;
      if(job.t.mailThread===job.thread)job.t.mailThreadEffectiveModel=p.toModel;
      else if(job.t.thread===job.thread)job.t.effectiveModel=p.toModel;
      this.host.changed();return true;
    }
    if(!job.turn){
      // Until this letter's turn is known, buffer attributable events by turnId so fast replies keep their body.
      if(method!=='turn/started'){
        if(id && (method==='turn/completed' || method.startsWith('item/') || method.endsWith('/delta'))){
          const q=(job.early??=new Map()).get(id)||[];
          q.push([method,p]);
          job.early.set(id,q);
        }
        return true;
      }
      if(!id)return true;
    }
    this.applyNotice(job,method,p);
    return true;
  }
  replayEarly(job){
    const early=job.early?.get(job.turn);
    delete job.early;
    if(!early)return;
    for(const [method,p] of early){
      if(this.jobs.get(job.t.id)!==job)break;
      this.applyNotice(job,method,p);
    }
  }
  applyNotice(job,method,p){
    if(method==='turn/started'||method.startsWith('item/')||method.endsWith('/delta')){job.m.lastActivityAt=Date.now();job.m.stalled=false;this.host.changed();}
    if(method==='turn/started'){
      if(job.readTurn===p.turn.id)return;
      job.readTurn=job.turn=p.turn.id;job.m.turn=p.turn.id;job.m.started=Date.now();
      this.host.record(job.t,'mailRead',job.m.body,job.m.from,{mailId:job.m.id});this.host.changed();
      this.replayEarly(job);
      if(this.jobs.get(job.t.id)!==job)return;
      if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});
      this.host.tick();
    }else if(method==='item/started' && p.item?.type==='agentMessage')job.result='';
    else if(method==='item/agentMessage/delta')job.result+=p.delta||'';
    else if(method==='item/completed' && p.item?.type==='agentMessage'){
      job.result=p.item.text||job.result;this.progress(job.t,job.result,job.turn,job.m);
    }
    else if(method==='turn/completed')this.completeTurn(job,p);
  }
  completeTurn(job,p){
    if(p.turn.error)this.host.dispatch.throttle(p.turn.error);
    if(p.turn.status==='completed')this.finish(job,'handled');
    else this.finish(job,'failed',p.turn.error?.message||p.turn.status);
  }
  finish(job,status,error){
    const {m,t}=job;
    // A stop request decides the outcome first, so letters injected into this turn fail with it.
    if(m.stopRequested){status='failed';error='用户手动停止本次通信';}
    this.endTurn(t,job.turn,status==='handled'?'completed':'failed',job.result);
    // Stopped, failed after a fresh restore, or a turn/start with no confirmed turn: the session is not reusable.
    if(status!=='handled' && (m.stopRequested || job.restoring || job.restored || (job.startRequested && !job.turn)))this.dropThread(job);
    m.stalled=false;delete m.stopRequested;this.jobs.delete(t.id);m.status=status;m.ended=Date.now();
    const present=this.member(t.id)===t;
    if(status==='handled'){
      this.acceptThread(job);m.reply=job.result.trim();if(present)this.host.record(t,'mailReply',m.reply||'已处理',null,{mailId:m.id});
      this.host.dispatch.success();
      if(present&&t===this.host.s.planner)this.host.addReview(m,m.reply);
      this.route(t,this.finalText(t,m.reply,job.turn),m);
    }else{
      m.error=error;if(present)this.host.record(t,'mailFailed',error,m.from,{mailId:m.id});
    }
    this.host.changed();this.host.checkpoint();queueMicrotask(()=>this.host.tick());
  }
  disconnect(error){
    for(const j of [...this.jobs.values()])this.finish(j,'failed',error);
    for(const m of this.mail)if(m.inline && m.status==='delivering'){
      delete m.turnResult;
      m.status='failed';m.error=error;m.ended=Date.now();
      const t=this.member(m.to);if(t)this.host.record(t,'mailFailed',error,m.from,{mailId:m.id});
    }
  }
}
