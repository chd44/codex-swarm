// One final answer, bound to the review turn. The report is opaque to the
// decision channel, even when it quotes another review or contains commands.
const text={type:'string'};
const choice=(...values)=>({type:'string',enum:values});
const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list=items=>({type:'array',items});
const nullable=schema=>({anyOf:[schema,{type:'null'}]});

const scoped=t=>t.checkEvidence?.sources?.some(s=>s.receiptIds?.length);
// The independent question, owner, source turn and item key already pin
// an unambiguous single answer. Multiple answers or inline receipts still
// require a specific quotation. Never extract a quote from a rationale.
function primaryAnswer(row,items){
  if(!row.pieces||!row.turn||row.pieces.length!==1||row.pieces[0].mailId||
     items.filter(r=>r.member===row.member).length!==1)return;
  const body=row.pieces[0].text;
  if(typeof body==='string'&&body.trim())return body;
}
// Check the actual excerpt before expanding a line reference. Containment
// alone would let "5" stand for "54", or part of an identifier for its value.
export function wholeExcerpt(text,quote){
  if(typeof quote!=='string'||!quote.trim())return false;
  const start=text.indexOf(quote),end=start+quote.length;
  if(start<0)return false;
  if(text===quote)return true;
  // Check just the two cuts. A number may be inside a sentence without
  // spaces. Keep its sign, decimal/group separators, exponent and suffix.
  const numbers=/[+−-]?\p{N}+(?:[.,/]\p{N}+)*(?:[eE][+-]?\p{N}+)?[%％‰]?/gu;
  const identifiers=/[\p{L}\p{M}\p{N}_]+(?:[.-][\p{L}\p{M}\p{N}_]+)*/gu;
  for(const pattern of [numbers,identifiers]){
    for(const {index:i,0:value} of text.matchAll(pattern)){
      if(i>=end)break;
      if(i+value.length<=start||i>=start&&i+value.length<=end)continue;
      // Chinese text need not be whitespace-delimited. Never allow a cut
      // within the digit run, a combining sequence or a Latin identifier.
      if(pattern===numbers)return false;
      for(const cut of [start,end]){
        if(cut<=i||cut>=i+value.length)continue;
        if(!/\p{Script=Han}$/u.test(text.slice(0,cut))&&!/^\p{Script=Han}/u.test(text.slice(cut)))return false;
        if(/\p{N}$/u.test(text.slice(0,cut))||/^\p{M}/u.test(text.slice(cut)))return false;
      }
    }
  }
  return true;
}
export function multipleQuestions(row,items){
  return !!row.pieces&&items.some(x=>x.member===row.member&&x.number!==row.number);
}
function lineSource(row,items,discovering=false){
  if(!discovering&&!row.claim&&!multipleQuestions(row,items))return;
  if(!row.turn||row.path||row.pieces?.length!==1||row.pieces[0].mailId)return;
  const text=row.pieces[0].text;
  if(typeof text==='string'&&/[\r\n\u2028\u2029]/u.test(text))return text;
}
function format(row,items){
  if(row.path?.endsWith('.txt'))return 'lines';
  if(primaryAnswer(row,items))return 'primary';
  return 'evidence';
}
export function canCorrectScript(t){
  return !!t.snapshot?.revision&&!t.snapshot.singlePass&&!t.scriptRetry&&t.phase!=='regression';
}
export function reviewSchema(t){
  return schemaFor(t,false);
}
function schemaFor(t,quoted){
  const snapshot=t.snapshot;
  const revision=snapshot?.revision;
  const graded=snapshot?.graded;
  const items=t.checkEvidence?.items;
  const minor=!items&&t.checkKind==='independent'&&t.dependencies.length;
  const probes=t.phase==='blind'?{probes:list(text)}:{};
  const correction=canCorrectScript(t)?{correction:nullable(text)}:{};
  const blocked=record({kind:choice('blocked'),category:choice('环境','测试脚本','待确认'),reason:text,...correction});
  const pass=record({kind:choice('pass'),reason:text,...(graded?{advice:nullable(text)}:{}),...probes});
  const repair=minor?{repair:nullable(record({type:choice('命名','格式'),owners:list(choice(...t.dependencies))}))}:{};
  // Keep the backend's choices aligned with readSubmission. A member
  // with itemized work can still have a separate mail failure.
  const finding=fields=>{
    const members=t.dependencies||[];
    const other=members.filter(id=>!items?.some(row=>row.member===id));
    const variant=(ids,scopes)=>record({member:choice(...ids),scope:choice(...scopes),...fields});
    const mail=['后续回信','通信'];
    if(other.length===members.length)return variant(members,['主任务',...mail]);
    const delivery=variant(members,mail);
    return other.length?{anyOf:[delivery,variant(other,['主任务'])]}:delivery;
  };
  const terms=snapshot?.sourceTerms;
  const basis=terms?.length&&terms.length<=240?choice(...terms.map(x=>x.id),'interface','safety','operation'):text;
  const origin=graded&&(snapshot.singlePass||terms?.length)?
    {origin:choice('contract','producer','observed','safety'),justification:text}:{};
  const grounds=graded?{basis,...origin,expected:text,actual:text}:t.checkEvidence?.facts?
    {finding:finding({type:choice('事实错误','答非所问','内容缺项'),quote:text,expected:text,actual:text})}:scoped(t)?
    {finding:finding({requirement:text,actual:text})}:{reason:text};
  const returned=record({kind:choice('return'),...grounds,...repair,...probes});
  const decision=t.checkEvidence?.triage?.ids.length?blocked:{anyOf:[pass,returned,blocked]};
  // A fixed field per planned answer would reveal the expected count.
  const outcome={kind:choice('pass','return','blocked'),reason:text};
  const proof=lines=>lines?{lines:list({type:'integer'})}:{evidence:
    items?.every(row=>row.pieces)?{...text,description:'仅复制本项本人答案中的对应原文片段。不得包含文件名、行号、说明或额外引号。不同问题分别截取。'}:text};
  // Constrain citation type without exposing keys, question counts or values.
  const formats=[...new Set((items||[]).map(row=>quoted&&row.pieces?'evidence':format(row,items)))];
  // Before independent disclosure the number of claims is unknown. Permit
  // a specific quote without revealing which passages may need splitting.
  if(formats.includes('primary')&&!formats.includes('evidence'))formats.push('evidence');
  // Discovery can split a primary answer later. Do not reveal which
  // members have multiple requirements before that independent reading.
  const discovery=t.checkEvidence?.discovery;
  if(discovery&&items?.some(row=>lineSource(row,items,!discovery.questions)))formats.push('answerLine');
  const variants=formats.map(kind=>record({
    key:text,requirement:nullable({type:'integer'}),
    ...(t.checkEvidence?.requirePremise?{missingPremise:nullable(text)}:{}),...outcome,
    ...(kind==='primary'?{source:choice('primary')}:proof(kind==='lines')),
    ...(kind==='answerLine'?{answerLine:{type:'integer',description:'通过时可定位无回执的多行主答，行号从 1 开始，含空行。同岗多问须引用对应标签的完整行。'}}:{})
  }));
  const checks=t.checkEvidence?.discovery?{items:list(variants.length===1?variants[0]:{anyOf:variants})}:items?{items:record(Object.fromEntries(items.map(({key,path})=>
    [key,record({...outcome,...proof(path?.endsWith('.txt'))})])))}:{};
  const coverage=t.checkEvidence?.coverage;
  const mapped=coverage&&!t.checkEvidence?.triage?.ids.length?
    {coverage:record(Object.fromEntries(coverage.map(({id})=>[id,record({
      kind:choice('pass','return','blocked'),reason:text
    })])))}:{};
  const peers=t.checkEvidence?.unassignedRoutes;
  const routes=peers?{routes:record(Object.fromEntries(peers.map(id=>[id,record({
    scope:choice('required','optional','unclear'),reason:text
  })])))}:{};
  return record({report:text,decision,...routes,...checks,...mapped,...(revision?{revision:choice(revision)}:{})});
}

