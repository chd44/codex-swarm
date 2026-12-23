// Decode a pinned document once, independent of the submitted value and
// its citations. Whitespace may delimit a declared key from a compact
// token containing punctuation. Never split a padded multiword header.
function fieldIndex(lines,questions){
  const labels=[...new Set(questions.map(q=>q.label).filter(Boolean))].sort((a,b)=>b.length-a.length);
  const index=new Map();
  for(const [i,raw] of lines.entries()){
    const line=raw.trim();
    if(!line)continue;
    const delimiter=line.search(/[:：=]/u);
    const named=labels.find(name=>line.startsWith(name)&&/^\s/u.test(line.slice(name.length)));
    const tail=named&&line.slice(named.length).trim();
    const header=delimiter<0?'':line.slice(0,delimiter).trim();
    const compact=tail&&/^\S+[:：=]\S+$/u.test(tail)&&!labels.includes(header);
    const key=delimiter<0||compact?named||line.match(/^\S+(?=\s)/u)?.[0]:header;
    const value=delimiter<0||compact?line.slice(key?.length).trim():line.slice(delimiter+1).trim();
    if(!key)continue;
    if(!index.has(key))index.set(key,[]);
    index.get(key).push({line,value,n:i+1});
  }
  return index;
}

// A complete key outranks a partial prefix. Never fall back to a shorter
// key when the most specific one is duplicated or has no value.
function resolveKey(index,question){
  const {quote,label}=question;
  if(index.has(quote))return quote;
  if(label)return label;
  const candidates=[...index.keys()].filter(key=>quote.startsWith(key)&&
    !(/[A-Za-z0-9_]$/u.test(key)&&/^[A-Za-z0-9_]/u.test(quote.slice(key.length))));
  return candidates.sort((a,b)=>b.length-a.length)[0];
}

// Reconcile the literal keys in a cited passage with the locked scope.
// Longest matches consume their own spans (a shared prefix is not a second
// request). A match is a question to clarify, never authority to do more.
function mentions(text,keys){
  const found=new Set();
  for(let pos=0;pos<text.length;){
    const candidates=keys.get(text[pos])||[];
    const key=candidates.find(k=>text.startsWith(k,pos)&&
      !(/[A-Za-z0-9_]$/u.test(k)&&/^[A-Za-z0-9_]/u.test(text.slice(pos+k.length)))&&
      !(/^[A-Za-z0-9_]/u.test(k)&&/[A-Za-z0-9_]$/u.test(text.slice(0,pos))));
    if(key)found.add(key);
    pos+=key?.length||1;
  }
  return [...found];
}

// Resolve against the full planned file, even during a partial draft.
export function fieldsFor(s,path,lines){
  const questions=s.acceptance.questions.filter(q=>s.materialContract?.[q.member]?.files?.[q.source]?.path===path);
  const index=fieldIndex(lines,questions);
  const resolved=new Map(questions.filter(q=>q.proof==='field').map(q=>[q,resolveKey(index,q)]));
  const keys=new Map(),gaps=new Map();
  for(const key of [...index.keys()].sort((a,b)=>b.length-a.length)){
    if(!keys.has(key[0]))keys.set(key[0],[]);
    keys.get(key[0]).push(key);
  }
  for(const ref of new Set([...resolved.keys()].flatMap(q=>q.refs))){
    const passage=s.acceptance.requirements.find(r=>r.id===ref);
    const covered=new Set();
    for(const entry of [...s.acceptance.questions,...s.acceptance.conditions]){
      if(!entry.refs.includes(ref))continue;
      if(resolved.has(entry))covered.add(resolved.get(entry));
      else for(const key of mentions(entry.quote,keys))covered.add(key);
    }
    const missing=mentions(passage.text,keys).filter(key=>!covered.has(key));
    if(missing.length)gaps.set(ref,missing);
  }
  return {index,resolved,gaps};
}

export function fieldProof(question,fields,answer,citations){
  const key=fields.resolved.get(question);
  if(question.label&&question.label!==key)
    return {kind:'blocked',reason:'原文直接指向的字段和指定字段不一致，请核实任务契约'};
  const missing=fields.gaps.get(question.refs[0]);
  if(missing)return {kind:'blocked',reason:'原文另有未归类的原件字段，请核实必答项或明确背景范围：'+missing.join('、')};
  const matches=fields.index.get(key)||[];
  if(matches.length!==1||!matches[0].value)return {kind:'blocked',reason:'无法定位唯一原件字段，请核实字段名和原件'};
  const [{line,value,n}]=matches;
  if(citations&&(citations.length!==1||citations[0]!==n))
    return {kind:'blocked',reason:'所引行不能唯一证明该字段，请核对原件',line:n};
  const claim=answer.trim();
  if(![line,value].some(x=>claim===x||claim===x+'。'))
    return {kind:'return',reason:'交付与原件字段的完整值不符，请核对数值、文字和单位',line:n};
  return {kind:'pass',reason:'原件字段与交付一致',line:n};
}
