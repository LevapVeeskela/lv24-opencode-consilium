/** Sampled whole-host memory maxima, never a per-model or continuous peak claim. */
import * as os from 'node:os';
import {inspectHardware} from './hardware.js';
export interface MemorySample {ramUsedMiB:number;vramUsedMiB:number|null}
export async function sampleMemoryUse(gpuIndex:number):Promise<MemorySample>{
  const h=await inspectHardware();
  const g=h.nvidia.status==='ok'?h.nvidia.gpus.find(g=>g.index===gpuIndex):undefined;
  return {ramUsedMiB:Math.ceil(Math.max(0,os.totalmem()-os.freemem())/1048576),vramUsedMiB:g?.usedMiB??null};
}
export function startMemorySampler(gpuIndex:number,intervalMs=500,sample:()=>Promise<MemorySample>=()=>sampleMemoryUse(gpuIndex)){
  if(!Number.isSafeInteger(gpuIndex)||gpuIndex<0||gpuIndex>63||!Number.isSafeInteger(intervalMs)||intervalMs<100||intervalMs>5000)throw new Error('Invalid memory sampler');
  const start=performance.now();
  let stopped=false,count=0,missed=0,gpuSamples=0,ramPeak:number|null=null,gpuPeak:number|null=null,ramBaseline:number|null=null,gpuBaseline:number|null=null,timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined;
  const tick=()=>{
    if(stopped)return;
    active=(async()=>{
      try{
        const s=await sample();
        if(!Number.isSafeInteger(s.ramUsedMiB)||s.ramUsedMiB<0||s.vramUsedMiB!==null&&(!Number.isSafeInteger(s.vramUsedMiB)||s.vramUsedMiB<0))throw new Error('Invalid sample');
        if(!count){ramBaseline=s.ramUsedMiB;gpuBaseline=s.vramUsedMiB;}
        count++;ramPeak=Math.max(ramPeak??0,s.ramUsedMiB);
        if(s.vramUsedMiB!==null){gpuSamples++;gpuPeak=Math.max(gpuPeak??0,s.vramUsedMiB);}
      }catch{missed++;}
    })().finally(()=>{if(!stopped)timer=setTimeout(tick,intervalMs);});
  };
  tick();
  return {async stop(){
    stopped=true;clearTimeout(timer);await active;
    return {kind:'sampled-whole-host-memory' as const,gpuIndex,intervalMs,samples:count,gpuSamples,failedSamples:missed,elapsedMs:Math.round(performance.now()-start),peakRamUsedMiB:ramPeak,peakVramUsedMiB:gpuPeak,ramBaselineMiB:ramBaseline,vramBaselineMiB:gpuBaseline,peakRamIncreaseMiB:ramPeak===null||ramBaseline===null?null:ramPeak-ramBaseline,peakVramIncreaseMiB:gpuPeak===null||gpuBaseline===null?null:gpuPeak-gpuBaseline,continuousPeak:false,modelAttribution:false};
  }};
}
