// Standard-speed purchased credits per million tokens. Included plan limits
// cannot be inferred from these prices. Keep the rate snapshot with each run.
// https://developers.openai.com/codex/pricing/
const rates=new Map([
  ['gpt-6.3-astra',[200,10,1000]],['gpt-6.2-astra',[200,10,1000]],
  ['gpt-6-astra',[250,25,1250]],['gpt-6.2-sol',[50,2.5,250]],
  ['gpt-6.1-sol',[50,2.5,250]],['gpt-6.1-terra',[25,1.25,125]],
  ['gpt-6-sol',[50,5,250]],['gpt-6-luna',[2.5,.25,12.5]]
]);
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

// Recorded per-turn snapshots are cumulative. Never add two snapshots of one round.
export function observeUsage(row,e){
  const next={};
  for(const key of fields){
    const value=e.usage?.[key.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())];
    if(Number.isSafeInteger(value)&&value>=0)next[key]=value;
  }
  if(next.totalTokens==null||next.totalTokens<(row.totalTokens||0))return;
  if(typeof e.model==='string'&&e.model){
    if(row.model&&row.model!==e.model)row.ambiguous=true;
    row.model=e.model;
    row.rates=rates.get(e.model);
  }
  if(next.totalTokens>row.totalTokens)for(const key of fields)delete row[key];
  Object.assign(row,next);
}
export function summarizeUsage(tasks){
  const total=empty(),members=[];
  let missing=0;
  for(const task of tasks){
    const member={...empty(),id:task.id,models:[]};
    for(const [i,turn] of task.turns.entries()){
      const saved=i===task.turns.length-1?task.usage:turn.usage;
      if(saved?.totalTokens==null){missing++;continue;}
      const row={...zero(),...saved};
      const complete=['inputTokens','cachedInputTokens','outputTokens'].every(k=>Object.hasOwn(saved,k))&&
        row.cachedInputTokens<=row.inputTokens&&row.totalTokens===row.inputTokens+row.outputTokens;
      const price=complete&&!row.ambiguous?row.rates:null;
      let bucket=member.models.find(x=>x.model===row.model&&String(x.rates)===String(price));
      if(!bucket){
        bucket={...empty(),model:row.model,rates:price};
        member.models.push(bucket);
      }
      for(const dest of [bucket,member,total])add(dest,row,price);
    }
    members.push(member);
  }
  return {total,members,phases:{},cursors:[],missing};
}
