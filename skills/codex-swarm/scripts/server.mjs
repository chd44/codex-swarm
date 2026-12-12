import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Codex, Swarm } from './engine.mjs';

const dir=path.resolve(process.argv[2]);
const stateFile=path.join(dir,'state.json');
const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
state.runDir=dir;
const assetDir=path.dirname(fileURLToPath(import.meta.url));
const secret=randomBytes(32).toString('hex');
let saveTimer, closed=false;
const tickets=new Map();
const viewKey=randomBytes(20).toString('hex');
function atomic(name,data){
  const file=path.join(dir,name);
  fs.writeFileSync(file+'.new',JSON.stringify(data),{mode:0o600});
  fs.renameSync(file+'.new',file);
}
function flush(){clearTimeout(saveTimer);saveTimer=null;atomic('state.json',state);}
function save(){if(!saveTimer)saveTimer=setTimeout(flush,150);}
state.connection='正在连接';state.models=[];
const interrupted=[];
for (const t of [state.planner,...state.tasks].filter(Boolean)) {
  if(['starting','running','stopping'].includes(t.status)){interrupted.push(t);t.status='stopped';t.stalled=false;t.error='上次会话已结束，可重新运行';}
}
const api=new Codex(state.cwd);
const swarm=new Swarm(api,state,save,flush);
for(const t of interrupted)swarm.log(t,t.error,'stopped');
const stallTimer=setInterval(()=>swarm.checkStalls(),1000);stallTimer.unref();
const server=http.createServer(async(req,res)=>{
  const send=(code,body,type='application/json')=>{
    res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
    res.end(type.startsWith('application/json')&&!Buffer.isBuffer(body)?JSON.stringify(body):body);
  };
  const host='127.0.0.1:'+server.address().port;
  if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host))return send(403,{error:'来源不匹配'});
  if(req.method==='GET' && req.url==='/watch/'+viewKey){
    res.writeHead(302,{'Location':'/#view-'+viewKey,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end();
  }
  if(req.url==='/state' && req.method==='GET' && req.headers.authorization==='Bearer view-'+viewKey)
    return send(200,{...state,viewOnly:true});
  if(req.method==='GET' && req.url.startsWith('/open/')){
    const key=req.url.slice('/open/'.length),until=tickets.get(key);
    tickets.delete(key);
    if(!until || until<=Date.now())return send(410,{error:'打开链接已过期，可从 Codex 聊天重新打开'});
    res.writeHead(302,{'Location':'/#'+secret,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    return res.end();
  }
  const assets={'/':['panel.html','text/html; charset=utf-8'],'/panel.css':['panel.css','text/css'],'/panel.js':['panel.js','text/javascript']};
  for(const role of ['queen','scout','builder','verifier','scribe','worker','meadow'])assets['/art/'+role+'.png']=['art/'+role+'.png','image/png'];
  assets['/mentions.js']=['mentions.cjs','text/javascript'];
  assets['/flight.js']=['flight.js','text/javascript'];
  assets['/hive.js']=['hive.js','text/javascript'];
  assets['/flight.json']=['art/flight.json','application/json; charset=utf-8'];
  if(req.method==='GET' && Object.hasOwn(assets,req.url)){
    const [file,type]=assets[req.url];return send(200,fs.readFileSync(path.join(assetDir,file)),type);
  }
  if(req.headers.authorization!=='Bearer '+secret)return send(401,{error:'请通过启动器重新打开此面板'});
  if(req.url==='/ticket' && req.method==='GET'){
    for(const [key,until] of tickets)if(until<=Date.now())tickets.delete(key);
    const ticket=randomBytes(24).toString('hex');tickets.set(ticket,Date.now()+90000);
    return send(200,{url:'http://'+host+'/open/'+ticket,watch:'http://'+host+'/watch/'+viewKey});
  }
  if(req.url==='/state' && req.method==='GET')return send(200,state);
  if(req.url!=='/action'||req.method!=='POST')return send(404,{error:'无此操作'});
  try{
    const chunks=[];let size=0;
    for await(const b of req){size+=b.length;if(size>192000)throw Error('请求过长');chunks.push(b);}
    const action=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(action.op==='close'){
      send(200,{ok:true});setImmediate(shutdown);return;
    }
    const result=await swarm.action(action);flush();send(200,result??{ok:true});
  }catch(e){send(400,{error:e.message});}
});
function shutdown(){
  if(closed)return;closed=true;clearInterval(stallTimer);
  const pending=swarm.all().some(t=>['queued','starting','running','stopping'].includes(t.status)) ||
    state.messages.some(m=>['queued','delivering'].includes(m.status));
  if(pending){state.pausedBeforeClose??=state.paused;state.paused=true;}
  else swarm.thawIdle();
  swarm.mailroom.disconnect('服务关闭，本次通信已停止');
  for(const t of swarm.all())if(['starting','running','stopping'].includes(t.status)){t.status='stopped';t.stalled=false;swarm.log(t,'面板关闭','stopped');}
  swarm.stopPending();
  flush();fs.rmSync(path.join(dir,'session.json'),{force:true});
  api.process.kill();server.close();setTimeout(()=>process.exit(),250);
}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
server.listen(0,'127.0.0.1',async()=>{
  // CLI status reads state.json as soon as the launcher sees session.json.
  flush();
  atomic('session.json',{url:'http://127.0.0.1:'+server.address().port,token:secret,pid:process.pid});
  try{
    state.models=await api.initialize();
    if(!state.models.length)throw Error('Codex 没有返回可用模型');
    if(!state.goal)state.queenSettings=swarm.queenSettings();
    state.connection='ready';swarm.thawIdle();swarm.changed();
    if(state.initialGoal && !state.goal){
      const goal=state.initialGoal;delete state.initialGoal;await swarm.begin(goal);
    }
    swarm.tick();
  }catch(e){state.connection=e.message;swarm.changed();}
});
