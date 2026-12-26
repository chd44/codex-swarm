import {primaryOperations} from './operations.mjs';
import {createHash} from 'node:crypto';
export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function recordedOperations(m,until){
  if(!Array.isArray(m.replyOperations)||!Number.isSafeInteger(until)||!Number.isSafeInteger(m.started))return;
  const ops=m.replyOperations.filter(op=>op&&op.turn===m.turn&&op.dispatchId===m.dispatchId&&op.mailId===m.id&&
    Number.isSafeInteger(op.start)&&Number.isSafeInteger(op.end)&&Number.isInteger(op.exitCode)&&
    op.start>=m.started&&op.end>=op.start&&op.end<=until)
    .map(({operationId,command,start,end,exitCode,durationMs,durationNs,clock})=>({operationId,command,start,end,exitCode,durationMs,durationNs,clock,replyEnd:m.ended}));
  return ops.length?ops:undefined;
}
export function replyOperations(m){
  if(m.operationConflict||m.inline||!m.turn||m.status!=='handled'||!m.dispatchId||!m.id)return;
  return recordedOperations(m,m.ended);
}
export function envelope(m,members){
  const {id,from,to,body,reply,status,turn,sourceTurn,issuedTurn,parentId,receipt,inline,thread,chain,depth,
    automaticCopy,dispatchId,requestedAt,deliveredAt,started,ended,accepted,stopRequested,created,intent,operationConflict}=m;
  return {id,from,to,body,reply,status,turn,sourceTurn,issuedTurn,parentId,receipt,inline,thread,chain,depth,
    automaticCopy,dispatchId,requestedAt,deliveredAt,started,ended,accepted,stopRequested,created,intent,operationConflict,
    operations:members.includes(to)?replyOperations(m):undefined};
}

// Dynamic answers enter the review only when disclosed. Never rebase earlier inputs.
export function disclosures(s,t){
  return (t.checkEvidence.receipts||[]).map(({id,stamp})=>{
    const found=s.messages.filter(m=>m.id===id);
    if(found.length!==1||found[0].from!==t.id||found[0].issuedTurn!==t.turn||
        digest(envelope(found[0],t.dependencies))!==stamp)throw Error('已核对回信变化，请重新复核');
    return {id,stamp};
  });
}
export function disclose(host,t,m){
  const snap=t.checkEvidence;
  if(!snap.inputVersion)return;
  host.reviews.validateInputs(t);
  const row={id:m.id,stamp:digest(envelope(m,t.dependencies))};
  if(snap.receipts?.some(r=>r.id===m.id))return;
  const old=snap.receipts;
  snap.receipts=[...(old||[]),row];
  try{host.reviews.sealInputs(t);}
  catch(e){snap.receipts=old;throw e;}
  host.checkpoint();
}

export function operationChecks(s,t){
  const rules=(s.acceptance?.conditions||[]).filter(r=>r.command&&t.dependencies.includes(r.member));
  return rules.map(r=>{
    const worker=s.tasks.find(x=>x.id===r.member);
    const mail=r.replyTo?s.messages.filter(m=>m.status!=='superseded'&&m.from===r.replyTo&&m.to===r.member):[];
    const m=mail.length===1?mail[0]:null;
    const observations=r.replyTo?(m&&m.deliveredAt&&m.reply?.trim()&&!m.stopRequested&&replyOperations(m)||[]):
      worker?primaryOperations(worker):[];
    const select=rule=>{
      const matches=observations.filter(x=>x.command===rule.command);
      if(matches.length===1&&matches[0].operationId&&matches[0].exitCode===0&&
        (!m||matches[0].start>=m.deliveredAt))return matches[0];
    };
    const op=select(r),duration=op?.durationMs;
    const prev=rules.find(p=>p.id===r.after&&p.member===r.member&&p.replyTo===r.replyTo);
    const ordered=!r.after||!!(prev&&op&&select(prev)?.end<op.start);
    const enough=r.minimumMs==null||(Number.isSafeInteger(duration)&&duration>=r.minimumMs);
    const managed=!s.operationGrants||!!op&&op.clock==='child-monotonic-v1'&&
      typeof op.durationNs==='string'&&/^\d{1,15}$/.test(op.durationNs)&&Number(BigInt(op.durationNs)/1000000n)===duration&&
      (!!m||Number.isSafeInteger(op.submittedAt)&&op.end<=op.submittedAt)&&
      s.operationLog?.filter(x=>x.id===r.id||x.operationId===op.operationId).length===1&&
      s.operationLog.some(x=>x.command===r.command&&x.durationNs===op.durationNs&&
      x.id===r.id&&x.member===r.member&&x.status==='completed'&&x.ok===true&&x.clock==='child-monotonic-v1'&&
      x.turn===(m?.turn||worker?.turn)&&x.mailId===m?.id&&x.dispatchId===m?.dispatchId&&
      x.operationId===op.operationId&&x.durationMs===duration&&x.exitCode===op.exitCode&&
      x.start===op.start&&x.end===op.end);
    const ok=op&&ordered&&enough&&managed;
    return {source:r.replyTo?'replyCommand':'primaryCommand',requirement:r.id,member:r.member,mailId:m?.id,
      sourceTurn:r.replyTo?m?.turn:worker?.turn,operationId:op?.operationId,durationMs:duration,
      minimumMs:r.minimumMs,kind:ok?'pass':'blocked',category:r.replyTo?'通信':'执行',
      reason:ok?'本轮指定操作成功':!op||!managed?'指定操作未唯一确认成功':
        !ordered?'未确认指定操作先后顺序':'缺少可信的命令时长或未达到指定下限'};
  });
}

// These are addresses into the user's input, not guesses at its meaning.
// Keep quoted literals intact, including punctuation inside them.
export function sourceClauses(goal,{keepLists=false}={}){
  const rows=[],end={'「':'」','『':'』','“':'”','"':'"','`':'`'};
  let part='',quote='';
  const flush=()=>{
    const text=part.trim();part='';
    if(text)rows.push({id:'r'+(rows.length+1),text});
  };
  for(const ch of goal){
    part+=ch;
    if(ch==='\n'){quote='';flush();}
    else if(!quote&&part.endsWith('. '))flush();
    else if(quote){if(ch===quote)quote='';}
    else if(Object.hasOwn(end,ch))quote=end[ch];
    else if(/[。！？!?；;]/u.test(ch)||!keepLists&&ch==="、")flush();
  }
  flush();
  return rows;
}
