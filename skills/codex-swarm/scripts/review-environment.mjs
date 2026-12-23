import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';

export function requirements(t,independent){
  // Blind reviewers never receive the fixed suite or its requirements.
  const text=[t.instruction,...(t.snapshot?.required||[])].join('\n');
  const needs=new Set(t.phase==='regression'?independent?.requires:[]);
  if(/\b(?:playwright\s+test|chrome(?:ium)?\s+--headless|chromium\.launch)\b|浏览器实操/i.test(text))needs.add('browser');
  if(/\b(?:listen\s*\(|http\.server\b|preview-server\.mjs|localhost:\d+|127\.0\.0\.1:\d+)|监听端口|启动本地服务/i.test(text))needs.add('loopback');
  return [...needs];
}

// Fixed probe only. Never evaluate project commands or import project packages here.
const probe=String.raw`
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const [tmp,guard,flags]=process.argv.slice(1);
function fail(msg){console.error(msg);process.exit(1)}
try{
  if(os.tmpdir()!==tmp)fail('临时目录未生效');
  const dir=fs.mkdtempSync(path.join(tmp,'probe-'));
  fs.writeFileSync(path.join(dir,'file'),'check');
  fs.rmSync(dir,{recursive:true});
}catch{fail('临时目录无法写入')}
try{fs.openSync(guard,'r+');fail('未隔离写入权限')}
catch(e){if(!['EACCES','EPERM','EROFS'].includes(e.code))fail('无法核实只读边界')}
const needs=JSON.parse(flags);
if(needs.includes('browser')){
  const candidates=[process.env.CHROME,process.env.CHROME_BIN,process.env.PUPPETEER_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...process.env.PATH.split(path.delimiter).flatMap(d=>['google-chrome','chromium','chromium-browser'].map(n=>path.join(d,n)))];
  const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');
  try{for(const name of fs.readdirSync(cache).filter(n=>n.startsWith('chromium')))
    for(const exe of ['chrome-linux/chrome','chrome-linux64/chrome','chrome-mac/Chromium.app/Contents/MacOS/Chromium','chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing','chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing','chrome-linux/headless_shell','chrome-mac/headless_shell'])
      candidates.push(path.join(cache,name,exe))}catch{}
  if(!candidates.some(p=>{try{fs.accessSync(p,fs.constants.X_OK);return fs.statSync(p).isFile()}catch{return false}}))
    fail('找不到可执行的 Chrome/Chromium，请核对浏览器安装或 CHROME 路径');
}
if(needs.includes('loopback')){
  const server=require('node:net').createServer();
  server.on('error',()=>fail('无法监听 127.0.0.1，请检查本机端口权限'));
  server.listen(0,'127.0.0.1',()=>server.close(()=>console.log('ready')));
}else console.log('ready');
`;

export function prepareEnvironment(cwd,needs,run=spawnSync){
  let root;
  try{
    const base=fs.realpathSync(os.tmpdir());
    root=fs.mkdtempSync(path.join(base,'swarm-verify-'));
  }catch(err){
    // Only retry local scratch setup. Never create the parent or weaken the profile.
    if(!['ENOENT','ENOSPC','EDQUOT','EMFILE','ENFILE','EBUSY'].includes(err.code))throw err;
    const error=Error('验收临时目录暂不可用（'+err.code+'）',{cause:err});
    error.retryableProbe=true;
    throw error;
  }
  const tmp=path.join(root,'tmp'),guard=path.join(root,'guard');
  const close=()=>fs.rmSync(root,{recursive:true,force:true});
  try{
    fs.mkdirSync(tmp,{mode:0o700});
    fs.writeFileSync(guard,'',{mode:0o600});
    const name='swarm_'+randomUUID().replaceAll('-','');
    const profile={filesystem:{':root':'read',[tmp]:'write'},network:{enabled:false}};
    const set={TMPDIR:tmp,TMP:tmp,TEMP:tmp};
    const config={default_permissions:name,permissions:{[name]:profile},shell_environment_policy:{set}};
    const args=['sandbox','-c','default_permissions="'+name+'"','-c',
      'permissions.'+name+'.filesystem={":root"="read",'+JSON.stringify(tmp)+'="write"}',
      '-c','permissions.'+name+'.network.enabled=false','--',process.execPath,'-e',probe,tmp,guard,JSON.stringify(needs)];
    const r=run('codex',args,{cwd,encoding:'utf8',env:{...process.env,...set,NODE_OPTIONS:'',NODE_PATH:''},timeout:8000,killSignal:'SIGKILL'});
    if(r.status!==0||r.stdout?.trim()!=='ready'){
      const detail=r.stderr?.split('\n').find(x=>/^(临时目录|未隔离|无法核实|找不到可执行|无法监听)/.test(x));
      const error=Error(detail||'Codex 沙箱预检失败，请检查本机版本和沙箱权限');
      error.retryableProbe=/^(临时目录无法写入|找不到可执行|无法监听)/.test(detail||'');
      throw error;
    }
    return {config,close,check(reply){
      const p=reply?.sandbox;
      if(reply?.cwd!==cwd||reply.approvalPolicy!=='never'||p?.type!=='workspaceWrite'||
        p.networkAccess!==false||p.excludeTmpdirEnvVar!==true||p.excludeSlashTmp!==true||
        p.writableRoots?.length!==1||p.writableRoots[0]!==tmp)
        throw Error('[环境] 验收写入边界未通过核对，已停止派工');
    }};
  }catch(err){close();throw err;}
}