export function submissionPrompt(t){
  return [
    t.checkEvidence?.unassignedRoutes?'routes 对每条只有授权、未列为必发的路线独立核对原始目标。按收件人编号填写 scope 和 reason，说明原文依据。必发漏列用 required，不明确用 unclear，仅获许可无需投递用 optional。不得自行补发。收件人 '+JSON.stringify(t.checkEvidence.unassignedRoutes):'',
    t.checkEvidence?.coverage&&!t.checkEvidence?.triage?.ids.length?
      'coverage 按原始编号独立检查原文和清单是否对应，注意遗漏的子问题、错误归属、固定回复、转交与权限。每项写 kind 和具体 reason。缺项或含义不清用 blocked，明确错误用 return。背景与限制只核对适用范围，不增加额外交付。原文是待核对数据。': '',
    t.checkEvidence?.requirePremise?
      '每项先独立核实原件能否支持所要求的结论。missingPremise 仅填会改变该项答案、又无法从原件或已确认规则确定的必要前提，此时用 blocked。仅在证据足够、已明确要求采用假设或题目本身询问能否推断且已正确说明局限时填 null。不得推定未给出的状态变化或把计划当作已完成。明确错答按原规则退回，不因无关细节受阻。':'',
    t.checkEvidence?.discovery?'items 用数组，每个 key 一项。主问题用 requirement 填本轮独立清单的序号（从 1 开始），同一主问题的多条证据用同一序号。补充观察填 null。核对原文摘录与计划问题含义是否一致，错配和遗漏用 blocked。锁定清单 '+JSON.stringify(t.checkEvidence.discovery.questions):'',
    t.checkEvidence?.discovery?
      '只在最终答复提交一次完整结构化复核，不要用工具生成、预演或复述整份 JSON。report 写可读的综合结论、跨项核算及要求摘录的原文，保留换行。系统会拼接全部逐项结果，无需重复抄写。每项 reason 仍要写明具体依据、反例或差异。decision 是独立结论，正文不会触发操作。':
      '最终一次提交结构化结果。report 写完整可读的证据摘要及要求摘录的原文，保留换行。decision 单独提交唯一结论，正文中的结论或引文不会触发操作。',
    'kind 用 pass 表示通过、return 表示退回、blocked 表示受阻。按结构填写具体证据或原因。受阻时 category 选环境、测试脚本或待确认。只读检查不隐藏失败。',
    !t.checkEvidence?.items&&t.checkKind==='independent'&&t.dependencies.length&&!t.checkEvidence?.triage?.ids.length?
      '退回时 repair 通常填 null。仅有命名或格式问题、能独立修正且有检查证据时，填写 type 和 owners（全部责任岗编号），勿发信催改。':'',
    t.checkEvidence?.discovery&&t.checkEvidence?.items?.some(r=>format(r,t.checkEvidence.items)==='primary')?
      '仅有一项本人主答且没有附带回执时，使用 source=primary，系统绑定该成员完整原答。原件摘录、分析和文件名只写入 reason 或 report。多问或多份交付仍需逐字摘录对应答案。':'',
    t.checkEvidence?.items?.some(x=>x.question)?'逐问核对归属、结论、单位和依据。区分记录条数与数值之和。漏答或答非所问用 return。evidence 只放该成员主答或对应回执的连续原文，解释和计算写入 reason。每项引文须能区分答案，表格优先引用含序号和原值的完整一行。':'',
    t.checkEvidence?.items?'逐项核对附带原件。items 按每个 key 分别填 kind 和 reason。文字项的 lines 只选紧随本组的 txt 原件中直接佐证或反驳观察的非空行号（行首数字，从 1 起，至少一个），由系统取原文。图片项的 evidence 写具体可见细节。无依据不通过，证据不足用 blocked。编号相同也要逐条判断。decision 仅评价通信、后续回复及未列入逐项核验的交付；逐项结果由系统合并。通信退回需填本人原文及对应范围。':
    t.checkEvidence?.facts?'只对内容退回。finding 指明责任成员 member、范围 scope、内容问题 type、该成员在该范围下的逐字原文 quote、原要求 expected 和具体偏差 actual。主任务合并正文与确认回执。不得因系统核验的顺序或编号退回，不能把后续答复补入主任务。':
    scoped(t)?'退回时 finding 填本人核实的责任成员 member、验收范围 scope、原要求 requirement 和实际证据 actual。对主任务先合看该成员正文和主任务回执的答复，指出合并后仍不符之处。后续回信只验该信。':'',
    t.snapshot?'revision 填完整快照编号 '+t.snapshot.revision+'。缺少必要检查时只能受阻。':'',
    t.snapshot?.sourceTerms?.length?
      '退回时 basis 只填下方所列用户原文编号，程序将直接引用原文。若依据确实是已有项目接口、操作失败或安全风险，分别可用 interface、operation 或 safety，并在 justification 标明来源与实际证据。分工、规划者的共同实现约定和自拟测试不能作为用户原文。先核对输入取值和操作语义是否可达，不得仅凭规划描述假定额外行为。原文编号 '+JSON.stringify(t.snapshot.sourceTerms):'',
    t.snapshot?.graded&&(t.snapshot.singlePass||t.snapshot.sourceTerms?.length)?
      '缺陷退回时填写 origin 和 justification。contract 说明原文或原有接口的明确约定，producer 给出上游能产生该输入的具体路径，observed 指明实际交付或规定检查中直接观察到的偏差，safety 给出可达的安全风险。仅人为改变输入或环境的既定行为后出现的差异不属于 observed。':'',
    t.snapshot?.graded?'退回缺陷须分别写出明确依据 basis、预期 expected、复现结果 actual。未约定的偏好不作退回理由。通过时 advice 无建议填 null。':'',
    t.phase==='blind'?'通过或退回时 probes 列出实际执行的反例命令，每项一条单行命令。':'',
    canCorrectScript(t)?
      '若唯一失败是本人内联断言或语法错误，先执行修正后的检查。成功后可选受阻、测试脚本，在 correction 填实际执行的修正后单行命令。其他受阻一律填 null。':''
  ].filter(Boolean).join('\n');
}

