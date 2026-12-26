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

// Prefer a literal label in the locked passage. Never substitute a task
// number for a missing declared label or use a reviewer's explanation.
function answerKeys(question,item){
  const title=item.claim?item.question:question.quote||question.question;
  const marker=/(?:标签\s*(?:为|是|[：:=])|\blabel(?:l?ed)?\b\s*(?:is\b|[:=])?)\s*/giu;
  const declarations=[...title.matchAll(marker)];
  if(!declarations.length)
    return new Set([question.id,'#'+question.number,'必答项 '+question.number,title.replace(/[。！？?]$/u,'')].filter(Boolean));
  if(declarations.length!==1)return new Set();
  const [match]=declarations;
  const tail=title.slice(match.index+match[0].length);
  const label=/^[`"'「“]?([\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)*)[`"'」”]?(?=\s|[，,。；;！？!?]|\.$|$)/u.exec(tail);
  return new Set(label?[label[1]]:[]);
}

// An answer line is a location, not a question identifier. Build this
// index from pinned questions and deliveries before consulting any vote.
export function answerBindings(questions,items){
  const groups=new Map(),bindings=new Map();
  for(const item of items)if(item.pieces&&item.number){
    if(!groups.has(item.member))groups.set(item.member,[]);
    groups.get(item.member).push(item);
  }
  for(const group of groups.values()){
    if(new Set(group.map(item=>item.number)).size<2)continue;
    const rows=group.map(item=>({item,keys:answerKeys(questions[item.number-1],item)}));
    const labels=new Map(),fields=new Map();
    for(const {keys} of rows)for(const key of keys)labels.set(key,(labels.get(key)||0)+1);
    const names=[...labels.keys()].sort((a,b)=>b.length-a.length);
    const head=text=>names.find(name=>text.startsWith(name)&&/^[\s=:：]/u.test(text.slice(name.length)));
    for(const piece of group[0].pieces){
      const lines=piece.text.split(/\r\n?|[\n\u2028\u2029]/u);
      for(const [i,original] of lines.entries()){
        // Only a known next header can end an inline answer. A comma
        // inside a number or a clause is part of that answer.
        const cuts=[...original.matchAll(/[,，;；、|｜]/gu)]
          .filter(m=>head(original.slice(m.index+1).trimStart())).map(m=>m.index);
        let start=0;
        for(const end of [...cuts,original.length]){
          const line=original.slice(start,end).trim();
          start=end+1;
          const key=head(line);
          if(!key)continue;
          const value=line.slice(key.length).trim().replace(/^[=:：]/u,'').trim();
          if(!fields.has(key))fields.set(key,[]);
          fields.get(key).push({line,value,n:i+1,mailId:piece.mailId});
        }
      }
    }
    for(const {item,keys} of rows){
      const hits=[...keys].filter(key=>fields.has(key));
      const key=hits[0],matches=fields.get(key);
      const unique=hits.length===1&&labels.get(key)===1&&matches.length===1&&matches[0].value;
      bindings.set(item.key,unique?matches[0]:null);
    }
  }
  return bindings;
}
