import test from 'node:test';
import assert from 'node:assert/strict';
import {align,registerChecks} from '../skills/codex-swarm/scripts/project-review.mjs';
test('an unresolved user decision needs an independent reference, admissible situation and observable consequence',()=>{
  const goal=[{id:'r1',text:'Use the rate chosen by the client.'}];
  const support={clauses:[],excerpts:[]};
  const explicit={ref:'r1',subject:'member',support,type:'explicit',need:'apply',test:'check each rate'};
  const q={ref:'r1',kind:'choice',question:'Which rate applies?',scope:'one valid parcel',effect:'changes the delivery fee',options:['tier one','tier two']};
  const register=(decisions,checks=[explicit])=>registerChecks(goal,[],{checks,decisions,impact:'invoice'});
  const {checks}=register([q]);
  assert.equal(checks.length,2);
  assert.equal(checks[1].type,'ambiguity');
  assert.equal(checks[1].need,q.question);
  assert.equal(checks[1].quote,goal[0].text);
  assert.deepEqual(checks[1].decision,{kind:q.kind,scope:q.scope,effect:q.effect,options:q.options});
  const s={projectReview:{workflow:{parallel:[]}},tasks:[{id:'billing',dependencies:[]},{id:'review',dependencies:['billing']},{id:'stock',dependencies:[]}]};
  const links={rows:checks.map(c=>({id:c.id,owners:['billing'],reason:'uses the rate',runtime:[],status:'covered'})),interfaces:'invoice'};
  assert.throws(()=>align(s,checks,{},links),/未澄清/);
  links.rows[1].status='ask';
  assert.deepEqual(align(s,checks,{},links).hold,['billing','review']);
  assert.throws(()=>align(s,checks,{p2:'tier one'},links),/答复/);
  links.rows[1].status='covered';
  assert.deepEqual(align(s,checks,{p2:'tier one'},links).hold,[]);
  assert.throws(()=>register([],[explicit,{...explicit,type:'ambiguity',need:'What if invalid?'}]));
  for(const bad of [{kind:'suggestion'},{kind:'outside'},{scope:''},{scope:q.effect},{effect:'  '},{options:[]},
    {options:['a','a']},{options:['a',' a ']},{options:['a','']},{question:q.scope},{ref:'f1'},{grant:true}]){
    assert.throws(()=>register([{...q,...bad}]),JSON.stringify(bad));
  }
  assert.throws(()=>register([q,q]));
  assert.throws(()=>register([q],[]));
  for(const kind of ['missing','conflict','authorization']){
    const v=register([{...q,kind,options:[]}]);
    assert.equal(v.checks[1].type,'ambiguity');
  }
});
