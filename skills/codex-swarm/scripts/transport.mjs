import {prepareEnvironment} from './review-environment.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const {version}=createRequire(import.meta.url)('../package.json');
export class Codex extends EventEmitter {
  prepareReview(cwd,needs){return prepareEnvironment(cwd,needs);}
  constructor(cwd) {
    super();
    this.pending = new Map();
    this.sequence = 0;
    this.process = spawn('codex', ['app-server', '--stdio'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.process.stderr.on('data', () => {});
    this.process.stdin.on('error', () => {});
    this.process.on('error', e => this.disconnect(e));
    this.process.on('close', () => this.disconnect(new Error('Codex 连接已断开，请重新打开本次任务。')));
    createInterface({input: this.process.stdout}).on('line', line => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.method && m.id != null) {
        if(this.workerTools?.request(m)||this.approvals?.request(m))return;
        this.write({id:m.id,error:{code:-32601,message:'Interactive approval unavailable in Swarm'}});
      } else if (m.method) {
        this.emit('notice', m.method, m.params || {});
      } else {
        const job = this.pending.get(m.id);
        if (!job) return;
        this.pending.delete(m.id);
        clearTimeout(job.timer);
        if (m.error) job.reject(Object.assign(new Error(m.error.message),{code:m.error.code,data:m.error.data}));
        else job.resolve(m.result);
      }
    });
  }
  write(message) { this.process.stdin.write(JSON.stringify(message)+'\n'); }
  disconnect(error) {
    if(this.dead) return;
    this.dead = true;
    for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(error); }
    this.pending.clear();
    this.emit('disconnect',error.message);
  }
  call(method,params) {
    if (this.dead) return Promise.reject(new Error('Codex 未连接'));
    if(this.mayDispatch&&['thread/start','thread/resume','turn/start','turn/steer'].includes(method)&&!this.mayDispatch())
      return Promise.reject(new Error('原面板已断开，只接收已提交轮次'));
    if(method==='thread/start'){
      if(params?.ephemeral!==undefined&&params.ephemeral!==true)
        return Promise.reject(new Error('蜂巢只允许临时会话，未建立聊天'));
      params={...params,ephemeral:true};
    }
    if(method==='thread/start'&&params?.dynamicTools?.length&&!this.toolCapability)
      return Promise.reject(new Error('连接尚未确认动态工具能力，未发送线程请求'));
    const id = ++this.sequence;
    return new Promise((resolve,reject) => {
      const timer=setTimeout(()=>{ this.pending.delete(id); reject(Object.assign(new Error(method+' 请求超时'),{method,code:'ETIMEDOUT'})); },90000);
      this.pending.set(id,{resolve,reject,timer});
      this.write({id,method,params});
    });
  }
  async initialize() {
    // A connection may outlive an empty panel. Advertise protocol support
    // once; the role-specific tool list is still checked on every call.
    this.toolCapability=false;
    const response=await this.call('initialize',{clientInfo:{name:'codex_swarm_panel',version},
      capabilities:{experimentalApi:true}});
    if(response?.capabilities?.experimentalApi===false)throw Error('服务不支持动态工具，未派工');
    this.write({method:'initialized'});
    const models=[];
    let cursor;
    do {
      const page=await this.call('model/list',{cursor,limit:100});
      models.push(...page.data.filter(m=>!m.hidden));
      cursor=page.nextCursor;
    } while(cursor);
    this.toolCapability=true;
    return models.map(m=>({id:m.model || m.id,label:m.displayName,default:m.isDefault,
      efforts:(m.supportedReasoningEfforts||[]).map(e=>e.reasoningEffort),defaultEffort:m.defaultReasoningEffort}));
  }
}
