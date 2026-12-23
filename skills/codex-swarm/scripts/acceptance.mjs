import {verifyAssignedCopies} from './project-proof.mjs';
import {assignedSources} from './assigned-sources.mjs';
import {primaryOperations} from './operations.mjs';
import {digest,envelope,disclosures} from './evidence-core.mjs';
import {itemized,assignContract,contracted,contractGuide,traceRequirements,sourceClauses} from './task-contract.mjs';
export {sourceClauses};

export function matchesText(value,check,expected){
  switch(check){
    case 'exact':return value===expected;
    case 'prefix':return value.startsWith(expected);
    case 'suffix':return value.endsWith(expected);
    case 'lastLine':return value.split(/\r\n?|[\n\u2028\u2029]/u).at(-1)===expected;
    case 'singleLine':return !/[\r\n\u2028\u2029]/u.test(value);
    default:return false;
  }
}

export function textFailures(value,rule){
  const {member,replyTo,sendTo,...checks}=rule;
  return Object.entries(checks).filter(([key,expected])=>!matchesText(value,key,expected));
}


export function planRevision(s,tasks,plan){
  const {revision,...definition}=plan;
  return digest([s.goal,s.cwd,s.mode,s.mailProtocol,s.reviewProtocol,s.acceptanceProtocol,definition,...(s.taskContract?[s.taskContract]:[]),
    s.mailContract,s.textContract,s.reviewSend,s.forwardContract,s.materialContract,s.orderContract,
    tasks.map(t=>[t.id,t.assignment,t.role,t.workspace,t.checkKind,t.instruction,t.dependencies])]);
}

export const independentQuestions=s=>s.acceptanceProtocol===3||itemized(s);
export const linkedScope=s=>s.acceptanceProtocol===2||independentQuestions(s);

export function verifyScope(s,tasks=s.tasks){
  contracted(s);
  if(s.operationGrants?.scope==='assigned'){
    assignedSources(s);
    verifyAssignedCopies(s);
  }
  if(!linkedScope(s))return;
  const plan=s.acceptance;
  if(!plan?.revision||planRevision(s,tasks,plan)!==plan.revision)
    throw Error('需求、分工或验收清单已变化，请按新目标重新规划，不能沿用旧验收');
}

// History can be displayed without a backend. A saved plan must never
// become executable just because a new engine opened its directory.
export function verifyRun(s){
  if(!s.goal&&!s.initialGoal){
    if(s.contractVersion||s.taskContract||s.planner||s.tasks?.length)
      throw Error('已有任务缺少原始目标，不能按空面板派工');
    return;
  }
  const state=s.goal?s:{...s,goal:s.initialGoal.trim()};
  if(!s.contractVersion)throw Error('历史任务仅可查看，请按原目标新建任务，或使用原版本接续');
  if(s.acceptance||s.planner?.status==='done')verifyScope(state);
  else contracted(state);
}

// A reviewer's own outgoing checks may still be in transit. They are audited
// against the live queue separately, never pinned as upstream evidence.
export function reviewVersion(s,t,mailroom){
  verifyScope(s);
  if(!s.acceptance&&!s.taskContract)return;
  const members=new Set(t.dependencies);
  const sources=s.tasks.filter(x=>members.has(x.id));
  const letters=mailroom.reviewLetters(t.dependencies);
  const {coverage,items,sources:pinned,triage,facts}=t.checkEvidence;
  return digest([linkedScope(s)?s.acceptance.revision:planRevision(s,s.tasks,s.acceptance||{}),
    // A saved pre-reconciliation vote cannot certify the new scope.
    ...(itemized(s)?['scope-v9',t.checkEvidence.requirePremise,t.checkEvidence.unassignedRoutes,assignmentFacts(s,t)]:[]),
    t.id,coverage,items,pinned,triage,facts,
    ...(t.checkEvidence.discovery?[t.checkEvidence.discovery]:[]),sources.map(x=>[x.id,x.turn,x.status,x.result,x.evidenceCorrection?.sourceTurn,primaryOperations(x),x.operationConflict,
      s.orderContract&&(x.events||[]).map(e=>e.operation).filter(op=>op?.type==='imageView')]),
    'evidence-v2',disclosures(s,t),letters.map(m=>[envelope(m,t.dependencies),
      mailroom.reviewTiming?.(m,facts?.orders?.some(r=>r.member===m.from))])]);
}

