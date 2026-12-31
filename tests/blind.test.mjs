import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
import {pinChecks} from '../skills/codex-swarm/scripts/guard.mjs';
import {isolationStatus,runRestricted} from '../skills/codex-swarm/scripts/isolation.mjs';

const task=(id,dependencies=[],extra={})=>({id,dependencies,title:id,instruction:id,...extra});
const writer=(id,deps=[])=>task(id,deps,{workspace:'worktree'});
const qa=(id,deps,checks=false)=>task(id,deps,{assignment:'verifier',...(checks?{checks:['python3 -IB check.py']}: {})});
const owner={thread:'chief'};
const call=(h,op,id,fields={},actor=owner)=>h.run({id,op,...fields},actor);
function start(h,id,op='assign',fields={}){
  const lease=call(h,op,id,fields);
  const who={path:lease.args.target||'/root/'+lease.args.task_name,parent:'chief',
    turn:randomUUID(),thread:lease.args.target?h.task(id).thread:randomUUID()};
  call(h,'join',id,{nonce:lease.nonce},who);
  return {...who,dir:lease.cwd};
}
const end=(h,id,actor,kind='end')=>h.observe(id,{...actor,at:Date.now(),key:randomUUID(),kind});
const submit=(h,id,actor,fields={})=>call(h,'deliver',id,{text:'ok',...fields},actor);
function complete(h,id,actor,fields={}){submit(h,id,actor,fields);end(h,id,actor)}
const make=(tasks,extra={})=>new Swarm(null,Swarm.create({tasks,cwd:process.cwd(),runDir:process.cwd(),goal:'test',owner:'chief',...extra}));
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath='+os.devNull,'-C',cwd,...args],{encoding:'utf8'}).trim();
const hash=x=>createHash('sha256').update(x).digest('hex');
function repo(t,tasks=[writer('a'),qa('v',['a'],true)],extra={},setup=()=>{}){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'核对 (A) ')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const cwd=path.join(base,'仓库 (新)'),runDir=path.join(base,'run');
  for(const dir of [cwd,runDir])fs.mkdirSync(dir);
  git(cwd,'init','-q','--template=');
  git(cwd,'config','user.name','Fixture');git(cwd,'config','user.email','fixture@invalid.example');
  git(cwd,'config','core.autocrlf','false');
  fs.writeFileSync(path.join(cwd,'app.py'),'def add(x):return x+1\ndef fail():raise ValueError()\n');
  fs.writeFileSync(path.join(cwd,'check.py'),'from app import add\nassert add(1)==2\n');
  setup(cwd);
  git(cwd,'add','.');git(cwd,'commit','-qm','base');
  const routing={parallelBase:git(cwd,'rev-parse','HEAD')};
  const h=make(tasks,{cwd,runDir,write:true,routing,...extra});
  pinChecks(h.s.tasks,cwd);
  return h;
}
function write(h,id='a'){
  const w=start(h,id);
  fs.writeFileSync(path.join(w.dir,id+'.bin'),Buffer.from([0,255,33,0]));
  complete(h,id,w);
  return w.dir;
}
function pass(h,id='v'){
  const v=start(h,id);assert.equal(call(h,'guard',id).ok,true);
  complete(h,id,v,{verdict:'pass'});
}
function apply(h,id='a'){call(h,'apply',id,{revision:call(h,'accept',id).revision})}
function prune(h,id='a'){
  const ticket=call(h,'prune_preview',id).ticket;
  assert.equal(call(h,'prune',id,{ticket,confirmed:true}).removed,true);
}
test('H2 independent trees cannot consume another writer directly',()=>{
  assert.throws(()=>make([writer('a'),writer('b',['a']),qa('v',['a','b'],true)],{write:true}),/不能依赖/);
  assert.throws(()=>make([writer('a'),task('r',['a']),writer('b',['r']),qa('v',['a','b'],true)],{write:true}),/不能依赖/);
});
if(process.env.CASE_OS_TEST==='1'&&isolationStatus().available){
test('H1 L16 rejected first reservation can retry within budget, never erase dirty data',t=>{
  const h=repo(t,undefined,{turnBudget:2}),lease=call(h,'assign','a');
  for(const args of [{},{nonce:lease.nonce,confirmed:'false'},{confirmed:true,nonce:'bad'}])
    assert.throws(()=>call(h,'reject','a',args),/nonce/);
  assert.equal(call(h,'reject','a',{nonce:lease.nonce,confirmed:true}).status,'queued');
  const file=path.join(lease.cwd,'unexpected');
  fs.writeFileSync(file,'keep');assert.throws(()=>call(h,'assign','a'));assert.equal(fs.readFileSync(file,'utf8'),'keep');
  fs.unlinkSync(file);
  assert.equal(write(h),lease.cwd);pass(h);apply(h);prune(h);
});
test('V354-M1 rejected checkout requires a fresh, explicit, owner-only preview through reassign and prune',t=>{
  const h=repo(t,undefined,{turnBudget:2},dir=>fs.writeFileSync(path.join(dir,'.gitignore'),'*.tmp\n'));
  const lease=call(h,'assign','a'),dir=lease.cwd;
  const file=path.join(dir,'accidental.txt'),ignored=path.join(dir,'memo.tmp');
  const preview=()=>call(h,'discard_worktree_preview','a');
  const discard=(ticket,confirmed=true,more={})=>call(h,'discard_worktree','a',{ticket,confirmed,...more});
  fs.writeFileSync(file,'keep');fs.writeFileSync(ignored,'one');
  assert.throws(preview,/未启动/);
  call(h,'reject','a',{nonce:lease.nonce,confirmed:true});
  assert.throws(()=>call(h,'assign','a'),/discard_worktree_preview/);
  assert.throws(()=>discard('unknown'),/预览/);
  const p=preview();
  assert.equal(p.remove,dir);
  assert.deepEqual(p.files.sort(),['accidental.txt','memo.tmp']);
  assert(!JSON.stringify(h.view()).includes(p.ticket));
  for(const bad of [null,false,'true',1])assert.throws(()=>discard(p.ticket,bad),/确认/);
  assert.throws(()=>discard(p.ticket,true,{remove:h.s.cwd}),/参数/);
  assert.throws(()=>call(h,'discard_worktree','a',{ticket:p.ticket,confirmed:true},{thread:'other'}));
  const second=preview();assert.throws(()=>discard(p.ticket));
  fs.writeFileSync(ignored,'two');assert.throws(()=>discard(second.ticket),/变化/);
  const third=preview();fs.writeFileSync(file,'late');assert.throws(()=>discard(third.ticket),/变化/);
  assert.equal(fs.readFileSync(file,'utf8'),'late');
  const fourth=preview();h.task('a').discard.until=Date.now()-1;assert.throws(()=>discard(fourth.ticket));
  const fifth=preview();call(h,'pause',null,{value:true});assert.throws(()=>discard(fifth.ticket));
  call(h,'pause',null,{value:false});
  const saved=preview();
  assert.equal(discard(saved.ticket).removed,true);
  assert(!fs.existsSync(dir));assert.throws(()=>discard(saved.ticket));
  assert.equal(h.s.turnsUsed,0);assert.equal(write(h),dir);
  assert.throws(preview);pass(h);apply(h);assert.throws(preview);prune(h);
  assert(fs.existsSync(path.join(h.s.cwd,'a.bin')));assert(!fs.existsSync(path.join(h.s.cwd,'accidental.txt')));
});
test('V354-M1 staged files, changed baseline and nested repositories are preserved',t=>{
  const h=repo(t),lease=call(h,'assign','a'),dir=lease.cwd;
  const file=path.join(dir,'draft');fs.writeFileSync(file,'preserve');
  call(h,'reject','a',{nonce:lease.nonce,confirmed:true});
  const preview=()=>call(h,'discard_worktree_preview','a');
  const {ticket}=preview();
  const discard=()=>call(h,'discard_worktree','a',{ticket,confirmed:true});
  if(process.platform!=='win32'){
    const link=path.join(dir,'outside');
    fs.symlinkSync('../elsewhere',link);
    assert.throws(preview,/工作树.*链接/);assert(fs.lstatSync(link).isSymbolicLink());
    fs.unlinkSync(link);
  }
  git(dir,'add','draft');assert.throws(discard,/丢弃工作树.*暂存/);
  git(dir,'restore','--staged','draft');
  const nested=path.join(dir,'sub');fs.mkdirSync(nested);git(nested,'init','-q','--template=');
  assert.throws(discard,/嵌套/);assert.throws(preview,/嵌套/);
  fs.renameSync(nested,path.join(h.s.runDir,'saved'));
  git(h.s.cwd,'commit','--allow-empty','-qm','moved');
  assert.throws(discard,/基线/);assert.equal(fs.readFileSync(file,'utf8'),'preserve');
});
test('V354-L3 deliver localizes unborn embedded repositories before temporary staging',t=>{
  const h=repo(t),w=start(h,'a');
  const nested=path.join(w.dir,'empty');fs.mkdirSync(nested);git(nested,'init','-q','--template=');
  assert.throws(()=>submit(h,'a',w),e=>/嵌套 Git 仓库|子模块/.test(e.message)&&!/fatal:|error:/.test(e.message));
  assert(!h.task('a').submission);assert(fs.existsSync(path.join(nested,'.git','HEAD')));
});
test('V359 distinct large directory IDs may apply while an alias of the run directory is denied',t=>{
  const h=repo(t);
  write(h);pass(h);
  const root=fs.realpathSync.native(h.s.cwd),run=fs.realpathSync.native(h.s.runDir);
  const id=1n<<55n;
  assert.equal(Number(id),Number(id+1n));
  const stat=fs.statSync;
  let same=true;
  t.mock.method(fs,'statSync',(file,options)=>{
    const info=stat(file,options);
    if(file===root||file===run){
      const ino=file===run&&!same?id+1n:id;
      info.ino=options?.bigint?ino:Number(ino);
    }
    return info;
  });
  assert.throws(()=>apply(h),/改动涉及蜂群运行目录/);
  assert(!fs.existsSync(path.join(root,'a.bin')));
  same=false;
  apply(h);
  assert.deepEqual(fs.readFileSync(path.join(root,'a.bin')),Buffer.from([0,255,33,0]));
  prune(h);
});
test('H3 partial joint apply freezes rework while leaving acceptance and pruning available',t=>{
  const h=repo(t,[writer('a'),writer('b'),qa('v',['a','b'],true)]);
  write(h);write(h,'b');pass(h);apply(h);
  const before=JSON.stringify(h.s);
  assert.throws(()=>call(h,'rework','b',{text:'again'}),/联合/);
  assert.equal(JSON.stringify(h.s),before);
  apply(h,'b');prune(h);prune(h,'b');
});
if(process.platform!=='win32')test('H4 relative Git link bytes and executable survive review, read and prune',t=>{
  const h=repo(t,[writer('a'),qa('v',['a'],true),task('r',['a'])],{},cwd=>{
    fs.symlinkSync('app.py',path.join(cwd,'已有链接'));
  });
  const w=start(h,'a');
  const exe=path.join(w.dir,'可执行 (1)');
  fs.writeFileSync(exe,'#!/bin/sh\nexit 0\n',{mode:0o755});
  if(process.platform==='darwin')fs.symlinkSync(path.basename(exe),path.join(w.dir,'新增链接'));
  complete(h,'a',w);pass(h);apply(h);
  assert.equal(fs.statSync(path.join(h.s.cwd,path.basename(exe))).mode&0o777,0o755);
  complete(h,'r',start(h,'r'));
  const link=path.join(w.dir,'已有链接');
  for(const bad of ['check.py','../escape','.GIT/config','/etc/passwd']){
    fs.unlinkSync(link);fs.symlinkSync(bad,link);
    assert.throws(()=>call(h,'prune_preview','a'));
  }
  fs.unlinkSync(link);fs.symlinkSync('app.py',link);prune(h);
});
for(const action of ['add','commit'])test('H5 refuse a real git '+action+' before delivery',t=>{
  const h=repo(t),w=start(h,'a');
  fs.writeFileSync(path.join(w.dir,'new'),'draft');git(w.dir,'add','new');
  if(action==='commit')git(w.dir,'commit','-qm','changed');
  assert.throws(()=>submit(h,'a',w),/暂存|基线/);
  assert.throws(()=>call(h,'diff','a'),/暂存|基线/);
  assert(!h.task('a').submission);
});
test('H7 independent stopping writer recovers after peer apply but not after HEAD moves',t=>{
  const h=repo(t,[writer('a'),writer('b'),qa('v',['a'],true),qa('z',['b'],true)]);
  const b=start(h,'b');call(h,'stop','b');
  write(h);pass(h);apply(h);
  const p=call(h,'resume_preview','b');
  const next=start(h,'b','resume_fresh',{ticket:p.ticket,confirmed:true,hostStopped:true,text:'check'});
  assert.equal(next.dir,b.dir);end(h,'b',next,'abort');
  git(h.s.cwd,'commit','--allow-empty','-qm','moved');
  assert.throws(()=>call(h,'resume_preview','b'),/基线/);
});
function cases(t,setup){
  const h=repo(t,[writer('a'),{...qa('v',['a'],true),counterexamples:true}],{},setup);
  write(h);const v=start(h,'v');assert.equal(call(h,'guard','v').ok,true);
  const run=(source,expected=0,extra={})=>{
    const {key}=call(h,'propose','v',{source,expected,basis:'edge',...extra},v);
    return call(h,'run_case','v',{key});
  };
  return {h,v,run};
}
test('H8 nested negative zero survives JSON state and still passes',t=>{
  const {h,v,run}=cases(t);
  assert.equal(run('print("[0,{\\"x\\":-0.0}]")',[-0,{x:0}]).status,'match');
  const restored=new Swarm(null,JSON.parse(JSON.stringify(h.s)));
  complete(restored,'v',v,{verdict:'pass'});apply(restored);prune(restored);
});
test('H9 L4 only a real failed check allows return without cases, followed by repair and review',t=>{
  const h=repo(t,[writer('a'),{...qa('v',['a'],true),counterexamples:true}]);
  const w=start(h,'a'),file=path.join(w.dir,'app.py');
  fs.writeFileSync(file,'def add(x):return 0\n');complete(h,'a',w);
  const v=start(h,'v'),back={verdict:'return',target:'a'};
  assert.throws(()=>submit(h,'v',v,back));
  call(h,'pause',null,{value:true});assert.throws(()=>call(h,'guard','v'),/暂停/);
  call(h,'pause',null,{value:false});
  assert.equal(call(h,'guard','v').ok,false);assert.throws(()=>submit(h,'v',v,{verdict:'pass'}));
  const r=h.task('v').probe.guard.results[0];r.restricted=false;assert.throws(()=>submit(h,'v',v,back));r.restricted=true;
  complete(h,'v',v,back);assert.equal(h.task('a').acceptance.stage,'reworking');
  const repair=start(h,'a','rework',{text:'repair'});
  fs.writeFileSync(file,'def add(x):return 1+x\n');complete(h,'a',repair);
  const verify=start(h,'v');assert(call(h,'guard','v').ok);
  const {key}=call(h,'propose','v',{source:'from app import add\nprint(add(2))',expected:3,basis:'repair'},verify);
  assert.equal(call(h,'run_case','v',{key}).status,'match');
  complete(h,'v',verify,{verdict:'pass'});apply(h);prune(h);
});
test('L2 return rechecks upstream after submission',t=>{
  const {h,v,run}=cases(t);assert.equal(run('print(1)').status,'mismatch');
  submit(h,'v',v,{verdict:'return',target:'a'});
  fs.appendFileSync(path.join(h.task('a').worktree.path,'app.py'),'# changed\n');
  end(h,'v',v);assert.equal(h.task('v').status,'failed');assert(!h.task('v').decision);
});
const rateCase=`from app import add
factor=2
prices=[1,2]
amounts=(x*factor for x in prices)
factor=add(4)
print(sum(amounts))`;
const cartCase=`import app,json
xs=[1]
cart=xs
xs += [app.add(1)]
print(json.dumps(cart))`;
test('V357-1 generator source binds immediately, body and filter read live names',t=>{
  const {h,v,run}=cases(t);
  const amount=run(rateCase,15);
  assert.equal(amount.status,'match',JSON.stringify(amount));
  const r=run(`import app,json
x=99
rows=[1,2,3]
g=(x for x in rows if x>limit)
rows=[]
limit=app.add(0)
q=(app.fail() for x in [rows.append(1)])
print(json.dumps([list(g),x,len(rows)]))`,[[2,3],99,1]);
  assert.equal(r.status,'match',JSON.stringify(r));
  assert(!r.calls.includes('app.py:fail'));
  const nested=run(`import app,json
rows=[1,2]
g=((x,y) for x in rows for y in range(width))
width=app.add(1)
print(json.dumps([list(g),any(n==1 or app.fail() for n in rows)]))`,[[[1,0],[1,1],[2,0],[2,1]],true]);
  assert.equal(nested.status,'match',JSON.stringify(nested));
  complete(h,'v',v,{verdict:'pass'});
});
test('V357-1 first iterator is created even when the generator is never consumed',t=>{
  const {run}=cases(t);
  const r=run(`import app
try:
    g=(x for x in app.add(1))
except TypeError:
    print(1)
else:
    print(0)`,1);
  assert.equal(r.status,'match',JSON.stringify(r));
  assert(r.calls.includes('app.py:add'));
});
test('V357-2 mutable aliases, iterable operands and immutable values follow Python',t=>{
  const {h,v,run}=cases(t);
  const cart=run(cartCase,[1,2]);
  assert.equal(cart.status,'match',JSON.stringify(cart));
  const r=run(`import json,app
from collections import Counter,deque
xs=[0]
old=xs
xs+=range(app.add(1))
xs*=2
c=Counter('aa')
shared=c
c+=Counter('ab')
q=deque([1])
alias=q
q+=[2]
q*=2
n=4
original=n
n+=1
print(json.dumps([old,shared,list(alias),original,n]))`,[[0,0,1,0,0,1],{a:3,b:1},[1,2,1,2],4,5]);
  assert.equal(r.status,'match',JSON.stringify(r));
  const data=run(`import json,app
d={'a':1}
saved=d
d|={'b':app.add(2)}
s={1,2}
seen=s
s|={3}
s-={1}
s^={4}
s&={2,4}
print(json.dumps([saved,sorted(seen)]))`,[{a:1,b:3},[2,4]]);
  assert.equal(data.status,'match',JSON.stringify(data));
  complete(h,'v',v,{verdict:'pass'});
});
for(const [id,source,wrong,correct] of [['1',rateCase,6,15],['2',cartCase,[1],[1,2]]]){
  test('V357-'+id+' previous incorrect value cannot authorize pass',t=>{
    const {h,v,run}=cases(t);
    const r=run(source,wrong);
    assert.equal(r.status,'mismatch',JSON.stringify(r));
    assert.deepEqual(r.actual,correct);
    assert.throws(()=>submit(h,'v',v,{verdict:'pass'}));
  });
}
function sample358(dir){
  fs.mkdirSync(path.join(dir,'data'));
  fs.writeFileSync(path.join(dir,'data','sample.txt'),'one\n二\n\nlast');
  fs.writeFileSync(path.join(dir,'models_extra.py'),`
from string import Template
class BaseCfg:
    LIMIT = 10
    VALUES = {"levels": [1, 2]}
    delimiter = "project"
class ChildCfg(BaseCfg): pass
class Override(ChildCfg): LIMIT = 12
class Shadow(Template, BaseCfg): pass
class Other: LIMIT = 20
class Both(Other, ChildCfg): pass
def original(): return BaseCfg.VALUES["levels"]
class Bad:
    def __getitem__(self, key): raise KeyError(key)
`);
}
test('v358 V357-1 itemgetter supports single, multiple and sorted keys',t=>{
  const {run}=cases(t,sample358);
  const r=run(`import operator,json
from operator import itemgetter
get=operator.itemgetter(1)
rows=[{'k':2,'v':0},{'k':1,'v':2},{'k':1,'v':1}]
ordered=sorted(rows,key=itemgetter('k','v'))
print(json.dumps([get([10,20]),itemgetter(0,2)([10,20,30]),
 list(map(itemgetter('v'),ordered)),sorted([[2,1],[1,0]],key=get)]))`,[20,[10,30],[1,2,0],[[1,0],[2,1]]]);
  assert.equal(r.status,'match',r.detail);
  const bad=run('from operator import itemgetter\nimport models_extra as m\ntry: sorted([m.Bad()],key=itemgetter(0))\nexcept KeyError: pass\nraise NameError()');
  assert.equal(bad.status,'error');assert(!bad.fixture);
  assert(bad.calls.includes('models_extra.py:Bad.__getitem__'));
});
test('v358 V357-2 snapshot iteration shares the read cursor and supports binary lines',t=>{
  const {run}=cases(t,sample358);
  const r=run(`import json
f=open('data/sample.txt',encoding='utf-8')
first=f.readline()
lines=[]
for line in f:
    lines.append(line.strip())
    break
tail=list(f)
again=list(f)
f.close()
print(json.dumps([first,lines,tail,again]))`,['one\n',['二'],['\n','last'],[]]);
  assert.equal(r.status,'match',r.detail);
  const binary=run("import json\nprint(json.dumps([len(line) for line in open('data/sample.txt','rb')]))",[4,4,1,4]);
  assert.equal(binary.status,'match',binary.detail);
  const closed=run("f=open('data/sample.txt')\nf.close()\ntry: list(f)\nexcept ValueError: print(1)",1);
  assert.equal(closed.status,'match',closed.detail);
});
test('v358 V357-3 class and instance read the first project definition and detached constants',t=>{
  const {run}=cases(t,sample358);
  const r=run(`import models_extra as m,json
x=m.ChildCfg()
a=m.BaseCfg.VALUES
b=x.VALUES
a['levels'].append(3)
b['levels'][0]=9
print(json.dumps([m.BaseCfg.LIMIT,m.ChildCfg.LIMIT,x.LIMIT,m.Override().LIMIT,
 m.Both.LIMIT,a['levels'],b['levels'],m.ChildCfg.VALUES['levels'],m.original()]))`,[10,10,10,12,20,[1,2,3],[9,2],[1,2],[1,2]]);
  assert.equal(r.status,'match',r.detail);
  const external=run('import models_extra as m\nprint(m.Shadow.delimiter)');
  assert.equal(external.status,'error');assert(!external.fixture);
});
test('v358 V357-1/2 restricted getter and file wrappers keep private capabilities hidden',t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'reader-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));sample358(dir);
  for(const expression of ['fn.__reduce__','getattr(fn,"_private")','fn.mro()','f.fileno()','f.buffer',
        'f.__iter__','getattr(f,"_stream")','f.write("x")','open("../other")','open("data/sample.txt","w")']){
    const source='import operator\nfn=operator.itemgetter(1)\nf=open("data/sample.txt")\n'+expression+'\nprint(1)';
    const r=runRestricted(dir,'--case',hash(source),source);
    assert(r.restricted&&r.meta?.error&&r.meta.ok===false&&!r.meta.fixture,expression+': '+JSON.stringify(r.meta));
  }
});
test('v358 V357-4 assertions evaluate a message only on failure and cannot become fixtures',t=>{
  const {run}=cases(t);
  const fail=run('import app\nassert False, "expected quantity " + str(app.add(1))');
  assert.equal(fail.status,'error');assert(!fail.fixture);
  assert.match(fail.detail,/AssertionError: expected quantity 2/);
  assert.deepEqual(fail.calls,['app.py:add']);
  const good=run('import app\nassert True, app.fail()\nprint(1)',1);
  assert.equal(good.status,'match',good.detail);assert.deepEqual(good.calls,[]);
  const plain=run('assert False');
  assert.equal(plain.status,'error');assert(!plain.fixture);assert.match(plain.detail,/AssertionError/);
});
test('v358 V357-4 unsupported syntax fails before execution even in dormant branches',t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'preflight-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  for(const [code,why] of [
    ['try: pass\nexcept: pass',/except/],['if False:\n    raise',/raise/],
    ['try: raise ValueError()\nexcept ValueError: raise',/raise/],
    ['a,*b,c=[1,2,3,4]',/星号/],['a,*b,c=[1,2,3]',/星号/],
    ['for a,*b in []: pass',/星号/],['x=[a for a,*b in []]',/星号/]]){
    const source='print(7)\n'+code;
    const r=runRestricted(dir,'--case',hash(source),source);
    assert(r.restricted&&r.meta?.error&&!r.meta.fixture,code+': '+JSON.stringify(r.meta));
    assert.match(r.meta.error,why);
    assert(!String(r.stdout).includes('7'),code);
  }
});
function sample356(dir){
  fs.appendFileSync(path.join(dir,'app.py'),`
import os, sys
from collections import namedtuple
from dataclasses import dataclass
from enum import Enum
from functools import lru_cache
from types import SimpleNamespace
@dataclass
class Item:
    val: int
    @property
    def label(self): return "n"+str(self.val)
    @staticmethod
    def kind(): return "item"
    @classmethod
    def make_default(cls): return cls(6)
class Base:
    def inherited(self): return 7
class Child(Base): pass
class Options(dict): pass
class Color(Enum):
    RED = 3
Point = namedtuple("Point", "x y")
PT = Point(2,3)
NS = SimpleNamespace(a=9)
def point(): return PT
def ns(): return SimpleNamespace(a=9)
def make_item(): return Item(5)
def make_child(): return Child()
def pair(a,b): return a+b
MODES = ["small", "big"]
SETTINGS = {"sizes": (1,2)}
FLAGS = {3,4}
def mode(): return MODES[0]
@lru_cache()
def cached_fn(x): return 2*x
`);
  fs.mkdirSync(path.join(dir,'pkg'));
  fs.writeFileSync(path.join(dir,'pkg','__init__.py'),'from .sub import SubItem\n');
  fs.writeFileSync(path.join(dir,'pkg','sub.py'),'class SubItem:\n def value(self):return 12\n');
}
test('V355-1 ten library operations and common value methods return actual JSON',t=>{
  const {run}=cases(t);
  const r=run(`import datetime, re, json
from decimal import Decimal
from fractions import Fraction
from collections import Counter, defaultdict, deque
day=datetime.date(2026,5,1)
print(json.dumps([day.year,day.isoformat(),datetime.timedelta(days=3).days,
 re.search(r"(\\d+)","a9").group(1),re.compile(r"\\d+").findall("a1b2"),
 Counter("aab").most_common(1),defaultdict(list).get("k",0),deque([1,2]).popleft(),
 str(Decimal("1.55").quantize(Decimal("0.1"))),Fraction(3,4).numerator,
 datetime.datetime(2026,5,1,12).hour,datetime.time(4).hour]))`,
  [2026,'2026-05-01',3,'9',['1','2'],[['a',2]],0,1,'1.6',3,12,4]);
  assert.equal(r.status,'match',r.detail);
});
test('V355-1 public fields, descriptors, inherited members, exports and detached constants',t=>{
  const {run}=cases(t,sample356);
  const r=run(`import json, app
from pkg import SubItem
from dataclasses import asdict
item=app.make_item()
print(json.dumps([item.val,item.label,app.Item.kind(),app.Item.make_default().val,
 app.make_child().inherited(),app.point().x,app.ns().a,app.Color.RED.value,
 app.Color.RED.name, app.MODES,app.cached_fn(4),SubItem().value(),asdict(item),
 app.Options(a=2).get("a"),app.SETTINGS["sizes"],sorted(app.FLAGS),app.PT.x,app.NS.a]))`,
  [5,'n5','item',6,7,2,9,3,'RED',['small','big'],8,12,{val:5},2,[1,2],[3,4],2,9]);
  assert.equal(r.status,'match',r.detail);
  for(const fn of ['app.py:cached_fn','app.py:Item.label','app.py:Item.kind','app.py:Item.make_default','app.py:Base.inherited','pkg/sub.py:SubItem.value'])
    assert(r.calls.includes(fn),JSON.stringify(r.calls));
  const detached=run('import app,json\napp.MODES[0]="other"\nprint(json.dumps(app.mode()))','small');
  assert.equal(detached.status,'match',detached.detail);
});
test('V355-1 data assignment, loop control, exception tuples, star arguments and library imports',t=>{
  const {run}=cases(t,sample356);
  const r=run(`import app, json, hashlib, urllib.parse
from urllib import parse
d={}
for x in range(10):
 if x==1: continue
 if x==4: break
 d[x]=x
else: raise AssertionError()
try: d["missing"]
except (KeyError, ValueError): d["k"]=1
args=[3,4]
print(json.dumps([sum(d.values()),app.pair(*args),hashlib.sha256(b"abc").hexdigest(),
 urllib.parse.urlparse("https://example.test/doc?a=1").path,parse.urlencode({"q":"a b"})]))`,
  [6,7,hash('abc'),'/doc','q=a+b']);
  assert.equal(r.status,'match',r.detail);
  const modules=run(`import collections, math, cmath, statistics, itertools, string, functools, operator, json
print(json.dumps([math.sqrt(9),cmath.sqrt(-1).imag,statistics.mean([1,3]),list(itertools.repeat(2,2)),
 string.digits[0],functools.reduce(operator.add,[1,2]),collections.Counter("x")["x"]]))`,[3,1,2,[2,2],'0',3,1]);
  assert.equal(modules.status,'match',modules.detail);
  if(process.platform!=='win32'){
    const imports=run('import ssl,sqlite3,collections,urllib.parse,json\nassert ssl.OPENSSL_VERSION and sqlite3.sqlite_version\nprint(1)',1);
    assert.equal(imports.status,'match',imports.detail);
  }
});
test('V355-2 annotation evaluation at import never qualifies a replacement',t=>{
  const {run,h}=cases(t,sample356);
  const before=run('a,b=[1]',5);
  const after=run('import app\nprint(5)',5,{replaces:before.key});
  assert.equal(after.status,'match',after.detail);assert.deepEqual(after.calls,[]);
  assert.throws(()=>call(h,'review_replacement','v',{key:after.key}),/调用约束/);
});
test('V355-1 reject reflective and system capabilities after widening value APIs',t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'case-deny-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));sample356(dir);
  for(const expression of ['app.os','app.sys','app.Item.mro()','app.Item.__dict__','getattr(app.Item,"mro")',
       'vars()','vars(app.Item)','vars(app.make_item())','(v for v in []).gi_frame','app.make_item().tb_frame',
       '"{}".format(app)','"{}".format_map({})','f"{app!r}"','f"{app.__class__}"',
       'open("/dev/fd/3","w")','getattr(app.make_item(),"_private")','app.cached_fn.__wrapped__']){
    const source='import app\n'+expression+'\nprint(5)';
    const r=runRestricted(dir,'--case',hash(source),source);
    assert(r.restricted&&r.meta?.error&&r.meta.ok===false&&!r.meta.fixture&&!r.meta.calls,expression+': '+JSON.stringify(r.meta));
  }
});
if(process.platform==='linux')test('V355-X3 changed Linux links stop at deliver, existing links remain reviewable',t=>{
  const h=repo(t,undefined,{},cwd=>fs.symlinkSync('app.py',path.join(cwd,'baseline')));
  const w=start(h,'a'),file=path.join(w.dir,'new-link');
  fs.symlinkSync('app.py',file);assert.throws(()=>submit(h,'a',w),/符号链接/);
  fs.unlinkSync(file);fs.unlinkSync(path.join(w.dir,'baseline'));
  assert.throws(()=>submit(h,'a',w),/符号链接/);assert(!h.task('a').submission);
});
test('V354-H10 stack data and OS channels cannot grant a fixture or a review ticket',t=>{
  for(const source of [
    'try:1/0\nexcept ZeroDivisionError as exc:\n loc=exc.__traceback__.tb_frame.f_back.f_locals\nprint(42)',
    'import os\nos.write(3,b"untrusted")\nprint(42)',
    'from app import fail\ntry:fail()\nexcept ValueError:pass\nraise ValueError("fixture")'
  ]){
    const {h,run}=cases(t);
    const before=run(source,42);
    assert.equal(before.status,'error');
    assert(!before.fixture&&!before.calls?.some(x=>x.endsWith(':add')));
    assert.throws(()=>run('print(42)',42,{replaces:before.key}),/构造异常/);
    assert.throws(()=>call(h,'review_replacement','v',{key:before.key}));
    assert(!h.task('v').probe.review);
  }
});
test('V354-H10 read-only snapshot access cannot open descriptors or Git data',t=>{
  const {run}=cases(t);
  for(const source of ['open(3,"wb")','open(3)','open(".GIT/config")']){
    const r=run(source+'\nprint(0)');
    assert.equal(r.status,'error');assert.match(r.detail,/PermissionError/);assert(!r.fixture);
  }
});
if(process.platform!=='win32')test('V354-H10 reject unrelated bytes on the event channel even when valid JSON',t=>{
  const {run}=cases(t,dir=>fs.appendFileSync(path.join(dir,'app.py'),
    'def noisy():\n import os\n os.write(3,b\'"extra:record"\\n\')\n return 3\n'));
  const r=run('import app\nprint(app.noisy())',3);
  assert.equal(r.status,'error');assert(!r.fixture&&!r.calls);
});
test('V354-H10 public function iteration and lazy expressions retain the calls actually made',t=>{
  const {run}=cases(t);
  const result=run('import app\nprint(sum(getattr(app,"add")(2) for _ in range(4)))',12);
  assert.equal(result.status,'match',result.detail);
  assert.deepEqual(result.calls,['app.py:add']);
});
test('V354-H10 no calls can be added with frame access during a valid replacement',t=>{
  const {h,run}=cases(t);
  const before=run('from app import add\nn=add(1)\nprint(n+missing)',2);
  assert.deepEqual(before.calls,['app.py:add']);assert(before.fixture);
  const after=run('try:1/0\nexcept ZeroDivisionError as exc:\n print(exc.__traceback__)\nprint(2)',2,{replaces:before.key});
  assert.equal(after.status,'error');assert(!after.fixture&&!after.calls?.length);
  assert.throws(()=>call(h,'review_replacement','v',{key:after.key}));
  assert(!h.task('v').probe.review);
});
test('V354-H10 public calls and data operations work, project exceptions remain ineligible',t=>{
  const {run}=cases(t,dir=>fs.appendFileSync(path.join(dir,'app.py'),'class Bad:\n def __add__(self,x): raise ValueError()\n'));
  const r=run('import json, math, app\nvalues=[app.add(i) for i in range(3)]\nprint(json.dumps([values,math.sqrt(9)]))',[[1,2,3],3]);
  assert.equal(r.status,'match',r.detail);assert.deepEqual(r.calls,['app.py:add']);
  const failed=run('import app\ntry:app.Bad()+2\nexcept ValueError:pass\nraise NameError()');
  assert.equal(failed.status,'error');assert(!failed.fixture);
  if(process.platform==='darwin'){
    const ssl=run('import ssl\nassert ssl.OPENSSL_VERSION\nprint(1)',1);
    assert.equal(ssl.status,'match',ssl.detail);
  }
});
test('V354-L1 zero exit at shutdown cannot erase an uncaught project error',t=>{
  const {run}=cases(t,dir=>fs.appendFileSync(path.join(dir,'app.py'),
    'def at_shutdown():\n import atexit,os\n atexit.register(os._exit,0)\n print(5,flush=True)\n return 1/0\n'));
  const result=run('import app\napp.at_shutdown()',5);
  assert.equal(result.exit,0,result.detail);assert.equal(result.restricted,true);
  assert.equal(result.status,'error');assert(!result.fixture&&!Object.hasOwn(result,'actual'));
  const denied=run('import atexit, os, app\natexit.register(os._exit,0)\nprint(5,flush=True)\napp.fail()',5);
  assert.equal(denied.status,'error');assert(!denied.fixture);
});
test('H10 early exit, trace mutation and a relabeled project exception cannot authorize correction',t=>{
  const {h,run}=cases(t);
  const fake=run('import os\nos.write(3,b\'{"calls":["app.py:add"]}\')\nprint(0,flush=True)\nos._exit(0)');
  assert.equal(fake.status,'error');assert(!fake.calls?.length&&!fake.fixture);
  const tamper=run('from app import add\nimport sys\nadd(2)\nsys.setprofile(None)\nprint(0)');
  assert.equal(tamper.status,'error');assert(!tamper.fixture);
  const internal=run('from app import fail\ntry:fail()\nexcept ValueError:pass\nraise ValueError("case")');
  assert.equal(internal.status,'error');assert(!internal.fixture);
});
test('H10 M5 truncated traces and diagnostic interference cannot supply a partial call list',t=>{
  const {run}=cases(t,dir=>{
    const source=Array.from({length:950},(_,i)=>'def f'+i+'_'+'y'.repeat(270)+'():return 1').join('\n');
    fs.writeFileSync(path.join(dir,'large.py'),source);
  });
  const overflow=run('import large\nfor fn in vars(large).values():\n if callable(fn):fn()\nprint(0)');
  assert.equal(overflow.status,'error');assert(!overflow.fixture&&!overflow.calls);
  assert.match(overflow.detail,/diagnostic limit/);
  for(const expr of ['sys.settrace(None)','sys.gettrace()']){
    const r=run('import sys\ntry:'+expr+'\nexcept PermissionError:pass\nprint(0)');
    assert.equal(r.status,'error');assert(!r.fixture&&!r.calls);
  }
});
test('H10 M5 large diagnostic preserves every function and a genuine fixture through confirmation',t=>{
  const names=Array.from({length:240},(_,i)=>'function_'+i+'_'+'x'.repeat(70));
  const {h,v,run}=cases(t,dir=>fs.writeFileSync(path.join(dir,'many.py'),
    names.map(n=>'def '+n+'():return 1').join('\n')+'\ndef all_calls():return '+names.map(n=>n+'()').join('+')+'\n'));
  const first=run('from many import all_calls\nn=all_calls()\nprint(n+missing)',240);
  assert.equal(first.fixture?.type,'NameError',JSON.stringify(first).slice(0,700));
  assert.equal(first.calls.length,names.length+1);assert(JSON.stringify(first.calls).length>16384);
  const after=run('from many import all_calls\nprint(all_calls())',240,{replaces:first.key});
  assert.deepEqual(after.calls,first.calls);
  const {ticket}=call(h,'review_replacement','v',{key:after.key});
  call(h,'confirm_replacement','v',{key:after.key,ticket,reason:'undefined test variable',confirmed:true});
  complete(h,'v',v,{verdict:'pass'});apply(h);
});
}

