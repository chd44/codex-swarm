// Only declared labels and typed operations establish mechanical facts.
// Never infer a send from a report, file path in prose, arrival or queue time.
import recipients from './mentions.cjs';

export function sourceHits(pieces,expected){
  const allowed=new Set(expected),hits=[];
  for(const {text,mailId} of pieces){
    for(const {raw,index} of recipients.visibleLines(text||'')){
      if(/^(?:发送\s+)?@|^回执\s+/u.test(raw))continue;
      for(const id of new Set(raw.match(/[a-zA-Z0-9_-]+/g))){
        if(allowed.delete(id))hits.push({id,line:index+1,...(mailId?{mailId}:{})});
      }
    }
  }
  return hits;
}

export function auditOrder(rule,task,mail){
  const {member,images,sends}=rule;
  const turn=task?.evidenceCorrection?.sourceTurn||task?.turn;
  const views=(task?.events||[]).map(e=>e.operation).filter(op=>
    op?.type==='imageView'&&op.turn===turn&&images.includes(op.image));
  const observed=[],requests=[];
  const result=(status,reason)=>({member,turn,observed,requests,status,reason});
  const unknown=reason=>result('blocked',reason);
  const violation=reason=>result('return',reason);
  if(!turn)return unknown('缺少主任务轮次');
  for(const image of images){
    const found=views.filter(v=>v.image===image);
    if(found.length!==1)return unknown(image+' 的本轮记录缺失或重复');
    const [{start,end}]=found;
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return unknown(image+' 的看图记录不完整');
    const prior=observed.at(-1);
    observed.push({image,start,end});
    if(prior&&prior.start>start)return violation(image+' 先于 '+prior.image+' 开始');
    if(prior&&prior.end>=start)return unknown(prior.image+' 与 '+image+' 的先后无法确定');
  }
  for(const {after,to,delivery} of sends){
    const i=images.indexOf(after),next=observed[i+1];
    const letters=mail.filter(m=>m.from===member&&to.includes(m.to)&&['handled','delivered'].includes(m.status));
    if(to.some(id=>letters.filter(m=>m.to===id).length!==1))
      return violation('向 '+to.join('、')+' 的约定投递缺失或重复');
    const [{requestedAt,dispatchId}]=letters;
    requests.push({after,to,delivery,requestedAt,dispatchId});
    if(letters.some(m=>!m.dispatchId||!Number.isFinite(m.requestedAt)||!(m.sourceTurn||m.issuedTurn)))
      return unknown('缺少发信指令记录');
    if(letters.some(m=>m.dispatchId!==dispatchId))return violation('未按约定一次合寄给 '+to.join('、'));
    if(letters.some(m=>m.requestedAt!==requestedAt))return unknown('同一操作的时间记录冲突');
    if(letters.some(m=>(delivery==='now'?m.sourceTurn:m.issuedTurn)!==turn))
      return violation('主任务发信轮次或投递方式不符');
    if(requestedAt===observed[i].end||requestedAt===next?.start)return unknown('发信与看图同毫秒');
    if(requestedAt<observed[i].end)return violation('发信早于 '+after+' 看完');
    if(next&&requestedAt>next.start)return violation('发信晚于 '+next.image+' 开始');
  }
  return result('pass','看图与发信顺序相符');
}

// Persist the original audit schema, but qualify every coordinate at the
// model boundary. A delivery line cannot be used as a source citation.
export function deliveryLocation({line,mailId}){
  return mailId?{document:'receipt',mailId,deliveryLine:line}:{document:'answer',deliveryLine:line};
}

// Give reviewers the result, not a second timestamp comparison to perform.
export function factPrompt(facts){
  if(!facts)return '';
  const rows=[
    ...facts.materials.map(({member,expected,hits})=>({成员:member,可选材料:expected,实际命中:hits.map(hit=>({id:hit.id,delivery:deliveryLocation(hit)}))})),
    ...facts.orders.map(({member,status,reason,observed,requests})=>({成员:member,顺序:status,依据:reason,
      看图:observed.map(x=>x.image),发信:requests.map(({after,to,delivery})=>({看完:after,目标:to,方式:delivery}))}))
  ];
  return ['系统核验结果。已列材料编号的存在性和时序由系统裁定，deliveryLine 仅定位成员交付正文（answer）或主任务回执（receipt，按 mailId 区分），原件引用须独立取自随附原件。编号命中不代表内容正确。请核对答案、观察和原材料是否相符。',...rows.map(r=>JSON.stringify(r))].join('\n');
}
