import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {requirementsFor} from './gates.mjs';

function need(ok,message){if(!ok)throw Error(message)}
const ident=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
export function validMaterialPath(file){
  if(typeof file!=='string'||!file||/[\\:\0]/.test(file)||path.isAbsolute(file))return false;
  return file.split('/').every(x=>x&&!/[. ]$/.test(x)&&!['.git','.codex','work'].includes(x.toLowerCase())&&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(x));
}
export function sameMaterialPath(original,resolved,platform=process.platform){
  if(platform==='darwin')return original.normalize('NFC')===resolved.normalize('NFC');
  if(platform==='win32'){
    const spelling=p=>p.replaceAll('\\','/').replace(/^[a-z]:/i,d=>d.toUpperCase());
    return spelling(original)===spelling(resolved);
  }
  return original===resolved;
}
function read(root,file){
  need(validMaterialPath(file),'材料路径不受支持');
  const full=path.join(root,file);
  const original=fs.lstatSync(full,{bigint:true});
  const canonical=()=>sameMaterialPath(full,fs.realpathSync(full))&&
    sameMaterialPath(full,fs.realpathSync.native(full));
  need(original.isFile()&&canonical(),'材料路径不能通过符号链接或大小写别名');
  const fd=fs.openSync(full,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const opened=fs.fstatSync(fd,{bigint:true});
    need(original.dev===opened.dev&&original.ino===opened.ino&&canonical(),'材料打开时路径变化');
    const st=fs.fstatSync(fd);
    need(st.isFile()&&st.nlink===1&&st.size<=1048576,'材料需为不超过 1 MiB 的单一普通文件');
    const data=fs.readFileSync(fd);
    need(data.length===st.size,'材料在读取时变化');
    need(!data.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])),'材料须为无 BOM 的 UTF-8 文件');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
    need(!text.includes('\0'),'材料需要 UTF-8 纯文本');
    return {sha256:hash(data),lines:text.split(/\r\n?|\n/),identity:opened.dev+':'+opened.ino};
  }finally{fs.closeSync(fd)}
}
function collect(s,scope,folder){
  const files=new Map(),identities=new Set(),rows=[];
  for(const req of scope){
    for(const ref of req.sources||[]){
      const meta=s.materials.find(m=>m.id===ref.material);
      need(meta,'缺少指定材料');
      if(!files.has(meta.id)){
        let doc;
        try{doc=read(folder,meta.path)}catch{throw Error('材料路径或内容无效，需无 BOM 的 UTF-8 普通文件，不能用链接或路径别名')}
        need(!identities.has(doc.identity),'材料文件重复绑定');
        identities.add(doc.identity);
        need(doc.sha256===meta.sha256,'材料已变化，必须重新核定');
        files.set(meta.id,doc);
      }
      const quote=files.get(meta.id).lines[ref.line-1];
      need(typeof quote==='string'&&quote.trim()&&quote.length<=2048,'材料引用行无效或过长');
      if(ref.column)need(quote.split('\t')[ref.column-1]?.trim(),'材料指定列不存在');
      rows.push({id:req.id,material:meta.id,line:ref.line,quote});
    }
  }
  need(JSON.stringify(rows).length<=64000,'材料摘录过长，请缩减交付范围');
  return rows;
}
export function bindMaterials(spec,tasks){
  const refs=spec.requirements||[];
  if(spec.materials===undefined){
    need(!refs.some(r=>r.sources!==undefined),'引用要求缺少材料');
    return [];
  }
  const m=spec.materials;
  need(Array.isArray(m)&&m.length>0&&m.length<=32&&refs.length>0,'请同时给出材料与要求');
  const ids=new Set(),paths=new Set(),used=new Set();
  for(const item of m){
    need(item&&ident(item.id)&&!ids.has(item.id)&&!paths.has(item.path)&&
      typeof item.sha256==='string'&&/^[a-f0-9]{64}$/.test(item.sha256)&&
      Object.keys(item).every(k=>['id','path','sha256'].includes(k)),'材料标识重复或摘要不合法');
    ids.add(item.id);paths.add(item.path);
  }
  for(const req of refs){
    need(Object.keys(req).every(k=>['id','owner','text','sources'].includes(k)),'材料要求存在无法执行的字段');
    need(tasks.some(t=>t.assignment==='verifier'&&t.dependencies.includes(req.owner)),'材料要求缺少独立复核');
    need(Array.isArray(req.sources)&&req.sources.length>0&&req.sources.length<=16,'材料要求须列出引用');
    const keys=new Set();
    for(const r of req.sources){
      need(r&&Object.keys(r).every(k=>['material','line','column'].includes(k))&&ids.has(r.material)&&
        Number.isSafeInteger(r.line)&&r.line>0,'材料引用无效');
      const key=JSON.stringify([r.material,r.line]);
      need(!keys.has(key),'重复的材料引用');keys.add(key);used.add(r.material);
      if(r.column!==undefined)need(req.sources.length===1&&Number.isSafeInteger(r.column)&&r.column>0,'直查只允许单行单列材料');
    }
  }
  need(used.size===m.length,'未分配的材料');
  collect(spec,refs,spec.cwd);
  return m;
}
export function excerpts(s,t,folder){
  const scope=requirementsFor(t,s);
  const rows=collect(s,scope,s.cwd);
  if(folder&&folder!==s.cwd)collect(s,scope,folder);
  return rows;
}
export function findings(s,t,items){
  const required=requirementsFor(t,s).filter(r=>r.sources);
  if(!required.length){
    need(items===undefined||Array.isArray(items)&&items.length===0,'存在未绑定依据');
    return [];
  }
  const original=excerpts(s,t);
  need(Array.isArray(items)&&items.length===required.length,'依据缺项');
  return required.map(req=>{
    const row=items.find(r=>r?.id===req.id);
    need(row&&typeof row.answer==='string'&&row.answer.trim()&&row.answer.length<=4000,'依据不全或答案为空');
    need(Array.isArray(row.citations)&&row.citations.length===req.sources.length,'引用数量不符');
    for(const ref of req.sources){
      const expected=original.find(x=>x.id===req.id&&x.material===ref.material&&x.line===ref.line);
      need(row.citations.some(c=>c?.material===ref.material&&c.line===ref.line&&c.quote===expected.quote),'引用必须对应指定材料的原行');
      if(ref.column)need(row.answer===expected.quote.split('\t')[ref.column-1],'答案与原表指定单元不符');
    }
    const digest=hash(JSON.stringify([req.id,row.answer,original.filter(x=>x.id===req.id)]));
    if(t.assignment==='verifier'){
      const src=s.tasks.find(d=>d.id===req.owner);
      need(src.submission?.findings?.some(f=>f.id===req.id&&f.digest===digest),'独立答案和作者依据不一致，需核对或退回');
    }
    return {id:req.id,digest,count:req.sources.length};
  });
}
