/** Explainable lexical routing; never infer authority, quality or resource fit from keywords. */
import {isRecord} from '../shared/record.js';
import {parseManagedCouncil} from '../infrastructure/managed-council.js';
import {parseLocalBenchmarkCase} from '../domain/models/local-benchmark.js';
import {runManagedTaskSchedule} from './managed-task-schedule.js';
const label=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v);
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const categories=['coding','review','reasoning','translation','writing','general'] as const;
type Workload=typeof categories[number];
const rules={
 coding:/^(code|coding|program|programming|typescript|javascript|python|golang|function|implement|debug|код|программ.*|функци.*|реализуй|отлад.*)$/u,
 review:/^(review|audit|vulnerability|security|regression|ревью|аудит.*|уязвим.*|безопасност.*|регресси.*)$/u,
 reasoning:/^(calculate|compute|prove|logic|math|arithmetic|reasoning|вычисл.*|докаж.*|логик.*|математик.*|арифметик.*)$/u,
 translation:/^(translate|translation|переведи|перевод.*)$/u,
 writing:/^(draft|essay|rewrite|article|letter|редактируй|перепиши|статью|письмо|эссе)$/u
};
export function classifyManagedTask(value:unknown){
 const task=parseLocalBenchmarkCase({task:value,expected:'_'}).task;
 if(Buffer.byteLength(task)>8192)throw Error('Task limit');
 const words=[...new Set(task.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[])];
 const scores=Object.entries(rules).map(([category,rule])=>({category:category as Workload,score:words.filter(w=>rule.test(w)).length})).sort((a,b)=>b.score-a.score||a.category.localeCompare(b.category));
 const best=scores[0],ambiguous=best.score>0&&best.score===scores[1].score;
 return {workload:best.score===0||ambiguous?'general' as const:best.category,reason:best.score===0?'no-keyword':ambiguous?'ambiguous':'unique-highest-keyword-score',scores};
}
export function parseAutoManagedSchedule(v:unknown){
 if(!isRecord(v)||Object.keys(v).some(k=>!['variants','tasks','routes','order','deadlineMs','perBatchDeadlineMs','allowLaunch'].includes(k))||v.allowLaunch!==true||!Array.isArray(v.variants)||!v.variants.length||v.variants.length>4||!Array.isArray(v.tasks)||!v.tasks.length||v.tasks.length>16||!isRecord(v.routes)||!int(v.deadlineMs,1000,600000)||!int(v.perBatchDeadlineMs,1000,v.deadlineMs)||(v.order!=='fifo'&&v.order!=='group-independent'))throw Error('Invalid automatic schedule');
 const ids=new Set<string>(),variants=v.variants.map(x=>{
  if(!isRecord(x)||Object.keys(x).some(k=>!['id','launches','experts','chair','comparison'].includes(k))||!label(x.id)||ids.has(x.id))throw Error('Invalid approved variant');
  ids.add(x.id);const {id,...topology}=x;
  return {id,raw:x,parsed:parseManagedCouncil({...topology,task:'Routing placeholder',deadlineMs:v.perBatchDeadlineMs,allowLaunch:true})};
 });
 const first=variants[0].parsed.launches[0];
 if(variants.some(x=>x.parsed.launches.some(l=>l.deviceId!==first.deviceId||l.leaseDir!==first.leaseDir||l.gpuIndex!==first.gpuIndex||JSON.stringify(l.reserve)!==JSON.stringify(first.reserve))))throw Error('Shared routing device namespace required');
 const routes=new Map<Workload,string>();
 for(const [k,id] of Object.entries(v.routes)){if(!categories.includes(k as Workload)||typeof id!=='string'||!ids.has(id))throw Error('Invalid workload route');routes.set(k as Workload,id);}
 const seen=new Set<string>(),decisions=v.tasks.map(t=>{
  if(!isRecord(t)||Object.keys(t).some(k=>!['id','task','workload'].includes(k))||!label(t.id)||seen.has(t.id))throw Error('Invalid routed task');
  seen.add(t.id);const c=classifyManagedTask(t.task),override=t.workload;
  if(override!==undefined&&(typeof override!=='string'||!categories.includes(override as Workload)))throw Error('Invalid workload override');
  const workload=(override??c.workload) as Workload;
  return {id:t.id,task:t.task as string,workload,reason:override===undefined?c.reason:'operator-override',variantId:routes.get(workload)??null,scores:c.scores};
 });
 const missing=decisions.filter(x=>x.variantId===null).map(x=>x.id);
 const schedule={variants:variants.filter(x=>decisions.some(d=>d.variantId===x.id)).map(x=>x.raw),tasks:decisions.map(x=>({id:x.id,task:x.task,variantId:x.variantId})),order:v.order,deadlineMs:v.deadlineMs,perBatchDeadlineMs:v.perBatchDeadlineMs,allowLaunch:true};
 return {decisions,missing,schedule};
}
export async function runAutoManagedSchedule(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 const p=parseAutoManagedSchedule(input),base={schemaVersion:1,decisions:p.decisions.map(({task:ignored,...x})=>x),limitations:['lexical-heuristic-not-semantic-classification','operator-approved-workload-routes','no-implicit-fallback','fresh-admission-per-batch','no-measured-quality-inference']};
 if(p.missing.length)return {...base,status:'insufficient',execution:false,unroutedTasks:p.missing};
 const receipt=await runManagedTaskSchedule(p.schedule,options);
 return {...base,status:receipt.status,execution:receipt.execution,receipt};
}
