// Disposable, local acceptance project. No Codex login, tasks or real history.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {taskCwd,makeSnapshot,applyWorktree} from '../../skills/codex-swarm/scripts/worktrees.mjs';

export const runId=n=>'20261214-1000'+String(n).padStart(2,'0')+'-'+String(n+101).padStart(6,'0');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const save=(f,s)=>fs.writeFileSync(f,JSON.stringify(s));
const person=(id,title)=>({id,title,role:id==='@plan'?'queen':'builder',assignment:'worker',
  status:'done',result:'示例已完成，原答复仍保留。',instruction:'核对示例文件',events:[],dependencies:[],model:'demo'});

export function createSample(){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-storage-')));
  const home=path.join(tmp,'home'),cwd=path.join(tmp,'蜂巢体验区');
  const base=path.join(cwd,'work','codex-swarm'),run=n=>path.join(base,runId(n));
  const record=n=>path.join(run(n),'state.json');
  const git=(...cmd)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',cwd,...cmd],{stdio:'pipe'});
  const env={...process.env,CODEX_HOME:home,CODEX_THREAD_ID:'data-demo',PYTHONDONTWRITEBYTECODE:'1'};
  const launcher=fileURLToPath(new URL('../../skills/codex-swarm/scripts/swarm.py',import.meta.url));
  let session;
  try{
    fs.mkdirSync(base,{recursive:true});
    git('init','--quiet','--template=');
    fs.writeFileSync(path.join(cwd,'.gitignore'),'work/\n');
    fs.writeFileSync(path.join(cwd,'note.txt'),'original\n');
    git('add','.gitignore','note.txt');
    git('-c','user.name=Example','-c','user.email=example@invalid.test','commit','-qm','sample');
    const seed=(n,title,age,overrides={})=>{
      fs.mkdirSync(run(n));
      const s={cwd,runDir:run(n),title,goal:'这是独立样例。用右上角的「数据管理」体验统计、保留、清理和到期预览。',
        mode:'read-only',tasks:[person('demo','核对样例')],planner:person('@plan','准备示例'),
        completedAt:age===null?undefined:Date.now()-age*86400000,version:1,turnsUsed:0,
        timeline:[],messages:[],models:[],paused:false,swarmVersion:'1.8.0',connection:'idle',
        idleSeconds:3600,backendIdleSeconds:30,...overrides};
      save(record(n),s);return s;
    };
    seed(0,'数据管理 · 隔离体验',0);
    for(const [n,title,age,mb] of [[1,'网站重构',46,3],[2,'图标导出',26,1]]){
      const writer={...person('design','设计稿'),workspace:'worktree'};
      const s=seed(n,title,age,{mode:'workspace-write',tasks:[writer]});
      const tree=taskCwd(s,writer);
      const copy=path.join(tree,'preview-'+n+'.bin');
      fs.writeFileSync(copy,Buffer.alloc(mb*1024*1024,42));
      const snapshot=makeSnapshot(s,writer);
      applyWorktree(s,writer,snapshot.revision);
      writer.worktree.pendingFiles=0;
      writer.acceptance={stage:'applied',revision:snapshot.revision};
      s.tasks.push({...person('check','复核'),assignment:'verifier',reviewOf:writer.id,
        workspace:'read-only',snapshot,verdict:{kind:'pass',revision:snapshot.revision}});
      s.messages.push({id:'example',from:'design',to:'check',body:'样例原信',reply:'核对完成',status:'handled',created:s.completedAt-2000,ended:s.completedAt});
      s.usage={total:{totalTokens:120,credits:0,unpricedTokens:0}};
      save(record(n),s);
    }
    seed(3,'周报摘要',12);
    seed(4,'需求访谈',null);
    seed(5,'客户端联调',null,{tasks:[{...person('ui','合回'),worktree:{pendingFiles:2}}]});
    seed(6,'支付流程复核',null,{tasks:[{...person('qa','核对'),acceptance:{stage:'checking'}}]});
    seed(7,'等待收件人',null,{messages:[{status:'queued'}]});
    seed(8,'暂停中的分工',null,{paused:true});
    seed(9,'待检查的交付',null,{tasks:[{...person('dev','核对'),worktree:{pendingFiles:null}}]});
    seed(10,'年度报告',60);
    fs.writeFileSync(path.join(base,'.chat-'+'a'.repeat(64)),runId(2));
    save(path.join(base,'.storage-v1.json'),{version:1,days:30,pins:[runId(10)]});
    const output=execFileSync('python3',['-B',launcher,'--workspace',cwd,'--open-history',runId(0),'--panel'],
      {env,encoding:'utf8',timeout:20000});
    session=read(path.join(run(0),'session.json'));
    const links=JSON.parse(output.trim().split('\n').at(-1));
    const call=async body=>{
      const res=await fetch(session.url+'/storage',{method:'POST',headers:{Authorization:'Bearer '+session.token},body:JSON.stringify(body)});
      const value=await res.json();if(!res.ok)throw Error(value.error);return value;
    };
    async function close(){
      await fetch(session.url+'/action',{method:'POST',headers:{Authorization:'Bearer '+session.token},
        body:JSON.stringify({op:'close'})}).catch(()=>{});
      const hub=path.join(home,'codex-swarm','panel-shared','hub.json');
      for(let n=0;n<80&&fs.existsSync(hub);n++)await delay(40);
      if(!fs.existsSync(hub))fs.rmSync(tmp,{recursive:true,force:true});
    }
    return {tmp,record,run,call,links,close};
  }catch(error){
    if(!session&&!fs.existsSync(path.join(home,'codex-swarm','panel-shared','hub.json')))
      fs.rmSync(tmp,{recursive:true,force:true});
    throw error;
  }
}
