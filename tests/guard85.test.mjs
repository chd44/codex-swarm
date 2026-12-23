import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commandInfo} from '../skills/codex-swarm/scripts/review-protocol.mjs';
import {evidenceProblem} from '../skills/codex-swarm/scripts/review-state.js';

test('failed checks retain only diagnostic categories, even when later checks pass',()=>{
  for(const [body,category,output] of [
    ['FileNotFoundError: sensitive','文件不存在','present'],
    ['EROFS sensitive','只读目录','present'],
    ['','原因待确认','empty'],
    [undefined,'原因待确认','unavailable'],
    ['no independent proof','原因待确认','present']]){
    const cmd={status:'failed',exitCode:1,aggregatedOutput:body};
    const info=commandInfo("/bin/zsh -c 'nl -ba sensitive'",cmd);
    assert.equal(info.failure,category);
    assert.deepEqual(info.diagnostic,{tool:'nl',exit:1,output});
    assert.doesNotMatch(JSON.stringify(info),/sensitive|no independent proof/);
    const commands=[{status:'failed',exitCode:1,...info},{status:'completed',exitCode:0}];
    assert.match(evidenceProblem({checkKind:'independent',checkEvidence:{commands}},true),/未成功/);
  }
});

import {prepareTrace,traceProject} from '../skills/codex-swarm/scripts/project-proof.mjs';
import {confirmSteps,observations} from '../skills/codex-swarm/scripts/project-policy.mjs';
function run({output=null,missing=false,delta=false,required=true,name=false,exit=0,change=false,duplicate=false}={}){
 const t={id:'lead',turn:'current'};
 const cmd=name?'cat note.txt':'node verify.mjs';
 const c={member:t.id,checks:required?[cmd]:[],read:[]};
 const s={projectReview:{workflow:{traceCommands:true},controls:[c]},projectStamp:'current'};
 const item={type:'commandExecution',id:'r1',command:cmd,cwd:'/case',exitCode:exit,status:exit?'failed':'completed'};
 if(!missing)item.aggregatedOutput=output;
 prepareTrace(t,'/case',[{file:'note.txt',text:''}],{});
 const send=(method,extra={})=>traceProject(s,t,method,{turnId:t.turn,turn:{status:'completed'},item,...extra},4);
 send('turn/started');send('item/started');
 if(delta)send('item/commandExecution/outputDelta',{itemId:'r1',delta:'data'});
 if(change)item.command='other';
 send('item/completed');
 if(duplicate){item.aggregatedOutput='';send('item/completed');}
 send('turn/completed');
 return {t,s};
}
test('an exact silent check has an exit receipt, never invented output or an original read',()=>{
 const {s,t}=run();confirmSteps(s,t);
 assert.equal(observations(s,t)[0].output,null);
 assert.equal(t.projectTrace.steps[0].statusOnly,true);
 assert.deepEqual(t.projectTrace.reads,[]);
 assert.equal(t.projectTrace.executed.length,1);
 assert.doesNotMatch(JSON.stringify(t.projectTrace.steps),/node verify/);
 s.projectReview.controls[0].checks=[];
 assert.throws(()=>confirmSteps(s,t));
 t.projectTrace.steps[0].statusOnly=false;
 assert.throws(()=>observations(s,t));
});
test('missing, streamed then lost, changed, failed, silent read or contradictory outputs block',()=>{
 for(const opts of [{missing:true},{delta:true},{required:false},{name:true},{change:true},{exit:1},{duplicate:true}]){
  const {s,t}=run(opts);assert.throws(()=>confirmSteps(s,t),JSON.stringify(opts));
 }
 const {s,t}=run({output:'visible'});confirmSteps(s,t);assert.equal(observations(s,t)[0].output,'visible');
});
test('explicit null is neither a read receipt nor a substitute for a missing output field',()=>{
  const {s,t}=run({missing:true,output:undefined});
  assert.equal(t.projectTrace.incomplete,true);
  assert.throws(()=>confirmSteps(s,t));
  const bad=run({exit:1,output:'FileNotFoundError: privateFilename'});
  assert.equal(bad.t.projectTrace.outcomes[0].category,'文件不存在');
  assert.doesNotMatch(JSON.stringify(bad.t),/privateFilename/);
});

test('ephemeral command evidence separates server display from execution facts',()=>{
  const {s,t}=run({output:'visible'});
  const [e]=observations(s,t);
  assert.equal(e.representation,'provider-display');
  assert.equal(e.local,true);assert.equal(e.status,'completed');assert.equal(e.exit,0);
  assert.doesNotMatch(JSON.stringify(t),/visible|provider-display/);
  t.projectTrace.outcomes[0].success=false;
  assert.throws(()=>observations(s,t));
  t.projectTrace.outcomes[0].success=true;
  e.command='other';
  assert.throws(()=>observations(s,t));
});

test('common runtime diagnostic labels stay redacted and do not authorize retries',()=>{
 for(const name of ['IndexError','AttributeError','StopIteration','ZeroDivisionError','OverflowError','RangeError']){
  const item={exitCode:1,status:'failed',aggregatedOutput:name+': confidential'};
  const info=commandInfo('python3 -c hidden',item);
  assert.equal(info.failure,'执行异常');assert.doesNotMatch(JSON.stringify(info),/confidential|hidden/);
 }
});
