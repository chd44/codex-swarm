// Tiny in-memory DOM for control flow and text assertions. No browser or network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hive,script} from './fixtures/panel-scripts.mjs';
import vm from 'node:vm';
import fs from 'node:fs';
import {Swarm} from '../skills/codex-swarm/scripts/engine.mjs';
class Element {
  constructor(tag='div'){
    this.tagName=tag.toUpperCase();
    this.dataset={};this.children=[];this.style={setProperty(){}};
    this.classList={toggle(){},remove(){},add(){},contains(){return false}};
    this.clientWidth=0;this.hidden=false;this.value='';this.textContent='';
  }
  append(...children){this.children.push(...children)}
  appendChild(child){this.append(child);return child}
  replaceChildren(...children){this.children=children}
  get firstChild(){return this.children[0]}
  get firstElementChild(){return this.children[0]}
  contains(){return false}
  setAttribute(){}
  querySelector(){return null}
  querySelectorAll(){return []}
  focus(){}
  addEventListener(){}
  scrollIntoView(){}
  createTHead(){return this.appendChild(new Element('thead'))}
  createTBody(){return this.appendChild(new Element('tbody'))}
  insertRow(){return this.appendChild(new Element('tr'))}
  text(){return [this.textContent,...this.children.map(x=>x?.text?x.text():String(x))].join(' ')}
}
function view(){
  if(process.env.SWARM_VIEW_FIXTURE)return JSON.parse(fs.readFileSync(process.env.SWARM_VIEW_FIXTURE));
  const h=new Swarm(null,Swarm.create({goal:'test',owner:'p',tasks:[{id:'a',title:'Demo',instruction:'work',dependencies:[]}]}));
  const actor={parent:'p',thread:'th',path:'/root/a',turn:'r1'};
  const {nonce}=h.run({id:'a',op:'assign'},{thread:'p'});
  h.run({id:'a',op:'join',nonce},actor);
  h.observe('a',{thread:'th',turn:'r1',kind:'usage',key:1,model:'gpt-6.2-sol',usage:{input_tokens:71,cached_input_tokens:61,output_tokens:17,total_tokens:88}});
  h.run({id:'a',op:'deliver',text:'confirmed'},actor);
  h.observe('a',{thread:'th',turn:'r1',kind:'end',key:2,at:Date.now()});
  return h.view();
}
function load(state){
  const elements=new Map([...script('panel.html').matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  const requests=[],drawn=[];
  const document={hidden:true,getElementById:id=>elements.get(id),createElement:t=>new Element(t),createTextNode:x=>x,
    createDocumentFragment:()=>new Element(),addEventListener(){},querySelectorAll:()=>[]};
  const ctx=hive({document,window:{addEventListener(){}},matchMedia:()=>({matches:true}),Option:Element,
    setTimeout(){},clearTimeout(){},requestAnimationFrame(){},cancelAnimationFrame(){},
    sessionStorage:{getItem:()=>''},location:{hash:''},CSS:{escape:x=>x},
    fetch:async (url,config)=>{drawn.push(config.headers['X-Swarm-Rendered']);requests.push([url,config.method||'GET']);return {ok:true,status:200,json:async()=>state}}});
  vm.runInContext(script('panel.js'),ctx);
  document.hidden=false;
  return {ctx,requests,drawn,el:id=>elements.get(id)};
}
test('load the view from a single GET and inspect each read-only section',async()=>{
  const state=view(),{ctx,requests,el}=load(state);
  await ctx.refresh();
  assert.ok(el('overview').text().includes(state.tasks[0].title));
  for(const name of ['board','list','map','usage'])ctx.changeView(name);
  assert.match(el('usageReport').text(),/估算积分/);
  ctx.changeView('list');
  ctx.openDetail(state.tasks[0].id);
  assert.ok(el('detailBody').text().includes(state.tasks[0].result));
  ctx.closeDetail();
  assert.deepEqual(requests,[['/state','GET']]);
});
test('past frame cannot show future result in detail',async()=>{
  const state=view(),{ctx,el}=load(state);
  await ctx.refresh();ctx.changeView('map');ctx.jump(0);ctx.openDetail(state.tasks[0].id);
  assert.ok(!el('detailBody').text().includes(state.tasks[0].result));
});
test('unexpected editable snapshot never accepted as watch data',async()=>{
  const {ctx}=load({...view(),viewOnly:false});
  await assert.rejects(ctx.refresh(),/管理权限/);
});

test('the next poll acknowledges only an already rendered version',async()=>{
  const state=view(),{ctx,drawn}=load(state);
  await ctx.refresh();
  await ctx.refresh();
  assert.deepEqual(drawn,[undefined,String(state.version)]);
});
