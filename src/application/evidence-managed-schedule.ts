/** Select workload routes from matched, explicitly approved historical council series. */
import {isRecord} from '../shared/record.js';
import {runManagedCouncilSeries,compareManagedCouncilSeries} from './managed-council-series.js';
import {runAutoManagedSchedule,parseAutoManagedSchedule} from './auto-managed-schedule.js';
const kinds=['coding','review','reasoning','translation','writing','general'];
export async function runEvidenceManagedSchedule(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 if(!isRecord(input)||Object.keys(input).some(k=>!['variants','tasks','qualifications','order','deadlineMs','perBatchDeadlineMs','allowLaunch'].includes(k))||!Array.isArray(input.qualifications)||input.qualifications.length<1||input.qualifications.length>6)throw Error('Invalid evidence schedule');
 const {qualifications,...base}=input;
 // Validate the entire schedule, even if no category is ultimately qualified.
 const parsed=parseAutoManagedSchedule({...base,routes:{}});
 const routes:Record<string,string>={},decisions:Record<string,unknown>[]=[],categories=new Set<string>(),runs=new Set<string>(),caseSets=new Set<string>();
 for(const q of qualifications){
  if(!isRecord(q)||Object.keys(q).some(k=>!['workload','cases','repetitions','minCorrectPerTrial','deadlineMs','perRunDeadlineMs','evidence'].includes(k))||typeof q.workload!=='string'||!kinds.includes(q.workload)||categories.has(q.workload)||!isRecord(q.evidence))throw Error('Invalid workload qualification');
  categories.add(q.workload);
  const series={variants:base.variants,cases:q.cases,repetitions:q.repetitions,minCorrectPerTrial:q.minCorrectPerTrial,deadlineMs:q.deadlineMs,perRunDeadlineMs:q.perRunDeadlineMs,allowLaunch:true};
  const preview=await runManagedCouncilSeries(series,{dryRun:true});
  const evidence=q.evidence,comparison=compareManagedCouncilSeries(evidence),ev=evidence.variants;
  if(evidence.caseHash!==preview.caseHash||evidence.repetitions!==preview.repetitions||evidence.minCorrectPerTrial!==preview.minCorrectPerTrial||JSON.stringify(evidence.caseIds)!==JSON.stringify(preview.caseIds)||!Array.isArray(ev)||ev.length!==preview.variants.length||preview.variants.some(v=>!ev.some(x=>isRecord(x)&&x.id===v.id&&x.configurationHash===v.configurationHash&&x.attempts===v.attempts)))throw Error('Workload evidence differs from approved series');
  if(caseSets.has(preview.caseHash))throw Error('Duplicate workload case set');
  caseSets.add(preview.caseHash);
  for(const r of evidence.runs as Record<string,unknown>[]){if(r.status==='completed'){const id=String(r.runId);if(runs.has(id))throw Error('Reused workload receipt');runs.add(id);}}
  const chosen=comparison.status==='completed'?comparison.recommendedVariant:null;
  if(chosen)routes[q.workload]=chosen;
  decisions.push({workload:q.workload,caseHash:preview.caseHash,uniqueCases:comparison.uniqueCases,selectedVariant:chosen,results:comparison.results.map(r=>({id:r.id,qualified:r.qualified,correct:r.correct,planned:r.planned,medianWallMs:r.medianWallMs}))});
 }
 const missing=parsed.decisions.filter(d=>!Object.hasOwn(routes,d.workload)).map(d=>d.id);
 const report={schemaVersion:1,qualification:decisions,limitations:['operator-labeled-workloads','operator-supplied-unverified-evidence','matched-exact-answer-cases-only','no-cross-workload-fallback','fresh-admission-per-batch','no-general-quality-guarantee']};
 if(missing.length)return {...report,status:'insufficient',execution:false,unroutedTasks:missing};
 const receipt=await runAutoManagedSchedule({...base,routes},options);
 return {...report,status:receipt.status,execution:receipt.execution,receipt};
}
