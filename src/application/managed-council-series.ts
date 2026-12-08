/** Matched council rotation. No concurrent launches, foreign eviction or automatic fallback. */
import {isRecord} from '../shared/record.js';
import {parseManagedCouncil,runManagedCouncil} from '../infrastructure/managed-council.js';
const label=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v);
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const median=(xs:number[])=>{const a=[...xs].sort((x,y)=>x-y);return a.length?a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2:null;};
export function parseManagedCouncilSeries(v:unknown){
 if(!isRecord(v)||Object.keys(v).some(k=>!['variants','cases','repetitions','minCorrectPerTrial','deadlineMs','perRunDeadlineMs','allowLaunch'].includes(k))||v.allowLaunch!==true||!Array.isArray(v.variants)||v.variants.length<2||v.variants.length>4||!Array.isArray(v.cases)||v.cases.length<3||v.cases.length>8||!int(v.repetitions,2,3)||v.variants.length*v.cases.length*v.repetitions>96||!int(v.minCorrectPerTrial,1,v.cases.length)||!int(v.deadlineMs,1000,600000)||!int(v.perRunDeadlineMs,1000,v.deadlineMs))throw Error('Invalid council series');
 const seen=new Set<string>(),variants=v.variants.map(x=>{
  if(!isRecord(x)||Object.keys(x).some(k=>!['id','launches','experts','chair','comparison'].includes(k))||!label(x.id)||seen.has(x.id))throw Error('Invalid council variant');
  seen.add(x.id);
  const manifest={launches:x.launches,experts:x.experts,chair:x.chair,...(x.comparison===undefined?{}:{comparison:x.comparison}),cases:v.cases,deadlineMs:v.perRunDeadlineMs,allowLaunch:true};
  return {id:x.id,manifest,parsed:parseManagedCouncil(manifest)};
 });
 const first=variants[0].parsed.launches[0];
 if(variants.some(x=>x.parsed.launches.some(l=>l.deviceId!==first.deviceId||l.leaseDir!==first.leaseDir||l.gpuIndex!==first.gpuIndex||JSON.stringify(l.reserve)!==JSON.stringify(first.reserve))))throw Error('Series requires one cooperating device namespace');
 return {variants,cases:variants[0].parsed.cases,repetitions:v.repetitions,minCorrectPerTrial:v.minCorrectPerTrial,deadlineMs:v.deadlineMs,perRunDeadlineMs:v.perRunDeadlineMs};
}
/** A receipt must refer to the exact case set and configuration, and confirm complete cleanup. */
function validateCompleted(r:unknown,caseIds:string[],caseHash:string,configurationHash:string,attempts:number,seen:Set<string>){
 if(!isRecord(r)||r.schemaVersion!==1||r.mode!=='benchmark'||r.scoring!=='chair-exact-match-v1'||r.caseHash!==caseHash||r.configurationHash!==configurationHash||r.status!=='completed'||r.execution!==true||r.ownedProcessesExited!==true||r.leaseStatus!=='released'||r.evidenceRecorded!==true||typeof r.runId!=='string'||!/^[a-f0-9-]{36}$/.test(r.runId)||seen.has(r.runId)||!isRecord(r.report)||r.report.status!=='completed'||r.report.completed!==caseIds.length||!Array.isArray(r.report.rows)||r.report.rows.length!==caseIds.length)throw Error('Unconfirmed or mismatched council receipt');
 seen.add(r.runId);
 const rows=r.report.rows.map((x,i)=>{
  if(!isRecord(x)||x.caseId!==caseIds[i]||x.status!=='completed'||typeof x.correct!=='boolean'||!int(x.wallMs,1,600000)||!Array.isArray(x.attempts)||x.attempts.length!==attempts||x.attempts.filter(a=>isRecord(a)&&a.phase==='chair').length!==1||x.attempts.some(a=>!isRecord(a)||(a.phase!=='expert'&&a.phase!=='chair')||a.success!==true||a.cleanup!=='remote-terminal'))throw Error('Invalid council case receipt');
  return {caseId:x.caseId,correct:x.correct,wallMs:x.wallMs};
 });
 if(r.report.correct!==rows.filter(x=>x.correct).length)throw Error('Contradictory scoring');
 return rows;
}

