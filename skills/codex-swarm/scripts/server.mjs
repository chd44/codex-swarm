import {coreId,identity,matchesRuntime} from './core-identity.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Panel} from './panel-session.mjs';
import {storageRequest} from './storage.mjs';
import {atomic,checkOwner,diagnose,key,lock,hasPendingWork,owns,read,registration,usageHistory} from './run-state.mjs';

// Match both the engine build and the transport before attaching. Keep /handoff compatible.
const {version,panelProtocol:protocol,engineBuild=1}=createRequire(import.meta.url)('../package.json');
// Direct invocation with a run directory retains the standalone entry point.
const shared=process.argv[2]==='--shared';
const home=shared?fs.realpathSync(process.argv[3]):null;
const hubLock=shared?lock(home,'hub'):null;
const previous=shared?checkOwner(home,'hub.json'):null;
const admin=key();
const panels=new Map(),credentials=new Map(),tickets=new Map();
const assetDir=path.dirname(fileURLToPath(import.meta.url));
const assets={'/':['panel.html','text/html; charset=utf-8'],'/panel.css':['panel.css','text/css'],'/panel.js':['panel.js','text/javascript'],
  '/storage-ui.js':['storage-ui.js','text/javascript'],'/storage.css':['storage.css','text/css'],
  '/retry.js':['retry.js','text/javascript'],
  '/review-state.js':['review-state.js','text/javascript'],
  '/mentions.js':['mentions.cjs','text/javascript'],'/flight.js':['flight.js','text/javascript'],
  '/hive.js':['hive.js','text/javascript'],'/flight.json':['art/flight.json','application/json; charset=utf-8']};
for(const role of ['queen','scout','builder','verifier','scribe','worker','meadow'])assets['/art/'+role+'.png']=['art/'+role+'.png','image/png'];
const server=http.createServer();
let stopping=false,emptyTimer;
server.listen(0,'127.0.0.1');
await once(server,'listening');
const host='127.0.0.1:'+server.address().port,url='http://'+host;

function attach({run,thread,path:searchPath,browse=false}){
  if(stopping)throw Error('看板服务正在关闭');
  const dir=fs.realpathSync(run);
  if(panels.has(dir))throw Error('运行目录已有人管理，未替换原面板');
  const panel=new Panel(dir,url,shared,{thread,path:searchPath,browse});
  clearTimeout(emptyTimer);
  panels.set(dir,panel);
  credentials.set(panel.token,panel);credentials.set(panel.view,panel);
}
function detach(panel){
  if(panel.detaching)return panel.detaching;
  credentials.delete(panel.token);credentials.delete(panel.view);
  for(const [id,ticket] of tickets)if(ticket.panel===panel)tickets.delete(id);
  panel.detaching=panel.close().catch(()=>console.error('未能移除面板登记')).finally(()=>{
    panels.delete(panel.dir);
    if(!panels.size&&!stopping)emptyTimer=setTimeout(shutdown,shared?750:0);
  });
  return panel.detaching;
}
async function shutdown(){
  if(stopping)return;
  stopping=true;clearTimeout(emptyTimer);
  if(shared&&owns(home,admin,'hub.json'))fs.rmSync(path.join(home,'hub.json'),{force:true});
  server.close();
  await Promise.all([...panels.values()].map(detach));
  server.closeAllConnections?.();
  if(shared)fs.closeSync(hubLock);
}
const sweep=setInterval(()=>{
  for(const [id,ticket] of tickets)if(ticket.until<=Date.now())tickets.delete(id);
  for(const panel of panels.values()){
    if(panel.closed)continue;
    try{if(panel.expired())void detach(panel);}
    catch{ /* An unreadable run is not evidence that its work has finished. */ }
  }
},500);
sweep.unref();

