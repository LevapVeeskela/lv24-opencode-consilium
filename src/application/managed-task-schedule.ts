/** Explicit local task routing and residency-aware batches. No implicit model choice. */
import {isRecord} from '../shared/record.js';
import {parseManagedCouncil,runManagedCouncil} from '../infrastructure/managed-council.js';
const label=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v);
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
export function parseManagedTaskSchedule(v:unknown){
 if(!isRecord(v)||Object.keys(v).some(k=>!['variants','tasks','order','deadlineMs','perBatchDeadlineMs','allowLaunch'].includes(k))||v.allowLaunch!==true||(v.order!=='fifo'&&v.order!=='group-independent')||!Array.isArray(v.variants)||!v.variants.length||v.variants.length>4||!Array.isArray(v.tasks)||!v.tasks.length||v.tasks.length>16||!int(v.deadlineMs,1000,600000)||!int(v.perBatchDeadlineMs,1000,v.deadlineMs))throw Error('Invalid managed task schedule');
 const ids=new Set<string>();
 const variants=v.variants.map(x=>{
  if(!isRecord(x)||Object.keys(x).some(k=>!['id','launches','experts','chair','comparison'].includes(k))||!label(x.id)||ids.has(x.id))throw Error('Invalid schedule variant');
  ids.add(x.id);
  const manifest={launches:x.launches,experts:x.experts,chair:x.chair,...(x.comparison===undefined?{}:{comparison:x.comparison}),deadlineMs:v.perBatchDeadlineMs,allowLaunch:true};
  const parsed=parseManagedCouncil({...manifest,task:'Schedule placeholder'});
  return {id:x.id,manifest,parsed};
 });
 const first=variants[0].parsed.launches[0];
 if(variants.some(x=>x.parsed.launches.some(l=>l.deviceId!==first.deviceId||l.leaseDir!==first.leaseDir||l.gpuIndex!==first.gpuIndex||JSON.stringify(l.reserve)!==JSON.stringify(first.reserve))))throw Error('Schedule requires one cooperating device namespace');
 const seen=new Set<string>();
 const tasks=v.tasks.map(t=>{
  if(!isRecord(t)||Object.keys(t).length!==3||!label(t.id)||seen.has(t.id)||!label(t.variantId)||!ids.has(t.variantId)||typeof t.task!=='string')throw Error('Invalid scheduled task');
  seen.add(t.id);return {id:t.id,variantId:t.variantId,task:t.task};
 });
 if(variants.some(x=>!tasks.some(t=>t.variantId===x.id)))throw Error('Unused schedule variant');
 const ordered=v.order==='fifo'?tasks:[...new Set(tasks.map(t=>t.variantId))].flatMap(id=>tasks.filter(t=>t.variantId===id));
 const batches:{variantId:string;tasks:typeof tasks}[]=[];
 for(const t of ordered){const b=batches.at(-1);if(b?.variantId===t.variantId&&b.tasks.length<8)b.tasks.push(t);else batches.push({variantId:t.variantId,tasks:[t]});}
 const plan=batches.map(b=>{
  const topology=variants.find(x=>x.id===b.variantId)!.manifest;
  const manifest=b.tasks.length===1?{...topology,task:b.tasks[0].task}:{...topology,tasks:b.tasks.map(t=>({id:t.id,task:t.task}))};
  parseManagedCouncil(manifest);
  return {...b,manifest};
 });
 return {tasks,plan,order:v.order,deadlineMs:v.deadlineMs,perBatchDeadlineMs:v.perBatchDeadlineMs};
}

export async function runManagedTaskSchedule(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},runner:typeof runManagedCouncil=runManagedCouncil){
 const p=parseManagedTaskSchedule(input),base={schemaVersion:1,order:p.order,batches:p.plan.map(b=>({variantId:b.variantId,taskIds:b.tasks.map(t=>t.id)})),plannedBatches:p.plan.length,plannedTasks:p.tasks.length};
 if(options.dryRun)return {...base,status:'planned',execution:false};
 const ctl=new AbortController(),cancel=()=>ctl.abort(),start=performance.now();
 options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
 const timer=setTimeout(cancel,p.deadlineMs),receipts:Record<string,unknown>[]=[],answers=new Map<string,string>(),seen=new Set<string>();
 let halted=false,executed=false,dispatchAttempted=false;
 try{
  for(const [i,b] of p.plan.entries()){
   if(halted||ctl.signal.aborted||p.deadlineMs-(performance.now()-start)<p.perBatchDeadlineMs){halted=true;receipts.push({batch:i,status:'skipped'});continue;}
   try{
    const preview=await runManagedCouncil(b.manifest,{dryRun:true});
    dispatchAttempted=true;
    const r=await runner(b.manifest,{signal:ctl.signal});if(r.execution===true)executed=true;
    if(r.status!=='completed'||r.execution!==true||r.ownedProcessesExited!==true||r.leaseStatus!=='released'||r.evidenceRecorded!==true||r.configurationHash!==preview.configurationHash||r.caseHash!==preview.caseHash||typeof r.runId!=='string'||seen.has(r.runId)||!isRecord(r.report)||r.report.completed!==b.tasks.length||r.report.status!=='completed'||r.report.correct!==null)throw Error('Unconfirmed schedule receipt');
    const proposed=b.tasks.length===1?[{caseId:b.tasks[0].id,answer:r.answer}]:r.answers;
    if(!Array.isArray(proposed)||proposed.length!==b.tasks.length||proposed.some((x,j)=>!isRecord(x)||x.caseId!==b.tasks[j].id||typeof x.answer!=='string'||!x.answer.trim()||Buffer.byteLength(x.answer)>30000))throw Error('Invalid schedule answers');
    seen.add(r.runId);for(const x of proposed)answers.set(x.caseId,x.answer);
    receipts.push({batch:i,status:'completed',runId:r.runId,serverLaunches:r.serverLaunches,startupWallMs:r.startupWallMs});
   }catch{halted=true;receipts.push({batch:i,status:'unconfirmed'});}
  }
  return {...base,status:answers.size===p.tasks.length?'completed':'partial',execution:executed,dispatchAttempted,completed:answers.size,receipts,answers:p.tasks.map(t=>({taskId:t.id,variantId:t.variantId,answer:answers.get(t.id)??null})),limitations:['explicit-task-routing','reordering-only-by-explicit-independent-policy','fresh-admission-per-batch','no-phase-level-eviction','no-exclusive-lease-across-batches']};
 }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
}