export async function runManagedCouncilSeries(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},runner:typeof runManagedCouncil=runManagedCouncil){
 const p=parseManagedCouncilSeries(input);
 // Pure canonical previews are computed by the real implementation, not by an injected runner.
 const variants=await Promise.all(p.variants.map(async v=>{const r=await runManagedCouncil(v.manifest,{dryRun:true});return {id:v.id,configurationHash:r.configurationHash as string,caseHash:r.caseHash as string,attempts:v.parsed.experts.length+1};}));
 if(new Set(variants.map(v=>v.configurationHash)).size!==variants.length)throw Error('Duplicate council configurations');
 const base={schemaVersion:1,scoring:'chair-exact-match-v1',caseIds:p.cases.map(c=>c.id),caseHash:variants[0].caseHash,variants:variants.map(({id,configurationHash,attempts})=>({id,configurationHash,attempts})),repetitions:p.repetitions,minCorrectPerTrial:p.minCorrectPerTrial};
 const order=Array.from({length:p.repetitions},(_,i)=>variants.map((_,j)=>({trial:i+1,variantId:variants[(i+j)%variants.length].id}))).flat();
 if(options.dryRun)return {...base,status:'planned',execution:false,order};
 const start=performance.now(),ctl=new AbortController(),cancel=()=>ctl.abort();
 options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
 const timer=setTimeout(cancel,p.deadlineMs),runs:Record<string,unknown>[]=[],seen=new Set<string>();
 let halted=false,executed=false,dispatchAttempted=false;
 try{
  for(const cell of order){
   const variant=variants.find(v=>v.id===cell.variantId)!;
   if(halted||ctl.signal.aborted||p.deadlineMs-(performance.now()-start)<p.perRunDeadlineMs){halted=true;runs.push({...cell,status:'skipped'});continue;}
   try{
    dispatchAttempted=true;
    const r=await runner(p.variants.find(v=>v.id===cell.variantId)!.manifest,{signal:ctl.signal});
    if(r.execution===true)executed=true;
    const rows=validateCompleted(r,base.caseIds,base.caseHash,variant.configurationHash,variant.attempts,seen);
    runs.push({...cell,status:'completed',runId:r.runId,caseHash:base.caseHash,configurationHash:variant.configurationHash,rows});
   }catch{halted=true;runs.push({...cell,status:'unconfirmed'});}
  }
  const evidence={...base,runs};
  return {...evidence,...compareManagedCouncilSeries(evidence),execution:executed,dispatchAttempted,limitations:['rotated-order-not-randomized','per-run-device-lease','no-exclusive-series-reservation','no-phase-level-eviction','operator-owned-unverified-evidence']};
 }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
}

