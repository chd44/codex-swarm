import {test} from 'node:test';
import assert from 'node:assert/strict';
import {indexSources,locate,capabilities,prepareTrace,traceProject,proof} from '../skills/codex-swarm/scripts/project-proof.mjs';

const goal=[{id:'r1',text:'Use notes.'}];
const files=[{file:'notes.txt',text:'a\r\nb\r\nc\n'}];
test('source addresses preserve CRLF, reject missing, oversized and ambiguous coordinates',()=>{
  const table=indexSources(goal,files);
  const line={ref:'r1',type:'necessary',source:'f1',first:1,last:2,need:'A',test:'B'};
  const read=x=>locate(table,{checks:[{...line,...x}],impact:'bound'}).checks[0];
  assert.equal(read({}).quote,'a\r\nb');
  assert.equal(read({}).source,'notes.txt');
  assert.equal(read({type:'explicit',source:'r1',last:1}).quote,goal[0].text);
  for(const x of [{source:'f2'},{source:'r1',last:2},{type:'explicit'},{first:0},{first:3},{last:99},{first:1.1},{quote:'forged'},{ref:'r2'}])assert.throws(()=>read(x));
  assert.throws(()=>locate(indexSources(goal,[{file:'r1',text:'distinct\nname'}]),{checks:[line],impact:'x'}));
});
test('check kind, source list and pinned base determine whether a joint handoff exists',()=>{
  const s={mode:'workspace-write',routing:{parallelBase:'a'.repeat(40),writerCapacity:2},tasks:[
    {id:'w',workspace:'worktree'},{id:'v',workspace:'read-only',dependencies:['w','doc'],codeSources:['w'],reportSources:['doc'],checkKind:'combined'},
    {id:'doc',workspace:'read-only'}]};
  assert.deepEqual(capabilities(s).handoffs,[{to:'v',kind:'combined',code:['w'],reports:['doc']}]);
  s.tasks[1].checkKind='independent';
  assert.deepEqual(capabilities(s).handoffs,[]);
  assert.equal(capabilities({...s,routing:{}}).base,null);
});
test('a file receipt requires the same turn, exact output and a successful direct command',()=>{
  const s={cwd:'/opaque',projectReview:{files:['notes.txt']},mode:'read-only',messages:[]};
  const t={id:'worker',turn:'u',effectiveModel:'m',effort:'high'};
  const send=(method,item,turnId='u')=>traceProject(s,t,method,{turnId,item},100);
  const cmd={id:'a',type:'commandExecution',command:"/bin/zsh -c 'cat notes.txt'",cwd:s.cwd};
  const ok={...cmd,status:'completed',exitCode:0,aggregatedOutput:files[0].text};
  prepareTrace(t,s.cwd,files);
  traceProject(s,t,'turn/started',{turn:{id:'u'}},90);
  send('item/started',cmd);send('item/completed',ok,'stale');
  assert.deepEqual(proof(s,t).reads,[]);
  send('item/completed',ok);send('item/completed',ok);
  assert.deepEqual(proof(s,t).reads,['notes.txt']);
  for(const patch of [{command:'echo secret'}, {cwd:'/other'}, {aggregatedOutput:'a'}, {exitCode:1}, {command:'cat notes.txt && echo secret'}]){
    const fresh={...t,projectTrace:undefined};
    prepareTrace(fresh,s.cwd,files);
    traceProject(s,fresh,'turn/started',{turn:{id:'u'}},80);
    traceProject(s,fresh,'item/started',{turnId:'u',item:{...cmd,...patch}},99);
    traceProject(s,fresh,'item/completed',{turnId:'u',item:{...ok,...patch}},100);
    assert.deepEqual(proof(s,fresh).reads,[]);
    assert.doesNotMatch(JSON.stringify(fresh),/secret|opaque|\/other|aggregatedOutput/);
  }
  send('item/completed',{...ok,exitCode:1});
  assert.deepEqual(proof(s,t).reads,[]);
  traceProject(s,t,'turn/completed',{turn:{id:'u',status:'completed'}},150);
  assert.equal(proof(s,t).end,150);
  assert.deepEqual(proof(s,{...t,turn:'u2'}).reads,[]);
  assert.doesNotMatch(JSON.stringify(t),/opaque|aggregatedOutput|cat notes/);
});
