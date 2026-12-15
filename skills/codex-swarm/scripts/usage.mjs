// Standard-speed purchased credits per million tokens. Included plan limits
// cannot be inferred from these prices. Keep the rate snapshot with each run.
// https://developers.openai.com/codex/pricing/
const rates=new Map([
  ['gpt-6.3-astra',[200,10,1000]],['gpt-6.2-astra',[200,10,1000]],
  ['gpt-6-astra',[250,25,1250]],['gpt-6.2-sol',[50,2.5,250]],
  ['gpt-6.1-sol',[50,2.5,250]],['gpt-6.1-terra',[25,1.25,125]],
  ['gpt-6-sol',[50,5,250]],['gpt-6-luna',[2.5,.25,12.5]]
]);
// Rank only known, available models within each specialty. No quote RPC.
export function modelGuidance(models){
  const choices=[
    ['sol','开发、调试和常规代码复核','high'],
    ['terra','图像理解和电脑操作','high'],
    ['luna','简单整理、格式转换和去重','medium'],
    ['astra','复杂推理和高风险判断','high']
  ];
  const suggestions=[];
  for(const [family,duty,effort] of choices){
    const entry=models.filter(m=>rates.has(m.id)&&m.id.endsWith('-'+family))
      .sort((a,b)=>b.id.localeCompare(a.id,'en',{numeric:true}))[0];
    if(!entry)continue;
    const level=entry.efforts?.includes(effort)?' '+effort:'';
    suggestions.push(duty+'优先 '+entry.id+level);
  }
  return ['仅在用户未指定时按实际职责混用模型，复核按核查难度选，不为凑齐型号增派人手。',...suggestions,
    '缺少建议型号时从目录选胜任的可用模型，缺少建议档位用默认档。同等胜任时优先低成本。'].join(' ');
}

const fields=['inputTokens','cachedInputTokens','outputTokens','reasoningOutputTokens','totalTokens'];
const zero=()=>Object.fromEntries(fields.map(k=>[k,0]));
const empty=()=>({...zero(),credits:0,unpricedTokens:0});

function add(row,delta,price){
  for(const k of fields)row[k]+=delta[k];
  if(!price){row.unpricedTokens+=delta.totalTokens;return;}
  const [input,cached,output]=price;
  // Cached input and reasoning are subsets of input and output respectively.
  const cost=(delta.inputTokens-delta.cachedInputTokens)*input+
    delta.cachedInputTokens*cached+delta.outputTokens*output;
  row.credits=Math.round((row.credits+cost/1e6)*1e9)/1e9;
}

// The App Server sends cumulative thread snapshots, sometimes again after
// completion. Ephemeral thread cursors never survive a backend restart.
// Only rollups survive, independent of the mutable task list and mail queue.
export class Usage {
  constructor(state,save){
    this.state=state;
    this.save=save;
    this.threads=new Map();
    this.legacy=!state.usage && !!(state.planner?.thread||state.turnsUsed||state.timeline?.some(e=>e.kind==='start'));
  }
  start(thread,id,model,phase=null){
    if(!thread)return;
    const s=this.state;
    const u=s.usage??={total:empty(),members:[],missing:0,legacy:this.legacy};
    const entry=this.threads.get(thread) || {id,last:zero()};
    entry.phase=phase;entry.model=model;
    entry.waiting=true;
    this.threads.set(thread,entry);
    u.missing++;
    s.version++;this.save();
  }
  notice(method,p){
    const entry=this.threads.get(p.threadId);
    if(!entry)return;
    if(method==='model/rerouted' && p.toModel){entry.model=p.toModel;return;}
    if(method!=='thread/tokenUsage/updated')return;
    const next=p.tokenUsage?.total;
    if(!next || !fields.every(k=>Number.isSafeInteger(next[k]) && next[k]>=entry.last[k]))return;
    const delta=Object.fromEntries(fields.map(k=>[k,next[k]-entry.last[k]]));
    if(!delta.totalTokens || delta.cachedInputTokens>delta.inputTokens ||
       delta.reasoningOutputTokens>delta.outputTokens || delta.totalTokens!==delta.inputTokens+delta.outputTokens)return;
    entry.last={...next};
    const u=this.state.usage;
    if(entry.waiting){entry.waiting=false;u.missing--;}
    let member=u.members.find(m=>m.id===entry.id);
    if(!member){
      member={id:entry.id,...empty(),models:[]};
      u.members.push(member);
    }
    let row=member.models.find(m=>m.model===entry.model);
    if(!row){
      row={model:entry.model,rateDate:'2026-12-13',rates:rates.get(entry.model)||null,...empty()};
      member.models.push(row);
    }
    if(entry.phase){
      const phases=u.phases??={};
      add(phases[entry.phase]??=empty(),delta,row.rates);
    }
    for(const target of [row,member,u.total])add(target,delta,row.rates);
    this.state.version++;this.save();
  }
}
