import {lockProject} from './project-review.mjs';
import {validateGrants} from './managed-operations.mjs';
import {coreId} from './core-identity.mjs';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

// These are addresses into the user's input, not guesses at its meaning.
// Keep quoted literals intact, including punctuation inside them.
export function sourceClauses(goal,{keepLists=false}={}){
  const rows=[],end={'「':'」','『':'』','“':'”','"':'"','`':'`'};
  let part='',quote='';
  const flush=()=>{
    const text=part.trim();part='';
    if(text)rows.push({id:'r'+(rows.length+1),text});
  };
  for(const ch of goal){
    part+=ch;
    if(ch==='\n'){quote='';flush();}
    else if(!quote&&part.endsWith('. '))flush();
    else if(quote){if(ch===quote)quote='';}
    else if(Object.hasOwn(end,ch))quote=end[ch];
    else if(/[。！？!?；;]/u.test(ch)||!keepLists&&ch==="、")flush();
  }
  flush();
  return rows;
}

// The caller extracts obligations before the planner sees the task. The
// planner supplies only owners. No planner text is parsed as a requirement.
const kinds={
  question:['questions',[]], condition:['conditions',[]],replyCommand:['conditions',['command','replyTo']],primaryCommand:['conditions',['command']],
  send:['sends',['member','to','body']], copy:['copies',['member','to']],
  reply:['replies',['member','replyTo','exact']], letter:['letters',['member','sendTo','exact']]
};
const text=x=>typeof x==='string'&&!!x.trim();
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const digest=(goal,items,hints)=>createHash('sha256').update(JSON.stringify([goal,items,hints])).digest('hex');

export function lockContract(goal,input){
  if(!text(goal)||!object(input)||Object.keys(input).some(k=>!['items','hints','unresolved'].includes(k)))
    throw Error('任务契约需提供目标和清单，不能包含未知字段');
  const {items,hints=[],unresolved=[]}=input;
  if(!Array.isArray(hints)||!hints.every(text)||!Array.isArray(unresolved)||!unresolved.every(text))
    throw Error('推断和待确认事项应为文字列表');
  if(unresolved.length)throw Error('关键要求待确认：'+unresolved.join('；'));
  if(!Array.isArray(items)||!items.length)throw Error('任务契约不能为空');
  const clauses=sourceClauses(goal),ids=new Set(),questions=[];
  const locked=items.map(item=>{
    if(!object(item)||!text(item.kind)||!Object.hasOwn(kinds,item.kind))throw Error('任务契约项目类型无效');
    const {kind,id,quote,member,ref,...data}=item;
    if(!text(id)||!/^[-a-zA-Z0-9_]{1,64}$/.test(id)||ids.has(id))throw Error('任务契约编号无效或重复 '+id);
    ids.add(id);
    const [group,required]=kinds[kind];
    const allowed=['kind','id','quote','member','ref',...required,...(['replyCommand','primaryCommand'].includes(kind)?['minimumMs','after']:[]),...(['send','letter'].includes(kind)?['intent']:[]),...(kind==='question'?['source','question','proof','label']:[])];
    if(!text(quote)||quote!==quote.trim()||required.some(k=>!text(item[k]))||
       Object.keys(item).some(k=>!allowed.includes(k)||(k==='minimumMs'?
         !Number.isSafeInteger(item[k])||item[k]<=0:!(k==='source'&&item[k]===null)&&!text(item[k]))))
      throw Error('任务契约字段缺失或不适用 '+id);
    if(data.intent&&!['question','check','notice','action','followup'].includes(data.intent))throw Error('通信目的无效');
    if(['replyCommand','primaryCommand'].includes(kind)&&(!member||!quote.split(/[^a-zA-Z0-9_. -]+/).some(part=>part.trim()===data.command||
      part.includes(' '+data.command+' ')||part.startsWith(data.command+' ')||part.endsWith(' '+data.command))||!(/^[a-zA-Z][a-zA-Z0-9_-]*(?: [a-zA-Z0-9_.-]+)*$/u.test(data.command))||data.command.length>512))
      throw Error('操作须明确责任人与原文中的简单命令');
    const matches=clauses.filter(r=>(!ref||r.id===ref)&&r.text.includes(quote));
    if(matches.length!==1)throw Error('原文摘录缺失或不唯一，请核对段号 '+id);
    const row=matches[0];
    const literal=data.exact??data.body;
    if(literal!==undefined&&!quote.includes(literal))throw Error('指定原文与摘录不符 '+id);
    if(kind==='question'){
      if(questions.some(q=>q.ref===row.id&&q.quote===quote&&q.member===member))
        throw Error('同一问题摘录重复 '+id);
      questions.push({ref:row.id,quote,member});
      data.question??=quote;
      data.source??=null;
      if(data.proof&&!['field','semantic'].includes(data.proof)||
         data.label&&data.proof!=='field'||!data.source&&data.proof==='field')
        throw Error('直接字段需要指定材料，只有 field 可指定字段名 '+id);
      data.proof??=data.source?'source':'semantic';
    }
    return {id,group,...(member?{member}:{}),quote,refs:[row.id],...data};
  });
  for(const r of locked.filter(x=>x.command)){
    const same=x=>x.command&&x.member===r.member&&x.replyTo===r.replyTo;
    if(locked.filter(x=>same(x)&&x.command===r.command).length!==1)throw Error('同一轮次的命令必须唯一');
    const seen=new Set([r.id]);
    for(let x=r;x.after;){
      const prev=locked.find(p=>p.id===x.after&&same(p));
      if(!prev||seen.has(prev.id))throw Error('操作前置项须来自同一岗位和轮次且不能成环');
      seen.add(prev.id);x=prev;
    }
  }
  if(!questions.length)throw Error('请明确至少一个必答项');
  requireCoverage(clauses,new Set(locked.flatMap(item=>item.refs)));
  return {items:locked,hints,revision:digest(goal,locked,hints)};
}

