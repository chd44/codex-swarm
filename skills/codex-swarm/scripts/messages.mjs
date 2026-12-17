import {chainOf,reservedRechecks} from './retry.js';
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
    this.summaryCache=new Map();
    this.mail=swarm.s.messages??=[];
    this.pending=swarm.s.pendingProgress??=[];
    this.unsent=swarm.s.unsent??=[];
    // A process restart can leave an unconfirmed turn. Do not replay its side effects automatically.
    for(const m of this.mail)if(m.status==='delivering'){
      delete m.turnResult;delete m.reply;
      m.stalled=false;delete m.stopRequested;m.ended=Date.now();
      const t=this.member(m.to);
      if(m.inline&&m.accepted){
        m.status='delivered';
        if(t)this.host.record(t,'mailUnconfirmed','服务重开，已送达但未确认回执',null,{mailId:m.id});
      }else{
        m.status='failed';m.error='服务重开，上一轮送达结果未知';
        if(t)this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
      }
    }
  }
  member(id){return this.host.all().find(t=>t.id===id);}
  discarded(t){
    return t?.worktreeDiscarded||(t?.reviewOf&&this.member(t.reviewOf)?.worktreeDiscarded);
  }
  expireDiscarded(){
    for(const m of this.mail){
      if(m.status!=='queued')continue;
      const sender=this.member(m.from),recipient=this.member(m.to);
      if(!this.discarded(sender)&&!this.discarded(recipient))continue;
      m.status='failed';m.ended=Date.now();m.error='关联工作树已丢弃，留言未投递';
      this.host.record(recipient||sender,'mailFailed',m.error,m.from,{mailId:m.id});
    }
  }
  roster(t){
    return '你是 '+address(t)+'。成员：'+this.host.all().map(n=>address(n)+'（'+n.title+'）').join('、')+
      '。工作途中可在进度消息中单独写一行“发送 @实际成员名 消息正文”，发完可继续工作。普通交付直接写结果，无需点名蜂后、报完工或致谢。仅在明确要求通信、需要对方行动或回答具体问题时，才另起一行写“@实际成员名 具体问题或答复”，这会实际投递并可能额外消耗轮次。收件回执和增援仍按要求处理。引用其他人的提及请使用引用行或代码块。';
  }
  // parent may be a letter or a function choosing the letter per recipient.
  route(sender,text,parent=null,liveTurn=null,onlyTo=null){
    if(this.host.s.independent)return;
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
      m.readyAt=this.recipientReady(m,this.member(to))?m.created:null;
      this.mail.push(m);this.host.record(this.member(to),'mailQueued',body,sender.id,{mailId:m.id});
      if(onlyTo)return m;
    }
  }
  followup(t,text){
    if(!text?.trim())throw Error('请输入追问内容');
    if(this.discarded(t))throw Error('成员工作树已丢弃，请显式重跑以重建');
    if(['stopping','stopped','failed'].includes(t.status))throw Error('成员已停止或失败，请先恢复该成员');
    this.host.thawIdle();
    const id=randomUUID();
    const m={id,chain:id,depth:1,from:'@user',to:t.id,body:text.trim(),status:'queued',created:Date.now()};
    m.readyAt=this.recipientReady(m,t)?m.created:null;
    this.mail.push(m);this.host.record(t,'mailQueued',m.body,m.from,{mailId:id});
    this.host.changed();this.host.checkpoint();this.host.tick();
    return {id,status:m.status,paused:this.host.s.paused};
  }
  finalText(t,text,turn,parent){
    // Some transports provide deltas and turn/completed but no item/completed.
    // Queue any missing send without starting work mid-reconciliation.
    this.queueProgress(t,text,turn,parent);
    const skip=new Set();
    for(const {index,raw,visible} of recipients.visibleLines(text)){
      // A send or receipt is a single instruction, even when its body
      // mentions a second member. Never reinterpret it as a new letter.
      if(((t.reviewOf||t.checkKind)&&/^(?:验收|复核)(?:\s|$)/.test(raw))||/^发送 @[a-zA-Z0-9_-]+\s+/.test(raw)||/^回执 [\da-f-]{36}\s+/i.test(raw)){
        skip.add(index);continue;
      }
      if(turn&&this.mail.some(m=>m.sourceTurn===turn&&m.from===t.id&&m.body===raw)){
        skip.add(index);continue;
      }
      const handle=/^@([a-zA-Z0-9_-]+)\s+/.exec(raw);
      if(!handle||!visible.startsWith('@'+handle[1]))continue;
      const to=handle[1]==='coordinator'?'@plan':handle[1];
      if(!this.member(to)){
        this.undelivered({from:t.id,to,sourceTurn:turn,body:raw},'收件人不存在，未投递');
        skip.add(index);
      }
    }
    return text.split(/\r\n?|\n/).filter((_,i)=>!skip.has(i)).join('\n');
  }
  activeTurn(t){
    const job=this.jobs.get(t.id);
    // A reply turn the user asked to stop no longer accepts new input.
    if(job)return job.turn && !job.m.stopRequested?{thread:job.thread,turn:job.turn}:null;
    if(t.status==='running' && t.thread && t.turn)return {thread:t.thread,turn:t.turn};
    return null;
  }
  canJoin(m,t){
    return m.sourceTurn || (m.from==='@user' && (t!==this.host.s.planner || this.jobs.has(m.to)));
  }
  // First point at which the recipient can take this letter. Pauses, limits
  // and other letters can still delay dispatch. Never use this timestamp as a gate.
  recipientReady(m,t){
    return t && (t.status==='done'||(this.canJoin(m,t)&&this.activeTurn(t)));
  }
  markReady(t){
    for(const m of this.mail){
      // A legacy record has no readyAt field. Don't invent its missing history.
      if(m.status==='queued'&&m.to===t.id&&m.readyAt===null&&this.recipientReady(m,t))m.readyAt=Date.now();
    }
  }
  // The letter injected into this turn that a new message continues: the sender's own, else the latest one.
  inbound(t,turn,to){
    if(!turn)return null;
    const live=this.mail.filter(m=>m.to===t.id && m.inline && m.turn===turn && !['failed','superseded'].includes(m.status));
    return live.findLast(m=>m.from===to) || live.at(-1) || null;
  }
  // Persist only explicit sends, with stable IDs rather than live task references.
  progress(sender,text,turn,parent,hold=false){
    if(this.queueProgress(sender,text,turn,parent,hold)){
      this.host.checkpoint();
      if(!hold||(!parent&&sender.turn===turn))this.host.tick();
    }
  }
  queueProgress(sender,text,turn,parent,hold=false){
    if(this.host.s.independent)return;
    if(!turn||!text?.includes('发送 @'))return;
    let changed=false;
    for(const {visible,raw} of recipients.visibleLines(text)){
      const match=/^发送 @([a-zA-Z0-9_-]+)\s+/.exec(raw);
      if(!match||!visible.startsWith('发送 @'+match[1]))continue;
      const to=match[1]==='coordinator'?'@plan':match[1];
      const line={from:sender.id,to,body:raw.slice(3),sourceTurn:turn};
      const same=m=>m.sourceTurn===turn&&m.from===sender.id&&m.to===to&&m.body===line.body;
      if(this.pending.some(same)||this.mail.some(same)||this.unsent.some(same))continue;
      if(hold){
        if(parent)line.parentId=parent.id;
        this.pending.push(line);
      }
      else this.sendLine(sender,line,parent);
      changed=true;
    }
    return changed;
  }
  undelivered(line,error){
    const item={...line,error,at:Date.now()};
    this.unsent.push(item);
    const t=this.member(line.from)||this.host.s.planner;
    if(t)this.host.record(t,'mailFailed',error+' · '+line.body,null,{to:line.to});
  }
  sendLine(sender,line,parent){
    const {to,body,sourceTurn}=line;
    if(!this.member(to)||to===sender.id){
      this.undelivered(line,'收件人不存在或指向自己，未投递');return;
    }
    return this.route(sender,body,parent||this.inbound(sender,sourceTurn,to),sourceTurn,to);
  }
  // Only explicit progress can join a confirmed read-only turn during planning.
  // Leave every other line on disk, including the next letter to a busy peer.
  dispatchEarly(early){
    for(let i=0;i<this.pending.length;){
      const line=this.pending[i];
      const sender=this.member(line.from),peer=this.member(line.to);
      if(line.parentId||line.from===line.to||!early.has(line.from)||!early.has(line.to)||
         !sender?.turn||sender.turn!==line.sourceTurn||!['running','done'].includes(sender.status)||
         peer?.status!=='running'||!peer.thread||!peer.turn||this.injections.has(peer.id)){
        i++;continue;
      }
      // inject checkpoints synchronously. Remove only this line before that save.
      this.pending.splice(i,1);
      const m=this.sendLine(sender,line);
      if(m){
        m.sentDuringPlanning=true;
        this.inject(m,peer,peer);
      }
    }
  }
  // Never carry unvalidated work across plans. A start still waiting for
  // confirmation keeps its own entries until the matching turn is known.
  resolvePending(){
    const q=this.host.s.planner;
    for(const line of this.pending.splice(0)){
      const sender=this.member(line.from);
      if(line.parentId){
        const job=this.jobs.get(line.from);
        if(!job||job.m.id!==line.parentId||job.m.stopRequested||job.turn&&job.turn!==line.sourceTurn)
          this.undelivered(line,'回信轮次未确认，未投递');
        else if(!job.turn)this.pending.push(line);
        else this.sendLine(job.t,line,job.m);
        continue;
      }
      if(q?.streaming&&['failed','stopped'].includes(q.status))
        this.undelivered(line,'分工中断或校验失败，未投递');
      else if(sender?.status==='starting'&&!sender.turn)this.pending.push(line);
      else if(!sender||sender.turn!==line.sourceTurn)
        this.undelivered(line,'发件轮次未确认，未投递');
      else if(q?.streaming)this.pending.push(line);
      else this.sendLine(sender,line);
    }
  }
  inject(m,t,active){
    // Reserve the letter before sending. An ended turn and its RPC response can cross.
    this.injections.set(t.id,m);m.inline=true;m.thread=active.thread;m.turn=active.turn;
    m.status='delivering';m.started=Date.now();this.host.checkpoint();
    const text='来自 '+address({id:m.from})+' 的工作留言：'+m.body+
      '\n请处理此信，在最终答复中另起一行写「回执 '+m.id+' 具体答复」，原样保留编号，替换具体答复，不加引号。多封信请逐封回执。';
    this.host.api.call('turn/steer',{threadId:m.thread,expectedTurnId:m.turn,input:[{type:'text',text}]})
      .then(()=>{
        if(m.status!=='delivering')return;
        if(this.member(t.id)!==t){m.status='failed';m.error='收件成员已移除';m.ended=Date.now();return;}
        m.accepted=true;m.deliveredAt=Date.now();
        if(m.sentDuringPlanning){
          const q=this.host.s.planner;
          m.acceptedDuringPlanning=!!q?.streaming&&q.status==='running';
        }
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
  // These are per-letter protocol lines, never task output or new @mentions.
  // Keep only evidence from the receiving thread and turn. Conflicting
  // acknowledgements are ambiguous and cannot promote a letter to handled.
  receipts(t,thread,turn,text,commentary=false){
    if(!turn||!text?.includes('回执 '))return text;
    const inbox=new Map(this.mail.filter(m=>m.inline&&m.to===t.id&&m.thread===thread&&m.turn===turn)
      .map(m=>[m.id,m]));
    const lines=text.split(/\r\n?|\n/),remove=new Set(),answers=new Map();
    for(const {visible,raw,index} of recipients.visibleLines(text)){
      const match=/^回执 ([\w-]+)[ \t]+(.+)$/.exec(raw);
      if(!match||!visible.startsWith('回执 '+match[1]))continue;
      const m=inbox.get(match[1]);
      if(!m)continue;
      remove.add(index);
      if(commentary||m.status!=='delivering')continue;
      const reply=match[2].trim();
      if(answers.has(m)&&answers.get(m)!==reply)answers.set(m,null);
      else answers.set(m,reply);
    }
    for(const [m,reply] of answers)if(reply)m.turnResult=reply;
    return remove.size?lines.filter((_,i)=>!remove.has(i)).join('\n').trim():text;
  }
  endTurn(t,turn,status){
    if(turn)this.endedTurns.add(turn);
    if(t.status==='done')this.markReady(t);
    for(const m of this.mail)if(m.inline && m.to===t.id && m.turn===turn && m.status==='delivering'){
      m.turnOutcome=status;
      if(m.accepted)this.completeInline(m,t);
    }
  }
  completeInline(m,t){
    const reply=m.turnResult;delete m.turnResult;
    m.ended=Date.now();
    if(m.turnOutcome!=='completed'){
      m.status='failed';m.error='收件人的执行轮次中断或失败';
      if(this.member(t.id)===t)this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
    }else this.recordAnswer(m,t,reply);
  }
  recordAnswer(m,t,reply){
    m.status=reply?'handled':'delivered';
    if(reply){m.reply=reply;if(m.inline)m.receipt=true;}
    if(this.member(t.id)===t)this.host.record(t,reply?'mailReply':'mailUnconfirmed',
      reply||'已送达，未收到对应回执',null,{mailId:m.id});
  }
  // Ordinary handoffs wait for the recipient's normal task to finish. It can then continue in the same thread.
  // Queued/stopped workers never bypass dependencies or the user's explicit stop.
  ready(m){
    const recipient=this.member(m.to);
    return m.status==='queued'&&recipient?.status==='done'&&!this.discarded(recipient);
  }
  // Count each independent letter once, even when several dependent checks
  // need its answer. Steering an active turn does not require a new turn.
  budgetBlock(){
    const {s,dispatch}=this.host;
    if(s.turnBudget==null||s.paused||s.connection!=='ready'||s.planner?.streaming||dispatch.available()>0)return;
    const pending=this.mail.filter(m=>this.ready(m)&&!this.jobs.has(m.to));
    if(!pending.length)return;
    const reserved=reservedRechecks(s.tasks);
    const minimum=s.turnsUsed+reserved+pending.length;
    return {pending:pending.length,needed:minimum-s.turnBudget,reserved,minimum,
      recipients:[...new Set(pending.map(m=>m.to))]};
  }
  dispatch(){
    this.expireDiscarded();
    for(const m of this.mail){
      const recipient=this.member(m.to);
      if(m.status==='queued'&&m.from==='@plan'&&recipient?.status==='failed'){
        m.status='failed';m.ended=Date.now();m.error='收件成员失败，请重跑后重新发送，或改派其他成员';
        this.undelivered(m,m.error);this.host.changed();this.host.checkpoint();continue;
      }
      const allowInline=this.canJoin(m,recipient);
      const active=allowInline && m.status==='queued' && recipient && this.activeTurn(recipient);
      if(active && !this.injections.has(m.to)){this.inject(m,recipient,active);continue;}
      if(!this.ready(m)||this.jobs.has(m.to))continue;
      if(this.host.dispatch.reserve(recipient))void this.deliver(m);
    }
  }
  relatedChains(ids) {
    const members = new Set(ids);
    return new Set(this.mail.filter(m => m.status !== 'superseded' &&
      (members.has(m.from) || members.has(m.to))).map(chainOf));
  }
  pendingFor(t, waits, blockers) {
    if (!t.dependencies.length) return false;
    const related = this.relatedChains(t.dependencies);
    let pending = false;
    for (const m of this.mail) {
      if (!related.has(chainOf(m)) || !['queued','delivering'].includes(m.status)) continue;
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
  history(ids,included=ids){
    if(!ids.length)return '';
    const related=this.relatedChains(ids),seen=new Map(),lines=[];
    const remember=(id,text)=>{
      if(!text)return false;
      if(!seen.has(id))seen.set(id,new Set());
      const values=seen.get(id),value=text.trim();
      if(values.has(value))return false;
      values.add(value);return true;
    };
    for(const id of included)remember(id,this.member(id)?.result);
    for(const m of this.mail){
      if(!['handled','delivered'].includes(m.status)||!related.has(chainOf(m)))continue;
      const header=address({id:m.from})+' → '+address({id:m.to})+'：'+m.body;
      if(m.status==='delivered'||!m.reply)lines.push(header+'（已送达，未回执）');
      else if(!remember(m.to,m.reply))lines.push(header+'（结果见同一成员的已有内容）');
      else lines.push(header+'\n'+(m.inline&&!m.receipt?'旧版轮次结果（未逐信确认）':'处理结果')+'：'+m.reply);
    }
    return lines.join('\n');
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
        const r=await this.host.startThread(t,cwd,model,'你是已有 Swarm 的成员，按原任务范围处理队友来信。');
        thread=r.thread.id;actualModel=r.model||model;job.restoring=true;
      }
      if(this.jobs.get(t.id)!==job)return;
      job.thread=thread;m.thread=thread;m.effectiveModel=actualModel;
      const summaries=t===this.host.s.planner&&m.from==='@user'
        ?this.host.s.tasks.filter(n=>n.result&&!this.discarded(n)):[];
      const included=t===this.host.s.planner?summaries.filter(n=>n.result.length<=2000).map(n=>n.id):[t.id];
      const context=restore?'从保存的任务记录恢复。总目标：'+this.host.s.goal+'\n原分工：'+t.instruction+
        '\n此前交付：'+(t===this.host.s.planner?this.planContext():t.result)+'\n相关通信：'+this.history([t.id],included)+'\n':'';
      const replyInstruction=m.from==='@user'?'这是当前聊天的追问。直接给用户答复；需要协作时可点名具体成员。':'请在原授权范围内处理。如果对方问了问题，请另起一行用对方的 @名字 回复具体答案。仅知会、无需回信时直接结束。';
      // Only a successful turn on this live planner thread can seed a delta.
      const lines=[];
      if(t===this.host.s.planner&&m.from==='@user'){
        const previous=restore?null:this.summaryCache.get(thread);
        job.summary=new Map();
        const appendChange=(key,value,line)=>{
          job.summary.set(key,value);
          if(previous?.get(key)!==value)lines.push(line);
        };
        for(const n of summaries){
          const value=n.result.slice(0,2000);
          appendChange(n.id,n.status+' '+value,'['+n.status+'] '+address(n)+'：'+value);
        }
        for(const n of this.host.s.tasks){
          if(this.discarded(n))continue;
          const letters=this.mail.filter(x=>x.to===n.id&&x!==m&&x.from==='@plan');
          const last=letters.findLast(x=>x.status==='handled'&&x.reply);
          const missing=letters.findLast(x=>x.status==='delivered'&&!x.reply);
          if(last){
            const value=last.reply.slice(0,800);
            const note=restore&&context.includes(value)?'见相关通信':value;
            appendChange(n.id+':latest',last.id+value,address(n)+' 后续回信（不替代正式验收）：'+note);
          }
          if(missing)lines.push(address(n)+' 未回执，先核对成果，勿自动重跑：'+missing.body.slice(-240));
          if(letters.at(-1)?.status==='failed')lines.push(address(n)+' 投递失败：'+letters.at(-1).error);
        }
      }
      const deliveries=lines.join('\n');
      const review=t===this.host.s.planner&&!m.sourceTurn&&/^@coordinator\s+请求增援\s+\S/.test(m.body)
        ?'成员请求增援。判断原目标范围内是否确需独立只读复核。批准时只输出一行“增援 具体复核任务”，不要带引号或点名。否则说明无需增援的原因。没有执行代码或写入文件的权限。\n':'';
      const msg=review+context+(deliveries?'成员当前交付摘要：\n'+deliveries+'\n':'')+this.roster(t)+'\n收到来自 '+address({id:m.from})+' 的工作留言：\n'+m.body+
        '\n'+replyInstruction;
      job.startRequested=true;
      const effort=this.host.effort(actualModel,t.effort,model);m.effort=effort;
      this.host.usage.start(thread,t.id,actualModel);
      const r=await this.host.api.call('turn/start',{threadId:thread,...(effort?{effort}:{}),input:[{type:'text',text:msg}]});
      if(this.jobs.get(t.id)!==job)return;
      this.acceptThread(job);job.turn=r.turn.id;m.turn=job.turn;
      if(job.turn)m.deliveredAt??=Date.now();
      this.host.changed();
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
          if(method==='item/completed'&&p.item?.type==='agentMessage')
            this.progress(job.t,p.item.text,id,job.m,true);
        }
        return true;
      }
      if(!id)return true;
    }
    this.applyNotice(job,method,p);
    return true;
  }
  replayEarly(job){
    if(job.early)this.resolvePending();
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
      job.m.deliveredAt??=job.m.started;
      this.host.record(job.t,'mailRead',job.m.body,job.m.from,{mailId:job.m.id});this.host.changed();
      this.replayEarly(job);
      if(this.jobs.get(job.t.id)!==job)return;
      if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});
      this.host.tick();
    }else if(method==='item/started' && p.item?.type==='agentMessage'){job.result='';job.commentary=p.item.phase==='commentary';}
    else if(method==='item/agentMessage/delta')job.result+=p.delta||'';
    else if(method==='item/completed' && p.item?.type==='agentMessage'){
      if(p.item.phase)job.commentary=p.item.phase==='commentary';
      job.result=p.item.text||job.result;this.progress(job.t,job.result,job.turn,job.m);
    }
    else if(method==='turn/completed')this.completeTurn(job,p);
  }
  completeTurn(job,p){
    // Recover only an explicit final answer from this exact turn. Never
    // treat a tool result, file name, or inline steering as a receipt.
    if(job.turn&&job.turn===p.turn.id&&p.turn.status==='completed'&&
       (job.commentary||!job.result.trim())&&Array.isArray(p.turn.items)){
      const finals=p.turn.items.filter(x=>x.type==='agentMessage'&&x.phase==='final_answer'&&typeof x.text==='string');
      if(finals.length===1){job.result=finals[0].text;job.commentary=false;}
    }
    if(p.turn.error)this.host.dispatch.throttle(p.turn.error);
    if(p.turn.status==='completed')this.finish(job,'handled');
    else this.finish(job,'failed',p.turn.error?.message||p.turn.status);
  }
  finish(job,status,error){
    const {m,t}=job;
    // A stop request decides the outcome first, so letters injected into this turn fail with it.
    if(m.stopRequested){status='failed';error='用户手动停止本次通信';}
    job.result=this.receipts(t,job.thread,job.turn,job.result,job.commentary);
    this.endTurn(t,job.turn,status==='handled'?'completed':'failed');
    // Stopped, failed after a fresh restore, or a turn/start with no confirmed turn: the session is not reusable.
    if(status!=='handled' && (m.stopRequested || job.restoring || job.restored || (job.startRequested && !job.turn)))this.dropThread(job);
    m.stalled=false;delete m.stopRequested;this.jobs.delete(t.id);m.status=status;m.ended=Date.now();
    if(job.early)this.resolvePending();
    const present=this.member(t.id)===t;
    if(status==='handled'){
      this.acceptThread(job);
      if(job.summary){this.summaryCache.clear();this.summaryCache.set(job.thread,job.summary);}
      this.recordAnswer(m,t,job.commentary?'':job.result.trim());
      this.host.dispatch.success();
      if(m.reply&&present&&t===this.host.s.planner)this.host.addReview(m,m.reply);
      if(m.reply)this.route(t,this.finalText(t,m.reply,job.turn,m),m);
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
