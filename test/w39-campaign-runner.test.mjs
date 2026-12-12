import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runW39Campaign,checkW39Telemetry,w39SampleGapWithinBudget,w39TelemetryVersion} from '../scripts/w39-campaign-runner.mjs';

const limits={pollIntervalMs:1000,minRamFreeMiB:1024,minVramFreeMiB:1024,maxGpuTempC:80,maxHostCpuPercent:90};
const good={ramFreeMiB:4096,vramFreeMiB:2048,gpuTempC:45,hostCpuPercent:20};
function harness(overrides={}){
 let now=0,active=false;
 const events=[],observations=[];
 const plan={maxGenerations:3,targetSeconds:120,limits};
 const result=runW39Campaign({plan,clock:()=>now,verify:()=>events.push('verify'),
  openJournal:()=>{events.push('open');return {
   startGeneration(){assert.equal(active,false);active=true;events.push('start');
    return {append:text=>events.push(text),checkpoint:r=>{assert.equal(active,true);active=false;events.push('checkpoint:'+r.generation);}};},
   finish:(elapsedSeconds,failure)=>({elapsedSeconds,failure,events,observations})};},
  observe:()=>good,recordObservation:row=>observations.push(row),
  drill:async({generation,append})=>{now+=60000;append('log:'+generation);return {generation};},
  ...overrides});
 return {result,events,observations};
}
test('W39 runner sequences generations and stops at target without replay',async()=>{
 const {result}=harness(),r=await result;
 assert.equal(r.failure,null);assert.equal(r.elapsedSeconds,120);
 assert.deepEqual(r.events,['verify','open','start','log:1','checkpoint:1','start','log:2','checkpoint:2']);
});
test('W39 refuses unavailable or out-of-envelope preflight before admission',async()=>{
 for(const [sample,reason] of [[null,'telemetry-unavailable'],[{...good,gpuTempC:81},'resource-limit'],[{...good,hostCpuPercent:NaN},'telemetry-unavailable']]){
  const r=await harness({observe:()=>sample}).result;
  assert.equal(r.failure,reason);assert.deepEqual(r.events,['verify','open']);
  assert.equal(r.observations[0].reason,reason);
 }
 assert.equal(checkW39Telemetry({...good,ramFreeMiB:1023},limits),'resource-limit');
});
test('W39 telemetry fault during execution cancels drill and never checkpoints or replays',async()=>{
 for(const sample of [null,{...good,vramFreeMiB:100}]){
  let count=0,cancelled=false;
  const r=await harness({observe:()=>count++===0?good:sample,sleep:async()=>{},
   drill:({signal,append})=>new Promise(resolve=>{append('confirmed-attempt');signal.addEventListener('abort',()=>{cancelled=true;resolve({generation:1});},{once:true});})}).result;
  assert.equal(cancelled,true);assert.ok(['telemetry-unavailable','resource-limit'].includes(r.failure));
  assert.deepEqual(r.events,['verify','open','start','confirmed-attempt']);
 }
});
test('W39 cancels an active drill when the observation interval exceeds its budget',async()=>{
 let now=0,cancelled=false;
 const plan={maxGenerations:3,targetSeconds:120,limits,telemetryVersion:w39TelemetryVersion};
 const r=await harness({plan,clock:()=>now,observe:()=>({...good,coordinatorRssBytes:40000000}),
  sleep:async()=>{now+=6001;},
  drill:({signal,append})=>new Promise(resolve=>{append('confirmed-attempt');signal.addEventListener('abort',()=>{cancelled=true;resolve({generation:1});},{once:true});})}).result;
 assert.equal(cancelled,true);assert.equal(r.failure,'telemetry-gap');
 assert.equal(r.observations.at(-1).reason,'telemetry-gap');
 assert.deepEqual(r.events,['verify','open','start','confirmed-attempt']);
 assert.equal(w39SampleGapWithinBudget(0,6,limits),true);
 assert.equal(w39SampleGapWithinBudget(0,6.001,limits),false);
});
test('W39 interrupted append and unavailable terminal observation never checkpoint',async()=>{
 const r=await harness({drill:async({append})=>{append('partial');throw Error('write interrupted');}}).result;
 assert.equal(r.failure,'generation-unconfirmed');assert.deepEqual(r.events,['verify','open','start','partial']);
 let count=0;
 const t=await harness({observe:()=>count++===0?good:null}).result;
 assert.equal(t.failure,'telemetry-unavailable');assert.deepEqual(t.events,['verify','open','start','log:1']);
});
test('W39 no replay after checkpoint failure or telemetry write failure',async()=>{
 const events=[];
 const r=await harness({openJournal:()=>({startGeneration:()=>({append:x=>events.push(x),checkpoint:()=>{throw Error('bad receipt');}}),finish:(s,f)=>f})}).result;
 assert.equal(r,'generation-unconfirmed');assert.deepEqual(events,['log:1']);
 const t=await harness({recordObservation:()=>{throw Error('disk');}}).result;
 assert.equal(t.failure,'telemetry-write-failed');assert.deepEqual(t.events,['verify','open']);
});
test('W39 stops at generation limit rather than claiming endurance',async()=>{
 const r=await harness({plan:{maxGenerations:1,targetSeconds:120,limits}}).result;
 assert.equal(r.failure,'generation-limit');assert.equal(r.events.at(-1),'checkpoint:1');
});