// All starts, including the first goal on an empty panel, enter here.
// Only the originating chat can supply typed obligations. A whole-goal
// contract preserves the user's text without guessing questions or roles.
export const itemized=s=>!!s.taskContract&&s.taskContract.items?.[0]?.group!=='objectives';
function authority(s){
  return [s.mode,s.cwd,s.independent,s.routing?.needsReview,s.routing?.selected,
    s.mailContract,s.materialContract,s.forwardContract,s.reviewSend,s.orderContract,s.factProtocol,s.coreId,s.fixedPlan,s.operationGrants,s.projectReview,s.projectStamp,s.runtime,
    ...(s.workspaceOnly===true?['workspace-only']:[])];
}
function wholeGoal(goal){
  const items=sourceClauses(goal).map(({id,text})=>({group:'objectives',id,quote:text,refs:[id]}));
  if(!items.length)throw Error('请输入任务');
  return {items,hints:[],revision:digest(goal,items,[])};
}
function validateWorkspaceScope(s){
  if(Object.hasOwn(s,'workspaceOnly')&&s.workspaceOnly!==true)throw Error('工作区限定必须由新任务明确启用');
  if(!s.workspaceOnly&&s.workspaceReceipts!==undefined)throw Error('工作区限制与已登记回执不符');
}
export function admit(s,goal){
  validateWorkspaceScope(s);
  if(s.acceptanceProtocol!=null&&s.acceptanceProtocol!==4)
    throw Error('旧验收协议只用于查看历史，请按原目标新建任务');
  const typed=s.mode==='read-only'&&(s.routing?.needsReview||s.mailContract||s.reviewSend||
    s.materialContract||s.textContract||s.forwardContract||s.orderContract);
  if(typed&&!itemized(s))throw Error('只读独立复核需要主聊天在派工前提供 --task-contract，不能由蜂后代写');
  if(s.acceptanceProtocol===4&&!s.taskContract)throw Error('任务契约缺失');
  const taskContract=s.taskContract||wholeGoal(goal);
  if(itemized(s)&&(s.mode!=='read-only'||s.independent))throw Error('逐项材料契约仅用于只读多蜂任务');
  const protocols={mailProtocol:2,reviewProtocol:2,acceptanceProtocol:4};
  if(s.coreId&&s.coreId!==coreId)throw Error('引擎版本变化，不能继续执行');
  const state={...s,goal,taskContract,...protocols,coreId};
  validateGrants(state);
  if(s.projectReview!==undefined)state.projectStamp=lockProject(state);
  const initialTextCount=s.initialTextCount??(s.textContract?.length||0);
  const contractVersion=s.contractVersion||digest(taskContract.revision,authority(state),s.textContract||[]);
  const policy={...protocols,coreId,taskContract,contractVersion,initialTextCount};
  if(state.projectStamp)policy.projectStamp=state.projectStamp;
  contracted({...state,...policy});
  return policy;
}