// A plan can narrow an existing permission, never create one. This list is
// frozen before the first dispatch and reused by prompts, tools and review.
export function compileAcceptance(s,tasks,spec){
  if(!contracted(s)||!itemized(s))throw Error('旧计划只能读取，派工需要已锁定的逐项任务契约');
  if(s.mode!=='read-only'||s.mailProtocol!==2||!spec)throw Error('缺少只读验收清单');
  spec=assignContract(s,spec);
  const checks=tasks.filter(t=>t.checkKind==='independent');
  if(!checks.length)throw Error('验收清单缺少独立复核岗');
  const owners=new Set(checks.flatMap(t=>t.dependencies));
  const workers=new Set(tasks.filter(t=>!t.checkKind&&t.assignment!=='verifier').map(t=>t.id));
  if(!workers.size||checks.length+workers.size!==tasks.length||
     checks.some(t=>!t.dependencies.length||t.dependencies.some(id=>!workers.has(id))))
    throw Error('复核岗必须直接关联实际执行岗，不能空验收或自验');
  for(const id of workers)if(!owners.has(id))throw Error('缺少独立复核的交付 @'+id);
  const requirements=traceRequirements(s,spec,owners,checks);
  const seen=new Set();
  const questions=spec.questions.map(({member,source,question,id,quote,refs,proof,label},i)=>{
    const primary=Object.hasOwn(s.materialContract||{},member)?s.materialContract[member].primary:null;
    const key=JSON.stringify([member,source,question.trim()]);
    if(!owners.has(member)||(primary?!primary.includes(source):source!==null)||seen.has(key)||!question.trim())
      throw Error('验收问题重复或负责人、主材料不符 '+member);
    seen.add(key);
    const plain=source&&s.materialContract[member].files?.[source]?.path?.endsWith('.txt');
    if(proof==='field'&&!plain)throw Error('直接字段必须来自文字原件 '+id);
    const method=proof==='source'?(plain?'field':'semantic'):proof;
    return {member,source,question:question.trim(),number:i+1,
      ...(method?{proof:method,...(label?{label}:{})}:{}),
      id,quote,refs};
  });
  for(const member of owners){
    for(const source of s.materialContract?.[member]?.primary||[null])
      if(!questions.some(q=>q.member===member&&q.source===source))throw Error('验收清单缺少 @'+member+' 的问题 '+(source||''));
  }
  for(const {member,to,body} of spec.sends){
    const key='send:'+member+':'+to;
    if(!checks.some(t=>t.id===member&&t.dependencies.includes(to))||
       !s.reviewSend?.[member]?.includes(to)||seen.has(key)||!body.trim())
      throw Error('必发核对信须在复核范围和已有授权内且不重复');
    seen.add(key);
  }
  for(const {member,to} of spec.copies){
    const key='copy:'+member+':'+to;
    const origin=s.forwardContract?.[member]?.[to];
    if(!origin||!owners.has(member)||s.mailContract?.[member]?.[to]!==1||
      s.mailContract?.[origin]?.[member]!==1||seen.has(key))
      throw Error('逐字转交需要已授权的唯一原信和目标');
    seen.add(key);
  }
  // Normalize literal answers into the existing text rules once, after
  // validating the whole plan. Never let the planner overwrite a user rule.
  const text=[...(s.textContract||[])];
  for(const {member,replyTo,sendTo,exact} of [...spec.replies,...spec.letters]){
    const from=replyTo||member,to=sendTo||member;
    if(!owners.has(from)||!owners.has(to)||s.mailContract?.[from]?.[to]!==1)
      throw Error('固定信件或答复须直接引用原目标，并对应一次已约定的成员投递');
    const key=JSON.stringify([member,replyTo,sendTo]);
    if(seen.has(key))throw Error('同一路线的固定原文不能重复声明');
    seen.add(key);
    const prior=text.filter(r=>r.member===member&&r.replyTo===replyTo&&r.sendTo===sendTo);
    if(prior.some(r=>textFailures(exact,r).length))throw Error('固定原文与已有要求冲突');
    if(!prior.some(r=>r.exact===exact))text.push({member,...(replyTo?{replyTo}:{sendTo}),exact});
  }
  for(const r of spec.conditions||[])if(r.command&&(!owners.has(r.member)||r.replyTo&&
    !(s.mailContract?.[r.replyTo]?.[r.member]===1||spec.sends.some(x=>x.member===r.replyTo&&x.to===r.member))))
    throw Error('操作证据须对应本人职责及适用的唯一授权路线');
  const plan={...spec,questions,requirements};
  plan.revision=planRevision({...s,textContract:text.length?text:s.textContract},tasks,plan);
  if(text.length)s.textContract=text;
  return plan;
}

