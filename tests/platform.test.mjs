import test from 'node:test';
import assert from 'node:assert/strict';
import {validMaterialPath} from '../skills/codex-swarm/scripts/materials.mjs';
import {server} from '../skills/codex-swarm/scripts/sidebar.mjs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';

test('only portable relative project folders can select a board',()=>{
  const handle=server(process.cwd());
  const open=folder=>handle('tools/call',{name:'open_hive',arguments:{folder}});
  for(const folder of ['C:outside','C:/work','D:\\tools','..\\other','a\\..\\other','/tmp','\\\\server\\share','.. /other','..//other','./../other','other\0file','a:stream','bad./dir']){
    assert.throws(()=>open(folder),undefined,folder);
  }
  for(const folder of ['', '项目 1','docs/测试'])assert.equal(open(folder).structuredContent.status,'requested');
});
test('read-only records cannot acquire write authority from another platform',()=>{
  const spec={owner:'o',goal:'test',cwd:process.cwd(),runDir:process.cwd(),
    tasks:[{id:'a',title:'one',instruction:'read',dependencies:[]}]};
  const state=Swarm.create(spec);
  const h=new Swarm(null,state);
  for(const op of ['apply','guard','run_case'])assert.throws(()=>h.run({op,id:'a'},{thread:'o'}),/只读计划/);
  assert.throws(()=>new Swarm(null,{...state,mode:'workspace-write',isolation:'another-system'}),/隔离方式/);
});

test('reject drive aliases, reserved devices and alternate streams in cited materials',()=>{
  for(const s of ['../outside','D:item','.GIT/config','work/note','a./note','docs\\item','NUL.txt','dir/LPT1','a:alt']){
    assert.equal(validMaterialPath(s),false,s);
  }
  for(const s of ['项目/我的 清单.tsv','README.md','one/two/three.txt'])assert.equal(validMaterialPath(s),true,s);
});

import {sameMaterialPath} from '../skills/codex-swarm/scripts/materials.mjs';
import {replaceReceipt} from '../skills/codex-swarm/scripts/sidebar.mjs';
test('V355-X5 Windows material spelling checks the actual directory and filename',()=>{
  const expected='C:/Work/报告/A.txt';
  assert(sameMaterialPath(expected,'c:\\Work\\报告\\A.txt','win32'));
  for(const actual of ['C:/work/报告/A.txt','C:/Work/报告/a.txt','D:/Work/报告/A.txt'])
    assert(!sameMaterialPath(expected,actual,'win32'));
});
test('V355-X6 Windows receipt rename retries sharing conflicts only, bounded',()=>{
  let attempts=0;
  const move=(src,dst)=>{
    assert.deepEqual([src,dst],['source','target']);
    if(++attempts<3)throw Object.assign(Error('busy'),{code:'EBUSY'});
  };
  replaceReceipt('source','target',move,true);
  assert.equal(attempts,3);
  for(const [win,code,n] of [[false,'EBUSY',1],[true,'ENOENT',1],[true,'EACCES',6]]){
    let tries=0;
    assert.throws(()=>replaceReceipt('a','b',()=>{tries++;throw Object.assign(Error('failed'),{code})},win));
    assert.equal(tries,n);
  }
});
