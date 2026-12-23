import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifiedSources} from '../skills/codex-swarm/scripts/project-proof.mjs';

const hash=s=>createHash('sha256').update(Buffer.from(s)).digest('hex');
function dossier(text,snapshot=text){
  const src={file:'note',text},sha=hash(text),bytes=Buffer.byteLength(text);
  const base={file:src.file,sha256:sha,bytes,physicalLines:3};
  const copies=snapshot===null?[{file:src.file,missing:true}]:[{
    file:src.file,originalBytes:bytes,originalSha256:sha,snapshotBytes:Buffer.byteLength(snapshot),
    snapshotSha256:hash(snapshot),identical:text===snapshot,originalPrefix:snapshot.startsWith(text)}];
  const tasks=['writer','audit'].map(id=>({id,turn:'turn-'+id,projectTrace:{sourceReceipt:{
    member:id,turn:'turn-'+id,stamp:'frozen',files:[base],...(id==='audit'?{comparison:copies}:{})
  }}}));
  return {s:{projectStamp:'frozen',tasks},files:[src],copies,base};
}
test('final review binds UTF-8 bytes, trailing lines and verified role copies to each original',()=>{
  const text='\uFEFFRésumé\r\n🧪\r\n终\n';
  const {s,files,base}=dossier(text);
  const [x]=verifiedSources(s,files);
  assert.equal(x.text,text);assert.deepEqual(x.readBy,['writer','audit']);
  assert.equal(x.bytes,Buffer.from(text).length);
  assert.equal(x.sha256,base.sha256);assert.equal(x.physicalLines,3);
  assert.deepEqual(x.verifiedCopies,[{member:'audit',state:'identical',bytes:base.bytes}]);
  assert.deepEqual(files,[{file:'note',text}]);
});
test('an appended, edited or missing source cannot be presented as byte identical',()=>{
  const text='a\nb\nc';
  for(const [snapshot,state] of [[text+'\n','appended'],['a\nb\nd','different'],[null,'missing']]){
    const {s,files}=dossier(text,snapshot);
    const [x]=verifiedSources(s,files);assert.equal(x.verifiedCopies[0].state,state);
    if(snapshot)assert.equal(x.verifiedCopies[0].bytes,Buffer.byteLength(snapshot));
  }
});
test('mismatched file facts, receipt owners and original stamps block the evidence packet',()=>{
  const rows=[o=>o.base.bytes++,o=>o.base.physicalLines++,o=>o.copies[0].snapshotBytes--,
    o=>o.copies[0].originalSha256='wrong',o=>o.copies[0].snapshotSha256='wrong',
    o=>o.s.tasks[0].turn='other',o=>o.s.projectStamp='later',o=>o.files[0].text+='\n'];
  for(const edit of rows){
    const o=dossier('a\r\nb\nc\n');edit(o);
    assert.throws(()=>verifiedSources(o.s,o.files),/原件|快照/);
  }
});
