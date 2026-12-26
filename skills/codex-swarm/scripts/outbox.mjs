import {grouped} from './groups.mjs';
// One envelope per operation and destination. The text adapter exists only
// for saved runs and explicit legacy mode. Message content is opaque in v2.
import recipients from './mentions.cjs';

export function copyTargets(s,member,origin){
  return (s.acceptance?.copies||[]).filter(r=>r.member===member&&s.forwardContract?.[member]?.[r.to]===origin).map(r=>r.to);
}

export const reviewer=t=>t.assignment==='verifier'||t.checkKind||t.reviewOf||t.helperFor;
// A copy grant belongs to the mailroom. Keep manual forward grants
// available on the same thread for subsequent independent reply turns.
export function manualTargets(s,t){
  if(reviewer(t)||!Object.hasOwn(s.mailContract||{},t.id))return reviewTargets(s,t);
  return new Set(Object.entries(s.mailContract[t.id]).filter(([to,count])=>{
    const origin=s.forwardContract?.[t.id]?.[to];
    return count>0&&(!origin||!copyTargets(s,t.id,origin).includes(to));
  }).map(([to])=>to));
}
export function reviewTargets(s,t){
  if(!reviewer(t))return grouped(s)&&!Object.hasOwn(s.mailContract||{},t.id)?new Set():null;
  if(Object.hasOwn(s.mailContract||{},t.id))return new Set(Object.keys(s.mailContract[t.id]).filter(id=>s.mailContract[t.id][id]>0));
  if(Object.hasOwn(s.reviewSend||{},t.id))return new Set(s.reviewSend[t.id]);
  const peers=new Set(s.tasks.filter(peer=>peer.handoffFrom?.includes(t.id)).map(peer=>peer.id));
  for(const rule of s.textContract||[])if(rule.member===t.id&&rule.sendTo)peers.add(rule.sendTo);
  return peers;
}

export function outboundLines(sender,text,parent){
  const lines=recipients.mailLines(text,sender.id);
  if(parent)for(const line of lines)line.targets.delete(parent.from);
  return lines;
}

export function legacyEnvelopes(lines){
  // Progress sends are per line. A final multicast groups the author's
  // non-command lines into one letter per recipient, preserving order.
  const progress=[],grouped=new Map();
  for(const {targets,raw,send} of lines)for(const to of targets){
    if(send)progress.push({to,body:raw,immediate:true});
    else{
      if(!grouped.has(to))grouped.set(to,new Set());
      grouped.get(to).add(raw);
    }
  }
  return progress.concat(Array.from(grouped,([to,rows])=>({to,body:[...rows].join('\n')})));
}

// A rule identifies a route, never a particular envelope. Only the receiving
// reply turn can supply that identity. The same predicate checks saved sends.
export function forwardIssue(s,m,at=m.requestedAt){
  const routes=s.forwardContract;
  if(!routes||!Object.hasOwn(routes,m.from)||!Object.hasOwn(routes[m.from],m.to))return;
  const origin=routes[m.from][m.to];
  const p=m.parentId&&s.messages.find(x=>x.id===m.parentId);
  if(!p||p.from!==origin||p.to!==m.from||p.inline||p.stopRequested||
     !['delivering','handled','delivered'].includes(p.status)||
     !p.turn||p.turn!==m.issuedTurn||m.sourceTurn||!p.chain||m.chain!==p.chain||
     m.depth!==p.depth+1||!Number.isFinite(at)||!Number.isFinite(p.deliveredAt)||p.deliveredAt>at)
    return '仅在收到 @'+origin+' 的独立回信轮次中用 after_task 转交给 @'+m.to+'，本次未投递。';
  if(copyTargets(s,m.from,origin).includes(m.to)&&
      (p.status!=='handled'||!p.reply||p.reply!==m.body))
    return '逐字转交由系统使用最终独立回信自动完成，禁止另发不同原文。';
}

// Pure decision shared by draft inspection, tool calls and final dispatch.
// Recheck at commit after a held send, since roles and counts may change.
export function planDelivery(s,members,t,turn,requests,parent,requestedAt){
  const allowed=reviewTargets(s,t);
  const limits=Object.hasOwn(s.mailContract||{},t.id)?s.mailContract[t.id]:null;
  const existing=s.messages.filter(m=>m.from===t.id&&m.status!=='superseded');
  const envelopes=[],issues=[];
  for(const item of requests){
    const {to,body,immediate}=item;
    if(turn&&[...existing,...envelopes].some(m=>m.to===to&&m.body===body&&
      (m.sourceTurn===turn||m.issuedTurn===turn)))continue;
    const prior=typeof parent==='function'?parent(to):parent;
    const depth=(prior?.depth||0)+1,chain=prior?.chain;
    const envelope={chain,depth,from:t.id,to,body,...(turn?{[immediate?'sourceTurn':'issuedTurn']:turn}:{})};
    if(s.mailProtocol===2&&prior)envelope.parentId=prior.id;
    const sourceError=forwardIssue(s,envelope,requestedAt);
    const related=chain?[...s.messages,...envelopes].filter(m=>m.chain===chain):[];
    const deny=(kind,detail)=>issues.push({kind,detail,to,body,chain});
    if(to===t.id||!members.some(m=>m.id===to))deny('unknown','收件人不存在或指向自己，未投递');
    else if(allowed&&!allowed.has(to))deny('extra',reviewer(t)?'复核岗未获该收件人授权或已用完约定封数，未投递':'分组计划未登记这条通信路线，未投递');
    else if(limits&&!Object.hasOwn(limits,to))
      deny('extra','未获向 '+to+' 主动寄信的授权，未投递。独立答复自动送回，无需主动寄信。');
    else if(limits&&[...existing,...envelopes].filter(m=>m.to===to).length>=limits[to])
      deny('extra','向 '+to+' 发信将超出约定次数，请核对收件人。');
    else if(sourceError)deny('source',sourceError);
    else if(depth>6||related.length>=24||related.some(m=>m.from===t.id&&m.to===to&&m.body===body))
      deny('chain','已结束重复或超出链路预算的留言：@'+to);
    else envelopes.push(envelope);
  }
  return {envelopes,issues};
}
