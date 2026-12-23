import {test} from 'node:test';
import assert from 'node:assert/strict';
import {identity,verifyRuntime} from '../skills/codex-swarm/scripts/core-identity.mjs';
import {Codex} from '../skills/codex-swarm/scripts/transport.mjs';
import {WorkerTools} from '../skills/codex-swarm/scripts/worker-tools.mjs';
import {Mailroom} from '../skills/codex-swarm/scripts/messages.mjs';
import {admit} from '../skills/codex-swarm/scripts/task-contract.mjs';

test('empty and legacy-shaped connections negotiate before roles exist, including after wake',async()=>{
  for(const mailProtocol of [undefined,2]){
    const s={cwd:process.cwd(),mode:'read-only',tasks:[],goal:'',mailProtocol};
    const host={s};host.mailroom=Object.assign(Object.create(Mailroom.prototype),{host});
    const workerTools=new WorkerTools(host);
    const calls=[];
    const api={workerTools,write(){},async call(method,p){calls.push([method,p]);return {data:[]};}};
    await Codex.prototype.initialize.call(api);
    assert.equal(calls[0][1].capabilities.experimentalApi,true);
    Object.assign(s,admit(s,'Inspect'),{planner:{id:'@plan',status:'running'},tasks:[
      {id:'one',assignment:'worker'},{id:'two',assignment:'verifier'}]});
    assert.equal(workerTools.threadOptions(s.planner,'').dynamicTools,undefined);
    assert.deepEqual(workerTools.available(s.tasks[0]).map(x=>x.name),['swarm_send','swarm_reply']);
    assert.deepEqual(workerTools.available(s.tasks[1]).map(x=>x.name),['swarm_reply']);
    await Codex.prototype.initialize.call(api);
    assert.equal(calls[2][1].capabilities.experimentalApi,true);
  }
});
test('failed negotiation or explicit refusal cannot send even one dynamic thread request',async()=>{
  for(const response of [null,{capabilities:{experimentalApi:false}}]){
    const calls=[];
    const api={toolCapability:true,write(){assert.fail('no outgoing bytes');},async call(m){
      calls.push(m);if(!response)throw Error('unsupported');return response;
    }};
    await assert.rejects(Codex.prototype.initialize.call(api));
    await assert.rejects(Codex.prototype.call.call(api,'thread/start',{dynamicTools:[{}]}),/能力/);
    assert.deepEqual(calls,['initialize']);
  }
});
test('panel, worker and record identities must agree before an empty goal or cold action',()=>{
  const s={runtime:identity,mailProtocol:2,reviewProtocol:2};
  verifyRuntime(s,identity);
  for(const key of Object.keys(identity)){
    const changed={...identity,[key]:'changed'};
    assert.throws(()=>verifyRuntime(s,changed));
    assert.throws(()=>verifyRuntime({...s,runtime:changed},identity));
  }
  for(const patch of [{runtime:null},{reviewProtocol:1},{mailProtocol:undefined},{coreId:'old'},{swarmVersion:'stale'}]){
    assert.throws(()=>verifyRuntime({...s,...patch},identity));
  }
  assert.throws(()=>verifyRuntime(s,undefined));
});
