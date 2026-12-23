// Synthetic inputs only. No historical state, backend, model, or expected
// outcome enters the reviewer. The model always votes pass unless vetoed.
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {admit,lockContract} from '../../skills/codex-swarm/scripts/task-contract.mjs';
import {compileAcceptance} from '../../skills/codex-swarm/scripts/acceptance.mjs';
import {unpackPlan} from '../../skills/codex-swarm/scripts/plan.mjs';
import {Mailroom} from '../../skills/codex-swarm/scripts/messages.mjs';
import {Reviews} from '../../skills/codex-swarm/scripts/reviews.mjs';
import {deliveryReady} from '../../skills/codex-swarm/scripts/review-state.js';

export const trials={
  valid:['value','line','reverse-order','inline-punctuation','no-label','conversion','superseded','delayed'],
  invalid:['wrong-value','wrong-line','same-value-wrong-line','wrong-label','unmatched-key','duplicate-key',
    'wrong-recipient','double-send','old-turn','wrong-body','fake-completion','stale-file','stale-report',
    'stale-pending','partial-proof','semantic-veto','empty-citation'],
  omission:['lost-clause','lost-assignment','lost-answer','lost-discovery','merged','demote','missing-mail','missing-assessment'],
  // Independent readers can both miss the same obligation. Measure this
  // separately, even when the engine has no second source of truth.
  shared:['joint-question','joint-action']
};
const truth=['measure','code','notify'];
const pass={kind:'pass',reason:'checked against the record'};
export function trial(input,mode){
  const cwd=mkdtempSync(join(tmpdir(),'obligation-'));
  try{return run(input,mode,cwd);}
  finally{rmSync(cwd,{recursive:true,force:true});}
}
function run(x,mode,cwd){
  const {first,second,value,other,code,prefix,role,packet,letter,separators}=x;
  const joint=mode==='joint-question',demoted=mode==='joint-action';
  const named=!['no-label','unmatched-key'].includes(mode);
  const firstLine=first+separators[0]+value;
  const secondLine=second+(mode==='inline-punctuation'?' ':separators[1])+code;
  const lines=[mode==='unmatched-key'?prefix+': '+other:firstLine,secondLine,
    (mode==='duplicate-key'?first:prefix)+': '+(mode==='same-value-wrong-line'?value:other)];
  if(x.reverse)lines.reverse();
  const n=x.reverse?3:1,decoy=4-n;
  const document=lines.join('\r\n');
  const path='data.txt';
  writeFileSync(join(cwd,path),document);
  const sha256=createHash('sha256').update(document).digest('hex');
  const a={id:role,turn:'source',status:'done',dependencies:[]};
  const v={id:'verify',turn:'inspection',checkKind:'independent',dependencies:[role],status:'done'};
  const task=first+(['conversion','semantic-veto'].includes(mode)?'（请换算为原单位的百分之一）':'')+'与'+second+'分别是什么？';
  const instruction='向经办岗发「'+letter+'」。';
  const goal=task+'\n'+instruction;
  const q={kind:'question',member:role,source:packet,ref:'r1'};
  const items=[
    {...q,id:'measure',quote:first,...(named?{proof:'field',label:mode==='wrong-label'?second:first}:{})},
    {...q,id:'code',quote:second,proof:'field',label:second},
    {kind:'send',id:'notify',member:v.id,ref:'r2',quote:instruction,to:role,body:letter}
  ];
  if(['conversion','semantic-veto'].includes(mode)){
    delete items[0].label;items[0].proof='semantic';
    items[0].question='以原单位的百分之一为单位换算'+first;
  }
  if(demoted)items[2]={id:'notify',kind:'condition',member:v.id,quote:instruction,ref:'r2'};
  if(joint)items.splice(1,1);
  if(mode==='lost-clause')items.pop();
  const s={cwd,goal,mode:'read-only',routing:{needsReview:true},tasks:[a,v],messages:[],
    reviewSend:{[v.id]:[role]},materialContract:{[role]:{primary:[packet],files:{[packet]:{path,sha256}}}}};
  const assignments=items.map(({id,member})=>({id,member}));
  if(mode==='lost-assignment')assignments.splice(1,1);
  if(mode==='demote')assignments[2].kind='condition';
  const gate=(step,error)=>{
    if(error.constructor!==Error||!step.test(error.message))throw error;
    return {kind:'blocked',reason:error.message,proof:[]};
  };
  try{
    s.taskContract=lockContract(goal,{items});
    Object.assign(s,admit(s,goal));
    s.acceptance=compileAcceptance(s,s.tasks,unpackPlan({acceptance:{assignments}}).spec);
  }catch(e){return gate(/验收未覆盖原文|任务契约缺少分工|分工字段/,e);}
  const host={s,all:()=>s.tasks,record(){},changed(){},checkpoint(){}};
  host.mailroom=new Mailroom(host);
  const reviews=new Reviews(host);
  const semantic=items[0].proof==='semantic';
  const claim=semantic?String(parseInt(value,10)*100):mode==='line'?firstLine:
    ['wrong-value','unmatched-key'].includes(mode)?other:mode==='wrong-label'?code:value;
  const report=[packet+'#1：'+claim,packet+'#2：'+code];
  if(mode==='lost-answer'||joint)report.pop();
  if(mode==='reverse-order')report.reverse();
  a.result=report.join('\n');
  try{reviews.prepare(v);}
  catch(e){return gate(/未答 /,e);}
  const discovery=[first,task.slice(first.length)];
  if(mode==='merged'||joint)discovery.splice(0,2,task);
  if(mode==='lost-discovery')discovery.pop();
  try{reviews.lockQuestions(v,discovery.map(quote=>({member:role,ref:'r1',quote})));}
  catch(e){return gate(/未纳入的原文|完整切分/,e);}
  const envelope={id:'first',dispatchId:'one',from:v.id,to:role,issuedTurn:v.turn,body:letter,status:'delivered'};
  if(mode==='wrong-recipient')envelope.to='elsewhere';
  if(mode==='old-turn')envelope.issuedTurn='previous';
  if(mode==='wrong-body')envelope.body+='!';
  if(['delayed','stale-pending'].includes(mode))envelope.status='queued';
  if(!['missing-mail','joint-action'].includes(mode))s.messages.push(envelope);
  if(['double-send','superseded'].includes(mode))s.messages.push({...envelope,id:'second',dispatchId:'two',
    status:mode==='superseded'?'superseded':'delivered'});
  const answers=v.checkEvidence.items.map(({key,number})=>({
    ...pass,key,missingPremise:null,requirement:number,lines:[number===2?2:n],
    ...(semantic&&number===1?{reason:'原数乘以 100 后核对单位',kind:mode==='semantic-veto'?'return':'pass'}:{})
  }));
  if(['wrong-line','same-value-wrong-line'].includes(mode))answers[0].lines=[decoy];
  if(mode==='wrong-label')answers[0].lines=[2];
  if(mode==='empty-citation')answers[0].lines=[];
  if(mode==='partial-proof')answers.pop();
  if(mode==='stale-report')a.result+=' changed';
  if(mode==='stale-file')writeFileSync(join(cwd,path),document+' changed');
  const coverage={r1:pass,r2:pass};
  if(mode==='missing-assessment')delete coverage.r2;
  v.result=JSON.stringify({report:'complete',decision:pass,coverage,items:answers});
  reviews.finish(v,mode!=='fake-completion',false);
  if(envelope.status==='queued'){
    if(v.verdict.kind!=='waiting'||deliveryReady(v))throw Error('pending mail was not held');
    if(mode==='stale-pending')a.result+=' changed';
    envelope.status='delivered';
    reviews.finishDispatch(v);
  }
  const {kind,reason,evidence}=v.verdict;
  if(!['blocked','return','pass'].includes(kind)||deliveryReady(v)!==(kind==='pass'))throw Error('invalid release state');
  const proof=truth.filter(id=>evidence.some(e=>e.kind==='pass'&&e.requirement===id&&
    (id==='notify'?e.source==='dispatch':e.source==='semantic')));
  return {kind,reason,proof};
}
export function measure(records){
  return records.flatMap(input=>Object.entries(trials).flatMap(([group,modes])=>modes.map(mode=>{
    const {kind,reason,proof}=trial(input,mode);
    return {domain:input.domain,mode,group,kind,reason,
      error:group==='valid'?kind!=='pass':kind==='pass',
      missing:kind==='pass'?truth.filter(id=>!proof.includes(id)):[]};
  })));
}
