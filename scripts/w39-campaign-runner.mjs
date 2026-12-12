/** Sequential single-use W39 orchestration; execution requires an explicitly supplied drill. */
import {setTimeout as delay} from 'node:timers/promises';

const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
export const w39TelemetryVersion=4;
export const hasW39Cadence=version=>[2,3,4].includes(version);
export const hasW39GpuUtil=version=>version===3||version===4;
export const w39ProcessSampleLimit=600;
export const w39ObservationTimeoutMs=5000;

export function checkW39Telemetry(sample,limits,version){
 if(!sample||!finite(sample.ramFreeMiB,0,1048576)||!finite(sample.vramFreeMiB,0,1048576)||
    !finite(sample.gpuTempC,0,150)||!finite(sample.hostCpuPercent,0,100)||
    (hasW39Cadence(version)&&(!Number.isSafeInteger(sample.coordinatorRssBytes)||sample.coordinatorRssBytes<=0))||
    (hasW39GpuUtil(version)&&!finite(sample.gpuUtilPercent,0,100)))return 'telemetry-unavailable';
 if(sample.ramFreeMiB<limits.minRamFreeMiB||sample.vramFreeMiB<limits.minVramFreeMiB||
    sample.gpuTempC>limits.maxGpuTempC||sample.hostCpuPercent>limits.maxHostCpuPercent)return 'resource-limit';
 return null;
}

export function w39SampleGapWithinBudget(previousSeconds,nextSeconds,limits){
 const gapMs=(nextSeconds-previousSeconds)*1000;
 return gapMs>=0&&gapMs<=limits.pollIntervalMs+w39ObservationTimeoutMs;
}

/** Bounded asynchronous sampling of actual launcher-owned targets. A fast
 * exit may yield no samples; missing observations are never zero RSS. */
export function createW39ProcessSampler(observe,{intervalMs=500,clock=()=>performance.now()}={}){
 const start=clock(),entries=[],ctl=new AbortController();
 let sealed=false;
 const elapsed=()=>Math.max(0,Math.round(clock()-start));
 const same=(a,b)=>a?.pid===b?.pid&&a?.identity===b?.identity;
 const track=source=>{
  if(sealed||entries.length>=13)throw Error('W39 process registration exceeds its bound');
  const entry={source,target:null,samples:[],error:null,task:null};
  entries.push(entry);
  entry.task=(async()=>{
   try{
    while(!ctl.signal.aborted&&!source.closed()&&entry.samples.length<w39ProcessSampleLimit){
     const target=source.target();
     if(target){
      if(entry.target&&!same(target,entry.target))throw Error('W39 target changed');
      entry.target={...target};
      if(source.active()){
       let value;
       try{value=await observe(entry.target);}catch{value={status:'unavailable'};}
       const sample=value?.status==='observed'&&Number.isSafeInteger(value.rssBytes)&&value.rssBytes>0?
        {status:'observed',rssBytes:value.rssBytes}:value?.status==='identity-mismatch'?{status:'identity-mismatch'}:{status:'unavailable'};
       entry.samples.push({elapsedMs:elapsed(),...sample});
       if(sample.status==='identity-mismatch')break;
      }
     }
     await delay(intervalMs,undefined,{signal:ctl.signal});
    }
   }catch(e){if(!ctl.signal.aborted||e?.name!=='AbortError')entry.error=e;}
  })();
 };
 const finish=async()=>{
  if(sealed)throw Error('W39 process sampler already sealed');
  sealed=true;ctl.abort();
  await Promise.all(entries.map(e=>e.task));
  return entries.map(({source,target,samples,error})=>{
   if(error)throw error;
   const final=source.target();
   if(target&&!same(target,final))throw Error('W39 target changed');
   const {runId,role,wrapperPid,profileId,requestId}=source;
   return {runId,role,wrapperPid,profileId,requestId,target:final,samples};
  });
 };
 return {track,finish};
}

/** The drill must await its own terminal cleanup on cancellation; no retry.
 * Observations are recorded separately from the historical 14-line drill log.
 * No success checkpoint follows a failed or missing telemetry observation.
 */
export async function runW39Campaign({plan,verify,openJournal,observe,recordObservation,drill,finalizeReceipt=receipt=>receipt,signal,clock=()=>performance.now(),
 sleep=(ms,signal)=>delay(ms,undefined,{signal})}){
 await verify();
 const journal=openJournal(),start=clock();
 let failure=null,lastSampleSeconds;
 const elapsed=()=>Math.max(0,(clock()-start)/1000);
 const sample=async(index,phase)=>{
  let value;
  try{value=await observe();}catch{value=null;}
  const at=elapsed();
  let reason=checkW39Telemetry(value,plan.limits,plan.telemetryVersion);
  if(hasW39Cadence(plan.telemetryVersion)&&lastSampleSeconds!==undefined&&
     !w39SampleGapWithinBudget(lastSampleSeconds,at,plan.limits))reason??='telemetry-gap';
  lastSampleSeconds=at;
  try{await recordObservation({generation:index,phase,elapsedSeconds:at,sample:value??null,reason});}
  catch{return 'telemetry-write-failed';}
  return reason;
 };
 for(let index=1;index<=plan.maxGenerations;index++){
  if(signal?.aborted){failure='operator-cancelled';break;}
  lastSampleSeconds=undefined;
  failure=await sample(index,'preflight');
  if(failure)break;
  const ctl=new AbortController(),monitorCtl=new AbortController();
  const cancel=()=>{failure??='operator-cancelled';ctl.abort();monitorCtl.abort();};
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  let monitor;
  try{
   if(failure)break;
   const generation=journal.startGeneration();
   monitor=(async()=>{
    try{
     while(!monitorCtl.signal.aborted){
      await sleep(plan.limits.pollIntervalMs,monitorCtl.signal);
      if(monitorCtl.signal.aborted)break;
      const reason=await sample(index,'running');
      if(reason){failure??=reason;ctl.abort();break;}
     }
    }catch{if(!monitorCtl.signal.aborted){failure??='telemetry-unavailable';ctl.abort();}}
   })();
   let receipt;
   try{receipt=await drill({generation:index,signal:ctl.signal,append:text=>generation.append(text)});}
   finally{monitorCtl.abort();await monitor;}
   if(failure||ctl.signal.aborted){failure??='operator-cancelled';break;}
   failure=await sample(index,'terminal');
   if(failure)break;
   if(signal?.aborted){failure='operator-cancelled';break;}
   const finalized=await finalizeReceipt(receipt,index);
   if(signal?.aborted||ctl.signal.aborted){failure??='operator-cancelled';break;}
   generation.checkpoint(finalized);
  }catch{failure??='generation-unconfirmed';ctl.abort();break;}
  finally{monitorCtl.abort();signal?.removeEventListener('abort',cancel);}
  if(elapsed()>=plan.targetSeconds)break;
  if(index===plan.maxGenerations)failure='generation-limit';
 }
 return journal.finish(elapsed(),failure);
}
