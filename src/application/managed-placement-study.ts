/** Matched placement study with a disjoint held-out gate. No automatic route mutation. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {parseManagedBenchmark,runManagedBenchmark} from '../infrastructure/managed-benchmark.js';
import {realpathSync,lstatSync,openSync,readSync,closeSync,readFileSync} from 'node:fs';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const median=(xs:number[])=>{const a=[...xs].sort((a,b)=>a-b);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;};
export function parseManagedPlacementStudy(v:unknown){
 if(!isRecord(v)||Object.keys(v).some(k=>!['launches','cases','heldOutCases','warmup','trials','minCorrectPerTrial','minCorrectHeldOut','maxRamMiB','maxVramMiB','minContextTokens','deadlineMs','perRunDeadlineMs','maxOutputTokens','allowLaunch'].includes(k))||v.allowLaunch!==true||!Array.isArray(v.launches)||v.launches.length<2||v.launches.length>4||!Array.isArray(v.cases)||!Array.isArray(v.heldOutCases)||!int(v.trials,2,3)||!int(v.minCorrectPerTrial,1,v.cases.length)||!int(v.minCorrectHeldOut,1,v.heldOutCases.length)||!int(v.maxRamMiB,1,1048576)||!int(v.maxVramMiB,0,1048576)||!int(v.minContextTokens,512,32768)||!int(v.deadlineMs,1000,600000)||!int(v.perRunDeadlineMs,1000,v.deadlineMs)||!int(v.maxOutputTokens,1,64))throw Error('Invalid placement study');
 const launches=v.launches.map(l=>{
  if(!isRecord(l)||Object.keys(l).some(k=>['cases','warmup','repetitions','deadlineMs','maxOutputTokens'].includes(k)))throw Error('Invalid placement launch');
  const spec={...l,cases:v.cases,warmup:v.warmup,repetitions:1,deadlineMs:v.perRunDeadlineMs,maxOutputTokens:v.maxOutputTokens};
  const train=parseManagedBenchmark(spec),held=parseManagedBenchmark({...spec,cases:v.heldOutCases});
  return {train,held};
 });
 const first=launches[0].train,ids=launches.map(l=>l.train.profileId);
 if(new Set(ids).size!==ids.length||launches.some(({train:l})=>l.deviceId!==first.deviceId||l.leaseDir!==first.leaseDir||l.gpuIndex!==first.gpuIndex||l.modelFile!==first.modelFile||l.executable!==first.executable||l.contextTokens<Number(v.minContextTokens)||JSON.stringify(l.reserve)!==JSON.stringify(first.reserve)))throw Error('Placement study requires shared files/device and minimum context');
 const variants=launches.map(({train:l})=>hash([l.gpuLayers,l.cpuMoe,l.cpuMoeLayers??null,l.contextTokens,l.kv]));
 if(new Set(variants).size!==variants.length)throw Error('Duplicate placement');
 const cases=first.cases,held=launches[0].held.cases;
 if(new Set(cases.map(c=>c.task)).size!==cases.length||new Set(held.map(c=>c.task)).size!==held.length||held.some(c=>cases.some(t=>t.id===c.id||t.task===c.task)))throw Error('Held-out cases must be disjoint');
 if(first.warmup&&[...cases,...held].some(c=>c.task===first.warmup!.task))throw Error('Warmup overlaps scored cases');
 return {launches,cases,held,trials:v.trials,minCorrectPerTrial:v.minCorrectPerTrial,minCorrectHeldOut:v.minCorrectHeldOut,maxRamMiB:v.maxRamMiB,maxVramMiB:v.maxVramMiB,deadlineMs:v.deadlineMs,perRunDeadlineMs:v.perRunDeadlineMs};
}
function fileIdentity(path:string,full:boolean){
 const real=realpathSync(path),s=lstatSync(real);
 if(!s.isFile()||full&&s.size>256*1024*1024)throw Error('Invalid study file');
 const fd=openSync(real,'r');try{const head=Buffer.alloc(Math.min(s.size,65536)),n=readSync(fd,head,0,head.length,0);if(n!==head.length)throw Error('Short file read');return {size:s.size,mtimeMs:s.mtimeMs,digest:createHash('sha256').update(full?readFileSync(fd):head).digest('hex'),scope:full?'full-runtime':'first-64KiB'};}finally{closeSync(fd);}
}

export async function runManagedPlacementStudy(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},runner:typeof runManagedBenchmark=runManagedBenchmark){
 const p=parseManagedPlacementStudy(input),base={schemaVersion:1,caseHash:hash(p.cases),heldOutHash:hash(p.held),trials:p.trials,candidates:p.launches.map(({train:l})=>({id:l.profileId,contextTokens:l.contextTokens,kv:l.kv,gpuLayers:l.gpuLayers,cpuMoe:l.cpuMoe,cpuMoeLayers:l.cpuMoeLayers??null})),limitations:['operator-defined-exact-answer-cases','observed-whole-host-memory','requested-not-attested-layer-placement','held-out-single-trial','no-automatic-route-mutation','weight-prefix-hash-not-full-attestation']};
 if(options.dryRun)return {...base,status:'planned',execution:false};
 if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
 const first=p.launches[0].train,identity=()=>({runtime:fileIdentity(first.executable,true),weights:fileIdentity(first.modelFile,false)}),files=identity();
 const start=performance.now(),ctl=new AbortController(),cancel=()=>ctl.abort();
 options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
 const timer=setTimeout(cancel,p.deadlineMs),runs:Record<string,unknown>[]=[],seen=new Set<string>();
 let executed=false,halted=false,dispatchAttempted=false;
 const run=async(spec:ReturnType<typeof parseManagedBenchmark>,trial:number,heldOut:boolean)=>{
  if(halted||ctl.signal.aborted||p.deadlineMs-(performance.now()-start)<p.perRunDeadlineMs)return undefined;
  try{
   if(JSON.stringify(identity())!==JSON.stringify(files))throw Error('Files changed');
   const preview=await runManagedBenchmark(spec,{dryRun:true});
   dispatchAttempted=true;
   const r=await runner(spec,{signal:ctl.signal});if(r.execution===true)executed=true;
   if(r.status!=='completed'||r.execution!==true||r.ownedProcessExited!==true||r.leaseStatus!=='released'||r.evidenceRecorded!==true||typeof r.launchRunId!=='string'||seen.has(r.launchRunId)||r.caseHash!==preview.caseHash||r.configurationHash!==preview.configurationHash||JSON.stringify(identity())!==JSON.stringify(files)||!isRecord(r.report)||r.report.completed!==spec.cases.length||!Array.isArray(r.report.rows)||r.report.rows.length!==spec.cases.length)throw Error('Unconfirmed placement result');
   const rows=r.report.rows.map((row,i)=>{
    if(!isRecord(row)||row.trial!==1||row.caseId!==spec.cases[i].id||!isRecord(row.receipt)||row.receipt.status!=='completed'||row.receipt.leaseStatus!=='released'||!isRecord(row.receipt.metrics))throw Error('Invalid case result');
    const m=row.receipt.metrics,mem=m.peakMemory;
    if(typeof m.exactMatch!=='boolean'||!int(m.wallMs,1,600000)||!isRecord(mem)||mem.kind!=='sampled-whole-host-memory'||!int(mem.peakRamUsedMiB,0,1048576)||!int(mem.peakVramUsedMiB,0,1048576))throw Error('Invalid placement metrics');
    return {caseId:row.caseId,correct:m.exactMatch,wallMs:m.wallMs,peakRamMiB:mem.peakRamUsedMiB,peakVramMiB:mem.peakVramUsedMiB};
   });
   const correct=rows.filter(x=>x.correct).length,peakRamMiB=Math.max(...rows.map(x=>x.peakRamMiB)),peakVramMiB=Math.max(...rows.map(x=>x.peakVramMiB));
   if(r.report.correct!==correct)throw Error('Contradictory placement score');
   seen.add(r.launchRunId);
   const qualified=correct>=(heldOut?p.minCorrectHeldOut:p.minCorrectPerTrial)&&peakRamMiB<=p.maxRamMiB&&peakVramMiB<=p.maxVramMiB;
   const result={profileId:spec.profileId,trial,heldOut,status:'completed',configurationHash:r.configurationHash,launchRunId:r.launchRunId,correct,qualified,medianWallMs:median(rows.map(x=>x.wallMs)),peakRamMiB,peakVramMiB,rows};runs.push(result);return result;
  }catch{halted=true;runs.push({profileId:spec.profileId,trial,heldOut,status:'unconfirmed'});return undefined;}
 };

 try{
  const results=new Map<string,NonNullable<Awaited<ReturnType<typeof run>>>[]>();
  for(let trial=0;trial<p.trials&&!halted;trial++)for(let i=0;i<p.launches.length;i++){
   const l=p.launches[(i+trial)%p.launches.length],r=await run(l.train,trial+1,false);
   if(!r){halted=true;break;}
   const prior=results.get(l.train.profileId)??[];prior.push(r);results.set(l.train.profileId,prior);
  }
  const ranked=p.launches.flatMap(({train:l})=>{
   const rs=results.get(l.profileId)??[];
   return rs.length!==p.trials||rs.some(x=>!x.qualified)?[]:[{profileId:l.profileId,correct:rs.reduce((s,x)=>s+x.correct,0),medianWallMs:median(rs.flatMap(x=>x.rows.map(r=>r.wallMs))),peakVramMiB:Math.max(...rs.map(x=>x.peakVramMiB))}];
  }).sort((a,b)=>b.correct-a.correct||a.medianWallMs-b.medianWallMs||a.peakVramMiB-b.peakVramMiB||a.profileId.localeCompare(b.profileId));
  const winner=ranked[0];
  const held=halted||!winner?undefined:await run(p.launches.find(x=>x.train.profileId===winner.profileId)!.held,1,true);
  const recommended=!halted&&held?.qualified&&!ctl.signal.aborted?winner.profileId:null;
  return {...base,status:halted||ctl.signal.aborted||winner&&!held?'partial':recommended?'completed':'insufficient',execution:executed,dispatchAttempted,files,runs,ranked,recommendedProfile:recommended};
 }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
}
