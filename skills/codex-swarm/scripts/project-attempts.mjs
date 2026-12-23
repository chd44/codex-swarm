import {stamp} from './project-policy.mjs';
const ensure=(ok,reason)=>{if(!ok)throw Error(reason);};
// The same independent final reviewer is authorized to inspect earlier
// attempts. Keep raw commands, outputs and patches only in this process.
// Recovery may verify an already signed decision from the sealed receipts,
// but cannot issue a fresh decision with missing original evidence.
const ephemeral=new WeakMap();
export function retainAttempts(change,details){
  ensure(!ephemeral.has(change),'不能覆盖旧轮次的执行原件');
  ephemeral.set(change,details);
}
// Durable receipt references must be sufficient to verify a handoff
// already sent, without permitting a new one after loss of raw evidence.
function select(s,owners,project){
  if(owners&&!owners.length)return [];
  return (s.projectAudit?.corrections||[]).flatMap((c,i)=>{
    const {seal,...body}=c;
    ensure(seal===stamp([s.contractVersion,s.projectStamp,body]),'首次退回记录已变化');
    return c.before.flatMap((v,j)=>{
      if(owners&&(c.owner!==v.id||!owners.includes(v.id)))return [];
      const ref={receipt:'prior/'+(i+1)+'/'+v.id,turn:v.turn,seal,details:v.receipt.details};
      return project(c,j,v,ref);
    });
  });
}
export function attemptRefs(s,owners){
  return select(s,owners,(_c,_j,_v,ref)=>ref);
}
export function attemptDetails(s,owners){
  return select(s,owners,(c,j,v,ref)=>{
    const saved=ephemeral.get(c);
    ensure(saved?.length===c.before.length,'历史执行原件不可用，不能猜测或自动重放');
    const {receipt}=v,x=saved[j];
    ensure(x.turn===v.turn&&x.member===v.id&&stamp(x)===receipt.details&&stamp(x.report)===v.result&&
      receipt.runtime.member===v.id&&receipt.runtime.turn===v.turn&&
      receipt.runtime.steps?.length===x.commands.length&&x.commands.every((r,k)=>stamp(r)===receipt.runtime.steps[k].hash),
      '历史执行细节与保存回执不一致');
    return {receipt:ref.receipt,...structuredClone(x),...(owners?{runtime:structuredClone(receipt.runtime)}:{})};
  });
}
