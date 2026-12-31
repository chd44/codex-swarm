// Read-only stdio viewer. Windows uses a fixed ACL reader from this release.
// No shell, HTTP listener or workspace code.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {publicView} from './engine.mjs';
import {identity,matchesRuntime} from './core-identity.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const local=name=>fs.readFileSync(new URL(name,import.meta.url),'utf8');
const picture=name=>'data:image/png;base64,'+fs.readFileSync(new URL('art/'+name+'.png',import.meta.url)).toString('base64');
// Permanent v1 addresses. Existing .swarmboard associations include the full URI.
const uri='ui://codex-swarm/board-3-1-3.html';
const resource={uri,name:'hive',title:'Swarm · 蜂巢',mimeType:'text/html;profile=mcp-app'};
const fileUri='ui://codex-swarm/link-3-1-3.html';
const pages=new Map([[uri,false],[fileUri,true],
  ['ui://codex-swarm/board-3-1-0.html',false],
  ['ui://codex-swarm/board-3-1-1.html',false],
  ['ui://codex-swarm/board-3-1-2.html',false],
  ['ui://codex-swarm/link-3-1-2.html',true]]);
const fileResource={...resource,uri:fileUri,name:'linked-hive'};
const boardName=/^Swarm-([0-9]{8}-[0-9]{6}-[a-f0-9]{6})\.swarmboard$/;
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const schema=properties=>({type:'object',properties,additionalProperties:false});
const tools=[
  {name:'open_hive',title:resource.title,annotations,
   description:'Open this chat’s read-only Swarm board after an authorized plan or on request. Use {} for the latest run, or run for one specific saved board. Never creates or runs a plan.',
   inputSchema:schema({run:{type:'string',pattern:'^[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$',description:'Optional saved run ID in this chat. Never a path.'},folder:{type:'string',maxLength:1024,description:'Optional project-relative subfolder only.'}}),
   _meta:{ui:{resourceUri:uri,visibility:['app','model']},'openai/ui':{entrypoints:[{type:'thread'}],preferredModelDisplayMode:'fullscreen'}}},
  {name:'read_hive',title:'同步蜂巢',annotations,description:'Board-only refresh for the bound coordinator.',
   inputSchema:schema({mount:{type:'string'},key:{type:'string'},board:{type:'string'},seen:{type:'integer',minimum:0},expanded:{type:'boolean'}}),
   _meta:{ui:{visibility:['app']}}},
  {name:'view_board',title:resource.title,annotations,description:'Open a local Swarm task link in its original chat.',
   inputSchema:{...schema({file:{...schema({name:{type:'string'},resourceUri:{type:'string'}}),required:['name','resourceUri']}}),required:['file']},
   _meta:{ui:{resourceUri:fileUri,visibility:['app']},'openai/ui':{entrypoints:[{type:'file',extensions:['.swarmboard']}]}}}
];
const bundles=new Map();
export function bundle(linked=false){
  if(bundles.has(linked))return bundles.get(linked);
  const page=assemble(linked,null);
  bundles.set(linked,page);
  return page;
}
function assemble(linked,archive){
  const art=Object.fromEntries(['worker','scout','queen','builder','scribe','verifier','meadow'].map(k=>[k,picture(k)]));
  const css=local('panel.css').replaceAll("url('/art/meadow.png')","var(--hive-meadow)");
  // Do not flash the dashboard while waiting for the host to choose a mode.
  // This rule is bundled only in the plugin; the browser viewer is independent.
  const panelOnly=archive?'':'html:not([data-hive-open]){background:transparent!important;height:0!important;overflow:hidden!important}html:not([data-hive-open]) body{display:none!important}';
  const scripts=[...(archive?[]:['sidebar-client.js']),'mentions.cjs','retry.js','review-view.js','flight.js','hive.js','panel.js'];
  // Only fixed release assets enter markup. Runtime text is passed separately as data.
  const body=scripts.map(name=>'<script>'+local(name).replaceAll(/<\/script/gi,'<\\/script')+'</script>').join('\n');
  const bundled=local('panel.html').replace('<html ', '<html data-swarm-release="'+identity.version+'" ').replace(/<link rel="stylesheet"[^>]+>(?:<script defer [^>]+><\/script>)+/,()=>'<style>'+css+panelOnly+'</style>')
    .replace('</body>',()=>'<script>'+(linked?'window.swarmFile=true;':'')+'window.swarmArt='+JSON.stringify(art)+'</script>'+body+'</body>');
  if(!archive)return bundled;
  // User text is JSON only. No controller, host messages, tokens or connections.
  const data=JSON.stringify(archive).replaceAll('<','\\u003c');
  const policy="default-src 'none'; connect-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  return bundled.replace('<head>',()=>'<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">')
    .replace('<title>Swarm · 蜂巢工作台</title>','<title>蜂巢 · 离线回放</title>')
    .replace('<body>',()=>'<body><script type="application/json" id="saved-view">'+data+'</script>');
}
function guard(ok){if(!ok)throw new Error('Unbound panel');}
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const windows=process.platform==='win32';
const hostPython=process.env.SWARM_HOST_PYTHON;
const helper=fileURLToPath(new URL('./host_files.py',import.meta.url));
function windowsRead(op,name,limit=0){
  // The interpreter comes from the installed launcher, never from a viewer request.
  guard(hostPython&&path.isAbsolute(hostPython)&&/\.exe$/i.test(hostPython));
  const r=spawnSync(hostPython,['-IBS',helper],{
    input:JSON.stringify({op,path:name,limit}),maxBuffer:Math.max(65536,limit+1),
    timeout:15000,windowsHide:true,cwd:path.dirname(helper)
  });
  guard(!r.error&&r.status===0&&r.stdout.length<=limit);
  return r.stdout.toString('utf8');
}
function file(name,limit){
  if(windows)return windowsRead('read',name,limit);
  const fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const st=fs.fstatSync(fd);
    guard(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&st.size<=limit&&!(st.mode&0o077));
    return fs.readFileSync(fd,'utf8');
  }finally{fs.closeSync(fd)}
}
function dir(p){
  if(windows)return windowsRead('dir',p);
  guard(fs.realpathSync(p)===p);
  const st=fs.statSync(p);
  guard(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077));
}
// Accept the same relative form from every host. Reject Windows drive-relative
// paths, alternate streams and ambiguous trailing characters before resolving.
function projectFolder(cwd,folder){
  if(typeof folder!=='string'||folder.length>1024||/[\\:\0]/.test(folder)||
     path.isAbsolute(folder)||folder.split('/').some(x=>x!=='.'&&/[. ]$/.test(x)))return;
  const root=path.resolve(cwd,folder), relative=path.relative(cwd,root);
  if(path.isAbsolute(relative)||relative.split(path.sep).includes('..'))return;
  return root;
}
function snapshot(root,thread,id,cores){
  const base=path.join(root,'work','codex-swarm',identity.channel==='test'?'.test':'.native');
  if(!id){
    const link=path.join(base,'.chat-'+hash(thread));
    if(!fs.existsSync(link))return null;
    id=file(link,80);
  }
  guard(fs.realpathSync(base)===base);
  guard(/^[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$/.test(id));
  const run=path.join(base,id);
  dir(run);
  const s=JSON.parse(file(path.join(run,'state.json'),64*1024*1024)).state;
  guard(s.native===3&&s.owner===thread&&s.cwd===root&&s.runDir===run);
  // Display-only compatibility. Never load a prior engine for mutation.
  const previousCore=new Map([
    ['3.5.8','0c02c1d5d28eb86e870db1ef83111d267f319e1ec2389abed4d5cdfdaefee67a'],
    ['3.5.7','93225b58b644d8edca20c2ec2e8b195a5ebcb4dfca8a2962400294b4d3ae25a7'],
    ['3.5.6','da744b0af76f1114a3003e55abb67a420373bf1a627bf67a816c40f02d34dd82'],
    ['3.5.5','88460b94e3256e492f354be8d25f72c42c28b01efe41385a2caf498fd4635001'],
    ['3.5.4','fbddaca19076b091b77606dac0cda3265d0662228f0090f1e08a167de5b069ed'],
    ['3.5.3','380db5ff4e1aba930aea4efce897a55df3d42e8123e2981fe9b3789726c1a2b2'],
    ['3.5.2','d1631b0f7f2104b220a4de7a10c08655d5f6e4cab64f35571f9083ee3c03d2ca'],
    ['3.5.1','0334737e8508d2382944166196c8bc9ff29a4e37c475dcaea4c9ac37a5d5b663'],
    ['3.5.0','5d47b9dfac1960f4b282203809ac8ce2a514fb3c1fb1586e4fed4073fed549f3'],
    ['3.4.0','43ae5772775d816400bccbeeb6a1a06236fdb8ec91ef9ad8491c63b463c6bcbd'],
    ['3.3.0','24c96caa7ed75df7eeff608a27b1357900134b1c16c2cb2324f9421d58ae10dd'],
    ['3.2.1','e5fd1963777e100a5eeb6f3ae80e96d1c2848a47324c135354433531b52f5594'],
    ['3.2.0','9fc6e9cc67db81de6507cfe939f38f1a6a578ed8644e8943c6b06693492873e9'],
    ['3.1.3','f5a54669763be6a7d26f019f3e0311795dfa8b009d363a342b124306319fc9f1'],
    ['3.1.0','e162b0ab35a847f857379c12125a4d5936be57b0b149555045eaf397dd7cdf11'],
    ['3.1.1','1b270b920f50641c75c12a7ee0be6677fd5415e9451445fe9ed9d776032d67ff'],
    ['3.1.2','0b388bc4259210e284c1d486fbbf515cd8e62c7305d3258648b9b4d1704eeabb'],
    ...cores
  ]);
  // The earlier local 3.5.3 candidate and the published tag have different bytes.
  // A registry binding is exclusive. Accept either pinned build only when unbound.
  const published353=s.swarmVersion==='3.5.3'&&!cores.has('3.5.3')&&
    s.runtime?.coreId==='d4da5ef1a03eaba443dfafba98a0f13a1254e6b8f1e273d78a8bee6e3466f5b3';
  const previous=s.swarmVersion!==identity.version&&previousCore.has(s.swarmVersion)&&s.runtime?.version===s.swarmVersion&&s.runtime.channel==='release'&&
    s.runtime.protocol===3&&s.runtime.engineBuild===6&&/^[0-9a-f]{64}$/.test(s.runtime.coreId)&&
    (s.runtime.coreId===previousCore.get(s.swarmVersion)||published353);
  if(!previous&&(!matchesRuntime(s.runtime)||s.swarmVersion!==identity.version))return {old:true};
  guard(Number.isSafeInteger(s.version)&&s.version>=1&&s.viewOnly===true);
  return {run,key:hash(thread+'\0'+run).slice(0,24),state:s};
}
// Never interpret the marker as a command, URL or path. The host supplies file context.
function linkedSnapshot(cwd,thread,board,hostPath,cores){
  guard(typeof board==='string'&&board.length<100);
  const name=board||(typeof hostPath==='string'&&path.basename(hostPath));
  const id=boardName.exec(name)?.[1];
  guard(id&&name==='Swarm-'+id+'.swarmboard');
  const root=hostPath===undefined?cwd:path.resolve(hostPath,'../../../../..');
  const relative=path.relative(cwd,root);
  guard(!relative.split(path.sep).includes('..')&&!path.isAbsolute(relative));
  const run=path.join(root,'work','codex-swarm',identity.channel==='test'?'.test':'.native',id);
  const marker=path.join(run,name);
  guard(hostPath===undefined||marker===hostPath);
  dir(run);
  guard(file(marker,512)==='Swarm 3.1 · '+id+'\n请在原聊天用「Swarm · 蜂巢」打开此文件。若只看到文字，请在原聊天发送「重新打开蜂巢看板」。\n');
  return snapshot(root,thread,id,cores);
}
// The CLI has its own owner check. Re-read with the same restrictions as a file click.
export function replayPage(root,thread,id,version,cores=new Map()){
  guard(typeof thread==='string'&&thread.length>0);
  const snap=linkedSnapshot(root,thread,'Swarm-'+id+'.swarmboard',undefined,cores);
  const s=snap.state;
  guard(s&&s.version===version&&s.tasks.length&&s.tasks.every(t=>['done','failed','stopped'].includes(t.status)));
  return assemble(false,publicView(s));
}
// Only write an observation receipt. Never mutate the run, worker lifecycle or authorization state.
export function replaceReceipt(temp,dest,rename=fs.renameSync,onWindows=windows){
  for(let attempt=0;;attempt++){
    try{return rename(temp,dest)}
    catch(e){
      if(!onWindows||attempt>=5||!['EBUSY','EPERM','EACCES'].includes(e.code))throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**attempt);
    }
  }
}
function acknowledge(run,stats,expanded,linked){
  dir(run);
  const dest=path.join(run,linked?'.board-link.json':'.sidebar.json'),temp=dest+'.'+randomUUID();
  let last;
  try{last=JSON.parse(file(dest,4095));}catch{}
  const valid=Number.isSafeInteger(last?.first)&&last.first>0&&Number.isSafeInteger(last.rendered)&&
    last.first<=last.rendered&&
    Number.isSafeInteger(last.updates)&&last.updates>0&&last.updates<Number.MAX_SAFE_INTEGER;
  if(valid&&last.rendered>stats.rendered)return;
  const receipt={...stats,first:valid?last.first:stats.rendered,updates:valid?last.updates+Number(last.rendered!==stats.rendered):1,expanded,at:Date.now()};
  fs.writeFileSync(temp,JSON.stringify(receipt),{flag:'wx',mode:0o600});
  try{replaceReceipt(temp,dest)}finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}
}
const result=(data,label='蜂巢状态')=>({content:[{type:'text',text:label}],structuredContent:data});
const unavailable=()=>result({status:'unavailable'},'未能核对当前聊天的任务。');
export function server(cwd=process.cwd(),{cores=new Map(),folders=new Map()}={}){
  const sent=new Map(), selections=new Map();
  return (method,p={})=>{
    if(!plain(p))throw {code:-32602,message:'Invalid params'};
    switch(method){
      case 'initialize':return {protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(p.protocolVersion)?p.protocolVersion:'2025-11-25',
        capabilities:{tools:{},resources:{}},serverInfo:{name:'swarm_sidebar',version:identity.version,title:resource.title}};
      case 'ping':return {};
      case 'tools/list':return {tools};
      case 'resources/list':return {resources:[resource,fileResource]};
      case 'resources/templates/list':return {resourceTemplates:[]};
      case 'prompts/list':return {prompts:[]};
      case 'resources/read':
        if(!pages.has(p.uri))break;
        return {contents:[{uri:p.uri,mimeType:resource.mimeType,text:bundle(pages.get(p.uri)),_meta:{ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}},
          'openai/ui':{availableDisplayModes:['fullscreen'],preferredDisplayMode:'fullscreen'}}}]};
      case 'tools/call':{
        const {name,arguments:a={}}=p,thread=p._meta?.threadId;
        if(!plain(a))break;
        const owner=typeof thread==='string'&&/^[a-f0-9-]{36}$/.test(thread);
        if(name==='view_board'){
          if(!plain(a.file)||typeof a.file.name!=='string'||!boardName.test(a.file.name)||
             typeof a.file.resourceUri!=='string'||!a.file.resourceUri.trim())break;
          return {...result({status:'requested'},'Swarm · 打开蜂巢看板'),_meta:{ui:{resourceUri:fileUri}}};
        }
        if(name==='open_hive'){
          const folder=a.folder??'',id=a.run;
          const root=projectFolder(cwd,folder);
          if(!root||Object.keys(a).some(k=>!['folder','run'].includes(k)))break;
          if(id!==undefined&&(typeof id!=='string'||!/^[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$/.test(id)))break;
          if(id!==undefined){
            if(!owner)return unavailable();
            try{
              const selected=linkedSnapshot(root,thread,'Swarm-'+id+'.swarmboard',undefined,cores);
              if(selected.old)return result({status:'legacy'});
            }catch{return unavailable()}
          }
          if(owner){
            folders.delete(thread);
            if(folders.size>=128){
              const oldest=folders.keys().next().value;
              folders.delete(oldest);selections.delete(oldest);
            }
            folders.set(thread,root);
            selections.delete(thread);
            if(id){
              if(selections.size>=128)selections.delete(selections.keys().next().value);
              selections.set(thread,id);
            }
          }
          return {...result({status:'requested'},'Swarm · 蜂巢工作台'),_meta:{ui:{resourceUri:uri}}};
        }
        if(name!=='read_hive'||Object.keys(a).some(k=>!['mount','key','seen','expanded','board'].includes(k))||
           typeof a.mount!=='string'||!/^[a-f0-9]{24}$/.test(a.mount)||
           !Number.isSafeInteger(a.seen)||a.seen<0||typeof a.expanded!=='boolean'||typeof a.key!=='string'||a.key.length>24)break;
        if(!owner)return unavailable();
        try{
          const hostPath=p._meta?.['openai/resource']?.path;
          const linked=Object.hasOwn(a,'board')||hostPath!==undefined;
          const mount=JSON.stringify([thread,linked,a.mount]),prior=sent.get(mount);
          // A later open must not redirect an already mounted panel. File opens
          // continue to validate the host-provided path on every read.
          const target=prior?.target??{root:folders.get(thread)??cwd,id:selections.get(thread)};
          const snap=linked?linkedSnapshot(cwd,thread,a.board??'',hostPath,cores):
            target.id?linkedSnapshot(target.root,thread,'Swarm-'+target.id+'.swarmboard',undefined,cores):
              snapshot(target.root,thread,undefined,cores);
          if(!snap)return result({status:'empty'});
          if(snap.old)return result({status:'legacy'});
          const {run,key,state:s}=snap;
          if(a.key&&a.key!==key)return result({status:'replaced'});
          if(prior&&prior.key===key&&a.key===key&&a.seen===prior.stats.rendered&&a.seen<=s.version){
            if(!prior.acked||prior.expanded!==a.expanded||Date.now()-prior.acked>30000){
              acknowledge(run,prior.stats,a.expanded,linked);prior.acked=Date.now();prior.expanded=a.expanded;
            }
            if(a.seen===s.version)return result({status:'same',key});
          }
          const view=publicView(s);
          const stats={rendered:view.version,total:view.tasks.length,done:view.tasks.filter(t=>t.status==='done').length,
            accepted:view.tasks.filter(t=>['passed','applied'].includes(t.acceptance?.stage)).length};
          if(sent.size>=64&&!sent.has(mount))sent.delete(sent.keys().next().value);
          sent.set(mount,{key,stats,target});
          return result({status:'ready',key,view,viewerVersion:identity.version});
        }catch{return unavailable()}
      }
      default:throw {code:-32601,message:'Unknown method'};
    }
    throw {code:-32602,message:'Invalid request'};
  };
}
if(process.argv[1]&&fs.existsSync(process.argv[1])&&fileURLToPath(import.meta.url)===fs.realpathSync(process.argv[1])){
  const handle=server();
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let id=null,response;
    try{
      let req;
      try{req=JSON.parse(line)}catch{throw {code:-32700,message:'Parse error'}}
      if(!plain(req)||req.jsonrpc!=='2.0'||typeof req.method!=='string')throw {code:-32600,message:'Invalid request'};
      if(!Object.hasOwn(req,'id'))continue;
      id=req.id;response={result:handle(req.method,req.params)};
    }catch(e){response={error:Number.isInteger(e.code)?e:{code:-32603,message:'Internal error'}}}
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...response})+'\n');
  }
}
