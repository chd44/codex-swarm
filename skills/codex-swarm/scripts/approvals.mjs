// Keep callback ids and command details out of persisted run state.
import {randomUUID} from 'node:crypto';

export function developer(s,t){
  return s.mode==='workspace-write' && s.tasks.includes(t) && t.assignment==='worker' &&
    t.role!=='verifier' && !t.reviewOf && !t.checkKind && !t.phase &&
    ['inherit','worktree'].includes(t.workspace);
}

export class Approvals {
  constructor(host){
    this.host=host;
    this.pending=new Map();
  }
  publish(){
    this.host.api.emit('approvalList',Array.from(this.pending.values(),r=>r.card));
  }
  live(r){
    const {s}=this.host,{t,thread,turn}=r;
    return developer(s,t)&&s.connection==='ready'&&t.status==='running'&&
      !!thread&&!!turn&&t.thread===thread&&t.turn===turn&&Date.now()<r.card.expires;
  }
  request(m){
    if(m.method!=='item/commandExecution/requestApproval')return false;
    const p=m.params||{}, {api,s}=this.host;
    const t=s.tasks.find(x=>x.thread===p.threadId&&x.turn===p.turnId);
    const reply=decision=>api.write({id:m.id,result:{decision}});
    const key=randomUUID();
    const card={key,member:t?.id,title:t?.title,command:p.command,cwd:p.cwd,
      reason:typeof p.reason==='string'?p.reason:'',expires:Date.now()+300000};
    const r={t,thread:p.threadId,turn:p.turnId,card,reply,id:m.id};
    if(!t||!this.live(r)||(p.kind??'command')!=='command'||p.networkApprovalContext||
      !p.itemId||typeof p.command!=='string'||!p.command.trim()||p.command.length>16384||
      typeof p.cwd!=='string'||!p.cwd||this.pending.size>=40){
      reply('decline');return true;
    }
    if(card.reason.length>16384){
      reply('decline');
      this.host.log(t,'审批说明超过 16384 字符，已拒绝，请精简说明后重新申请');
      this.host.changed();
      return true;
    }
    this.pending.set(key,r);
    t.stalled=false;
    this.host.log(t,'等待管理者审批一条开发命令');
    this.host.changed();this.publish();
    return true;
  }
  finish(r,decision,reason){
    if(!this.pending.delete(r.card.key))return;
    if(decision&&!this.host.api.dead)r.reply(decision);
    r.t.lastActivityAt=Date.now();
    this.host.log(r.t,reason);
    this.host.changed();this.publish();
  }
  decide(key,value){
    const r=this.pending.get(key);
    if(!r||!this.live(r)){
      if(r)this.finish(r,'decline','命令申请已失效');
      throw Error('申请已失效，请刷新核对');
    }
    if(!['accept','decline'].includes(value))throw Error('仅支持本次批准或拒绝');
    if(value==='accept'&&this.host.s.paused)throw Error('请先恢复调度，再确认命令');
    this.finish(r,value,value==='accept'?'已批准单次命令，等待执行结果':'已拒绝本次命令');
  }
  prune(closing=false){
    for(const r of this.pending.values())if(closing||!this.live(r))
      this.finish(r,'decline','命令申请已过期或任务已停止');
  }
  resolved(p){
    for(const r of this.pending.values())if(r.id===p.requestId&&r.thread===p.threadId)
      this.finish(r,null,'命令申请已由宿主处理');
  }
}