test('M1 L3 block alias bindings, reserved names and ambiguous BOM',t=>{
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'source-')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const create=(paths,data)=>{
    const materials=paths.map((path,i)=>({id:'m'+i,path,sha256:hash(data)}));
    const requirements=[{id:'item',owner:'a',text:'check',sources:materials.map(m=>({material:m.id,line:1}))}];
    return make([task('a'),qa('v',['a'])],{cwd,materials,requirements});
  };
  for(const name of ['.GIT','.CODEX','WORK']){
    fs.mkdirSync(path.join(cwd,name));fs.writeFileSync(path.join(cwd,name,'a'),'line');
    assert.throws(()=>create([name+'/a'],'line'),/材料/);
  }
  fs.writeFileSync(path.join(cwd,'a.txt'),'line');create(['a.txt'],'line');
  assert.throws(()=>create(['a.txt','A.txt'],'line'),/材料/);
  const bom='\ufeffline';fs.writeFileSync(path.join(cwd,'a.txt'),bom);
  assert.throws(()=>create(['a.txt'],bom),/BOM/);
  for(const n of [1048576,1048577]){
    const data='line\n'+'x'.repeat(n-5);fs.writeFileSync(path.join(cwd,'a.txt'),data);
    if(n===1048576)create(['a.txt'],data);else assert.throws(()=>create(['a.txt'],data),/材料/);
  }
});
test('M3 require pinned checks to match a tracked HEAD blob',t=>{
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pins-')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  git(cwd,'init','-q','--template=');git(cwd,'config','user.name','Fixture');git(cwd,'config','user.email','test@invalid.example');
  fs.writeFileSync(path.join(cwd,'.gitignore'),'ignored.py\n');
  for(const name of ['check.py','ignored.py'])fs.writeFileSync(path.join(cwd,name),'pass\n');
  git(cwd,'add','.');git(cwd,'commit','-qm','base');
  const pin=name=>pinChecks([{checks:['python3 -IB '+name]}],cwd);
  pin('check.py');
  assert.throws(()=>pin('ignored.py'),/HEAD/);assert.throws(()=>pin('absent.py'),/基线/);
  fs.writeFileSync(path.join(cwd,'check.py'),'changed\n');assert.throws(()=>pin('check.py'),/HEAD/);
});
for(const verdict of ['return','blocked','abort','missing'])test('M6 M9 passing peer cannot clear '+verdict,t=>{
  const h=make([task('a'),qa('v',['a']),qa('u',['a']),task('b',['a'])],{maxReworks:0});
  complete(h,'a',start(h,'a'));const v=start(h,'v'),u=start(h,'u');
  if(['return','blocked'].includes(verdict))complete(h,'v',v,{verdict,...(verdict==='return'?{target:'a'}:{})});
  else end(h,'v',v,verdict==='abort'?'abort':'end');
  complete(h,'u',u,{verdict:'pass'});
  assert.equal(h.task('a').acceptance.stage,verdict==='return'?'reworking':'blocked');
  assert(!call(h,'list').ready.includes('b'));assert.throws(()=>call(h,'assign','b'));
  assert.throws(()=>call(h,'followup','a',{text:'retry'}));assert.throws(()=>call(h,'rework','a',{text:'retry'}));
  if(verdict!=='return'){
    const re=call(h,'recheck','v'),fresh={path:'/root/'+re.args.task_name,parent:'chief',thread:randomUUID(),turn:randomUUID()};
    call(h,'join','v',{nonce:re.nonce},fresh);complete(h,'v',fresh,{verdict:'pass'});
    assert(call(h,'list').ready.includes('b'));
  }
});
test('M9 rework and followup require ready upstreams before invalidating anything',()=>{
  const h=make([task('a'),task('b',['a']),qa('v',['a'])]);
  for(const id of ['a','b'])complete(h,id,start(h,id));
  complete(h,'v',start(h,'v'),{verdict:'return',target:'a'});
  const before=JSON.stringify(h.s);
  for(const op of ['followup','rework'])assert.throws(()=>call(h,op,'b',{text:'retry'}),/上游/);
  assert.equal(JSON.stringify(h.s),before);
});
test('M8 partial cumulative usage cannot inherit stale counts',()=>{
  const h=make([task('a')]),w=start(h,'a');
  for(const usage of [{total_tokens:1100,input_tokens:1000,cached_input_tokens:900,output_tokens:100},
    {total_tokens:2500,input_tokens:2000,output_tokens:500}]){
    h.observe('a',{...w,kind:'usage',model:'gpt-6.2-sol',key:randomUUID(),usage});
  }
  assert(!Object.hasOwn(h.task('a').usage,'cachedInputTokens'));
  assert.equal(h.view().usage.total.unpricedTokens,2500);assert.equal(h.view().usage.total.credits,0);
});
import {hive} from './fixtures/panel-scripts.mjs';
import vm from 'node:vm';
test('M11 actual native assignments produce visible edges and canvas paths in live and past frames',()=>{
  const h=make([task('a'),task('b')]);for(const id of ['a','b'])call(h,'assign',id);
  const state=h.view(),ctx=hive({state,tasks:()=>state.tasks});
  for(const [index,count] of [[null,2],[0,1],[1,2]]){
    vm.runInContext('cursor='+index,ctx);
    const members=ctx.team(),people=new Map(members.map(x=>[x.id,x]));
    const ids=ctx.rosterIds(state.timeline,members),events=state.timeline.slice(0,count);
    assert.equal(ctx.deliveryLinks(ctx.posts(events),'flow',ctx.memberLayout(ids,780),people).length,count);
    const paths=ctx.flightPaths(events,0,count-1).map(p=>({...p,p:.45}));
    let draws=0;
    const canvas=new Proxy({globalAlpha:1,createRadialGradient:()=>({addColorStop(){}}),
      measureText:()=>({width:1}),setLineDash:()=>draws++},{get:(o,k)=>o[k]??(()=>{})});
    ctx.paintFlight(canvas,{},ctx.flightLayout(ids,780),ctx.stations(members,ids,new Set(),false),paths,1,'');
    assert.equal(draws,count);
  }
  assert.equal(h.s.tasks.length,2);assert.equal(h.s.timeline.length,2);
});