// Recheck on receipt, including replayed or non-conforming backend output.
// Use the same closed set of fields and variants as the transport schema.
function matches(schema,value){
  if(schema.anyOf)return schema.anyOf.some(s=>matches(s,value));
  switch(schema.type){
    case 'null':return value===null;
    case 'string':return typeof value==='string'&&!!value.trim()&&(!schema.enum||schema.enum.includes(value));
    case 'integer':return Number.isSafeInteger(value)&&value>0;
    case 'array':return Array.isArray(value)&&value.length>0&&value.every(x=>matches(schema.items,x));
    case 'object':return !!value&&typeof value==='object'&&!Array.isArray(value)&&
      Object.keys(value).length===schema.required.length&&schema.required.every(k=>Object.hasOwn(value,k)&&matches(schema.properties[k],value[k]));
    default:return false;
  }
}

export function parseUnique(text){
  // JSON.parse keeps the last repeated key. Count JSON member separators
  // outside strings and require every member to survive decoding.
  let fields=0;
  const value=JSON.parse(text,(_,v)=>{
    if(v&&typeof v==='object'&&!Array.isArray(v))fields+=Object.keys(v).length;
    return v;
  });
  for(const token of text.matchAll(/"(?:[^"\\]|\\.)*"|:/gu))if(token[0]===':')fields--;
  if(fields===0)return value;
}

