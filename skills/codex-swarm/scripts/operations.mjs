import {matchesCommand} from './review-state.js';

// Keep only simple, explicitly declared commands. Never retain shell
// transcripts, undeclared arguments, output or working directories.
export function observeOperation(job,m,method,p,declared,append,now=Date.now()){
  const item=p.item;
  if(method==='item/started'){
    const raw=item.command;
    if(typeof raw!=='string'||raw.length>512)return;
    const shell=raw.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (['"])([^'"\n]+)\1$/);
    const cmd=shell?shell[2]:raw;
    if(!/^[a-zA-Z][a-zA-Z0-9_-]*(?: [a-zA-Z0-9_.-]+)*$/.test(cmd))return;
    if(!declared(cmd))return;
    const ops=job.operations??=new Map();
    if(ops.has(item.id)){
      if(ops.get(item.id).command!==cmd)m.operationConflict=true;
      return;
    }
    if(ops.size>=6){m.operationConflict=true;return;}
    ops.set(item.id,{operationId:item.id,command:cmd,start:now});
  }else if(method==='item/completed'){
    const op=job.operations?.get(item.id);
    if(!op)return;
    if(!Number.isInteger(item.exitCode)||item.status&&item.status!=='completed'||
      item.command!=null&&!matchesCommand(item.command,op.command)){
      m.operationConflict=true;return;
    }
    const durationMs=Number.isSafeInteger(item.durationMs)&&item.durationMs>=0?item.durationMs:undefined;
    if(op.end!=null){
      if(op.exitCode!==item.exitCode||op.durationMs!==durationMs)m.operationConflict=true;
      return;
    }
    op.exitCode=item.exitCode;
    if(durationMs!=null)op.durationMs=durationMs;
    op.end=now;
    if(op.end<op.start)return;
    append({...op});
  }
}

// Keep pending operation identities in memory. Only a completed, explicitly
// requested command enters the primary deliverable's evidence inventory.
const pending=new WeakMap();
export function trackPrimary(s,t,method,p,now){
  if(p.item?.type!=='commandExecution'||!t.turn||p.turnId!==t.turn||!p.item.id)return;
  const rules=s.acceptance?.conditions?.filter(r=>r.member===t.id&&r.command&&!r.replyTo);
  if(!rules?.length)return;
  let job=pending.get(t);
  if(job?.turn!==t.turn){
    job={turn:t.turn};pending.set(t,job);
  }
  observeOperation(job,t,method,p,cmd=>rules.some(r=>r.command===cmd),op=>{
    (t.primaryOperations??=[]).push({...op,member:t.id,turn:t.turn});
  },now);
}
export function primaryOperations(t){
  if(t.status!=='done'||!t.turn||t.operationConflict)return [];
  return (t.primaryOperations||[]).filter(op=>op.turn===t.turn&&op.member===t.id&&
    Number.isSafeInteger(op.start)&&Number.isSafeInteger(op.end)&&op.end>=op.start);
}
