import test from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,mkdtempSync,writeFileSync,rmSync,symlinkSync,linkSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
const owner={thread:'chief'};
const fixture=(t)=>{
  // Match the CLI's resolved workspace even when macOS aliases /var to /private/var.
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'sources-')));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const docs=['North\nLimit\t48\n','May\nDiscount\t8\n','South\nLimit\t55\n'];
  const materials=docs.map((data,i)=>{
    const id='M'+i,path=id+'.tsv';
    writeFileSync(join(cwd,path),data);
    return {id,path,sha256:createHash('sha256').update(data).digest('hex')};
  });
  const requirements=[{id:'R1',owner:'a',text:'find limit',sources:[{material:'M0',line:2,column:2}]},
    {id:'R2',owner:'b',text:'join',sources:[{material:'M1',line:2},{material:'M2',line:2}]}];
  const tasks=['a','b','q'].map(id=>({id,title:id,instruction:id,assignment:id==='q'?'verifier':'worker',dependencies:id==='q'?['a','b']:[]}));
  const spec={owner:'chief',goal:'test',cwd,runDir:cwd,materials,requirements,tasks};
  const findings=requirements.map((r,i)=>({id:r.id,answer:i?'47':'48',citations:r.sources.map(s=>({material:s.material,line:2,quote:docs[+s.material[1]].split('\n')[1]}))}));
  return {cwd,spec,findings,make:()=>new Swarm(null,Swarm.create(spec))};
};
function act(h,op,id,fields={},who=owner){return h.run({op,id,...fields},who)}
const who=id=>({thread:id+'-thread',turn:'one',path:'/root/'+id,parent:'chief'});
function start(h,id){
  const lease=act(h,'assign',id);
  act(h,'join',id,{nonce:lease.nonce},who(id));
  return JSON.parse(lease.args.message);
}
function end(h,id,kind='end'){h.observe(id,{kind,thread:who(id).thread,turn:'one',key:id+kind,at:Date.now()})}
function submit(h,id,findings,extra={}){
  act(h,'deliver',id,{text:id==='q'?'independent':'private answer',covers:id==='a'?['R1']:id==='b'?['R2']:['R1','R2'],findings,...extra},who(id));
}
function prepared(t){
  const f=fixture(t),h=f.make();
  for(const [i,id]of ['a','b'].entries()){
    const p=start(h,id);
    assert.equal(p.excerpts.length,i?2:1);
    submit(h,id,[f.findings[i]]);end(h,id);
  }
  const p=start(h,'q');
  assert.equal(JSON.stringify(p).includes('private answer'),false);
  assert.equal(p.excerpts.length,3);
  return {...f,h};
}
test('bind each source to an owner, keep blind inputs separate, recheck before approval',t=>{
  const {h,findings,cwd}=prepared(t);
  submit(h,'q',findings,{verdict:'pass'});end(h,'q');
  assert.equal(act(h,'accept','b').stage,'passed');
  assert.equal(JSON.stringify(h.view()).includes('Discount\\t8'),false);
  writeFileSync(join(cwd,'M0.tsv'),'changed');
  assert.throws(()=>act(h,'accept','a'),/材料/);
});
for(const k of ['missing','empty','wrongQuote','wrongLine','wrongOwner','wrongValue','duplicate','omission']){
  test('block invalid evidence '+k,t=>{
    const {make,findings}=fixture(t);const h=make();start(h,'a');
    const row=findings[0];
    if(k==='empty')row.answer=' ';
    if(k==='wrongQuote')row.citations[0].quote='48';
    if(k==='wrongLine')row.citations[0].line=1;
    if(k==='wrongOwner')row.citations[0].material='M2';
    if(k==='wrongValue')row.answer='49';
    if(k==='duplicate')row.citations.push({...row.citations[0]});
    if(k==='omission')row.citations=[];
    assert.throws(()=>submit(h,'a',k==='missing'?undefined:[row]),/依据|材料|引用|答案/);
    assert.equal(h.task('a').submission,undefined);
  });
}
for(const mode of ['disagree','one-source','repeated','source-drift']){
  test('blind verification rejects '+mode,t=>{
    const {h,findings,cwd}=prepared(t);
    if(mode==='disagree')findings[1].answer='48';
    if(mode==='one-source')findings[1].citations.pop();
    if(mode==='repeated')findings[1]=findings[0];
    if(mode==='source-drift')writeFileSync(join(cwd,'M2.tsv'),'new');
    assert.throws(()=>submit(h,'q',findings,{verdict:'pass'}),/材料|引用|依据|答案/);
    assert.throws(()=>act(h,'accept','a'));
  });
}
for(const reason of ['hash','outside','symlink','hardlink','missing-ref','duplicate','uncovered','no-review']){
  test('reject invalid plan '+reason,t=>{
    const {spec,make,cwd}=fixture(t);const a=spec.materials[0];
    if(reason==='hash')a.sha256='0'.repeat(64);
    if(reason==='outside')a.path='../x';
    if(reason==='symlink'&&process.platform==='win32'){
      // A junction needs no symlink privilege. It must be rejected even as an ancestor.
      symlinkSync(cwd,join(cwd,'redirect'),'junction');a.path='redirect/'+a.path;
    }else if(reason==='symlink'){symlinkSync(join(cwd,a.path),join(cwd,'sym'));a.path='sym'}
    if(reason==='hardlink')linkSync(join(cwd,a.path),join(cwd,'hard'));
    if(reason==='missing-ref')spec.requirements[0].sources[0].material='bad';
    if(reason==='duplicate')spec.materials.push({...a});
    if(reason==='uncovered')spec.requirements[0].sources=[];
    if(reason==='no-review')spec.tasks.pop();
    assert.throws(make,/材料|复核|引用/);
  });
}
function simple(t){
  const {spec}=fixture(t);delete spec.requirements;delete spec.materials;
  const h=new Swarm(null,Swarm.create(spec));
  start(h,'a');start(h,'b');
  act(h,'deliver','b',{text:'keep'},who('b'));end(h,'b');
  return h;
}
test('fresh resume reuses progress, fences the old turn, preserves peers and never re-sends',t=>{
  const h=simple(t);
  act(h,'send','a',{text:'question'});end(h,'a','abort');
  const prior=JSON.stringify(h.task('b'));
  const p=act(h,'resume_preview','a');
  assert.equal(p.priorRound,1);assert.equal(p.uncertainMessages,1);
  const c={ticket:p.ticket,confirmed:true,text:'continue after checking files'};
  const r=act(h,'resume_fresh','a',c);assert.equal(r.tool,'spawn_agent');assert.equal(r.args.task_name,'a_r2');
  assert.throws(()=>act(h,'resume_fresh','a',c));
  assert.throws(()=>act(h,'join','a',{nonce:r.nonce},who('a')));
  const w={...who('a'),thread:'fresh',turn:'two',path:'/root/a_r2'};
  act(h,'join','a',{nonce:r.nonce},w);
  assert.throws(()=>act(h,'deliver','a',{text:'late'},who('a')));
  assert.equal(h.s.messages.length,1);assert.equal(h.task('a').round,2);
  assert.equal(JSON.stringify(h.task('b')),prior);
});
test('live or unacknowledged tasks do not automatically restart',t=>{
  const h=simple(t);assert.throws(()=>act(h,'resume_preview','a'));
  act(h,'stop','a');const p=act(h,'resume_preview','a');
  assert.throws(()=>act(h,'resume_fresh','a',{ticket:p.ticket,confirmed:true,text:'t'}));
  assert.equal(h.s.turnsUsed,2);
});
for(const mode of ['unconfirmed','expired','stale','alien','paused']){
  test('reject unsafe resume '+mode,t=>{
    const h=simple(t);end(h,'a','abort');
    const p=act(h,'resume_preview','a');
    if(mode==='paused')act(h,'pause',null,{value:true});
    if(mode==='expired')h.task('a').resume.until=1;
    if(mode==='stale')h.s.version++;
    const c={ticket:p.ticket,confirmed:mode!=='unconfirmed',text:'continue'};
    assert.throws(()=>act(h,'resume_fresh','a',c,mode==='alien'?who('a'):owner));
    assert.equal(h.s.turnsUsed,2);
  });
}
