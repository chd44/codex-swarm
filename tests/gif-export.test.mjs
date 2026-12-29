import {hive} from './fixtures/panel-scripts.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {test} from 'node:test';

const agent={id:'a',title:'review',status:'done',dependencies:[]};
const steps=n=>Array.from({length:n},(_,i)=>({at:1000*i,agent,kind:'done',message:'step#'+(i+1)}));

// Run the panel's export loop. Record its caption and timing at the frame
// boundary instead of rasterizing pixels in Node. Browser checks decode the GIF.
async function exportSteps(timeline,{focus='',changeSpeed=false,fromFlow=false}={}){
  const controls={export:{},heading:{textContent:'Test'},stage:{clientWidth:400},speed:{value:'4×'}};
  const frames=[];
  let caption;
  const canvas={
    measureText:text=>({width:text.length*6}),fillRect(){},
    fillText(text){if(text.includes('step#'))caption=Number(text.split('step#')[1]);},
    getImageData(){return {data:caption};}
  };
  const context=hive({
    view:'map',state:{timeline},$:id=>controls[id],render(){},toast(){},setTimeout:fn=>fn(),clearTimeout(){},
    document:{body:{append(){}},createElement:tag=>tag==='canvas'?{getContext:()=>canvas}:{click(){},remove(){}}},
    URL:{createObjectURL:()=>'',revokeObjectURL(){}}
  });
  context.loadFlightArt=async()=>({});
  context.paintFlight=()=>{};
  context.flightGif=()=>({
    frame(step,delay){frames.push({step,delay});caption=undefined;},
    finish(){}
  });
  if(fromFlow)vm.runInContext("graphMode='flow';view='overview'",context);
  if(focus)context.followBee(focus);
  const pending=context.exportReplay();
  if(changeSpeed)controls.speed.value='0.5×';
  await pending;
  return frames;
}

const range=(length,start=1,by=1)=>Array.from({length},(_,i)=>start+by*i);
function checkSteps(frames,expected){
  // Combine the animation frames belonging to each playback step. A 4×
  // step lasts 212.5 ms, rounded to 21 or 22 hundredths in the GIF.
  const spans=[];
  for(const {step,delay} of frames){
    if(!spans.length||spans.at(-1).step!==step)spans.push({step,delay:0});
    spans.at(-1).delay+=delay;
  }
  assert.deepEqual(spans.map(s=>s.step),expected);
  for(const {step,delay} of spans)assert.ok(delay===21||delay===22,'unexpected duration for step '+step+': '+delay);
}

for(const [count,expected] of [
  [99,range(99)],
  [100,range(100)],
  [101,range(51,1,2)],
  [199,range(100,1,2)],
  [200,[...range(100,1,2),200]],
  [201,[...range(67,1,3),201]]
]){
  test('GIF sampling keeps the last step exactly once for '+count+' steps',async()=>{
    checkSteps(await exportSteps(steps(count)),expected);
  });
}

test('overview exports animated hive frames even after visiting the handoff graph',async()=>{
  const frames=await exportSteps(steps(2),{fromFlow:true});
  checkSteps(frames,[1,2]);
  assert.ok(frames.length>2);
});

test('GIF samples playback steps, excluding activity between milestones',async()=>{
  const timeline=steps(100).flatMap(e=>[e,{...e,kind:'activity',message:'noise'}]);
  checkSteps(await exportSteps(timeline),range(100));
});

test('GIF export filters to the tracked worker before testing the 100-step threshold',async()=>{
  const other={...agent,id:'b'};
  const timeline=steps(200).map((e,i)=>i%2===0?{...e,agent:other}:e);
  checkSteps(await exportSteps(timeline,{focus:'a'}),range(100,2,2));
});

test('changing speed after clicking export leaves the original 4× timing intact',async()=>{
  const frames=await exportSteps(steps(4),{changeSpeed:true});
  // Four 850 ms steps at 4× last 850 ms in total. GIF delays are in 10 ms units.
  assert.equal(frames.reduce((sum,f)=>sum+f.delay,0),85);
});

test('GIF summary keeps review milestones that fall between the ordinary stride and respects focus',async()=>{
  const events=steps(201);
  const milestones=['snapshotSent','reviewReturned','rework','snapshotSent','reviewPassed','reviewReady'];
  milestones.forEach((kind,i)=>Object.assign(events[1+3*i],{kind,from:['rework','reviewReady'].includes(kind)?null:'qa'}));
  const frames=await exportSteps(events);
  const shown=[...new Set(frames.map(f=>f.step))];
  for(const n of [1,2,5,8,11,14,17,201])assert.ok(shown.includes(n),'missing event #'+n);
  assert.deepEqual(shown,[...shown].sort((a,b)=>a-b));
  assert.ok(shown.length<=101);
  const QA=await exportSteps(events,{focus:'qa'});
  checkSteps(QA,[2,5,11,14]);
});
test('many review events still have a bounded GIF ending on the latest result',async()=>{
  const events=steps(500).map(e=>({...e,kind:'reviewHold'}));
  const frames=await exportSteps(events);
  assert.ok(new Set(frames.map(f=>f.step)).size<=101);
  assert.equal(frames.at(-1).step,500);
});