export function planningGuide(s){
  return contracted(s)?contractGuide(s):'';
}

function assignmentFacts(s,t){
  // The initial version predates the reviewer's turn. Bind live observations
  // only at disclosure, and exclude unrelated groups still starting up.
  const visible=t.checkEvidence?.discovery?.questions;
  const group=new Set([t.id,...t.dependencies]);
  return s.tasks.map(({id,assignment,model,effort,dependencies,turn,effectiveModel})=>({
    id,assignment,model,effort,dependencies,
    ...(visible&&group.has(id)?{started:!!turn,reportedModel:turn?effectiveModel??null:null}:{})
  }));
}

// Reuse text only in a live turn that has already received the numbered
// original. A new turn or any loss of whitespace falls back to the original.
export function reusesOriginal(s,t){
  const d=t.checkEvidence?.discovery;
  return !!(s.coreId&&t.turn&&d?.turn===t.turn&&d.questions?.length&&
    sourceClauses(s.goal).map(r=>r.text).join('\n')===s.goal);
}
export function coverageGuide(s,t){
  const plan=s.acceptance,scope=t.checkEvidence.coverage;
  if(!reusesOriginal(s,t))return '按总目标逐条核对以下原文与实际分工。'+JSON.stringify(scope.map(row=>({
    id:row.id,text:row.text,checks:row.links.map(link=>[link.kind,plan[link.kind][link.index-1]])
  })));
  // References are to the immutable original, never to a worker answer.
  // Do not merge two equal-looking claims, trim quotes or infer omissions.
  const rows=scope.map(row=>[row.id,...row.links.map(link=>{
    const {refs,quote,question,...data}=plan[link.kind][link.index-1];
    if(refs?.length!==1||refs[0]!==row.id)data.refs=refs;
    if(quote!==row.text)data.quote=quote;
    if(question!==quote)data.question=question;
    return [link.kind,data];
  })]);
  return '逐段对照本轮首次输入的编号原文与实际分工。每行首项为原文编号，后附全部检查项。省略 refs 指该段，省略 quote 指全段，问题未另列 question 时与 quote 相同。不得省略 coverage。'+JSON.stringify(rows);
}

