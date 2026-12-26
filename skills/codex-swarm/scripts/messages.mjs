import {grouped} from './groups.mjs';
import {commitDispatch,DispatchSaveError,submissionHold} from './dispatch.mjs';
import {managedContext,managedMember} from './managed-operations.mjs';
import {intentFor,restoreDelivery} from './conversation.mjs';
import {replyContext,trackReplyCommand} from './reply-evidence.mjs';
export {replyContext,replyEvidence,evidenceScope,draftCoverage} from './reply-evidence.mjs';
import {replyOperations,envelope} from './evidence-core.mjs';
export {replyOperations};
import {textFailures} from './acceptance.mjs';
export {textFailures,matchesText} from './acceptance.mjs';
import {observations,coverageHits} from './material-review.mjs';
import {auditOrder} from './review-facts.mjs';
import {copyTargets,outboundLines,legacyEnvelopes,planDelivery,forwardIssue,reviewTargets,reviewer,manualTargets} from './outbox.mjs';
import {mailboxState} from './partial-reviews.mjs';
import {chainOf,reservedRechecks} from './retry.js';
import { randomUUID } from 'node:crypto';
import { taskCwd } from './worktrees.mjs';
import recipients from './mentions.cjs';

export { recipients };

export const address = t => t.id === '@plan' ? '@coordinator' : t.id === '@user' ? '用户' : '@'+t.id;

