// The reviewer commits an expectation before seeing the result. Only the
// owner can start the fixed, confined interpreter. No shell or project writes.
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {snapshotCwd} from './worktrees.mjs';
import {checkGuard} from './guard.mjs';
const runner=fileURLToPath(new URL('restricted.py',import.meta.url));
const hash=x=>createHash('sha256').update(x).digest('hex');
const key=(t,c)=>hash(JSON.stringify([t.id,t.thread,t.turn,t.round,t.snapshot.revision,t.snapshot.digest,c.basis,c.expected,c.source,c.replaces??null]));
const bounded=(s,n)=>typeof s==='string'&&s.trim()&&!s.includes('\0')&&Buffer.byteLength(s)<=n;
function live(h,t){
  if(!t.counterexamples||t.assignment!=='verifier'||h.s.paused||t.status!=='running'||!t.snapshot||!t.probe||t.submission)
    throw Error('当前不能登记或执行反例');
  checkGuard(h.s,t);
  return t.probe.cases??=[];
}
function exact(c,fields){
  if(Object.keys(c).some(k=>!['op','id',...fields].includes(k)))throw Error('反例参数无效');
}
export function propose(h,t,c){
  exact(c,['basis','source','expected','replaces']);
  const rows=live(h,t);
  if(!bounded(c.basis,800)||!bounded(c.source,16384)||!bounded(JSON.stringify(c.expected),4096))
    throw Error('需先登记反例依据、预期 JSON 和限长 Python 源码');
  if(rows.length>=3||rows.some(a=>!a.receipt||a.source===c.source))throw Error('已有待执行、重复或超过三组反例');
  if(Object.hasOwn(c,'replaces')){
    const old=rows.find(x=>x.key===c.replaces);
    if(!eligible(t,old)||rows.some(x=>x.replaces===old.key)||!isDeepStrictEqual(old.expected,c.expected))
      throw Error('仅允许同预期、同轮次、未替换的测试构造异常');
    fresh(h,t);
  }
  const row={...(c.replaces?{replaces:c.replaces}:{}),basis:c.basis,expected:structuredClone(c.expected),source:c.source,key:key(t,c)};
  rows.push(row);
  h.record(t,'activity','盲审已登记反例 '+row.key.slice(0,10));
  return {status:'pending',key:row.key};
}
function lookup(h,t,c){
  exact(c,['key']);
  const row=live(h,t).find(x=>x.key===c.key);
  if(!row||key(t,row)!==row.key)throw Error('反例已失效或版本不符');
  return row;
}
export function result(h,t,c){
  const row=lookup(h,t,c);
  if(row.receipt&&row.replaces)return {...row.receipt,replaces:row.replaces,
    confirmed:!!t.probe.replacements?.some(x=>x.to===row.key)};
  return row.receipt||{status:'pending',key:row.key};
}
export function execute(h,t,c){
  const row=lookup(h,t,c);
  if(row.receipt)throw Error('反例已执行');
  const cwd=snapshotCwd(h.s,t),exe=process.env.SWARM_GUARD_PYTHON;
  if(process.platform!=='darwin'||!isAbsolute(exe||''))throw Error('无系统只读入口，禁止降级');
  const now=Date.now();
  const r=spawnSync(exe,['-IBS',runner,'--case',hash(row.source)],{
    cwd,input:row.source,encoding:'utf8',maxBuffer:32768,timeout:10000,killSignal:'SIGKILL',
    env:{LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','pipe','pipe']});
  snapshotCwd(h.s,t);
  const marker='restricted-v1\n',restricted=r.stdout?.startsWith(marker)===true;
  const receipt={key:row.key,round:t.round,revision:t.snapshot.revision,restricted,
    elapsedMs:Date.now()-now,status:'error',exit:r.status,signal:r.signal||null};
  const output=(r.stdout||'').slice(marker.length).trim();
  if(restricted&&!r.error&&!r.signal&&r.status===0&&bounded(output,4096)){
    try{
      const actual=JSON.parse(output);
      if(JSON.stringify(actual).length>4096)throw Error();
      receipt.actual=actual;
      receipt.status=isDeepStrictEqual(actual,row.expected)?'match':'mismatch';
    }catch{}
  }
  if(receipt.status==='error')receipt.detail=(r.error?.code||r.signal||r.stderr||'invalid output').slice(-400);
  if(restricted&&!r.error&&!r.signal){
    try{
      const meta=JSON.parse(r.output[3]);
      if(Array.isArray(meta.calls)&&meta.calls.every(x=>typeof x==='string')){
        receipt.calls=meta.calls;
        if(r.status===1&&!output&&meta.fixture)receipt.fixture=meta.fixture;
      }
    }catch{} // No diagnostic means no authority to replace.
  }
  receipt.digest=hash(JSON.stringify(receipt));
  row.receipt=receipt;
  h.record(t,'reviewCheck','反例 '+row.key.slice(0,10)+' · '+receipt.status);
  return receipt;
}
const seal=value=>hash(JSON.stringify(value));
function fresh(h,t){
  if(t.probe.invalid)throw Error('已有未核实的执行异常');
  snapshotCwd(h.s,t);
  for(const d of h.deps(t))if(d.status!=='done'||h.revision(d)!==t.sources?.[d.id])
    throw Error('上游版本已变化');
}
function valid(t,row){
  const {digest,...r}=row?.receipt||{};
  return !!row&&key(t,row)===row.key&&r.key===row.key&&r.restricted===true&&
    r.revision===t.snapshot.revision&&r.round===t.round&&!r.signal&&digest===seal(r);
}
function eligible(t,row){
  const r=row?.receipt;
  return valid(t,row)&&!row.replaces&&r.status==='error'&&r.exit===1&&
    ['ValueError','KeyError','IndexError','TypeError','NameError'].includes(r.fixture?.type)&&
    Number.isSafeInteger(r.fixture.line)&&r.fixture.line>0&&Array.isArray(r.calls);
}
function resolved(t,row){
  const r=row?.receipt;
  return valid(t,row)&&r.exit===0&&Object.hasOwn(r,'actual')&&
    r.status===(isDeepStrictEqual(row.expected,r.actual)?'match':'mismatch');
}
function link(t,to){
  const rows=t.probe.cases,after=rows.find(x=>x.key===to);
  const before=rows.find(x=>x.key===after?.replaces);
  if(!eligible(t,before)||!resolved(t,after)||rows.indexOf(after)<=rows.indexOf(before)||
      !isDeepStrictEqual(before.expected,after.expected)||before.source===after.source||
      !after.receipt.calls?.length||!before.receipt.calls.every(x=>after.receipt.calls.includes(x)))
    throw Error('反例替换不满足同轮、同预期和项目调用约束');
  return {before,after};
}
const binding=(a,b)=>seal([a.key,a.receipt.digest,b.key,b.receipt.digest]);
function pending(h,t,c){
  live(h,t);fresh(h,t);
  const pair=link(t,c.key);
  if(t.probe.replacements?.some(x=>x.from===pair.before.key))throw Error('已确认过该构造错误');
  return pair;
}
export function reviewReplacement(h,t,c){
  exact(c,['key']);
  const {before,after}=pending(h,t,c);
  const review={ticket:randomUUID(),until:Date.now()+120000,signature:seal(t.probe.cases),key:c.key};
  t.probe.review=review;
  return {ticket:review.ticket,until:review.until,before:structuredClone(before),after:structuredClone(after)};
}
export function confirmReplacement(h,t,c){
  exact(c,['key','ticket','confirmed','reason']);
  const {before,after}=pending(h,t,c);
  const p=t.probe.review;
  if(c.confirmed!==true||!bounded(c.reason,1200)||!p||p.ticket!==c.ticket||p.key!==c.key||
     p.until<=Date.now()||p.signature!==seal(t.probe.cases))
    throw Error('请蜂后重新核对两份反例并明确确认构造错误');
  const record={from:before.key,to:after.key,author:h.s.owner,reason:c.reason,at:Date.now(),
    binding:binding(before,after)};
  (t.probe.replacements??=[]).push({...record,digest:seal(record)});
  delete t.probe.review;
  h.record(t,'reviewCheck','蜂后确认测试构造错误 '+before.key.slice(0,10)+' → '+after.key.slice(0,10));
  return {confirmed:true,from:before.key,to:after.key,status:after.receipt.status};
}
export function verifyCases(t,verdict){
  if(!t.counterexamples||verdict==='blocked')return;
  const rows=t.probe?.cases;
  if(!rows?.length)throw Error('缺少反例实测');
  const skipped=new Set(),confirmed=new Set();
  for(const {digest,...x} of t.probe.replacements||[]){
    const {before,after}=link(t,x.to);
    if(digest!==seal(x)||!x.author||!x.reason||x.from!==before.key||
       x.binding!==binding(before,after)||skipped.has(x.from))throw Error('反例确认记录已变化');
    skipped.add(x.from);confirmed.add(x.to);
  }
  for(const row of rows){
    if(skipped.has(row.key))continue;
    if(!resolved(t,row)||row.replaces&&!confirmed.has(row.key))
      throw Error('反例尚未完成、执行异常或蜂后尚未确认');
  }
  if(rows.some(row=>row.receipt.status==='mismatch')!==(verdict==='return'))
    throw Error('反例结果与结论冲突，测试有疑问时请登记 blocked');
}