export function acceptanceGuide(s,t){
  const plan=s.acceptance;
  if(!plan)return '';
  const scope=t.checkEvidence?.coverage;
  const rows=plan.questions.filter(q=>q.member===t.id);
  const sends=plan.sends.filter(r=>r.member===t.id);
  return [
    scope&&plan.conditions?.some(r=>r.command&&!r.replyTo&&t.dependencies.includes(r.member))?
      '本组主任务操作，仅证明列出的命令和时间，不能证明思考过程或未记录的行为。'+
      JSON.stringify(s.tasks.filter(x=>t.dependencies.includes(x.id)).flatMap(primaryOperations)):'',
    scope&&itemized(s)?'系统派工配置（tasks 展开）。model 是配置型号。本组 started 为真表示 turn/start 成功，reportedModel 为会话返回或改派通知的型号，effort 为启动时传入的强度。本组字段为空表示无记录。组外仅展示配置，省略运行字段不代表未启动。配置按全表核对，运行证据由各组分别核对，不可替其他组证明运行。若明确要求跨组运行证明且证据不足，仍须报告受阻。区分运行记录和服务端内部推理过程，按原始要求核对。'+JSON.stringify(assignmentFacts(s,t)):'',
    scope?coverageGuide(s,t):'',
    rows.some(q=>q.proof==='field')?'直接字段按原件逐字提交一项完整值，保留单位。可以连同原字段名整行摘录。无法唯一确定时说明受阻。':'',
    ...rows.map(q=>(q.source?q.source+'#'+q.number:'必答项 '+q.number)+'：'+q.question+(q.proof==='field'?'（直接字段 '+(q.label||q.quote)+'）':'')),
    ...sends.map(r=>'必须用 swarm_send 向 '+r.to+' 寄一次 after_task 核对信，正文 '+JSON.stringify(r.body)+'。系统记录投递。若原文要求核对答复，须收到并检查实际回信。')
  ].join('\n');
}

export function copyTargets(s,member,origin){
  return (s.acceptance?.copies||[]).filter(r=>r.member===member&&s.forwardContract?.[member]?.[r.to]===origin).map(r=>r.to);
}

export {settle,evaluate,requiredDispatch} from './review-evidence.mjs';

// Never expose planned questions, answer keys or reports before this turn
// has committed its own reading of the original goal.
export function discoveryPrompt(s,t){
  return [
    '先独立拆题。第一步仅根据下列用户原文调用 swarm_requirements，登记完毕才会提供交付和证据。此前不要读取文件、发信、执行命令或提交结论。',
    '只列你负责的执行岗的主任务必答项。每个可单独回答的值、判断或成果各一条，同一句可多条。不要列额外观察、发信、答复格式或背景。',
    '把本组每段原文归到一处。含主交付问题的整段归 questions，附带限定词随问题保留。'+
      (t.dependencies.length>1?'仅要求发信、转交、收信后作答的段号归 communicationRefs，即使要求回答具体内容也属于通信。':'')+
      '其余段号填 contextRefs。通信与其他约束仍需在 coverage 独立检查，不得遗漏。',
    (t.dependencies.length>1?'你负责整组。questions 的每个键是一个执行岗编号，每岗至少一条，不得只填其中一岗。每条填 ref 和 quote。':'每条填 member 执行岗编号、ref 和 quote。')+
    'ref 是原文编号，quote 是对应的逐字原文。一个问题独占一段就摘整段。同段多问按原顺序切成连续片段，合起来须还原这一段，保留前缀、连接词和标点。多人共用同一问题时可分别引用相同片段。不可猜答案。登记后不能删改。',
    '本次负责 '+JSON.stringify(t.dependencies.map(member=>({member,primary:s.materialContract?.[member]?.primary}))),
    '本次核对的原文编号 '+JSON.stringify(t.checkEvidence.coverage.map(r=>r.id)),
    '完整原文 '+JSON.stringify(sourceClauses(s.goal))
  ].join('\n');
}