/** Descriptive matched comparison, never a statistical significance claim. */
export function compareManagedCouncilSeries(input:unknown){
 if(!isRecord(input)||input.schemaVersion!==1||input.scoring!=='chair-exact-match-v1'||!hex(input.caseHash)||!Array.isArray(input.caseIds)||input.caseIds.length<3||input.caseIds.length>8||input.caseIds.some(x=>!label(x))||new Set(input.caseIds).size!==input.caseIds.length||!Array.isArray(input.variants)||input.variants.length<2||input.variants.length>4||!int(input.repetitions,2,3)||!int(input.minCorrectPerTrial,1,input.caseIds.length)||!Array.isArray(input.runs)||input.runs.length!==input.variants.length*input.repetitions)throw Error('Invalid council series evidence');
 const variants=input.variants.map(v=>{if(!isRecord(v)||Object.keys(v).length!==3||!label(v.id)||!hex(v.configurationHash)||!int(v.attempts,2,5))throw Error('Invalid variant evidence');return {id:v.id,configurationHash:v.configurationHash,attempts:v.attempts};});
 if(new Set(variants.map(v=>v.id)).size!==variants.length||new Set(variants.map(v=>v.configurationHash)).size!==variants.length)throw Error('Duplicate variant evidence');
 const cells=new Set<string>(),ids=new Set<string>(),caseIds=input.caseIds as string[];
 const runs=input.runs.map(r=>{
  if(!isRecord(r)||!int(r.trial,1,Number(input.repetitions))||!label(r.variantId)||!variants.some(v=>v.id===r.variantId)||typeof r.status!=='string'||!['completed','skipped','unconfirmed'].includes(r.status))throw Error('Invalid run evidence');
  const cell=r.trial+':'+r.variantId;if(cells.has(cell))throw Error('Duplicate run cell');cells.add(cell);
  if(r.status!=='completed'){if(Object.keys(r).length!==3)throw Error('Unexpected nonterminal data');return {trial:r.trial,variantId:r.variantId,status:r.status,rows:[]};}
  if(Object.keys(r).length!==7||r.caseHash!==input.caseHash||r.configurationHash!==variants.find(v=>v.id===r.variantId)?.configurationHash||typeof r.runId!=='string'||!/^[a-f0-9-]{36}$/.test(r.runId)||ids.has(r.runId)||!Array.isArray(r.rows)||r.rows.length!==caseIds.length)throw Error('Invalid completed run evidence');
  ids.add(r.runId);
  return {trial:r.trial,variantId:r.variantId,status:r.status,rows:r.rows.map((x,i)=>{if(!isRecord(x)||Object.keys(x).length!==3||x.caseId!==caseIds[i]||typeof x.correct!=='boolean'||!int(x.wallMs,1,600000))throw Error('Invalid matched case');return {caseId:caseIds[i],correct:x.correct,wallMs:x.wallMs};})};
 });
 const complete=runs.every(r=>r.status==='completed'),results=variants.map(v=>{
  const rs=runs.filter(r=>r.variantId===v.id),rows=rs.flatMap(r=>r.rows),qualified=rs.every(r=>r.status==='completed'&&r.rows.filter(x=>x.correct).length>=Number(input.minCorrectPerTrial));
  return {...v,qualified,correct:rows.filter(r=>r.correct).length,completed:rows.length,planned:caseIds.length*Number(input.repetitions),medianWallMs:median(rows.map(r=>r.wallMs)),perCase:caseIds.map(caseId=>({caseId,correct:rows.filter(r=>r.caseId===caseId&&r.correct).length,completed:rows.filter(r=>r.caseId===caseId).length}))};
 });
 const ranked=complete?results.filter(r=>r.qualified).sort((a,b)=>b.correct-a.correct||a.medianWallMs!-b.medianWallMs!||a.id.localeCompare(b.id)):[];
 return {schemaVersion:1,status:complete?'completed':'partial',execution:false,uniqueCases:caseIds.length,results,recommendedVariant:ranked[0]?.id??null,evidenceTrust:'operator-supplied-unverified',statisticalInference:'none-repeated-cases-not-independent'};
}

/** Select from explicit matched historical council evidence, then run a new local task. */
export async function runSelectedManagedCouncil(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 if(!isRecord(input)||Object.keys(input).length!==3||!isRecord(input.series)||!isRecord(input.evidence)||typeof input.task!=='string')throw Error('Invalid selected council manifest');
 const series=parseManagedCouncilSeries(input.series),preview=await runManagedCouncilSeries(input.series,{dryRun:true});
 const evidence=input.evidence,comparison=compareManagedCouncilSeries(evidence),evVariants=evidence.variants;
 if(evidence.caseHash!==preview.caseHash||evidence.repetitions!==preview.repetitions||evidence.minCorrectPerTrial!==preview.minCorrectPerTrial||JSON.stringify(evidence.caseIds)!==JSON.stringify(preview.caseIds)||!Array.isArray(evVariants)||evVariants.length!==preview.variants.length||preview.variants.some(v=>!evVariants.some((x:unknown)=>isRecord(x)&&x.id===v.id&&x.configurationHash===v.configurationHash&&x.attempts===v.attempts)))throw Error('Evidence differs from approved series');
 // Validate every alternative for the new task before any execution.
 const manifests=series.variants.map(v=>{const {cases:ignored,...m}=v.manifest;const manifest={...m,task:input.task};parseManagedCouncil(manifest);return {id:v.id,manifest};});
 if(comparison.status!=='completed'||!comparison.recommendedVariant)return {schemaVersion:1,status:'insufficient',execution:false,reason:'no-complete-qualified-council-evidence'};
 const selected=manifests.find(m=>m.id===comparison.recommendedVariant)!;
 const receipt=await runManagedCouncil(selected.manifest,options);
 return {schemaVersion:1,status:receipt.status,execution:receipt.execution,selectedVariant:selected.id,evidenceCaseHash:evidence.caseHash,receipt,limitations:['explicit-approved-topology-only','fresh-resource-admission','historical-short-case-evidence','no-automatic-fallback','no-general-quality-guarantee']};
}
