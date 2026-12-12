import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {runW39Campaign,checkW39Telemetry,w39SampleGapWithinBudget,w39TelemetryVersion,createW39ProcessSampler} from '../scripts/w39-campaign-runner.mjs';

import {parseW39GpuSample} from '../scripts/run-w39-endurance.mjs';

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
 const r=await harness({plan,clock:()=>now,observe:()=>({...good,coordinatorRssBytes:40000000,gpuUtilPercent:90}),
  sleep:async()=>{now+=6001;},
  drill:({signal,append})=>new Promise(resolve=>{append('confirmed-attempt');signal.addEventListener('abort',()=>{cancelled=true;resolve({generation:1});},{once:true});})}).result;
 assert.equal(cancelled,true);assert.equal(r.failure,'telemetry-gap');
 assert.equal(r.observations.at(-1).reason,'telemetry-gap');
 assert.deepEqual(r.events,['verify','open','start','confirmed-attempt']);
 assert.equal(w39SampleGapWithinBudget(0,6,limits),true);
 assert.equal(w39SampleGapWithinBudget(0,6.001,limits),false);
});
test('W39 v3 requires valid GPU utilization; v2 preserves its RSS and cadence contract',async()=>{
 const v2={...good,coordinatorRssBytes:40000000};
 assert.equal(checkW39Telemetry(v2,limits,2),null);
 assert.equal(checkW39Telemetry(good,limits,2),'telemetry-unavailable');
 for(const gpuUtilPercent of [undefined,null,NaN,Infinity,-1,101,'70']){
  assert.equal(checkW39Telemetry({...v2,gpuUtilPercent},limits,3),'telemetry-unavailable');
 }
 for(const gpuUtilPercent of [0,100])assert.equal(checkW39Telemetry({...v2,gpuUtilPercent},limits,3),null);
 let count=0,cancelled=false;
 const r=await harness({plan:{maxGenerations:3,targetSeconds:120,limits,telemetryVersion:3},
  observe:()=>count++===0?{...v2,gpuUtilPercent:95}:v2,sleep:async()=>{},
  drill:({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{cancelled=true;resolve({generation:1});},{once:true}))}).result;
 assert.equal(cancelled,true);assert.equal(r.failure,'telemetry-unavailable');
 assert.deepEqual(r.events,['verify','open','start']);
});
test('W39 GPU parser rejects ambiguous, malformed or unavailable sensor rows',()=>{
 assert.deepEqual(parseW39GpuSample(' 1234, 45, 99\r\n'),{vramFreeMiB:1234,gpuTempC:45,gpuUtilPercent:99});
 for(const input of ['','1234, 45, [N/A]','1234, 45, 101','1234, 151, 20','1234, 45','1234, 45, 0\n1234, 45, 0','1234,\n45,0','1234,45,0\n\n','999999999999999999999,45,0']){
  assert.equal(parseW39GpuSample(input),null,input);
 }
});
test('W39 v4 sampler drains in-flight reads, separates roles and preserves unknown values',async()=>{
 let active=0,maxActive=0;
 const target={pid:101,identity:'win32:638000000000000000'};
 const src={runId:'run',role:'model',wrapperPid:100,profileId:'model',requestId:null,target:()=>target,active:()=>true,closed:()=>false};
 let release,started;
 const inFlight=new Promise(r=>{release=r;});
 const first=new Promise(r=>{started=r;});
 const sampler=createW39ProcessSampler(async()=>{active++;maxActive=Math.max(active,maxActive);started();await inFlight;active--;return {status:'observed',rssBytes:1000};},{intervalMs:1});
 sampler.track(src);sampler.track({...src,role:'worker',profileId:null,requestId:'request',target:()=>null,closed:()=>true});
 await first;
 let done=false;const result=sampler.finish().then(rows=>{done=true;return rows;});
 await delay(5);assert.equal(done,false);release();
 const rows=await result;
 assert.equal(maxActive,1);assert.equal(rows[0].samples.length,1);assert.equal(rows[0].samples[0].rssBytes,1000);
 assert.deepEqual(rows[1].samples,[]);assert.equal(rows[1].target,null);
 assert.throws(()=>sampler.track(src),/bound/);
 await assert.rejects(sampler.finish(),/sealed/);
});
test('W39 v4 sampler stops on identity mismatch and never turns a bad sensor value into RSS',async()=>{
 const target={pid:101,identity:'win32:638000000000000000'},src={runId:'run',role:'worker',wrapperPid:100,profileId:null,requestId:'request',target:()=>target,active:()=>true,closed:()=>false};
 let n=0,seen;
 const second=new Promise(r=>{seen=r;});
 const sampler=createW39ProcessSampler(async()=>++n===1?{status:'observed',rssBytes:0}:(seen(),{status:'identity-mismatch'}),{intervalMs:1});
 sampler.track(src);await second;await delay(5);
 const [row]=await sampler.finish();assert.equal(n,2);
 assert.deepEqual(row.samples.map(s=>s.status),['unavailable','identity-mismatch']);
 assert.ok(row.samples.every(s=>!Object.hasOwn(s,'rssBytes')));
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