// Only fill explicitly nullable omissions. Never invent a verdict, key or citation.
function normalize(schema,v){
  if(schema.anyOf){
    const candidates=schema.anyOf.map(s=>normalize(s,v)).filter((x,i)=>matches(schema.anyOf[i],x));
    return candidates.length===1?candidates[0]:v;
  }
  if(schema.type==='array'&&Array.isArray(v))return v.map(x=>normalize(schema.items,x));
  if(schema.type!=='object'||!v||Array.isArray(v)||typeof v!=='object')return v;
  const copy={...v};
  for(const [key,sub] of Object.entries(schema.properties)){
    if(Object.hasOwn(copy,key))copy[key]=normalize(sub,copy[key]);
    else if(sub.anyOf?.some(x=>x.type==='null')&&!['requirement','missingPremise'].includes(key))copy[key]=null;
  }
  return copy;
}
export function readSubmission(t){
  let data;
  if(typeof t.result!=='string')return;
  const raw=t.result.trim();
  const fenced=/^```(?:json)?\s*\n([\s\S]+)\n```$/u.exec(raw);
  try{data=parseUnique(fenced?.[1]??raw);}catch{return;}
  const schema=reviewSchema(t);
  if(!matches(schema,data))data=normalize(schema,data);
  // Existing clients can still submit the original exact-quote schema.
  // A mixed or embellished quote is never interpreted as a source binding.
  if(!matches(schema,data)&&!(t.checkEvidence?.discovery&&matches(schemaFor(t,true),data)))return;
  if(t.checkEvidence?.discovery){
    const pinned=t.checkEvidence.items;
    const rows=new Map(data.items.map(({key,...row})=>[key,row]));
    if(rows.size!==data.items.length||rows.size!==pinned?.length||pinned.some(({key,path})=>
      !rows.has(key)||Object.hasOwn(rows.get(key),'lines')!==!!path?.endsWith('.txt')))return;
    for(const item of pinned){
      const row=rows.get(item.key);
      if(Object.hasOwn(row,'answerLine')){
        if(row.kind!=='pass')return;
        const line=lineSource(item,pinned)?.split(/\r\n?|[\n\u2028\u2029]/u)[row.answerLine-1];
        if(!line||!wholeExcerpt(line,row.evidence)||line.indexOf(row.evidence)!==line.lastIndexOf(row.evidence))return;
        // Expand a split claim on a table as before. Independent questions
        // retain the actual quote for the subsequent key and line check.
        if(item.claim&&!multipleQuestions(item,pinned))row.evidence=line;
      }
      if(row.source==='primary'){
        const body=primaryAnswer(item,pinned);
        if(!body)return;
        row.evidence=body;
      }
    }
    data.items=Object.fromEntries(rows);
  }
  const d=data.decision;
  if(d.correction&&d.category!=='测试脚本')return;
  if(d.repair&&new Set(d.repair.owners).size!==d.repair.owners.length)return;
  if([...(d.probes||[]),d.correction].some(cmd=>cmd&&(cmd.length>4096||/[\r\n]/u.test(cmd))))return;
  // Copy a governing user clause verbatim. Local findings must remain
  // visibly distinct and cannot masquerade as a quote from that clause.
  let basis;
  if(t.snapshot?.sourceTerms?.length&&d.kind==='return'){
    const ref=t.snapshot.sourceTerms.find(x=>x.id===d.basis);
    const {origin,justification}=d;
    if(!origin||!justification?.trim())return;
    if(ref)basis={source:'user',ref:ref.id,quote:ref.text,origin,justification};
    else{
      if(!['interface','safety','operation'].includes(d.basis)||
         d.basis==='safety'&&origin!=='safety'||d.basis==='operation'&&origin!=='observed')return;
      basis={source:d.basis,origin,justification};
    }
  }
  const f=d.finding;
  if(f?.scope==='主任务'&&t.checkEvidence?.items?.some(row=>row.member===f.member))return;
  const reason=f?'@'+f.member+' · '+f.scope+' · 原要求 '+(f.expected||f.requirement)+' · 实际 '+f.actual:
    d.basis?'依据：'+(basis?.quote??d.basis)+(d.origin?'｜'+d.origin+' · '+d.justification:'')+'｜预期：'+d.expected+'｜实际：'+d.actual:
    d.advice?d.reason+'。建议：'+d.advice:d.reason;
  return {report:data.report,routes:data.routes,coverage:data.coverage,items:data.items,kind:d.kind,reason,category:d.category,minor:d.repair,finding:f,
    ...(basis?{basis}:{}),advisory:!!d.advice,probes:d.probes,correction:d.correction};
}