export function extractQuestions(t,questions){
  const originals=new Map(t.checkEvidence.coverage.map(r=>[r.id,r.text])),seen=new Set();
  if(!Array.isArray(questions)||!questions.length)throw Error('请按原文分别登记必答项');
  const spans=new Map();
  const entries=questions.map(row=>{
    const {member,ref,quote}=row||{};
    if(!t.dependencies.includes(member)||typeof quote!=='string'||!quote.trim()||
       !originals.get(ref)?.includes(quote)||Object.keys(row).length!==3)
      throw Error('请使用本组执行岗、原文编号和该段的逐字摘录');
    const key=JSON.stringify([member,ref,quote.trim()]);
    if(seen.has(key))throw Error('同一执行岗的独立问题摘录重复');
    seen.add(key);
    if(!spans.has(ref))spans.set(ref,new Set());
    spans.get(ref).add(quote.trim());
    return {member,ref,quote:quote.trim()};
  });
  // Require a lossless partition of each cited passage, without guessing
  // which language, conjunction or punctuation separates two obligations.
  for(const [ref,parts] of spans){
    let rest=originals.get(ref);
    for(const part of parts){
      if(!rest.startsWith(part))throw Error(ref+' 请按原顺序完整切分，从这里继续 '+rest.slice(0,100));
      rest=rest.slice(part.length).trimStart();
    }
    if(rest)throw Error(ref+' 还有未纳入的原文 '+rest.slice(0,100));
  }
  // Binding already requires a primary question per owner. Check the public
  // roster independently without consulting any planned answer or count.
  const covered=new Set(entries.map(row=>row.member));
  const absent=t.dependencies.filter(id=>!covered.has(id));
  if(absent.length)throw Error('尚未锁定。请对照原文核实尚未登记主问题的执行岗 '+absent.join('、')+'，重新提交完整分类。原文没有依据时报告受阻，勿编造。');
  return entries;
}

// Split only a complete, verbatim, free-answer obligation. A short quote
// can never absorb omitted text. No questions are added by a phrase matcher.
export function projectClaims(s,t,items){
  const questions=t.checkEvidence?.discovery?.questions;
  if(!s.coreId||!questions||!items)return items;
  return items.flatMap(item=>{
    if(!item.pieces||!item.number)return [item];
    const parent=s.acceptance.questions[item.number-1];
    if(!parent?.quote||parent.refs.length!==1||parent.source||parent.proof!=='semantic')return [item];
    const ref=parent.refs[0];
    const row=t.checkEvidence.coverage.find(r=>r.id===ref);
    if(!row||!(row.text===parent.quote||row.text.startsWith(parent.quote)&&
      /^[。！？!?；;、.]$/u.test(row.text.slice(parent.quote.length))))return [item];
    const ids=questions.map((q,i)=>({...q,n:i+1})).filter(q=>q.ref===ref&&q.member===item.member);
    if(ids.length<2||s.acceptance.questions.some(q=>q!==parent&&q.member===item.member&&q.refs.includes(ref)))return [item];
    let rest=row.text;
    for(const q of ids){
      if(!rest.startsWith(q.quote))return [item];
      rest=rest.slice(q.quote.length).trimStart();
    }
    if(rest)return [item];
    return ids.map((q,i)=>({...item,key:item.key+'-'+(i+1),claim:q.n,question:q.quote}));
  });
}

// Several observations can support one planned question. Match questions,
// not observation counts, and never count a supplementary note as an answer.
export function verifyQuestions(s,t,answers){
  const {discovery,items}=t.checkEvidence;
  if(!t.turn||discovery?.turn!==t.turn||!discovery.questions?.length)
    throw Error('缺少本轮独立问题清单，请重新复核');
  const planned=new Map(),used=new Map();
  for(const item of items){
    const n=answers[item.key].requirement;
    if(!item.number){
      if(n!==null)throw Error('补充观察不能代替主问题 '+item.key);
      continue;
    }
    const independent=discovery.questions[n-1],question=s.acceptance.questions[item.number-1];
    if(!independent||independent.member!==item.member||!question.refs.includes(independent.ref)||
       (item.claim!=null?item.claim!==n||independent.quote!==item.question:
         question.quote&&!independent.quote.includes(question.quote)))
      throw Error('独立问题与责任人或原文不符 '+item.key);
    const target=item.claim==null?item.number:item.key;
    if((used.has(n)&&used.get(n)!==target)||(planned.has(target)&&planned.get(target)!==n))
      throw Error('独立问题与计划问题必须一一对应 '+item.key);
    used.set(n,target);planned.set(target,n);
  }
  const missing=discovery.questions.filter((q,i)=>!used.has(i+1));
  if(missing.length)throw Error('缺少独立问题对应的交付 '+missing.map(q=>q.ref+' '+q.quote).join('、'));
}
