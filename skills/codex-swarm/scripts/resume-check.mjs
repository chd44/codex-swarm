// Only a preflight failure before dispatch is eligible. Never replay a model turn.
import {createHash} from 'node:crypto';
import {snapshotCwd,worktreeDiff,checkJoint} from './worktrees.mjs';

const delays=[15000,45000,120000];
const stale='验收依据已变化，请人工核对后重新验收';
function identity(s,t){
  return createHash('sha256').update(JSON.stringify([s.cwd,s.goal,s.mode,s.independent,t.id,
    t.instruction,t.model,t.effort,t.assignment,t.workspace,t.reviewOf,t.phase,t.checkKind,
    t.dependencies,t.snapshot,t.dependencies.map(id=>{
      const w=s.tasks.find(x=>x.id===id);
      return [w?.turn,w?.status,w?.result,w?.worktree?.path,w?.worktree?.base,w?.worktree?.appliedTree,w?.acceptance?.revision];
    })])).digest('hex');
}
export class ResumeChecks {
  constructor(host){
    this.host=host;
    this.entries=new Map();
  }
  forget(t){this.entries.delete(t);delete t.environmentWait;}
  defer(t,reason){
    if(!t.snapshot?.revision||t.turn||t.thread||t.snapshot.commands?.length||
      t.workspace!=='read-only'||t.status!=='queued')return false;
    const attempts=t.environmentWait?.attempts||0;
    if(attempts>=delays.length)return false;
    const next=Date.now()+delays[attempts];
    this.entries.set(t,{next,stamp:identity(this.host.s,t)});
    t.environmentWait={attempts:attempts+1,next,reason};
    this.host.log(t,reason+'，尚未执行，等待环境复查 '+(attempts+1)+'/'+delays.length);
    this.host.changed();this.host.checkpoint();
    return true;
  }
  beforeStart(t){
    const entry=this.entries.get(t);
    return ()=>{
      this.host.dispatch.assertReviewStart(t);
      this.validate(t,entry,'starting');
    };
  }
  validate(t,entry=this.entries.get(t),status='queued'){
    const {s}=this.host;
    if(!entry||t.turn||t.thread||t.status!==status||identity(s,t)!==entry.stamp)throw Error(stale);
    if(t.checkKind==='combined')checkJoint(s,t);
    else{
      const w=this.host.reviews.source(t);
      if(w?.acceptance?.stage!=='checking'||w.acceptance.revision!==t.snapshot.revision||
        worktreeDiff(s,w).revision!==t.snapshot.revision)throw Error(stale);
      snapshotCwd(s,t);
    }
  }
  poll(now){
    let due=false;
    for(const [t,r] of this.entries){
      if(!this.host.s.tasks.includes(t)||t.status!=='queued'||!t.environmentWait)this.forget(t);
      else if(r.next<=now)due=true;
    }
    if(due&&!this.host.s.paused&&this.host.s.connection==='ready')this.host.tick();
  }
}