// Text rules inferred from locked literals are appended during binding.
// Once bound they are covered by the complete plan revision instead.
export function contracted(s){
  validateWorkspaceScope(s);
  const enabled=s.acceptanceProtocol===4;
  if(enabled!==!!s.taskContract||!enabled&&s.contractVersion)
    throw Error('任务契约缺失或协议已变化');
  if(!enabled)return false;
  const contract=checked(s);
  if(!itemized(s)&&!s.contractVersion)throw Error('缺少目标契约版本');
  if(s.contractVersion){
    if(s.coreId!==coreId)throw Error('历史记录或引擎版本变化，不能继续执行');
    const text=s.textContract||[];
    if(s.mailProtocol!==2||s.reviewProtocol!==2||!Number.isInteger(s.initialTextCount)||
       (!s.acceptance&&text.length!==s.initialTextCount)||
       digest(contract.revision,authority(s),text.slice(0,s.initialTextCount))!==s.contractVersion)
      throw Error('任务契约的权限、复核或输入已变化');
  }
  return true;
}

export function traceRequirements(s,spec,owners,checks){
  const rows=sourceClauses(s.goal).map(row=>({...row,links:[]}));
  const index=new Map(rows.map(r=>[r.id,r]));
  for(const kind of ['questions','sends','copies','replies','letters','conditions']){
    for(const [i,item] of spec[kind].entries()){
      const {member,refs}=item;
      if(!owners.has(member)&&!checks.some(t=>t.id===member))throw Error('原文缺少有效责任人 '+member);
      for(const id of refs)index.get(id).links.push({kind,member,index:i+1});
    }
  }
  return rows;
}

function requireCoverage(rows,covered){
  const missing=rows.filter(r=>!covered.has(r.id));
  if(!rows.length||missing.length)throw Error('验收未覆盖原文 '+missing.map(r=>r.id+' '+r.text.slice(0,60)).join('、'));
}

function checked(s){
  const contract=s.taskContract;
  if(!contract?.revision||contract.revision!==digest(s.goal,contract.items,contract.hints))
    throw Error('任务契约缺失或目标已变化，请核实原始要求');
  return contract;
}

export function contractGuide(s){
  const {items,hints}=checked(s);
  if(!itemized(s))return '本轮目标已锁定，按原始目标安排全部工作。不能改写验收条件。';
  return [
    '任务契约已经锁定。只在 acceptance.assignments 中为每个 id 分配一次 member，不能增删、改写或降级。指定 member 的必须保留。每个执行岗至少一问，并由独立复核岗直接依赖。sends 由独立复核岗负责并依赖收件人。',
    '必验项 '+JSON.stringify(items),
    hints.length?'推断仅供参考，不能作为硬性要求或授权 '+JSON.stringify(hints):''
  ].filter(Boolean).join('\n');
}

export function assignContract(s,{assignments}){
  const {items}=checked(s);
  const byId=new Map();
  for(const {id,member} of assignments){
    if(byId.has(id))throw Error('重复分配任务契约 '+id);
    byId.set(id,member);
  }
  const spec=Object.fromEntries(Object.values(kinds).map(([group])=>[group,[]]));
  for(const {group,id,member:fixed,...fields} of items){
    const member=byId.get(id);
    if(!member||fixed&&member!==fixed)throw Error('任务契约缺少分工或指定成员已变化 '+id);
    spec[group].push({id,member,...fields});
    byId.delete(id);
  }
  if(byId.size)throw Error('未知任务契约编号 '+[...byId.keys()].join('、'));
  return spec;
}

// Validate on stdin before the launcher creates a run. Never send the goal
// through command-line arguments or reopen the caller's file during resume.
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const {state,input}=JSON.parse(readFileSync(0,'utf8'));
    const goal=state.initialGoal.trim();
    if(input!==undefined)state.taskContract=lockContract(goal,input);
    process.stdout.write(JSON.stringify(admit(state,goal)));
  }catch(error){
    console.error(error.message);
    process.exitCode=1;
  }
}