async function body(req){
  const chunks=[];let size=0;
  for await(const b of req){size+=b.length;if(size>192000)throw Error('请求过长');chunks.push(b);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
server.on('request',async(req,res)=>{
  const send=(code,data,type='application/json')=>{
    res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
    res.end(type.startsWith('application/json')&&!Buffer.isBuffer(data)?JSON.stringify(data):data);
  };
  const redirect=(panel,token)=>{
    if(panel.closed||!panel.owns())return send(410,{error:'链接已失效，请重开本次运行'});
    panel.touch();
    // The path is only a browser storage slot. It grants no authority.
    res.writeHead(302,{'Location':'/panel/'+key(16)+'#'+token,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    res.end();
  };
  try{
    if(stopping)return send(503,{error:'面板正在关闭'});
    if(req.headers.host!==host || (req.headers.origin&&req.headers.origin!==url))return send(403,{error:'来源不匹配'});
    const token=req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1];
    if(req.method==='POST'&&['/attach','/handoff'].includes(req.url)){
      if(!shared||token!==admin||!owns(home,admin,'hub.json'))return send(401,{error:'仅限本机启动器'});
      const context=await body(req);
      if(req.url==='/attach'){
        // A pre-protocol 1.6.0 launcher omits the field.
        if((context.protocol??1)!==protocol)return send(409,{error:'看板接口版本不兼容'});
        if(!matchesRuntime(context))return send(409,{error:'启动器和执行引擎版本不一致，未派工'});
        attach(context);
        return send(200,{ok:true});
      }
      if(stopping)return send(200,{status:'closing'});
      if(!Number.isSafeInteger(context.protocol)||context.protocol<=protocol)
        return send(409,{error:'只有较新的看板接口可以请求交接'});
      // The check and shutdown are synchronous up to the first await in
      // shutdown. A concurrent action either already has a runner or sees a
      // closed panel. Idle panels close without rewriting their history.
      if([...panels.values()].some(panel=>panel.runner||panel.detaching||
          !panel.owns()||hasPendingWork(read(panel.dir))))
        return send(200,{status:'busy'});
      send(200,{status:'closing'});
      await shutdown();
      return;
    }
    if(req.method==='GET'){
      if(req.url.startsWith('/watch/')){
        const view='view-'+req.url.slice(7),panel=credentials.get(view);
        if(panel)return redirect(panel,view);
        return send(410,{error:'观看链接已失效'});
      }
      if(req.url.startsWith('/open/')){
        const id=req.url.slice(6),ticket=tickets.get(id);
        tickets.delete(id);
        if(!ticket||ticket.until<=Date.now())return send(410,{error:'打开链接已过期，可从 Codex 聊天重新打开'});
        return redirect(ticket.panel,ticket.panel.token);
      }
      const asset=/^\/panel\/[a-f0-9]{32}$/.test(req.url)?'/':req.url;
      if(Object.hasOwn(assets,asset)){
        const [file,type]=assets[asset];return send(200,fs.readFileSync(path.join(assetDir,file)),type);
      }
    }
    // A manager can select local storage rows by ID only within this panel's
    // own workspace. A viewer can never enumerate other runs.
    const panel=credentials.get(token);
    const stateRequest=req.url==='/state'&&req.method==='GET';
    const diagnosticRequest=req.url==='/diagnostics'&&req.method==='GET';
    if(!panel||(token===panel.view&&!stateRequest&&!diagnosticRequest))return send(401,{error:'请通过启动器重新打开此面板'});
    if(!panel.owns())return send(409,{error:'面板登记已变化，请从原运行目录重开'});
    // Unlike opening the panel, observing its lifetime must not extend it.
    if(diagnosticRequest){
      const panelCount=[...panels.values()].filter(p=>!p.closed).length;
      const diagnostics=diagnose(panel.state(),{shared,panelCount,local:panel.runner?.local});
      return send(200,{diagnostics,runDir:token===panel.token?panel.dir:undefined});
    }
    panel.touch();
    if(req.url==='/storage'&&req.method==='POST')
      return send(200,await storageRequest(panel,await body(req)));
    if(req.url==='/usage-history'&&req.method==='GET')return send(200,await usageHistory(panel.cwd,panel.dir));
    if(stateRequest){
      const viewOnly=token===panel.view||panel.historyOnly,validator=panel.validator(viewOnly);
      res.setHeader('ETag',validator);
      if(req.headers['if-none-match']===validator)return send(304,null);
      return send(200,{...panel.state(),approvals:viewOnly?[]:panel.runner?.approvals||[],viewOnly,diagnostics:1,storage:!viewOnly});
    }
    if(req.url==='/ticket'&&req.method==='GET'){
      const ticket=key(24);tickets.set(ticket,{panel,until:Date.now()+90000});
      return send(200,{url:url+'/open/'+ticket,watch:url+'/watch/'+panel.view.slice(5)});
    }
    if(req.url!=='/action'||req.method!=='POST')return send(404,{error:'无此操作'});
    const action=await body(req);
    if(action.op==='close'){
      await detach(panel);
      return send(200,{ok:true});
    }
    if(action.op==='command_decision'&&!panel.runner?.approvals?.some(c=>c.key===action.key))
      throw Error('申请已失效，请刷新核对');
    send(200,await panel.action(action));
  }catch(e){send(400,{error:e.message});}
});
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
if(shared){
  if(JSON.stringify(registration(home,'hub.json'))!==JSON.stringify(previous))throw Error('共享服务登记已变化');
  atomic(home,'hub.json',{url,pid:process.pid,token:admin,protocol,version,engineBuild,coreId,channel:identity.channel});
  emptyTimer=setTimeout(shutdown,15000);
}else{
  attach({run:process.argv[2],thread:process.env.CODEX_THREAD_ID,path:process.env.PATH});
}