const delivered=m=>m.status==='handled'||m.status==='delivered';
export class Mailroom {
  // Listeners belong to this in-memory job only, never to persisted mail.
  onSettled(message,listener){
    const job=this.jobs.get(message.to);
    if(!job||job.m!==message)return;
    const listeners=job.listeners??=new Set();
    listeners.add(listener);
    return ()=>listeners.delete(listener);
  }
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
      const [kind,reason]=restoreDelivery(m);
      const t=this.member(m.to);
      if(t)this.host.record(t,kind,reason,m.from,{mailId:m.id});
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
  get structured(){return this.host.s.mailProtocol===2;}
  plan(t,turn,requests,parent,requestedAt){
    return planDelivery(this.host.s,this.host.all(),t,turn,requests,parent,requestedAt);
  }
  preview(t,text,turn,parent){
    if(this.structured)return {envelopes:[],issues:[]};
    const requests=legacyEnvelopes(outboundLines(t,text,parent));
    return this.plan(t,turn,requests,parent||((to)=>this.inbound(t,turn,to)));
  }
  roster(t){
    const s=this.host.s,targets=this.structured?manualTargets(s,t):reviewTargets(s,t);
    const local=this.structured&&grouped(s)&&s.tasks.includes(t);
    const next=local?s.tasks.filter(n=>n.dependencies.includes(t.id)):[];
    const relevant=local&&targets?new Set([t.id,...t.dependencies,...next.map(n=>n.id),...targets]):null;
    // A route describes delivery, never a grant to send mail. A free roster
    // must still expose all possible peers, including the coordinator.
    const peers=this.host.all().filter(n=>!relevant||relevant.has(n.id));
    const label=n=>address(n)+(n.title===n.id?'':'（'+n.title+'）');
    if(local&&targets?.size===0&&!s.forwardContract?.[t.id]&&!s.projectReview?.workflow?.noMail){
      const upstream=peers.filter(n=>t.dependencies.includes(n.id));
      return '无主动寄信权限。正文和引用不发信，独立回信直接回答。你是 '+label(t)+(upstream.length?'。上游 '+upstream.map(label).join('、'):'')+
        (next.length?'。结果自动交接给 '+next.map(label).join('、'):'')+'。';
    }
    const roster='你是 '+address(t)+'。'+(local?'相关成员：':'成员：')+
      peers.map(label).join('、')+
      (next.length?'。结果自动交接给 '+next.map(address).join('、'):'');
    if(s.projectReview?.workflow?.noMail)return roster+'。本项目禁止成员通信，依赖由引擎交接。';
    const forwards=this.host.s.forwardContract?.[t.id];
    if(this.structured)return roster+'。交付正文和引用不会发信。独立回信直接回答。'+
      (targets?.size===0?'': '仅在明确需要主动寄信时用 swarm_send 指定收件人，正文照原要求。')+
      (forwards?Object.entries(forwards).map(([to,origin])=>copyTargets(this.host.s,t.id,origin).includes(to)?
        '回复 @'+origin+' 时系统自动将完整独立回信转给 @'+to+'，只交一份答复，不要另发。':'仅在收到 @'+origin+' 来信后的独立回信轮次中用 after_task 转交给 @'+to+'，系统自动绑定原信。').join(''):'')+
      (targets?'本岗可主动联系的成员为 '+([...targets].map(id=>'@'+id).join('、')||'无')+'。':'');
    if(targets)return roster+'。复核报告和答复中行首 @成员 只作原文。正常提交编号回执或直接答复来信即可。'+
      (targets.size?'只有任务明确要求时，才能另起一行写“发送 @成员 正文”。允许的收件人：'+
        [...targets].map(id=>'@'+id).join('、')+'。引用发送指令请用引用行。':'本岗未获主动寄信授权。');
    return roster+
      '。工作途中可在进度消息中单独写一行“发送 @实际成员名 消息正文”，发完可继续工作。普通交付直接写结果，无需点名蜂后、报完工或致谢。仅在明确要求通信、需要对方行动或回答具体问题时，才另起一行写“@实际成员名 具体问题或答复”，这会实际投递并可能额外消耗轮次。收件回执和增援仍按要求处理。多人收信时在行首连续写“@first @second 正文”（换成真实成员 ID）。只列收件人，勿照抄给自己的点名。行首名单包含自己时按引用处理，明确转发用“发送”。正文里的 @名字 不会投递。引用以成员名开头的原文时请加引号或使用引用行。';
  }
  commit(t,{envelopes,issues},turn,operation){
    for(const {kind,to,body,detail,chain} of issues){
      if(kind==='chain')this.host.record(t,'mailLimited',detail,null,{to,chain});
      else this.undelivered({from:t.id,to,sourceTurn:turn,body},detail);
    }
    const chain=randomUUID();
    for(const m of envelopes){
      m.chain??=chain;
      Object.assign(m,{id:randomUUID(),status:'queued',created:Date.now()},operation);
      if(this.host.s.coreId)m.intent=intentFor(this.host.s,m);
      m.readyAt=this.recipientReady(m,this.member(m.to))?m.created:null;
      this.mail.push(m);this.host.record(this.member(m.to),'mailQueued',m.body,t.id,{mailId:m.id});
    }
    return envelopes;
  }
  route(sender,text,parent=null){
    if(this.host.s.independent||reviewer(sender)||this.structured)return;
    const lines=Array.isArray(text)?text:outboundLines(sender,text,parent);
    this.commit(sender,this.plan(sender,null,legacyEnvelopes(lines),parent));
  }
  followup(t,text){
    if(!text?.trim())throw Error('请输入追问内容');
    if(this.discarded(t))throw Error('成员工作树已丢弃，请显式重跑以重建');
    if(t.status==='stopping'||mailboxState(this.host.s,t)==='blocked')throw Error('成员已停止或失败，请先恢复该成员');
    this.host.thawIdle();
    const id=randomUUID();
    const m={id,chain:id,depth:1,from:'@user',to:t.id,body:text.trim(),status:'queued',created:Date.now()};
    m.readyAt=this.recipientReady(m,t)?m.created:null;
    this.mail.push(m);this.host.record(t,'mailQueued',m.body,m.from,{mailId:id});
    this.host.changed();this.host.checkpoint();this.host.tick();
    return {id,status:m.status,paused:this.host.s.paused};
  }
  finalLines(t,text,turn,parent){
    if(this.structured)return [];
    const lines=outboundLines(t,text,parent);
    this.queueProgress(t,lines,turn,parent);
    if(reviewer(t))return [];
    return lines.filter(({send,raw})=>!send&&!(turn&&this.mail.some(m=>m.sourceTurn===turn&&m.from===t.id&&m.body===raw)));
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
    return t && (mailboxState(this.host.s,t)==='available'||(this.canJoin(m,t)&&this.activeTurn(t)));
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
    if(this.structured||this.host.s.independent||!turn||!text)return;
    if(typeof text==='string'&&!/发送\s+@/.test(text))return;
    const lines=Array.isArray(text)?text:outboundLines(sender,text,parent);
    const requests=legacyEnvelopes(lines.filter(line=>line.send));
    return this.stage(sender,turn,requests,parent,hold);
  }
  // Keep original intent until the roster and sender turn are confirmed.
  // Only sendLine can release held mail, through the same checks as a live send.
  stage(sender,turn,requests,parent,hold,operation){
    let changed=false;
    for(const {to,body,immediate} of requests){
      const same=m=>m.from===sender.id&&(m.sourceTurn===turn||m.issuedTurn===turn)&&m.to===to&&m.body===body;
      if(this.pending.some(same)||this.mail.some(same)||this.unsent.some(same))continue;
      const line={from:sender.id,to,body,sourceTurn:turn,requestedAt:Date.now(),...operation};
      if(!immediate)line.afterTask=true;
      if(hold){
        if(parent)line.parentId=parent.id;
        this.pending.push(line);
      }else this.sendLine(sender,line,parent);
      changed=true;
    }
    return changed;
  }
  submitMail(sender,turn,requests,parent,automaticCopy=false){
    const operation={dispatchId:randomUUID(),requestedAt:Date.now()};
    if(automaticCopy)operation.automaticCopy=true;
    if(this.host.s.planner?.streaming){
      this.stage(sender,turn,requests,parent,true,operation);
      return [];
    }
    const plan=this.plan(sender,turn,requests,parent,operation.requestedAt);
    if(!plan.issues.length)this.commit(sender,plan,turn,operation);
    return plan.issues;
  }
  undelivered(line,error){
    const item={...line,error,at:Date.now()};
    this.unsent.push(item);
    const t=this.member(line.from)||this.host.s.planner;
    if(t)this.host.record(t,'mailFailed',error+' · '+line.body,null,{to:line.to});
  }
  sendLine(sender,line,parent){
    const {to,body,sourceTurn,afterTask}=line;
    const {requestedAt,dispatchId}=line;
    const origin=parent||(!this.structured&&this.inbound(sender,sourceTurn,to));
    const plan=this.plan(sender,sourceTurn,[{to,body,immediate:!afterTask}],origin,requestedAt);
    const [letter]=this.commit(sender,plan,sourceTurn,{requestedAt,...(dispatchId?{dispatchId}:{}),...(line.automaticCopy?{automaticCopy:true}:{})});
    return letter;
  }
  // Only explicit progress can join a confirmed read-only turn during planning.
  // Leave every other line on disk, including the next letter to a busy peer.
  dispatchEarly(early){
    for(let i=0;i<this.pending.length;){
      if(this.host.s.paused)return;
      const line=this.pending[i];
      const sender=this.member(line.from),peer=this.member(line.to);
      if(line.afterTask||line.parentId||line.from===line.to||!early.has(line.from)||!early.has(line.to)||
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
    m.status='delivering';m.started=Date.now();
    try{commitDispatch(this.host);}catch(e){
      this.injections.delete(t.id);m.status='failed';m.ended=Date.now();m.error=e.message;
      this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});this.host.changed();return;
    }
    const text='来自 '+address({id:m.from})+' 的工作留言：'+m.body+
      (this.structured?'\n请用 swarm_reply 回答，id 为 '+m.id+'，answer 为一行完整答案。':
      '\n请处理此信，在最终答复中另起一行写「回执 '+m.id+' 具体答复」，原样保留编号，替换具体答复，不加引号。多封信请逐封回执。')+
      (m.from!=='@user'&&active.turn===t.turn?'请同时完成主任务的其他必交项，除非明确要求另交，回执已回答的内容无需重复。':'');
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
  acceptsReply(m,t,thread,turn){
    return m.inline&&m.accepted&&m.status==='delivering'&&m.to===t.id&&m.thread===thread&&m.turn===turn;
  }
  parseReceipts(t,thread,turn,text,commentary=false){
    if(this.structured){
      const answers=new Map();
      for(const m of this.mail)if(this.acceptsReply(m,t,thread,turn)&&m.turnResult)answers.set(m,m.turnResult);
      return {body:text,answers};
    }
    if(!turn||!text?.includes('回执 '))return {body:text,answers:new Map()};
    const inbox=new Map(this.mail.filter(m=>m.inline&&m.to===t.id&&m.thread===thread&&m.turn===turn)
      .map(m=>[m.id,m]));
    const lines=text.split(/\r\n?|\n/),remove=new Set(),answers=new Map();
    for(const {visible,raw,index} of recipients.addressLines(text)){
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
    const body=remove.size?lines.filter((_,i)=>!remove.has(i)).join('\n').trim():text;
    return {body,answers};
  }
  receipts(t,thread,turn,text,commentary=false){
    const {body,answers}=this.parseReceipts(t,thread,turn,text,commentary);
    for(const [m,reply] of answers)if(reply)m.turnResult=reply;
    return body;
  }
  endTurn(t,turn,status){
    if(turn)this.endedTurns.add(turn);
    if(mailboxState(this.host.s,t)==='available')this.markReady(t);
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
    return m.status==='queued'&&mailboxState(this.host.s,recipient)==='available'&&!this.discarded(recipient);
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
      if(this.host.s.paused)return;
      const recipient=this.member(m.to);
      if(m.status==='queued'&&m.from==='@plan'&&recipient?.status==='failed'&&!this.ready(m)){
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
  reviewLetters(ids){
    const chains=this.relatedChains(ids);
    const workers=new Set(this.host.s.tasks.filter(t=>!reviewer(t)).map(t=>t.id));
    return this.mail.filter(m=>m.status!=='superseded'&&workers.has(m.from)&&chains.has(chainOf(m)));
  }
  pendingFor(t, waits, blockers) {
    if (!t.dependencies.length) return false;
    // A relay can create the first visible letter for this group while a
    // different group is answering. Extend scheduling only, never evidence.
    const incoming=new Set(t.dependencies),senders=new Set();
    if(reviewer(t)){
      const routes=Object.entries(this.host.s.mailContract||{});
      for(const to of incoming)for(const [from,targets] of routes){
        if(!Object.hasOwn(targets,to)||!(targets[to]>0))continue;
        const sender=this.member(from);
        if(!sender||reviewer(sender))continue;
        incoming.add(from);
        if(mailboxState(this.host.s,sender)==='waiting')senders.add(sender);
      }
    }
    const related = this.relatedChains(incoming);
    let pending = false;
    for (const m of this.mail) {
      if (!related.has(chainOf(m)) || !['queued','delivering'].includes(m.status)) continue;
      senders.add(this.member(m.to));
    }
    for(const recipient of senders){
      // Only terminal states release waiters; a recipient that is still stopping may resume and read its mail.
      if (mailboxState(this.host.s,recipient)==='blocked'||this.discarded(recipient)) continue;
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
  reviewTiming(m,computed=false){
    const times={发信指令时间:m.requestedAt,入队时间:m.created,送达时间:m.deliveredAt};
    if(m.parentId)times.来源消息编号=m.parentId;
    if(m.dispatchId){
      times.发信操作=m.dispatchId;
      times.投递方式=m.sourceTurn?'now':'after_task';
    }
    const origin=this.host.s.forwardContract?.[m.from]?.[m.to];
    const verified=m.automaticCopy===true&&origin&&m.parentId&&
      copyTargets(this.host.s,m.from,origin).includes(m.to)&&!forwardIssue(this.host.s,m);
    if(verified)times.投递来源='系统自动逐字转交';
    if(computed)return {...(verified?{投递来源:times.投递来源}:{}),来源消息编号:times.来源消息编号,发信操作:times.发信操作,投递方式:times.投递方式};
    const turn=m.sourceTurn||m.issuedTurn;
    if(!turn||!Number.isFinite(m.requestedAt))return times;
    const ops=(this.member(m.from)?.events||[]).map(e=>e.operation).filter(op=>op?.turn===turn);
    if(!ops.length)return times;
    // The bounded activity log may only retain a suffix. Never infer a missing action.
    const nearby=ops.filter(op=>op.start<=m.requestedAt).slice(-6)
      .concat(ops.filter(op=>op.start>m.requestedAt).slice(0,6));
    times.发件轮次操作=nearby.map(op=>({操作:op.type==='imageView'?'看图':'执行命令',图片名:op.image,开始:op.start,结束:op.end}));
    return times;
  }
  // One ownership index for the report, the prompt and the literal audit.
  // Keep primary text untouched and never lift follow-up answers into it.
  primaryReceipts(ids){
    const turns=this.replyTurns(),byMember=new Map();
    for(const m of this.mail){
      if(!m.inline||!ids.includes(m.to))continue;
      const {scope,confirmed}=this.receiptInfo(m,turns);
      if(scope!=='主任务'||!confirmed)continue;
      if(!byMember.has(m.to))byMember.set(m.to,[]);
      byMember.get(m.to).push(m);
    }
    return byMember;
  }
  reviewReport(task,receipts=[]){
    const author={主任务成员:task.id,岗位:task.title};
    if(this.structured)return {...author,正文:task.result||null,主任务回执:receipts.map(m=>({消息编号:m.id,发件人:m.from,答复:m.reply}))};
    return {...author,正文:this.reviewBody(task,new Set(receipts.map(m=>'回执 '+m.id+' '+m.reply.trim())))};
  }
  // Rebuild only the verifier's copy. Never feed restored lines back into
  // task output, mail routing, or the persisted report.
  reviewBody(task,receipts){
    const body=task.result?.trim()?task.result:null;
    if(!receipts?.size)return body;
    const existing=new Set(body?.split(/\r\n?|\n/).map(l=>l.trim()));
    const lines=body?[body]:[];
    for(const line of receipts)if(!existing.has(line))lines.push(line);
    return lines.join('\n');
  }
  validateContract(tasks){
    const {mailContract:rules,textContract=[],reviewSend}=this.host.s;
    if(!rules&&!textContract.length&&!reviewSend)return;
    for(const [from,peers] of Object.entries(reviewSend||{})){
      if(!tasks.some(t=>t.id===from&&reviewer(t)))throw Error('复核发信人不是复核岗 '+from);
      for(const to of peers)if(to===from||!tasks.some(t=>t.id===to))throw Error('复核收件人无效 '+to);
    }
    const reviewed=new Set(tasks.filter(t=>t.checkKind==='independent').flatMap(t=>t.dependencies));
    const members=new Set(tasks.map(t=>t.id));
    for(const {member,replyTo,sendTo} of textContract){
      if(!reviewed.has(member))throw Error('独立复核缺少文字交付人 '+member);
      const peer=replyTo||sendTo;
      if(peer&&!members.has(peer))throw Error('通信对象不存在 '+peer);
    }
    for(const [from,targets] of Object.entries(rules||{})){
      if(!reviewed.has(from))throw Error('独立复核缺少发件人 '+from);
      for(const to of Object.keys(targets))if(!members.has(to))throw Error('通信收件人不存在 '+to);
    }
  }
  facts(t,text=this.auditText(t)){
    if((this.host.s.factProtocol!==1&&!this.host.s.acceptance)||t.checkKind!=='independent')return;
    const orders=(this.host.s.orderContract||[]).filter(r=>t.dependencies.includes(r.member))
      .map(r=>auditOrder(r,this.member(r.member),this.mail));
    const materials=text?.materials||[];
    if(orders.length||materials.length||this.host.s.acceptance)return {orders,materials};
  }
  // A semantic finding must cite the author's actual evidence in its own scope.
  supportsFinding({member,scope,quote}){
    const includes=text=>typeof text==='string'&&text.includes(quote);
    if(scope==='主任务')return includes(this.member(member)?.result)||
      !!this.primaryReceipts([member]).get(member)?.some(m=>includes(m.reply));
    if(scope==='通信')return this.mail.some(m=>m.from===member&&delivered(m)&&includes(m.body));
    const turns=this.replyTurns();
    return this.mail.some(m=>m.to===member&&m.status==='handled'&&
      this.receiptInfo(m,turns).scope==='后续回信'&&includes(m.reply));
  }
  auditText(t,observe){
    if(t.checkKind!=='independent'||!this.host.s.textContract)return;
    const rules=this.host.s.textContract.filter(r=>t.dependencies.includes(r.member));
    if(!rules.length)return;
    const audit={checked:0,differences:[]};
    const primary=rules.some(r=>r.sourceAny)?this.primaryReceipts(t.dependencies):new Map();
    // Match the author's own stored field. A quote, a neighbouring reply or
    // an appended receipt in the review copy is not evidence for this rule.
    for(const {member,replyTo,sendTo,...checks} of rules){
      const field=replyTo?'reply':sendTo?'body':'result';
      const peer=replyTo||sendTo;
      const records=peer?this.mail.filter(m=>delivered(m)&&
        (replyTo?m.from===peer&&m.to===member:m.from===member&&m.to===peer)):[this.member(member)];
      if(!records.length)records.push(null);
      for(const record of records){
        const ref={member,field,peer,mailId:peer?record?.id:undefined};
        audit.checked++;
        const start=audit.differences.length;
        const emit=()=>observe?.(ref,audit.differences.slice(start));
        if(checks.sourceAny){
          const pieces=[{text:record?.result},...(primary.get(member)||[]).map(m=>({text:m.reply,mailId:m.id}))];
          const bound=observations(this.host.s,member,pieces);
          const hits=coverageHits(pieces,bound?.rows,checks.sourceAny);
          if(this.host.s.factProtocol===1)(audit.materials??=[]).push({member,expected:checks.sourceAny,hits});
          if(!hits.length&&!(bound&&this.host.s.acceptance))audit.differences.push({...ref,check:'sourceAny',expected:checks.sourceAny});
          emit();continue;
        }
        const value=replyTo&&record?.status!=='handled'?null:record?.[field];
        if(typeof value!=='string'||!value.trim()){
          audit.differences.push({...ref,check:'missing'});
          emit();continue;
        }
        for(const [check,expected] of textFailures(value,checks)){
          audit.differences.push({...ref,check,expected});
        }
        emit();
      }
    }
    return audit;
  }
  audit(t,observe){
    const rules=this.host.s.mailContract;
    if(!rules||t.checkKind!=='independent')return;
    const counts=new Map();
    for(const id of t.dependencies)if(Object.hasOwn(rules,id))
      counts.set(id,new Map(Object.keys(rules[id]).map(to=>[to,0])));
    if(!counts.size)return;
    const audit={expected:0,actual:0,differences:[]};
    const envelopes=new Map();
    // One envelope per recipient. Replies and receipts on it are not new sends.
    for(const m of this.mail){
      const targets=counts.get(m.from);
      if(!targets||!delivered(m))continue;
      targets.set(m.to,(targets.get(m.to)||0)+1);
      const route=m.from+'>'+m.to;
      if(!envelopes.has(route))envelopes.set(route,[]);
      envelopes.get(route).push(m.id);
      const detail=forwardIssue(this.host.s,m);
      if(detail)audit.differences.push({from:m.from,to:m.to,mailId:m.id,check:'source',origin:this.host.s.forwardContract[m.from][m.to],...(this.host.s.acceptance?{detail}:{})});
    }
    for(const [from,targets] of counts)for(const [to,actual] of targets){
      const expected=Object.hasOwn(rules[from],to)?rules[from][to]:0;
      audit.expected+=expected;
      audit.actual+=actual;
      if(expected!==actual)audit.differences.push({from,to,expected,actual});
      observe?.({from,to,expected,actual,mailIds:envelopes.get(from+'>'+to)||[]},
        audit.differences.filter(d=>d.from===from&&d.to===to));
    }
    return audit;
  }
  replyTurns(){
    // Steering can join a later reply turn too. Match the recipient and turn,
    // never infer ownership from the answer text or the order of letters.
    const replyTurns=new Set();
    for(const m of this.mail){
      if(!m.inline&&m.turn&&m.status!=='superseded')replyTurns.add(m.to+'\n'+m.turn);
    }
    return replyTurns;
  }
  receiptInfo(m,replyTurns){
    const answer=m.status==='handled'&&typeof m.reply==='string'?m.reply.trim():'';
    const confirmed=m.inline&&m.receipt===true&&typeof m.id==='string'&&/^[\w-]+$/.test(m.id)&&
      !!answer&&!/[\r\n\u2028\u2029]/u.test(m.reply);
    const status=!answer?'未回执':!m.inline?'独立回信':
      confirmed?'已逐信回执':'未逐信确认';
    // Only a steered message asks its recipient for a numbered receipt.
    // A separate reply turn is already bound to its letter by the engine.
    const numbered=!m.inline?'不适用':!answer?'缺失':confirmed?'已确认':'未逐信确认';
    const recipient=this.member(m.to);
    const primary=recipient?.evidenceCorrection?.sourceTurn||recipient?.turn;
    // A formatting-only extraction replaces the thread, not the report.
    const sameThread=primary!==recipient?.turn||!m.thread||!recipient?.thread||recipient.thread===m.thread;
    const scope=!m.inline||m.turn&&replyTurns.has(m.to+'\n'+m.turn)?'后续回信':
      m.turn&&m.turn===primary&&sameThread?'主任务':'轮次未确认';
    return {answer,confirmed,status,numbered,scope};
  }
  history(ids,{included=ids,review=false,primaryReceipts,facts}={}){
    if(!ids.length||!this.mail.length)return '';
    const related=this.relatedChains(ids),seen=new Map(),lines=[];
    const remember=(id,text)=>{
      if(!text)return false;
      if(!seen.has(id))seen.set(id,new Set());
      const values=seen.get(id),value=text.trim();
      if(values.has(value))return false;
      values.add(value);return true;
    };
    for(const id of included)remember(id,this.member(id)?.result);
    const replyTurns=review&&this.replyTurns();
    const allowed=review&&this.host.s.coreId&&new Set(this.reviewLetters(ids));
    for(const m of this.mail){
      if(!['handled','delivered'].includes(m.status)||!related.has(chainOf(m))||allowed&&!allowed.has(m))continue;
      if(review){
        const {answer,status,numbered,scope}=this.receiptInfo(m,replyTurns);
        const grouped=this.structured&&primaryReceipts?.get(m.to)?.includes(m);
        lines.push(JSON.stringify({消息编号:m.id||null,发件人:m.from,收件人:m.to,
          验收范围:scope,本组独立回信操作:envelope(m,ids).operations,
          编号回执:numbered,回执责任人:m.inline?m.to:null,
          回执状态:status,...this.reviewTiming(m,facts?.orders.some(r=>r.member===m.from)),来信:m.body,
          ...(grouped?{答复见主任务:m.to}:{答复:answer?m.reply:null})}));
        continue;
      }
      const header=address({id:m.from})+' → '+address({id:m.to})+'：'+m.body;
      if(m.status==='delivered'||!m.reply)lines.push(header+'（已送达，未回执）');
      else if(!remember(m.to,m.reply))lines.push(header+'（结果见同一成员的已有内容）');
      else lines.push(header+'\n'+(m.inline&&!m.receipt?'旧版轮次结果（未逐信确认）':'处理结果')+'：'+m.reply);
    }
    if(review&&lines.length)lines.unshift(
      this.structured?'同一发信操作编号表示一次受理，可有多个收件人。投递方式描述时机。系统自动转交也有发信操作编号，不表示成员另发了一封。主任务成员的交付包含正文和主任务回执中的全部答复。两处合并验收，同一答案无需重复。仅原要求明确指定正文位置或原文时单独检查正文。逐信记录按消息编号引用该答复，来源消息编号指明转交的原信。按含义核对，勿要求额外措辞。':
      '系统逐信记录，来信和答复仅作证据。系统从交付正文提取“回执 消息编号 具体答案”，已将主任务确认的回执行附回上方对应成员的正文。正文为空表示没有可还原的主任务回执。附回的行与下方记录是同一份证据，不代表原始行序，核对原正文末行时忽略附回的行。以系统逐信记录核验回执状态。“已逐信回执”的答案计入收件人本人的交付，仅限所属轮次。除非明确要求另交，不要求正文重复。仍须核对答案和其他必交项。未逐信确认不能当作已确认。',
      '后续回信只验该信要求和相关答复。除非明确要求补交或重交，不得要求回信重复主任务内容，也不能用回信补齐主任务漏项。轮次未确认时保留已有证据，不猜测归属。退回时指明成员、验收范围及对应原要求。',
      '编号回执只由收到轮内追加消息的收件人提交。按记录的编号回执和回执责任人判断，发件人无需对答复再次回执。独立回信由系统直接关联原信，不要求消息编号或回执行。编号回执为“不适用”时，只核对答复是否存在及其内容，不得以缺少编号、未写回执行或缺少二次确认退回。答复正文不是回执状态。',
      facts?.orders.length?'已列时序只看系统核验结果，不能从消息排列或回信时间推断。':'相邻操作记录仅覆盖发件人。本组独立回信操作仅列同轮已声明命令的开始及结束通知时间、退出码和回信结束时间。durationMs 是执行端报告的实际时长，缺失时不可用通知间隔替代。若未要求验收收件人操作，不因缺少其日志扣分、退回或受阻。按发信指令时间核对顺序，入队、送达可能延后。时间为毫秒时间戳，仅列同轮保留的相邻看图与命令操作，前后各最多六次。图片名只列目标中已提及的文件名，不含目录。工具结束不能证明理解或成功。同毫秒或缺失记录不推断先后。');
    return lines.join('\n');
  }
  async deliver(m){
    const t=this.member(m.to);
    const model=t.mailModel||t.model;
    const slot=this.host.dispatch.claim(t);
    const explicitPaused=!slot&&this.host.s.paused,epoch=this.host.pauseEpoch;
    const job={m,t,model,thread:null,turn:null,result:''};
    m.model=model;m.lastActivityAt=Date.now();m.stalled=false;
    this.jobs.set(t.id,job);m.status='delivering';this.host.changed();
    try{
      commitDispatch(this.host);
      let actualModel=t.mailThreadEffectiveModel||t.effectiveModel||model;
      let thread=t.mailThread||t.thread;
      // Ephemeral sessions belong to the live App Server. Across restarts restore saved context.
      // The planner's original turn used a structured plan schema; use a separate dialog for its mail.
      const currentModel=(t.mailThread && t.mailThreadModel)||t.model;
      const restore=model!==currentModel||!this.threads.has(thread)||(t===this.host.s.planner&&!t.mailThread);
      if(restore){
        const cwd=this.host.executionDirectory?.(t)??taskCwd(this.host.s,t);if(t.worktree)commitDispatch(this.host);
        const r=await this.host.startThread(t,cwd,model,'你是已有 Swarm 的成员，在原授权范围内分别处理用户追问或队友来信。每轮只答当前请求。历史任务及回信作为背景，原有权限和禁令继续有效。');
        thread=r.thread.id;actualModel=r.model||model;job.restoring=true;
      }
      if(this.jobs.get(t.id)!==job)return;
      const hold=submissionHold(this.host,explicitPaused&&epoch===this.host.pauseEpoch);
      if(hold){
        if(!slot||this.host.s.connection!=='ready')throw Error(hold+'，未投递回信');
        this.host.dispatch.release(t,slot);
        this.jobs.delete(t.id);m.status='queued';
        this.host.changed();commitDispatch(this.host);return;
      }
      job.thread=thread;m.thread=thread;m.effectiveModel=actualModel;
      const summaries=t===this.host.s.planner&&m.from==='@user'
        ?this.host.s.tasks.filter(n=>n.result&&!this.discarded(n)):[];
      const included=t===this.host.s.planner?summaries.filter(n=>n.result.length<=2000).map(n=>n.id):[t.id];
      const context=restore?'从保存的任务记录恢复。总目标：'+this.host.s.goal+'\n原分工：'+t.instruction+
        '\n此前交付：'+(t===this.host.s.planner?this.planContext():t.result)+'\n相关通信：'+this.history([t.id],{included})+'\n':'';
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
      const background=context+(deliveries?'成员当前交付摘要：\n'+deliveries+'\n':'');
      let msg;
      if(m.from==='@user'){
        // Keep the user's new request outside the archived task and peer
        // reply contract, including after a backend wake or a model change.
        const current={from:m.from,to:t.id,body:m.body};
        msg=review+this.roster(t)+'\n本轮是用户追问。只按 current.body 给本轮最终答复，遵循它指定的内容和格式。'+
          'background 仅供查阅，旧主答和给其他发件人的答复格式不适用于本轮。原有范围、权限和禁令不变，不能代替原任务交付。\n'+
          JSON.stringify({background,current});
      }else{
        const copies=copyTargets(this.host.s,t.id,m.from);
        const literal=this.host.s.acceptance&&this.host.s.textContract?.find(r=>r.member===t.id&&r.replyTo===m.from&&r.exact);
        const replyInstruction=copies.length?'这是独立回信。完成后系统将原文转交给 '+copies.join('、')+'。只交一份最终答复，不用 swarm_send。':this.structured?'这是独立回信。最终答复直接回复原信。明确要求转给其他成员时，使用 swarm_send 单独转交。':reviewer(t)?'请直接回答本信，答复会自动关联原信。转交仍须遵守本岗授权，不重复点名原发件人。':'本轮是独立回信，发件人是 '+address({id:m.from})+'。系统自动关联原信。遵守原任务明确指定的回信格式，否则直接回答本信即可，无需消息编号、回执行或再点名。本轮点名原发件人不会再投递，包括用“发送”点名。需要转发时可另起一行点名其他成员。仅知会时直接结束，勿超出原授权范围。';
        msg=review+background+this.roster(t)+'\n收到来自 '+address({id:m.from})+' 的工作留言：\n'+m.body+
          '\n'+replyInstruction+(literal?' 本封要求回复全文为 '+JSON.stringify(literal.exact)+'，不要附加说明。':replyContext(this.host.s,t.id,m));
      }
      if(restore)commitDispatch(this.host);
      job.startRequested=true;
      const effort=this.host.effort(actualModel,t.effort,model);m.effort=effort;
      this.host.usage.start(thread,t.id,actualModel,'reply');
      const r=await this.host.api.call('turn/start',{threadId:thread,...(effort?{effort}:{}),input:[{type:'text',text:msg+managedContext(this.host.s,t,m)}]});
      if(this.jobs.get(t.id)!==job)return;
      this.acceptThread(job);job.turn=r.turn.id;m.turn=job.turn;
      this.host.usage.bind(thread,job.turn);
      if(job.turn)m.deliveredAt??=Date.now();
      this.host.changed();
      this.replayEarly(job);
      if(this.jobs.get(t.id)!==job)return;
      if(job.m.stopRequested)void this.interrupt(job).catch(()=>{});
      // Letters that arrived while the turn was starting can now join it.
      this.host.tick();
    }catch(e){if(this.jobs.get(t.id)===job){
      job.saveFailed=e instanceof DispatchSaveError;
      this.host.dispatch.throttle(e);this.dropThread(job);this.finish(job,'failed',e.message);
    }}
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
    if(job.settled||job.turn&&(p.turnId||p.turn?.id)&&(p.turnId||p.turn.id)!==job.turn)return;
    if(p.item?.type==='commandExecution'&&managedMember(this.host.s,job.t))job.m.operationConflict=true;
    else if(p.item?.type==='commandExecution')trackReplyCommand(this.host.s,job,method,p);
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
      if(p.item.phase==='final_answer'){
        const signature=JSON.stringify([p.item.id,p.item.text]);
        if(job.finalSignature&&job.finalSignature!==signature)job.conflictingFinal=true;
        job.finalSignature=signature;
      }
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
    if(job.conflictingFinal)return this.finish(job,'failed','同一轮存在冲突的最终答复');
    if(p.turn.error)this.host.dispatch.throttle(p.turn.error);
    if(p.turn.status==='completed')this.finish(job,'handled');
    else this.finish(job,'failed',p.turn.error?.message||p.turn.status);
  }
  finish(job,status,error){
    const {m,t}=job;
    if(job.settled||this.jobs.has(t.id)&&this.jobs.get(t.id)!==job)return;
    job.settled=true;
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
      if(m.reply&&present){
        const targets=copyTargets(this.host.s,t.id,m.from);
        if(targets.length){
          const requests=targets.map(to=>({to,body:m.reply,immediate:false}));
          const issues=this.submitMail(t,job.turn,requests,m,true);
          for(const issue of issues)this.undelivered({from:t.id,to:issue.to,body:m.reply,parentId:m.id},issue.detail);
        }
      }
      if(m.reply&&present&&t===this.host.s.planner)this.host.addReview(m,m.reply);
      if(m.reply)this.route(t,this.finalLines(t,m.reply,job.turn,m),m);
    }else{
      m.error=error;if(present)this.host.record(t,'mailFailed',error,m.from,{mailId:m.id});
    }
    this.host.changed();if(!job.saveFailed)this.host.checkpoint();queueMicrotask(()=>this.host.tick());
    for(const listener of job.listeners??[])queueMicrotask(listener);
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
