// Permanent, local stdio entry point. Only the installer changes the active symlink.
// No model, URL, tool argument or task record can select code to import.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {Script} from 'node:vm';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const base=path.resolve(here,'../..');
const link=path.resolve(base,'../../../.agents/skills/codex-swarm');
const registry=path.join(base,'sidebar-v1.json');
const windows=process.platform==='win32';
// Shared across viewer upgrades, including older versions of server().
class Folders extends Map{
  set(thread,root){
    this.delete(thread);
    if(this.size>=128)this.delete(this.keys().next().value);
    return super.set(thread,root);
  }
}
const folders=new Folders(), mounts=new Map();
const hash=b=>createHash('sha256').update(b).digest('hex');
function check(ok){if(!ok)throw Error('Unverified Swarm viewer')}
const args=process.argv.slice(2);
let hostPython;
if(windows){
  const [flag,python]=args.splice(0,2);
  check(flag==='--host-python' && python && path.isAbsolute(python) && /\.exe$/i.test(python));
  hostPython=fs.realpathSync(python);
  check(fs.statSync(hostPython).isFile());
  process.env.SWARM_HOST_PYTHON=hostPython;
}
check(!args.length || (args.length===1 && args[0]==='--probe'));
function owned(file){
  if(windows){
    const limit=16*1024*1024;
    const result=spawnSync(hostPython,['-IBS',path.join(here,'host_files.py')],{
      input:JSON.stringify({op:'trusted',path:file,limit}),
      cwd:here,windowsHide:true,timeout:5000,maxBuffer:limit
    });
    check(result.status===0 && !result.error);
    return result.stdout;
  }
  const st=fs.lstatSync(file);
  check(st.uid===process.getuid() && !(st.mode&0o022) && st.isFile() && st.nlink===1 &&
        fs.realpathSync(file)===file);
  return fs.readFileSync(file);
}
function activeEntry(){
  if(!windows)return fs.readlinkSync(link);
  check(fs.lstatSync(link).isSymbolicLink());
  return fs.realpathSync(link);
}
function checkHost(handle,version){
  const tools=handle('tools/list').tools;
  check(tools.length===3 && tools.find(t=>t.name==='read_hive')?._meta.ui.visibility.join()==='app');
  for(const [name,kind] of [['open_hive','board'],['view_board','link']]){
    const tool=tools.find(t=>t.name===name),uri='ui://codex-swarm/'+kind+'-3-1-3.html';
    check(tool._meta.ui.resourceUri===uri && tool.annotations.readOnlyHint===true);
    const resource=handle('resources/read',{uri}).contents[0];
    // Compile without executing. An invalid bundle must not become the default.
    for(const [,body] of resource.text.matchAll(/<script>([\s\S]*?)<\/script>/g))new Script(body);
    check(resource.uri===uri && resource.text.includes('data-swarm-release="'+version+'"') &&
          resource.text.includes('window.swarmBridge=') && resource.text.includes('id="stage"') &&
          resource.text.includes('window.swarmFile=true')===(kind==='link'));
  }
}
async function load(dir,version,cores){
  const scripts=path.join(dir,'entry/codex-swarm/scripts');
  const url=name=>pathToFileURL(path.join(scripts,name));
  const {identity}=await import(url('core-identity.mjs'));
  check(identity.version===version && identity.channel==='release' && identity.protocol===3 &&
        identity.engineBuild===6 && /^[a-f0-9]{64}$/.test(identity.coreId));
  const {server}=await import(url('sidebar.mjs'));
  const handle=server(process.cwd(),{folders,cores});
  checkHost(handle,version);
  return {handle,identity};
}
async function activate(entry){
  const version=path.basename(path.resolve(entry,'../..')).slice(1);
  check(/^3\.\d+\.\d+$/.test(version));
  const root=path.join(base,'releases','v'+version);
  check(entry===path.join(root,'entry/codex-swarm') && fs.realpathSync(entry)===entry);
  const index=JSON.parse(owned(registry));
  check(index.format===1);
  const record=index.releases[version];
  const buf=owned(path.join(root,'manifest.json'));
  check(record && hash(buf)===record.digest);
  const manifest=JSON.parse(buf);
  check(manifest.bridge===1 && manifest.files['entry/codex-swarm/scripts/sidebar.mjs']);
  for(const [file,digest] of Object.entries(manifest.files)){
    const full=path.resolve(root,file);
    check(full.startsWith(root+path.sep) && hash(owned(full))===digest);
  }
  const cores=new Map();
  for(const [id,{runtime:r}] of Object.entries(index.releases)){
    if(r.version===id && r.protocol===3 && r.engineBuild===6 && r.channel==='release')cores.set(id,r.coreId);
  }
  const viewer=await load(root,version,cores);
  check(viewer.identity.coreId===record.runtime.coreId);
  return {entry,...viewer};
}
let active,failed;
async function serve(method,params={}){
  if(!params||typeof params!=='object'||Array.isArray(params))throw {code:-32602,message:'Invalid params'};
  // An open panel retains its own receipt history. A new mount checks the
  // installed version even if the host has cached a resource or tool list.
  const a=params.arguments,meta=params._meta;
  const read=method==='tools/call' && params.name==='read_hive' && typeof a?.mount==='string';
  const mount=read && JSON.stringify([meta?.threadId,meta?.['openai/resource']?.path,a.board,a.mount]);
  if(read && mounts.has(mount))return mounts.get(mount)(method,params);
  let entry;
  try{
    entry=activeEntry();
    if(entry!==active?.entry){
      const next=await activate(entry);
      check(activeEntry()===entry);
      active=next;failed=undefined;
    }
  }catch(error){
    if(!active || (!entry && error.code==='ENOENT'))throw Error('No valid Swarm viewer');
    const rejected=entry??null;
    if(failed!==rejected)console.error('Swarm: update rejected. Keeping verified viewer '+active.identity.version);
    failed=rejected;
  }
  const result=active.handle(method,params);
  if(read && result.structuredContent?.status==='ready'){
    if(mounts.size>=128)mounts.delete(mounts.keys().next().value);
    mounts.set(mount,active.handle);
  }
  return result;
}
if(args[0]==='--probe'){
  const v=path.basename(here).slice(1);
  const probe=await load(here,v,new Map());
  console.log(JSON.stringify(probe.identity));
}else{
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let id=null,reply;
    try{
      let req;
      try{req=JSON.parse(line)}catch{throw {code:-32700,message:'Parse error'}}
      if(req?.jsonrpc!=='2.0'||typeof req.method!=='string')throw {code:-32600,message:'Invalid request'};
      if(!Object.hasOwn(req,'id'))continue;
      id=req.id;reply={result:await serve(req.method,req.params)};
    }catch(e){
      reply={error:Number.isInteger(e.code)?e:{code:-32603,message:'Swarm viewer unavailable. Check the active installation.'}};
    }
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...reply})+'\n');
  }
}
