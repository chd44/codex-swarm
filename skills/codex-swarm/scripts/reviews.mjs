import {itemized,sourceClauses} from './task-contract.mjs';
import {automatic,localAssessment} from './project-policy.mjs';
import {bindItems,verifyOriginals} from './material-review.mjs';
import {finishReview} from './review-decision.mjs';
import {commandInfo} from './review-protocol.mjs';
export {reviewBoundary,reviewPrompt} from './review-protocol.mjs';
import {pinReports,verifyReports} from './partial-reviews.mjs';
import {reviewConsumed,reviewStage,deliveryReady,matchesCommand} from './review-state.js';
import fs from 'node:fs';
import path from 'node:path';
import {requiredDispatch} from './review-evidence.mjs';
import {reviewVersion,verifyScope,linkedScope,independentQuestions,extractQuestions,projectClaims,byPassage,bindPassages} from './acceptance.mjs';
import {makeSnapshot, jointSnapshot, reportStamp, checkJoint, snapshotCwd, worktreeDiff, reviewFileCount} from './worktrees.mjs';

export function checkReworks(n){
  if(!Number.isSafeInteger(n)||n<0)throw Error('每个实现岗的自动返工上限必须为非负整数，0 表示关闭');
  return n;
}

// Verifier decisions belong to the primary turn of a specific snapshot.
// Free text, commentary, mail, stale answers and interrupted turns cannot authorize a write.
export class Reviews {
  constructor(host){
    this.host=host;
    this.s=host.s;
    this.s.maxReworks=checkReworks(this.s.maxReworks??2);
    this.final=new WeakMap();
    this.observed=new WeakMap();
  }
  source(t){return this.s.tasks.find(x=>x.id===t.reviewOf);}
  // Only explicit review plans grant joint or non-snapshot checks. Legacy
  // plans, edits and reinforcements may bind one read-only verifier to one tree.
  binding(t,tasks,planned=false){
    if(t.assignment!=='verifier'||t.checkKind==='combined')return {};
    const inputs=t.dependencies.map(id=>tasks.find(w=>w.id===id));
    const trees=inputs.filter(w=>w.workspace==='worktree');
    if(planned){
      if(new Set(inputs).size!==inputs.length)throw Error('独立复核的来源重复');
      if(!trees.length){
        const shared=this.s.mode==='workspace-write'&&inputs.some(w=>w.workspace==='inherit');
        return {checkKind:shared?'workspace':'independent'};
      }
      const reports=inputs.filter(w=>w.workspace!=='worktree');
      if(reports.some(w=>w.workspace!=='read-only'))throw Error('工作树与共享写入需分开复核');
      if(reports.length)return {checkKind:'combined',codeSources:trees.map(w=>w.id),reportSources:reports.map(w=>w.id)};
      if(trees.length>1)return {checkKind:'combined'};
    }
    if(t.workspace!=='read-only'||!trees.length)return {};
    if(inputs.length!==1)throw Error('每项快照验收只能依赖一个独立工作树，请拆分验收任务');
    return {reviewOf:trees[0].id};
  }
  bind(tasks,planned=true){
    for(const t of tasks)Object.assign(t,this.binding(t,tasks,planned));
  }
  // A queued writer can change the kind of review just as an edited verifier can.
  checkEdit(t,edit){
    const source=this.s.tasks.some(x=>x.reviewOf===t.id||x.checkKind&&x.dependencies.includes(t.id));
    if(source&&t.workspace!==edit.workspace)throw Error('不能改变已安排独立复核的交付工作区');
    if(t.checkKind||this.jointChecks(t).length){
      if(t.workspace!==edit.workspace||t.assignment!==edit.assignment||JSON.stringify(t.dependencies)!==JSON.stringify(edit.dependencies))
        throw Error('不能拆开已安排的独立复核与交付');
    }
  }
  jointChecks(w){
    return this.s.tasks.filter(t=>t.checkKind==='combined'&&(t.codeSources||t.dependencies).includes(w.id));
  }
  // A joint check is separate from the single-writer repair loop. It must
  // still protect every participating patch, including after a restart.
  jointReady(t){
    if(!deliveryReady(t)||this.host.busy(t)||!t.snapshot||
       t.snapshot.revision!==t.verdict.revision)return false;
    if(t.dependencies.some(id=>this.s.tasks.some(w=>w.id===id&&this.host.busy(w))))return false;
    try{checkJoint(this.s,t);return true;}
    catch(e){
      t.status='failed';t.error=e.message;
      t.verdict={...t.verdict,kind:'blocked',reason:e.message};
      this.host.log(t,t.error,'reviewBlocked');this.host.changed();this.host.checkpoint();
      return false;
    }
  }
  group(writer){return this.s.tasks.filter(t=>t.reviewOf===writer.id);}
  // The review requirement belongs to the delivery, not the current roster.
  // Older saved runs already carry acceptance even if a reviewer has left.
  required(w,checks){return !!(w.reviewRequired||w.acceptance||(checks??this.group(w)).length);}
  discarded(t){
    return t.dependencies.filter(id=>{
      const dep=this.s.tasks.find(x=>x.id===id);
      return dep?.worktreeDiscarded||(dep?.reviewOf&&this.source(dep)?.worktreeDiscarded);
    });
  }
  // A prior application approves the old baseline, never a subsequent patch.
  // Recheck on access as files can also be edited outside the running panel.
  stillApplied(w,count){
    if(w.acceptance?.stage!=='applied')return false;
    try{
      if((count??reviewFileCount(this.s,w))===0)return true;
      // The old revision is already in history. A replacement group needs
      // to pin its first snapshot against the new, post-apply baseline.
      this.block(w,'合回后又有改动，请重新验收');
    }catch(e){this.block(w,e.message);}
    return false;
  }
  consumed(w){return reviewConsumed(this.s.tasks,w);}
  checkBinding(t,{readOnly=false}={}){
    if(!t.reviewOf)return;
    const w=this.source(t);
    if(!w)throw Error('找不到这次验收对应的任务');
    // A forecast must neither revoke an approval nor write Git objects.
    const applied=()=>readOnly
      ? w.acceptance?.stage==='applied'&&reviewFileCount(this.s,w,true)===0
      : this.stillApplied(w);
    if(w.worktreeDiscarded||applied())throw Error('这个工作树已处理，请重新派工');
    if(this.consumed(w))throw Error('已有下游使用旧结果，请先处理相关任务');
  }
  holds(t,discarded=this.discarded(t)){
    const blocked=new Set(discarded);
    if(t.phase==='regression'){
      const first=this.s.tasks.find(x=>x.phase==='blind');
      if(!first||!['passed','returned'].includes(reviewStage(first)))blocked.add('blind');
    }
    for(const id of t.dependencies){
      const d=this.s.tasks.find(x=>x.id===id);
      if(!d)continue;
      const w=d.reviewOf?this.source(d):d;
      if(!w||w.id===t.reviewOf)continue;
      const checks=this.group(w);
      if(!this.required(w,checks))continue;
      if(!checks.length){
        if(this.host.busy(w)||w.acceptance?.stage!=='applied')blocked.add(w.id);
      }else if(this.host.busy(w)||!['passed','applied'].includes(w.acceptance?.stage)||
          checks.some(x=>!deliveryReady(x))){
        for(const check of checks)blocked.add(check.id);
      }
    }
    return [...blocked];
  }
  // Waiting for budget, mail or a different dependency can outlive an approval.
  // Revalidate once per producer on the tick that would actually consume it.
  current(t,verified){
    for(const id of t.dependencies){
      const d=this.s.tasks.find(x=>x.id===id);
      const w=d?.reviewOf?this.source(d):d;
      if(!w||verified.has(w))continue;
      if(w.checkKind==='combined'&&!this.jointReady(w))return false;
      if(w.worktreeDiscarded)return false;
      if(w.acceptance?.stage==='applied'){
        if(!this.stillApplied(w))return false;
        verified.add(w);continue;
      }
      if(w.acceptance?.stage!=='passed')continue;
      const {revision}=w.acceptance;
      try{
        if(worktreeDiff(this.s,w).revision!==revision)throw Error('验收版本已变化，请重新验收');
        if(!this.permits(w,revision,false))return false;
      }catch(e){this.block(w,e.message,revision);return false;}
      verified.add(w);
    }
    return true;
  }
  // A queued extra check or a retry invalidates a previous approval immediately.
  // Keep the group on one revision until an explicit full recheck or a repair.
  reopen(t){
    if(!t.reviewOf)return;
    const w=this.source(t);
    if(w?.status==='done'&&w.worktree&&(!w.acceptance||['blocked','passed'].includes(w.acceptance.stage))){
      w.acceptance={stage:'checking',revision:w.acceptance?.revision};
    }
  }
  stopQueued(w,reason){
    let released=false;
    for(const t of this.group(w))if(t.status==='queued'){
      if(t.recheckReserved)released=true;
      delete t.recheckReserved;
      t.status='stopped';t.error=reason;this.host.log(t,reason,'stopped');
    }
    // A group earlier in this tick may have been waiting for these exact turns.
    if(released)queueMicrotask(()=>this.host.tick());
  }
  pinRetry(t){
    if(this.s.gradedReviews)t.snapshot.graded=true;
    if(t.snapshot.graded&&(this.s.workspaceOnly||this.s.projectReview?.workflow)&&this.s.goal)
      t.snapshot.sourceTerms=sourceClauses(this.s.goal,{keepLists:true});
    if(this.s.projectReview?.workflow?.singlePass){
      if(t.scriptRetry)throw Error('首轮验收禁止追加脚本复验');
      t.snapshot.singlePass=true;
    }
    if(!t.scriptRetry)return;
    if(t.scriptRetry.revision!==t.snapshot.revision)throw Error('脚本复验版本已变化，请重新验收');
    t.snapshot.scriptRetry=true;
    t.snapshot.required=[...new Set([...(t.snapshot.required||[]),t.scriptRetry.command])];
  }
  prepare(t,partial=[]){
    if(t.checkKind){
      this.final.delete(t);
      delete t.verdict;delete t.snapshot;delete t.checkEvidence;
      if(t.checkKind==='combined'){
        const sources=(t.codeSources||t.dependencies).map(id=>this.s.tasks.find(w=>w.id===id));
        if(sources.some(w=>!w?.worktree||this.host.busy(w)||w.status!=='done'))throw Error('联合验收的来源尚未就绪');
        const reports=t.reportSources?.map(id=>reportStamp(this.s,id));
        t.snapshot={...jointSnapshot(this.s,sources),round:0,commands:[],reports};
        this.pinRetry(t);
      }else{
        t.checkEvidence={commands:[]};
        if(linkedScope(this.s)&&t.checkKind==='independent'){
          verifyScope(this.s);
          if(!t.dependencies.length)throw Error('复核岗未关联任何交付');
          const people=new Set([...t.dependencies,t.id]);
          t.checkEvidence.coverage=this.s.acceptance.requirements.filter(row=>row.links.some(link=>people.has(link.member)));
          if(!t.checkEvidence.coverage.length)throw Error('验收没有对应原文');
        }
        if(t.checkKind==='independent'&&this.s.mode==='read-only'&&t.dependencies.length){
          t.checkEvidence.sources=t.dependencies.map(id=>({id,turn:this.s.tasks.find(w=>w.id===id)?.turn}));
          if(this.s.reviewProtocol===2&&this.host.mailroom.structured){
            const primary=this.host.mailroom.primaryReceipts(t.dependencies);
            for(const source of t.checkEvidence.sources){
              const receipts=primary.get(source.id);
              if(receipts)source.receiptIds=receipts.map(m=>m.id);
            }
          }
          const facts=this.host.mailroom.facts(t);
          if(facts)t.checkEvidence.facts=facts;
          pinReports(this.s,t,partial);
          const items=bindItems(this.s,t,this.host.mailroom);
          if(items){
            t.checkEvidence.items=items;
            if(independentQuestions(this.s))t.checkEvidence.discovery={};
            if(itemized(this.s))t.checkEvidence.requirePremise=true;
          }
          // Permission is neither an instruction to send nor proof that a
          // missing dispatch was optional. Require a separate scope decision.
          if(this.s.taskContract&&this.s.acceptance){
            const routes=(this.s.reviewSend?.[t.id]||[]).filter(to=>
              !this.s.acceptance.sends.some(r=>r.member===t.id&&r.to===to));
            if(routes.length)t.checkEvidence.unassignedRoutes=routes;
          }
          if(this.s.taskContract||this.s.acceptance)t.checkEvidence.inputVersion=reviewVersion(this.s,t,this.host.mailroom);
        }
      }
      return;
    }
    const w=this.source(t);
    if(w?.status!=='done'||!w.worktree||this.host.busy(w))throw Error('上游工作树未就绪');
    this.final.delete(t);
    delete t.verdict;delete t.snapshot;
    t.snapshot=makeSnapshot(this.s,w,w.acceptance?.revision);
    t.snapshot.round=w.reworkCount||0;
    t.snapshot.commands=[];
    if(t.phase)t.snapshot.required=t.phase==='regression'?[...this.s.independent.commands]:[...(t.counterexamples||[])];
    this.pinRetry(t);
    if(w.acceptance?.stage!=='checking'||w.acceptance.revision!==t.snapshot.revision){
      w.acceptance={stage:'checking',revision:t.snapshot.revision};
      this.host.record(w,'activity','准备验收快照 '+t.snapshot.revision.slice(0,12));
    }
  }
  sent(t){
    const {revision,files,round}=t.snapshot;
    this.host.record(t,'snapshotSent','交接快照 '+revision.slice(0,12)+' · '+files.length+' 个文件',t.reviewOf,
      {revision,round});
  }
  evidence(t){
    if(!['passed','applied'].includes(t.acceptance?.stage))return '';
    return '\n已验收版本 '+t.acceptance.revision.slice(0,12)+(t.acceptance.stage==='applied'?'（已合回）':'（尚未合回，主工作区不含这些改动）')+
      '\n验收记录 '+JSON.stringify(this.group(t).map(x=>({id:x.id,reason:x.verdict?.reason})));
  }
  interrupted(w){
    if(w.localRepair&&['stopped','failed'].includes(w.status)){
      w.result=w.localRepair.previous;
      delete w.localRepair;
      for(const check of this.s.tasks)if(check.status==='queued'&&check.localRecheck?.owners?.includes(w.id)){
        delete check.recheckReserved;delete check.localRecheck;
        check.status='stopped';check.error='原岗小修未完成，未复验';
        this.host.log(check,check.error,'stopped');
      }
    }
    if(w.acceptance?.stage==='reworking'&&['stopped','failed'].includes(w.status)){
      this.block(w,'返工未完成，已保留原工作树，请人工检查',w.acceptance.revision);
    }
  }
  observe(t,method,p){
    const snap=t.snapshot||t.checkEvidence;
    if(!t.turn||p.turnId!==t.turn)return;
    const item=p.item;
    if(!item)return;
    if(!['item/started','item/completed'].includes(method))return;
    const prior=this.final.get(t);
    const locked=this.s.reviewProtocol===2&&(snap||localAssessment(this.s,t))&&prior?.turn===t.turn;
    if(item.type==='agentMessage'){
      const complete=method==='item/completed'&&item.phase==='final_answer'&&item.text;
      // An identical replay is harmless. A conflicting final message cannot
      // replace a decision, even if a subsequent event repeats the first.
      if(locked){
        if(prior.id!==item.id||method==='item/completed'&&(!complete||prior.text!==item.text))prior.invalid=true;
      }else if(complete)this.final.set(t,{turn:t.turn,id:item.id,text:item.text});
      else this.final.delete(t);
      return;
    }
    if(item.type!=='commandExecution')return;
    if(this.s.operationGrants?.scope==='assigned'&&snap?.discovery&&!snap.discovery.questions)
      snap.invalidCheck=true;
    if(locked)prior.invalid=true;
    else this.final.delete(t);
    if(!snap)return;
    if(method==='item/started'){
      if(!item.id)snap.invalidCheck=true;
      else if(!snap.commands.some(c=>c.id===item.id)){
        const active=snap.pendingChecks??=[];
        if(!active.includes(item.id))active.push(item.id);
      }
      return;
    }
    // A successful command must not hide an unverified or contradictory one.
    const invalid=()=>{snap.invalidCheck=true;};
    if(!item.id||!Number.isInteger(item.exitCode)||!['completed','failed'].includes(item.status))return invalid();
    if(item.cwd){
      let dir,cwd;
      try{
        dir=snap.key?path.join(fs.realpathSync(this.s.runDir),snap.key):fs.realpathSync(this.s.cwd);
        if(this.s.operationGrants?.scope==='assigned')dir=this.host.executionDirectory(t);
        cwd=fs.realpathSync(item.cwd);
      }catch{return invalid();}
      if(cwd!==dir&&(t.phase||!cwd.startsWith(dir+path.sep)))return invalid();
    }
    if(snap.pendingChecks)snap.pendingChecks=snap.pendingChecks.filter(id=>id!==item.id);
    const command=typeof item.command==='string'?item.command.trim():'';
    const prev=snap.commands.find(c=>c.id===item.id);
    if(prev){
      if(prev.exitCode!==item.exitCode||prev.status!==item.status||(this.observed.has(prev)&&this.observed.get(prev)!==command))invalid();
    }else{
      const result={id:item.id,exitCode:item.exitCode,status:item.status};
      if(command){
        Object.assign(result,commandInfo(command,item));
        this.observed.set(result,command);
        if(result.failure)this.host.record(t,'activity','检查失败 · '+result.summary+' · 退出 '+item.exitCode+' · '+result.failure);
      }
      if(t.phase||snap.scriptRetry){
        if(!item.cwd||typeof item.command!=='string'||!item.command.trim())invalid();
        else result.command=item.command.trim();
      }
      snap.commands.push(result);
      this.host.record(t,'reviewCheck','检查 '+snap.commands.length+' · 退出码 '+item.exitCode,null,
        {revision:snap.revision,exitCode:item.exitCode});
    }
  }
  correctedProbe(t,cmd){
    const snap=t.snapshot;
    if(!snap?.revision||t.phase==='regression'||snap.invalidCheck||snap.pendingChecks?.length||
       t.scriptRetry||t.reviewAttempts?.some(x=>x.revision===snap.revision))return;
    if(!cmd||cmd.length>4096||!commandInfo(cmd,{}).summary.includes(' 内联检查'))return;
    const failed=snap.commands.filter(c=>c.exitCode!==0||c.status!=='completed');
    const bad=failed[0],actual=this.observed.get(bad);
    if(failed.length!==1||bad.exitCode!==1||!actual||!bad.summary.includes(' 内联检查')||
       !['断言失败','语法错误'].includes(bad.failure)||matchesCommand(actual,cmd)||
       [...(snap.required||[]),...(this.s.independent?.commands||[])].some(x=>matchesCommand(actual,x)))return;
    if(!snap.commands.slice(snap.commands.indexOf(bad)+1).some(c=>matchesCommand(this.observed.get(c),cmd)))return;
    return {command:cmd,revision:snap.revision};
  }
  retryScripts(){
    if(this.s.projectReview?.workflow?.singlePass)return;
    for(const t of this.s.tasks){
      const v=t.verdict,probe=v?.correctedProbe;
      if(!probe||!automatic(this.s,t,'review-script')||v.kind!=='blocked'||v.turn!==t.turn||this.host.busy(t)||
         this.s.tasks.some(x=>x.status!=='queued'&&x.dependencies.includes(t.id)))continue;
      const queued=this.s.tasks.filter(x=>x.status==='queued'&&!x.recheckReserved).length;
      if(this.host.dispatch.available()<=queued)continue;
      try{
        if(t.reviewOf){
          const w=this.source(t);
          if(w?.acceptance?.stage!=='checking'||this.consumed(w)||this.host.busy(w)||
             worktreeDiff(this.s,w).revision!==probe.revision)continue;
          snapshotCwd(this.s,t);
        }else checkJoint(this.s,t);
      }catch{continue;}
      (t.reviewAttempts??=[]).push({turn:t.turn,revision:probe.revision,reason:v.reason,kind:v.kind,
        category:v.category,commands:t.snapshot.commands.map(({command,...info})=>info)});
      this.host.resetTurn(t);
      t.scriptRetry=probe;t.recheckReserved=true;
      this.host.log(t,'脚本已修正，同一快照重新独立验收一次','retry');
      this.host.changed();this.host.checkpoint();
    }
  }
  takeFinal(t,turn,stopping){
    const final=this.final.get(t);
    this.final.delete(t);
    return !stopping&&!turn.error&&t.status==='done'&&!!t.turn&&turn.id===t.turn&&final?.turn===t.turn&&!final.invalid&&final.text===t.result;
  }
  // Before revealing evidence, ask for a second reading of any split.
  // Use only the reviewer's own draft, never the planner's expected count.
  splitDrafts=new WeakMap();
  registerQuestions(t,questions,contextRefs){
    const snap=t.checkEvidence;
    // No model-supplied context exemptions. These are exactly the complement
    // of the independently extracted questions in the bound source passages.
    const remaining=new Set(snap.coverage.map(row=>row.id));
    if(Array.isArray(questions))for(const q of questions)remaining.delete(q?.ref);
    const conflicts=new Set();
    if(Array.isArray(contextRefs))for(const ref of contextRefs)if(!remaining.delete(ref))conflicts.add(ref);
    if(!Array.isArray(contextRefs)||conflicts.size||remaining.size)
      throw Error('请将本组原文完整分类。主问题与其余各类段号互斥。'+
        '未覆盖 '+JSON.stringify([...remaining])+'，重复、冲突或越组 '+JSON.stringify([...conflicts])+'。请按本组原文独立复查后整组提交。');
    const blind=byPassage(this.s,t);
    this.validateInputs(t);
    const entries=extractQuestions(t,questions,blind);
    if(!snap.discovery.questions){
      const seen=new Map();
      for(const {ref,quote} of entries){
        if(seen.has(ref)){
          const signature=JSON.stringify([t.turn,entries]);
          if(this.splitDrafts.get(snap)!==signature){
            this.splitDrafts.set(snap,signature);
            const why=seen.get(ref)===quote?
              '多个执行岗引用了同一段。请核对该段是否要求各岗分别提交独立结果。共同操作要求和补充观察归 contextRefs，仍须在 coverage 验证。':
              '同段拆出了多项，请逐项自查能否单独给出结果。';
            throw Error('尚未锁定。'+why+'只登记需要执行岗提交独立结果的问题，材料分配、行为限制、通信、复核职责和补充观察不单列。限定格式、范围或单位的文字须并入所属问题，保留完整原文。若确为多个独立问题，原样再次提交确认，否则提交修正后的完整清单。');
          }
          break;
        }
        seen.set(ref,quote);
      }
    }
    this.lockQuestions(t,blind?bindPassages(this.s,t,entries):questions);
    this.splitDrafts.delete(snap);
  }
  lockQuestions(t,questions){
    const snap=t.checkEvidence;
    this.validateInputs(t);
    const entries=extractQuestions(t,questions);
    const locked={questions:entries,turn:t.turn};
    if(snap.discovery.questions){
      if(JSON.stringify(snap.discovery)!==JSON.stringify(locked))throw Error('本轮独立问题已锁定，不可改写');
      return;
    }
    snap.discovery=locked;
    snap.items=projectClaims(this.s,t,snap.items);
    this.sealInputs(t);
    this.host.changed();this.host.checkpoint();
  }
  versioned(t){
    return t.checkKind==='independent'&&this.s.mode==='read-only'&&
      (linkedScope(this.s)||!!this.s.taskContract&&t.dependencies.length>0);
  }
  // Normal completion and a resumed pending decision take the same path.
  sealInputs(t){
    t.checkEvidence.inputVersion=reviewVersion(this.s,t,this.host.mailroom);
  }
  validateInputs(t){
    if(t.snapshot?.graded&&(this.s.workspaceOnly||this.s.projectReview?.workflow)&&this.s.goal&&
       JSON.stringify(t.snapshot.sourceTerms)!==JSON.stringify(sourceClauses(this.s.goal,{keepLists:true})))
      throw Error('复核依据与原始目标的原文不一致');
    verifyReports(this.s,t);
    const snap=t.checkEvidence;
    if(!snap?.inputVersion)verifyScope(this.s);
    if(this.versioned(t)&&!snap?.inputVersion)
      throw Error('缺少验收输入版本，需重新复核');
    if(snap?.inputVersion&&snap.inputVersion!==reviewVersion(this.s,t,this.host.mailroom))
      throw Error('需求、来源交付或通信证据已变化，需重新复核');
  }
  finish(t,confirmed,stopping,invalid){
    return finishReview(this,t,confirmed,stopping,invalid);
  }
  state(w,stage,reason,revision,event,waitingForLimits=false){
    const old=w.acceptance;
    if(old?.stage===stage&&old.reason===reason&&old.revision===revision)return;
    w.acceptance={stage,reason,revision,waitingForLimits};
    if(event)this.host.record(w,event,reason,null,{revision,round:w.reworkCount||0});
    this.host.changed();this.host.checkpoint();
  }
  block(w,reason,revision,waitingForLimits=false){
    this.stopQueued(w,reason);
    this.state(w,'blocked',reason,revision,'reviewHold',waitingForLimits);
  }
  recheck(w,expectedRevision){
    const checks=this.group(w);
    const recover=w.reworkCount>0&&w.acceptance?.stage==='blocked'&&['failed','stopped'].includes(w.status);
    if(!checks.length||!w.worktree||(!recover&&w.status!=='done')||[w,...checks].some(t=>this.host.busy(t)))
      throw Error('请等工作树交付和本轮验收结束');
    if(this.consumed(w))
      throw Error('已有下游使用旧结果，请先处理相关任务');
    const {revision,files}=worktreeDiff(this.s,w);
    if(!files.length)throw Error('工作树没有待验收的改动');
    if(expectedRevision!=null&&revision!==expectedRevision)throw Error('改动已变化，请重新查看 Diff');
    if(recover){
      // Only the user's full recheck can resubmit an interrupted repair. Never
      // route the aborted answer as a delivery or replay the interrupted write.
      this.host.resetTurn(w);
      w.status='done';
      w.result='已人工保留返工现场，重新提交快照 '+revision.slice(0,12)+'。请以本次复验为准。';
      this.host.record(w,'retry',w.result,null,{revision,round:w.reworkCount});
    }
    w.acceptance={stage:'checking',revision};
    for(const v of checks){
      this.host.resetTurn(v);this.host.log(v,'重新核验当前代码','retry');
    }
    this.host.changed();this.host.checkpoint();this.host.tick();
  }
  permits(w,revision,includeJoint=true){
    if(includeJoint&&this.jointChecks(w).some(t=>!this.jointReady(t)))return false;
    const checks=this.group(w);
    if(!checks.length)return !this.required(w,checks)&&!w.worktreeDiscarded;
    if(w.status!=='done'||w.acceptance?.stage!=='passed'||w.acceptance.revision!==revision||
       !checks.every(x=>deliveryReady(x)&&!this.host.busy(x)&&x.verdict.revision===revision))return false;
    try{for(const x of checks)snapshotCwd(this.s,x);}
    catch(e){this.block(w,e.message,revision);return false;}
    return true;
  }
  // Only text deliveries can use this path. Files still require the snapshot gate.
  repairText(){
    const {tasks,maxReworks}=this.s;
    if(this.s.projectReview?.workflow?.singlePass||this.s.mode!=='read-only'||!maxReworks)return;
    for(const v of tasks){
      const owners=v.verdict?.minor?.owners;
      if(!Array.isArray(owners)||!owners.length||reviewStage(v)!=='returned'||v.verdict.turn!==v.turn)continue;
      const writers=owners.map(id=>tasks.find(w=>w.id===id));
      if(writers.some(w=>!w||w.assignment==='verifier'||w.worktree||w.checkKind||w.reviewOf||!w.turn||
          this.host.busy(w)||w.status!=='done'||!w.result?.trim()||(w.reworkCount||0)>=maxReworks))continue;
      const consumers=tasks.filter(x=>x.status!=='queued'&&x.dependencies.some(id=>owners.includes(id)));
      // Never clear work from another producer, stale input or unresolved review.
      if(!consumers.includes(v)||consumers.some(x=>x.checkKind!=='independent'||this.host.busy(x)||
          !(reviewStage(x)==='passed'||(reviewStage(x)==='returned'&&
            x.verdict.minor?.owners?.every(id=>owners.includes(id))))||
          writers.some(w=>x.dependencies.includes(w.id)&&
            !x.checkEvidence?.sources?.some(source=>source.id===w.id&&source.turn===w.turn))))continue;
      const affected=new Set([...owners,...consumers.map(x=>x.id)]);
      if(tasks.some(x=>x.status!=='queued'&&x.dependencies.some(id=>affected.has(id)&&!owners.includes(id)))||
         this.s.messages.some(m=>['delivering','queued'].includes(m.status)&&(affected.has(m.from)||affected.has(m.to))))continue;
      if(this.host.dispatch.available()<consumers.length+writers.length)continue;
      const feedback=consumers.filter(x=>x.verdict.minor).map(x=>({id:x.id,reason:x.verdict.reason,owners:x.verdict.minor.owners}));
      // Reserve the entire batch before the normal scheduler starts any turn.
      for(const w of writers){
        const previous=w.result;
        this.host.resetTurn(w);w.recheckReserved=true;
        w.localRepair={owner:w.id,previous,feedback:feedback.filter(x=>x.owners.includes(w.id))};
        w.reworkCount=(w.reworkCount||0)+1;
        this.host.record(w,'rework','原岗小修 · '+w.localRepair.feedback.length+' 份意见',null,
          {round:w.reworkCount,feedback:w.localRepair.feedback});
      }
      for(const check of consumers){
        this.host.resetTurn(check);check.recheckReserved=true;
        check.localRecheck={owners:owners.filter(id=>check.dependencies.includes(id)),
          feedback:feedback.filter(x=>x.owners.some(id=>check.dependencies.includes(id)))};
        this.host.log(check,'等待原岗小修后复验','retry');
      }
      this.host.changed();this.host.checkpoint();
    }
  }
  // A queued review request can finish after the reviewer has left.
  // Only the same persisted turn may finish that gate. Never re-run the reviewer.
  finishDispatch(t){
    const v=t.verdict;
    if(t.status!=='done'||!v)return;
    const pending=v.kind==='waiting';
    if(!pending&&!(v.kind==='pass'&&this.versioned(t)))return;
    try{
      if(!t.turn||v.turn!==t.turn||!t.checkEvidence||v.inputVersion!==t.checkEvidence.inputVersion)
        throw Error('复核轮次或验收版本不符，需重新复核');
      const unchanged=JSON.stringify(v.duties||[])===JSON.stringify(requiredDispatch(this.s,t));
      if(unchanged&&(!pending||v.pending)){
        this.validateInputs(t);
        verifyOriginals(this.s,t);
        return;
      }
      if(!pending)throw Error('核对信状态已变化，需重新复核');
      if(!v.pending)throw Error('缺少原始复核提交，需重新复核');
    }catch(e){
      this.finish(t,false,false,e);
      this.host.changed();this.host.checkpoint();return;
    }
    // Replay the original typed submission, never its rendered report.
    t.result=v.pending;
    this.finish(t,true,false);
    this.host.changed();this.host.checkpoint();
  }
  advance(){
    for(const t of this.s.tasks)this.finishDispatch(t);
    this.retryScripts();
    this.repairText();
    for(const w of this.s.tasks){
      if(w.workspace!=='worktree'||w.status!=='done'||!w.worktree||this.host.busy(w))continue;
      const checks=this.group(w);
      if(!checks.length){
        if(w.reviewRequired&&!w.acceptance)this.block(w,'请添加只依赖本成员的只读验收岗');
        continue;
      }
      if(checks.some(t=>this.host.busy(t)))continue;
      const prev=w.acceptance;
      if(prev?.stage==='blocked'&&!prev.waitingForLimits)continue;
      if(prev?.stage==='reworking'){
        try{
          const {revision}=worktreeDiff(this.s,w);
          if(revision===prev.revision){
            this.block(w,'返工后代码未变化，请人工检查',prev.revision);continue;
          }
          this.state(w,'checking','等待新版本复验',revision);
        }catch(e){this.block(w,e.message,prev.revision);continue;}
      }
      if(prev?.stage==='applied')continue;
      const rev=w.acceptance?.revision||checks[0].verdict?.revision;
      const problem=checks.find(t=>t.status!=='queued'&&!['passed','returned'].includes(reviewStage(t)));
      if(problem){
        this.block(w,problem.error||problem.verdict?.reason||'验收未完成，请检查后重新验收',rev);continue;
      }
      if(checks.some(t=>t.status==='queued')||prev?.stage==='passed')continue;
      const returns=checks.filter(t=>t.verdict.kind==='return');
      const cap=this.s.projectReview?.workflow?.singlePass?0:this.s.maxReworks;
      const budget=this.host.dispatch.available();
      if(returns.length&&((w.reworkCount||0)>=cap||budget<1+checks.length)){
        this.block(w,!cap?'自动返工已关闭':(w.reworkCount||0)>=cap?'已达自动返工上限':'剩余预算不足以返工并复验',rev,true);continue;
      }
      if(returns.length&&this.host.dispatch.remaining()<=0)continue;
      try{
        if(checks.some(t=>t.verdict.revision!==rev)||worktreeDiff(this.s,w).revision!==rev)
          throw Error('验收版本已变化，请重新验收');
        for(const t of checks)snapshotCwd(this.s,t);
      }catch(e){this.block(w,e.message,rev);continue;}
      if(!returns.length){
        this.state(w,'passed','全部验收通过，等待手动合回',rev,'reviewReady');continue;
      }
      if(!this.host.dispatch.reserve(w))continue;
      const feedback=returns.map(t=>({id:t.id,reason:t.verdict.reason,
        ...(t.phase?{checks:t.counterexamples||t.snapshot.required}:{})}));
      w.reworkCount=(w.reworkCount||0)+1;
      w.acceptance={stage:'reworking',revision:rev,feedback};
      this.host.resetTurn(w);
      for(const t of checks){this.host.resetTurn(t);t.recheckReserved=true;}
      this.host.record(w,'rework','第 '+w.reworkCount+' 次返工 · '+returns.length+' 份意见',null,
        {revision:rev,round:w.reworkCount,feedback});
      for(const t of checks)this.host.log(t,'等待第 '+w.reworkCount+' 次返工交付','retry');
      void this.host.launch(w);
    }
  }
}
