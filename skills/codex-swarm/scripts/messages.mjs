import {randomUUID} from 'node:crypto';
const reviewer=t=>t.assignment==='verifier';

// The host delivers messages. Record only intentional sends and bound receipts.
export class Mailroom {
  constructor(host){this.host=host;this.mail=host.s.messages;}
  activeTurn(t){
    if(t.submission||t.status!=='running'||!t.thread||!t.turn)return null;
    return {thread:t.thread,turn:t.turn};
  }
  send(from,t,body){
    if(from.submission)throw Error('本轮已交付，不能再发信');
    if(!this.activeTurn(t)||!t.path)throw Error('收件人没有正在执行的轮次，改用追加任务');
    if(reviewer(t)||reviewer(from))throw Error('隔离复核不接收任务外通信');
    if(typeof body!=='string'||!body.trim()||body.length>8000||from.id===t.id)throw Error('无效的收件人或正文');
    if(this.mail.some(m=>m.to===t.id&&m.from===from.id&&m.turn===t.turn&&m.body===body&&m.status==='queued'))
      throw Error('同一条消息仍待确认');
    const id=randomUUID(),at=Date.now();
    const m={id,from:from.id,to:t.id,body,created:at,requestedAt:at,status:'queued',
      thread:t.thread,turn:t.turn,inline:true,senderRound:from.round};
    this.mail.push(m);
    this.host.record(t,'mailQueued','等待收件人核对 · '+body,from.id,{mailId:id});
    return {tool:'send_message',args:{target:t.path,message:JSON.stringify({mailId:id,body,from:from.id})}};
  }
  acknowledge(t,{mailId,body,text}){
    const m=this.mail.find(x=>x.id===mailId);
    if(!m||m.to!==t.id||m.thread!==t.thread||m.turn!==t.turn||m.status!=='queued'||m.body!==body)
      throw Error('回执与原信、收件轮次或正文不符');
    if(typeof text!=='string'||!text.trim()||/[\r\n\u2028\u2029]/u.test(text)||text.length>8000)
      throw Error('需一行非空答复');
    const at=Date.now();
    Object.assign(m,{accepted:true,receipt:true,status:'handled',deliveredAt:at,ended:at,reply:text});
    this.host.record(t,'mailRead',m.body,m.from,{mailId,inline:true});
    this.host.record(t,'mailReply',text,null,{mailId});
    return {mailId,answer:text};
  }
  end(t){
    for(const m of this.mail)if(m.to===t.id&&m.turn===t.turn&&m.status==='queued'){
      Object.assign(m,{status:'failed',ended:Date.now(),error:'轮次已结束，未收到回执，未自动重发'});
      this.host.record(t,'mailFailed',m.error,m.from,{mailId:m.id});
    }
  }
  invalidate(ids){
    for(const m of this.mail)if(ids.has(m.from)||ids.has(m.to))m.status='superseded';
  }

  primaryReceipts(ids){
    const byMember=new Map();
    for(const m of this.mail){
      if(!ids.includes(m.to)||m.status!=='handled'||!m.receipt)continue;
      const task=this.host.task(m.to);
      if(m.turn!==task.turn||m.thread!==task.thread)continue;
      if(!byMember.has(m.to))byMember.set(m.to,[]);
      byMember.get(m.to).push(m);
    }
    return byMember;
  }
  reviewReport(task,receipts=[]){
    return {主任务成员:task.id,岗位:task.title,正文:task.result||null,
      主任务回执:receipts.map(m=>({消息编号:m.id,发件人:m.from,答复:m.reply}))};
  }
}
