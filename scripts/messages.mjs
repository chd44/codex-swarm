import { randomUUID } from 'node:crypto';
import { taskCwd } from './worktrees.mjs';
import recipients from './mentions.cjs';

export { recipients };

export const address = t => t.id === '@plan' ? '@coordinator' : '@'+t.id;
const maxHops=6, maxChainMessages=24;

export class Mailroom {
  constructor(swarm){
    this.host=swarm;this.jobs=new Map();this.threads=new Set();
    this.mail=swarm.s.messages??=[];
    // A process restart can leave an unconfirmed turn. Do not replay its side effects automatically.
    for(const m of this.mail)if(m.status==='delivering'){
      m.status='failed';m.stalled=false;delete m.stopRequested;m.error='服务重开，上一轮送达结果未知';m.ended=Date.now();
    }
  }
  member(id){return this.host.all().find(t=>t.id===id);}
  roster(t){
    return '你是 '+address(t)+'。成员：'+this.host.all().map(n=>address(n)+'（'+n.title+'）').join('、')+
      '。需要协作时在本轮最终答复中写“@实际成员名 具体问题或答复”，用一行写全一条留言。调度器在本轮结束后真实投递。已解决时直接结束，避免反复致谢。引用其他人的提及请使用引用行或代码块。';
  }
  route(sender,text,parent=null){
    const chain=parent?.chain||randomUUID(),depth=(parent?.depth||0)+1;
    for(const {to,body} of recipients(text,this.host.all(),sender.id)){
      const related=this.mail.filter(m=>m.chain===chain);
      if(depth>maxHops || related.length>=maxChainMessages ||
         related.some(m=>m.from===sender.id&&m.to===to&&m.body===body)){
        this.host.record(sender,'mailLimited','已结束重复或超出链路预算的留言：'+address(this.member(to)));
        continue;
      }
      const m={id:randomUUID(),chain,depth,from:sender.id,to,body,status:'queued',created:Date.now()};
      this.mail.push(m);this.host.record(this.member(to),'mailQueued',body,sender.id,{mailId:m.id});
    }
  }
  // Wait for the recipient's normal task to finish. It can then continue in the same thread.
  // Queued/stopped workers never bypass dependencies or the user's explicit stop.
  ready(m){return m.status==='queued' && this.member(m.to)?.status==='done';}
  dispatch(slots){
    for(const m of this.mail){
      if(slots<=0)break;
      if(!this.ready(m)||this.jobs.has(m.to))continue;
      slots--;void this.deliver(m);
    }
    return slots;
  }
  relatedChains(ids) {
    const members = new Set(ids);
    return new Set(this.mail.filter(m => m.status !== 'superseded' &&
      (members.has(m.from) || members.has(m.to))).map(m => m.chain || m.id));
  }
  pendingFor(t, waits) {
    if (!t.dependencies.length) return false;
    const related = this.relatedChains(t.dependencies);
    let pending = false;
    for (const m of this.mail) {
      if (!related.has(m.chain || m.id) || !['queued','delivering'].includes(m.status)) continue;
      const recipient = this.member(m.to);
      if (!recipient || ['stopping','stopped','failed'].includes(recipient.status)) continue;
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
          blocked = id === t.id || !other || ['stopping','stopped','failed'].includes(other.status);
          if (!blocked && other.status === 'queued') visit.push(...(waits.get(id) || []));
        }
        if (blocked) continue;
        waits.get(t.id).add(recipient.id);
      }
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
    const model=t.mailModel||t.effectiveModel||t.model;
    const job={m,t,model,thread:null,turn:null,result:''};
    m.model=model;m.lastActivityAt=Date.now();m.stalled=false;
    this.jobs.set(t.id,job);m.status='delivering';this.host.changed();this.host.checkpoint();
    try{
      let actualModel=model;
      let thread=t.mailThread||t.thread;
      // Ephemeral sessions belong to the live App Server. Across restarts restore saved context.
      // The planner's original turn used a structured plan schema; use a separate dialog for its mail.
      const currentModel=(t.mailThread && t.mailThreadModel)||t.effectiveModel||t.model;
      const restore=model!==currentModel||!this.threads.has(thread)||(t===this.host.s.planner&&!t.mailThread);
      if(restore){
        const cwd=taskCwd(this.host.s,t);if(t.worktree)this.host.checkpoint();
        const r=await this.host.api.call('thread/start',{cwd,model,
          sandbox:t===this.host.s.planner?'read-only':this.host.s.mode,approvalPolicy:'never',ephemeral:true,
          developerInstructions:'你是已有 Swarm 的成员，按原任务范围处理队友来信。'});
        thread=r.thread.id;actualModel=r.model||model;job.restoring=true;
      }
      if(this.jobs.get(t.id)!==job)return;
      job.thread=thread;m.thread=thread;
      const context=restore?'从保存的任务记录恢复。总目标：'+this.host.s.goal+'\n原分工：'+t.instruction+
        '\n此前交付：'+(t===this.host.s.planner?this.planContext():t.result)+'\n相关通信：'+this.history([t.id])+'\n':'';
      const msg=context+this.roster(t)+'\n收到来自 '+address({id:m.from})+' 的工作留言：\n'+m.body+
        '\n请在原授权范围内处理。如果对方问了问题，请另起一行用对方的 @名字 回复具体答案。仅知会、无需回信时直接结束。';
      job.startRequested=true;
      const effort=this.host.effort(actualModel,t.effort);m.effort=effort;
      const r=await this.host.api.call('turn/start',{threadId:thread,...(effort?{effort}:{}),input:[{type:'text',text:msg}]});
      if(this.jobs.get(t.id)===job){this.acceptThread(job);job.turn??=r.turn.id;if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});}
    }catch(e){if(this.jobs.get(t.id)===job)this.finish(job,'failed',e.message);}
  }
  planContext(){
    const assignments=this.host.s.tasks.map(t =>
      address(t)+' · '+t.title+' ['+t.status+']\n'+t.instruction);
    return [this.host.s.title,...assignments].join('\n');
  }
  acceptThread(job){
    if(!job.restoring)return;
    job.t.mailThread=job.thread;job.t.mailThreadModel=job.model;
    this.threads.add(job.thread);
    job.restoring=false;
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
    if(job.turn && id && id!==job.turn)return true;
    if(method==='turn/started'||method.startsWith('item/')||method.endsWith('/delta')){job.m.lastActivityAt=Date.now();job.m.stalled=false;this.host.changed();}
    if(method==='turn/started'){
      job.turn=p.turn.id;job.m.turn=p.turn.id;job.m.started=Date.now();
      if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});
      this.host.record(job.t,'mailRead',job.m.body,job.m.from,{mailId:job.m.id});this.host.changed();
    }else if(method==='item/started' && p.item.type==='agentMessage')job.result='';
    else if(method==='item/agentMessage/delta')job.result+=p.delta;
    else if(method==='item/completed' && p.item.type==='agentMessage')job.result=p.item.text||job.result;
    else if(method==='turn/completed'){
      if(p.turn.status==='completed')this.finish(job,'handled');
      else this.finish(job,'failed',p.turn.error?.message||p.turn.status);
    }
    return true;
  }
  finish(job,status,error){
    const {m,t}=job;
    if(m.stopRequested){status='failed';error='用户手动停止本次通信';this.threads.delete(job.thread);}
    m.stalled=false;delete m.stopRequested;this.jobs.delete(t.id);m.status=status;m.ended=Date.now();
    if(status==='handled'){
      this.acceptThread(job);m.reply=job.result.trim();this.host.record(t,'mailReply',m.reply||'已处理',null,{mailId:m.id});
      this.route(t,m.reply,m);
    }else{
      m.error=error;this.host.record(t,'mailFailed',error,m.from,{mailId:m.id});
    }
    this.host.changed();this.host.checkpoint();queueMicrotask(()=>this.host.tick());
  }
  disconnect(error){for(const j of [...this.jobs.values()])this.finish(j,'failed',error);}
}
