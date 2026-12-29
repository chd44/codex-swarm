import {readFileSync} from 'node:fs';
import vm from 'node:vm';

export const script=name=>readFileSync(new URL('../../skills/codex-swarm/scripts/'+name,import.meta.url),'utf8');

// Load the page's dependencies in their actual order, without starting the UI.
export function hive(globals={}){
  const context=vm.createContext({...globals});
  for(const [,name] of script('panel.html').matchAll(/<script defer src="\/([^"]+)"/g)){
    if(name==='panel.js')return context;
    vm.runInContext(script(name==='mentions.js'?'mentions.cjs':name),context,{filename:name});
  }
  throw Error('panel.js missing from panel.html');
}
