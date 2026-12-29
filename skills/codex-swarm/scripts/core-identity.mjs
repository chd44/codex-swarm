import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const root=new URL('.',import.meta.url);
export function measureCore(){
  const hash=createHash('sha256');
  for(const file of ['../package.json',...readdirSync(root).filter(x=>/\.(?:mjs|cjs|js|py)$/.test(x)).sort()]){
    hash.update(file+'\0').update(readFileSync(new URL(file,root))).update('\0');
  }
  return hash.digest('hex');
}
export const coreId=measureCore();
const pkg=JSON.parse(readFileSync(new URL('../package.json',root)));
const channel=process.env.CODEX_SWARM_TEST==='1'?'test':pkg.runtimeChannel||'development';
if(!['release','development','test'].includes(channel))throw Error('运行环境无效');
export const identity=Object.freeze({channel,version:pkg.version,engineBuild:pkg.engineBuild??1,
  protocol:pkg.panelProtocol??1,coreId});
export const matchesRuntime=value=>Object.entries(identity).every(([k,v])=>value?.[k]===v);
export function verifyRuntime(s,expected){
  if(!matchesRuntime(expected)||!matchesRuntime(s.runtime)||measureCore()!==coreId||
      s.coreId!=null&&s.coreId!==coreId||s.swarmVersion!=null&&s.swarmVersion!==identity.version||
      s.mailProtocol!==2||s.reviewProtocol!==2)
    throw Error('记录、面板与执行引擎版本或协议不一致，历史任务仅可查看，未派工');
}
if(process.env.CODEX_SWARM_EXPECTED_CORE && process.env.CODEX_SWARM_EXPECTED_CORE!==coreId)
  throw Error('快照与启动器不一致');
