import {chainOf} from './retry.js';

// Intent is supplied by the locked contract. Quoted message text never
// becomes a permission, command, delivery mode or success criterion.
export function intentFor(s,m){
  if(m.from==='@user')return 'followup';
  if(m.automaticCopy)return 'transfer';
  const plan=s.acceptance;
  const request=plan?.sends?.find(x=>x.member===m.from&&x.to===m.to&&x.body===m.body);
  const letter=plan?.letters?.find(x=>x.member===m.from&&x.sendTo===m.to&&x.exact===m.body);
  if(plan?.conditions?.some(x=>x.command&&x.member===m.to&&x.replyTo===m.from))return 'action';
  if(plan?.replies?.some(x=>x.member===m.to&&x.replyTo===m.from))return 'question';
  return request?.intent||letter?.intent||(request?'check':m.parentId?'followup':'notice');
}
export const needsAnswer=purpose=>['question','action','followup'].includes(purpose);
export function receiptProblem(s,m){
  if(!needsAnswer(intentFor(s,m)))return;
  if(m.status!=='handled'||!m.turn||!m.id||!m.dispatchId||m.stopRequested||
    !m.deliveredAt||!m.reply?.trim()||m.inline&&!m.receipt)return '要求答复的投递缺少可确认的回信';
}
export function checkLink(s,m){
  const sender=s.tasks.find(t=>t.id===m.from);
  const turn=m.sourceTurn||m.issuedTurn;
  if(!m.id||!m.dispatchId||!m.chain||!turn||!!m.sourceTurn===!!m.issuedTurn||
    !m.deliveredAt||m.intent&&m.intent!==intentFor(s,m))return '不能确认投递及其来源';
  if(s.messages.filter(x=>x.id===m.id||x.dispatchId===m.dispatchId&&x.to===m.to).length!==1)
    return '消息或投递编号重复';
  if(!m.parentId){
    if(turn!==sender?.turn||m.depth!==1)return '发件轮次或链路起点错误';
  }else{
    const p=s.messages.find(x=>x.id===m.parentId);
    if(!p||p.to!==m.from||p.turn!==turn||p.status==='superseded'||p.status==='failed'||
      p.depth+1!==m.depth||chainOf(m)!==chainOf(p)||!p.deliveredAt||p.deliveredAt>m.requestedAt)
      return '转交的父信、轮次或链路不匹配';
  }
  return receiptProblem(s,m);
}
export function restoreDelivery(m){
  delete m.turnResult;delete m.reply;
  m.stalled=false;delete m.stopRequested;m.ended=Date.now();
  if(m.inline&&m.accepted){
    m.status='delivered';
    return ['mailUnconfirmed','服务重开，已送达但未确认回执'];
  }
  m.status='failed';m.error='服务重开，上一轮送达结果未知';
  return ['mailFailed',m.error];
}
