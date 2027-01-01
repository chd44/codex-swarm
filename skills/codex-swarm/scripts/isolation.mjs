// Only the packaged runner may execute tests. This module never runs a shell.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const runner=fileURLToPath(new URL('restricted.py',import.meta.url));
const windows=process.platform==='win32';
export const backend=({darwin:'macos-sandbox',linux:'landlock-seccomp',win32:'windows-lpac-job'})[process.platform];
const hint=({linux:'需要 Landlock ABI 3 以上及 libseccomp.so.2',win32:'需要本地 NTFS、标准 Python 和可用的 AppContainer 与 Job Object',darwin:'需要允许创建 macOS 受限进程'})[process.platform]||'当前系统尚未支持';
const marker='restricted-v1\n';

// Only report a known preflight category. Never return project stderr or
// local directory names in a public status message.
function preflightFailure(text){
  const reasons=[
    [/native ARM64 CPython|expected an ARM64 CPython|invalid ARM64 interpreter/i,'请使用 ARM64 原生 Python，或将 SWARM_ARM64_PYTHON 指向同版本 ARM64 python.exe 的绝对路径'],
    [/non-elevated account/i,'请用普通账户的非管理员终端运行'],
    [/local fixed volume|require NTFS/i,'请改用本机 NTFS 固定磁盘'],
    [/local CPython|standard local CPython|standard library unavailable/i,'需要本机标准 CPython 安装'],
    [/CreateAppContainerProfile|GetAppContainerFolderPath/,'无法建立本机临时应用容器'],
    [/LPAC|CreateProcessW|process policy|JobObject/,'无法确认 Windows 的进程限制'],
    [/IsolationDeadline: preparation/,'准备隔离副本超时'],
    [/IsolationDeadline: startup/,'隔离解释器启动或自检超时'],
    [/IsolationDeadline: execution/,'受限执行超时'],
    [/exceeded.*limit/i,'临时副本或受限进程达到资源上限'],
    [/seccomp/i,'系统调用限制不可用，请核对 libseccomp.so.2'],
    [/Landlock|landlock_/,'内核文件访问限制不可用，请核对 Landlock'],
    [/sandbox initialization failed|sandbox unavailable/,'当前环境不允许启动 macOS 受限进程'],
    [/missing required OS protection|isolation self-test failed/,'系统未能拦住所要求的操作或无法确认结果']
  ];
  return reasons.find(([match])=>match.test(text))?.[1]||'无法确认限制已生效';
}

function invoke(root,argv,input){
  const python=process.env.SWARM_GUARD_PYTHON;
  if(!backend||!path.isAbsolute(python||'')||!fs.statSync(python,{throwIfNoEntry:false})?.isFile())
    throw Error('无可用的隔离解释器');
  const env=windows?Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','SWARM_ARM64_PYTHON'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):
    {LANG:'C.UTF-8',PATH:'/usr/bin:/bin'};
  const r=spawnSync(python,['-IBS',runner,...argv],{
    cwd:root,env,encoding:'utf8',input,windowsHide:true,killSignal:'SIGKILL',
    stdio:windows?['pipe','pipe','pipe']:[input===undefined?'ignore':'pipe','pipe','pipe','pipe'],
    // The Windows JSON envelope escapes control and non-ASCII bytes.
    maxBuffer:windows?2*1024*1024:input===undefined?65536:384*1024,
    // Leave time for the broker to clean up its container after a cold probe.
    timeout:windows?(argv[0]==='--probe'?105000:45000):12000
  });
  const failed=code=>({restricted:false,status:null,signal:r.signal,error:{code},stdout:'',stderr:'',meta:null});
  if(r.error||r.signal)return failed(r.error?.code||r.signal);
  if(argv[0]==='--probe'&&r.status!==0)return failed(preflightFailure(r.stderr));
  if(windows){
    if(r.status!==0)return failed('WINDOWS_ISOLATION_UNAVAILABLE');
    // The Windows supervisor returns a framed result after verifying the
    // suspended token and process limits. The guest cannot write that frame.
    let v;
    try{v=JSON.parse(r.stdout)}catch{return failed('INVALID_SUPERVISOR_REPLY')}
    if(v?.restricted!==true||!Number.isInteger(v.exit)||typeof v.stdout!=='string'||
       typeof v.stderr!=='string'||Buffer.byteLength(v.stdout)>65536||Buffer.byteLength(v.stderr)>65536)
      return failed('INVALID_SUPERVISOR_REPLY');
    return {restricted:true,status:v.exit,signal:null,stdout:v.stdout,stderr:v.stderr,meta:v.meta};
  }
  if(!r.stdout?.startsWith(marker))return failed('ISOLATION_UNAVAILABLE');
  let meta=null;
  if(argv[0]==='--case'){
    if(Buffer.byteLength(r.stdout)>65536||Buffer.byteLength(r.stderr)>65536)return failed('ENOBUFS');
    try{
      // Decode only after the worker exits. The receiver gets no case source,
      // project path, project modules or inherited worker handles.
      const receiver=path.join(path.dirname(runner),'case_monitor.py');
      const facts=r.output[3];
      if(!facts||Buffer.byteLength(facts)>256*1024)throw Error();
      const result=spawnSync(python,['-IBS',receiver],{cwd:path.dirname(runner),env,input:facts,
        encoding:'utf8',maxBuffer:256*1024,timeout:3000,killSignal:'SIGKILL'});
      if(result.error||result.status!==0)throw Error();
      meta=JSON.parse(result.stdout);
    }catch{return failed('INVALID_CASE_DIAGNOSTIC')}
  }
  return {restricted:true,status:r.status,signal:null,stdout:r.stdout.slice(marker.length),stderr:r.stderr,meta};
}

export function runRestricted(root,script,digest,source){
  if(!/^[a-f0-9]{64}$/.test(digest)||!path.isAbsolute(root)||
      (script==='--case'?typeof source!=='string':source!==undefined||!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.py$/.test(script)))
    throw Error('隔离检查参数无效');
  return invoke(root,[script,digest],source);
}

// A probe may be reused only in this short-lived process, never persisted
// as authority for running a later check. Always enter confinement afresh.
let checked;
export function isolationStatus(){
  if(checked)return checked;
  let base;
  const status={platform:process.platform,backend:backend??null,available:false};
  try{
    base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'swarm-probe-')));
    const dir=path.join(base,'sample');
    fs.mkdirSync(dir,{mode:0o700});
    if(!windows){
      fs.writeFileSync(path.join(dir,'visible'),'readable');
      fs.writeFileSync(path.join(base,'outside'),'private');
      fs.mkdirSync(path.join(dir,'.git'));
      fs.writeFileSync(path.join(dir,'.git','config'),'private');
    }
    const r=invoke(dir,['--probe']);
    if(!r.restricted||r.status!==0||r.stdout.trim()!=='ok')throw Error(r.error?.code||'PROBE_FAILED');
    status.available=true;
  }catch(e){
    status.reason='系统隔离自检失败，写入与验收已阻止。'+hint+'。'+(e.code||e.message);
  }finally{
    if(base)fs.rmSync(base,{recursive:true,force:true,maxRetries:3});
  }
  checked=Object.freeze(status);
  return checked;
}
export function needWriteSupport(){
  const status=isolationStatus();
  if(!status.available)throw Error(status.reason);
  return status.backend;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href&&process.argv[2]==='--probe')
  console.log(JSON.stringify(isolationStatus()));