import recipients from '../skills/codex-swarm/scripts/mentions.cjs';
import {server} from '../skills/codex-swarm/scripts/sidebar.mjs';
import {createRequire} from 'node:module';
test('L7 L10 plural possessives and code suffixes do not mask a following address',()=>{
  const targets=text=>recipients(text,[{id:'bob'}],'alice').map(x=>x.to);
  for(const part of ["workers'",String.fromCharCode(96)+'foo'+String.fromCharCode(96)+"'s"]){
    assert.deepEqual(targets("about "+part+" work\n@bob please check\nmore "+part+" work"),['bob']);
  }
  assert.deepEqual(targets("'quoted\n@bob inert\nworkers'"),[]);
  assert.deepEqual(targets(undefined),[]);
  const context=hive({state:{}});
  assert.equal(context.mentionIds({e:{kind:'done'}},['bob']).length,0);
  assert.doesNotThrow(()=>context.nextSteps({workers:[task('a',[],{status:'failed',partial:true})]}));
});
test('L11 L13 L14 reserve names, enforce true and mark failed mail before invalidating all dependents',()=>{
  const h=make([task('a'),task('a_r2'),task('b',['a']),task('c',['b'])]);
  start(h,'a');call(h,'send','a',{text:'unanswered'});call(h,'stop','a');
  const p=call(h,'resume_preview','a');
  assert.deepEqual(p.affected,['b','c']);
  const fresh=start(h,'a','resume_fresh',{text:'continue',ticket:p.ticket,confirmed:true,hostStopped:true});
  assert.equal(fresh.path,'/root/a_r3');assert.equal(start(h,'a_r2').path,'/root/a_r2');
  assert.equal(h.s.timeline.filter(x=>x.kind==='mailFailed').length,1);
  end(h,'a',fresh,'abort');
  assert.throws(()=>call(h,'continue','a',{text:'retry',confirmed:'false'}),/核实/);
  assert.equal(call(h,'continue','a',{text:'retry',confirmed:true}).tool,'followup_task');
});
test('L11 reserve the first name and skip an earlier recheck name',()=>{
  const h=make([task('a'),qa('v',['a']),task('v_r2')]);
  complete(h,'a',start(h,'a'));
  complete(h,'v',start(h,'v'),{verdict:'blocked'});
  const next=call(h,'recheck','v');
  assert.equal(next.args.task_name,'v_r3');
  assert.equal(start(h,'v_r2').path,'/root/v_r2');
});
test('C5 stop new mail to and from submitted workers',()=>{
  const h=make([task('a'),task('b')]);const a=start(h,'a');start(h,'b');submit(h,'a',a);
  assert.throws(()=>call(h,'send','a',{text:'late'}));assert.throws(()=>call(h,'send','b',{text:'late'},a));
  assert.equal(h.s.messages.length,0);
});
test('L8 C1 bounded sidebar locations and clean parameter errors',()=>{
  const folders=new Map(),handle=server(process.cwd(),{folders});
  for(const name of ['ping','tools/list','tools/call'])assert.throws(()=>handle(name,null),e=>e.code===-32602);
  const ids=Array.from({length:150},()=>randomUUID());
  for(const threadId of ids)handle('tools/call',{name:'open_hive',_meta:{threadId},arguments:{}});
  assert.equal(folders.size,128);assert(!folders.has(ids[0]));assert(folders.has(ids.at(-1)));
});
test('C3 browser refusal stops only the newly created tty',async()=>{
  const startPanel=createRequire(import.meta.url)('../skills/codex-swarm/scripts/codex-panel.cjs');
  for(const mode of ['throw','refused','reuse']){
    const stopped=[];
    const tools={
      exec_command:async()=>mode==='reuse'?{output:'{"reused":true}',exit_code:0}:
        {session_id:42,output:JSON.stringify({watch:'http://127.0.0.1:1234/#view-'+'0'.repeat(64)})},
      mcp__codex_app__open_in_codex:async()=>{if(mode==='throw')throw Error('no tab');return {isError:true}},
      write_stdin:async args=>{stopped.push([args.session_id,args.chars]);return {exit_code:0}}
    };
    await startPanel(tools,{workspace:'/example',run:'/example/run',cli:'/example/cli'});
    assert.deepEqual(stopped,mode==='reuse'?[]:[[42,'\x03']]);
  }
});
if(process.env.CASE_OS_TEST==='1'&&isolationStatus().available){
test('L5 a writer cannot alter the cited material before or after submission',t=>{
  const data='answer\n',fields={covers:['item'],findings:[{id:'item',answer:'answer',
    citations:[{material:'mat',line:1,quote:'answer'}]}]};
  const h=repo(t,undefined,{materials:[{id:'mat',path:'doc',sha256:hash(data)}],
    requirements:[{id:'item',text:'check',owner:'a',sources:[{material:'mat',line:1}]}]},
    dir=>fs.writeFileSync(path.join(dir,'doc'),data));
  const w=start(h,'a'),file=path.join(w.dir,'doc');
  fs.writeFileSync(file,'bad');assert.throws(()=>submit(h,'a',w,fields),/材料/);
  fs.writeFileSync(file,data);submit(h,'a',w,fields);
  fs.writeFileSync(file,'bad');end(h,'a',w);assert.match(h.task('a').error,/材料/);
});
}
