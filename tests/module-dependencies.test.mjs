import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const dir=new URL('../skills/codex-swarm/scripts/',import.meta.url);
test('runtime static imports do not pull execution back through planning and evidence',()=>{
  const pending=new Set(),seen=new Set();
  function visit(name){
    if(seen.has(name))return;
    assert.ok(!pending.has(name),[...pending,name].join(' -> '));
    pending.add(name);
    const body=fs.readFileSync(new URL(name,dir),'utf8');
    for(const match of body.matchAll(/(?:from\s*|import\s*|require\s*\()['"]\.\/([^'"]+\.[cm]?js)['"]/g))
      visit(match[1]);
    pending.delete(name);seen.add(name);
  }
  for(const name of fs.readdirSync(dir))if(/\.[cm]?js$/.test(name))visit(name);
});
