import {randomUUID} from 'node:crypto';
import {worktreeDiff,verifyParallelBase} from './worktrees.mjs';
import {excerpts} from './materials.mjs';

// Recovery is an explicit change of custody, not a retry timer.
export function resume(h,t,c){
  const s=h.s;
  if(t.assignment!=='worker'||!['stopped','failed','stopping'].includes(t.status)||t.lease||!t.thread||t.applied)
    throw Error('仅可核对已中断、失联待停或失败的已登记岗位');
  if(!t.worktree&&t.workspace==='worktree')throw Error('独立工作区缺失');
  if(t.worktree)verifyParallelBase(s);
  const revision=h.revision(t);
  const deps=h.deps(t);
  if(deps.some(d=>d.status!=='done'||h.revision(d)!==t.sources[d.id]))throw Error('上游版本已变化，不能续做');
  excerpts(s,t);
  if(c.op==='resume_preview'){
    const ticket=randomUUID();
    t.resume={ticket,revision,version:s.version,thread:t.thread,turn:t.turn,until:Date.now()+120000};
    return {ticket,revision,priorRound:t.round,until:t.resume.until,requiresStop:t.status==='stopping',
      files:t.worktree?worktreeDiff(s,t).files:[],
      uncertainMessages:s.messages.filter(m=>[m.to,m.from].includes(t.id)&&['queued','failed'].includes(m.status)).length,
      affected:h.all().filter(d=>d.dependencies.includes(t.id)).map(d=>d.id)};
  }
  const p=t.resume;
  if(!p||p.ticket!==c.ticket||c.confirmed!==true||p.until<=Date.now()||p.version!==s.version||
    p.revision!==revision||p.thread!==t.thread||p.turn!==t.turn||typeof c.text!=='string'||!c.text.trim()||c.text.length>32000)
    throw Error('预览过期、文件变动或未经确认');
  if(t.status==='stopping'&&c.hostStopped!==true)throw Error('请先核实宿主已停且无残留执行');
  h.checkCapacity(t);
  const replacement={...t,status:'queued'};
  if(!h.ready(replacement))throw Error('上游尚未就绪');
  const slot=t.status;
  if(slot==='stopping')t.status='stopped';
  try{h.invalidate(t,'resume')}catch(error){t.status=slot;throw error}
  h.mailroom.end(t);
  const next=h.next(replacement,'assign',c.text);
  replacement.lease.resumeRevision=revision;
  delete replacement.resume;
  delete replacement.submission;
  Object.assign(t,replacement);
  return next;
}
