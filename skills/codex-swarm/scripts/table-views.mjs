// Derived from the complete frozen text already available to final review.
// No task wording, expected answers, grades or member claims enter here.
// A view is optional. Decline ambiguous dialects, never silently drop rows.
function records(raw,separator){
  const input=raw.replace(/^\uFEFF/u,'').replace(/\r\n?/gu,'\n');
  const out=[];
  let i=0,line=1;
  while(i<input.length){
    const start=line,fields=[];
    for(;;){
      let text='';
      if(input[i]==='"'){
        i++;
        for(;;){
          if(i===input.length)return;
          const c=input[i++];
          if(c!=='"'){text+=c;if(c==='\n')line++;continue;}
          if(input[i]!=='"')break;
          text+='"';i++;
        }
      }else{
        const begin=i;
        while(i<input.length&&input[i]!==separator&&input[i]!=='\n'){
          if(input[i]==='"')return;
          i++;
        }
        text=input.slice(begin,i);
      }
      fields.push(text);
      if(fields.length>128)return;
      if(input[i]!==separator)break;
      i++;
    }
    if(i<input.length){
      if(input[i++]!=='\n')return;
      line++;
    }
    if(fields.length===1&&!fields[0].trim()||out.length>=4097)return;
    out.push({start,fields});
  }
  if(out.length<2)return;
  const names=out.shift().fields;
  if(names.some(k=>!k.trim()||k.includes('\n'))||new Set(names).size!==names.length||
     out.some(row=>row.fields.length!==names.length))return;
  return {names,rows:out};
}

function asDecimal(x,scale){
  if(!scale)return String(x);
  const digits=String(x<0n?-x:x).padStart(scale+1,'0');
  const fraction=digits.slice(-scale).replace(/0+$/u,'');
  return (x<0n?'-':'')+digits.slice(0,-scale)+(fraction?'.'+fraction:'');
}
function column(name,i,rows){
  const entries=[];
  let scale=0;
  for(const {fields,start,file} of rows){
    const raw=fields[i];
    if(raw.length>96||!/^[-+]?[0-9]+(?:\.[0-9]+)?$/u.test(raw))return;
    const [whole,part='']=raw.split('.');
    scale=Math.max(scale,part.length);
    entries.push({raw,start,file,size:part.length,n:BigInt(whole+part)});
  }
  let sum=0n;
  for(const e of entries){
    e.n*=10n**BigInt(scale-e.size);
    sum+=e.n;
  }
  entries.sort((a,b)=>a.n<b.n?-1:a.n>b.n?1:0);
  return {name,sum:asDecimal(sum,scale),ascending:entries.map((x,j)=>[j+1,x.raw,x.file,x.start])};
}
export function tableViews(files,limit=24576){
  if(!Number.isSafeInteger(limit)||limit<1)return [];
  const groups=new Map();
  for(const {file,text,sha256} of files){
    const ext=/\.(csv|tsv)$/iu.exec(file)?.[1].toLowerCase();
    if(ext!=='csv'&&ext!=='tsv')continue;
    const parsed=records(text,ext==='csv'?',':'\t');
    if(!parsed)return [];
    const {names,rows}=parsed,key=JSON.stringify([ext,names]);
    if(!groups.has(key))groups.set(key,{ext,names,sources:[],rows:[]});
    const g=groups.get(key);
    const index=g.sources.push({file,sha256,count:rows.length});
    if(g.rows.length+rows.length>4096)return [];
    for(const row of rows)g.rows.push({file:index,...row});
  }
  const views=[];
  for(const {ext,names,rows,sources}of groups.values()){
    const columns=names.map((name,i)=>column(name,i,rows)).filter(Boolean);
    if(columns.length)views.push({format:ext,sources,columns});
  }
  return Buffer.byteLength(JSON.stringify(views))<=Math.min(limit,24576)?views:[];
}
