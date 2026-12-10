/** Non-executing recommendation: no leases, model loading, export or routing authority. */
import {isRecord} from '../shared/record.js';
import {parseClusterResources,clusterAdmission,type ClusterResourcePolicy} from '../domain/models/cluster-resources.js';
import {parseExternalRegistry,type ExternalRegistry} from '../domain/external-agent.js';
import {isOllamaTextModel} from '../domain/runtime.js';
import {externalRouteKey} from '../domain/council/external-review.js';
import {inspectCluster,type ClusterObservation} from './cluster-inventory.js';
import type {ClusterTransport} from './opencode/relay-stdio.js';
export const WORKLOADS=['coding','review','reasoning','writing','translation','rag','agent'] as const;
type Workload=typeof WORKLOADS[number];
type Candidate={agentId:string;workloads:Workload[];maxComplexity:1|2|3};
interface QualityRow {agentId:string;routeKey:string;caseId:string;correct:boolean}
export interface ClusterPlanningPolicy {
  resources:ClusterResourcePolicy;registry:ExternalRegistry;
  workload:Workload;complexity:1|2|3;candidates:Candidate[];
  quality?:{manifestHash:string;rows:QualityRow[]};
}
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const label=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const complexity=(v:unknown):v is 1|2|3=>v===1||v===2||v===3;
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
export function parseClusterPlanning(v:unknown):ClusterPlanningPolicy{
  if(!isRecord(v)||!exact(v,['resources','registry','workload','complexity','candidates','quality'])||!WORKLOADS.includes(v.workload as Workload)||!complexity(v.complexity)||!Array.isArray(v.candidates)||!v.candidates.length||v.candidates.length>32)throw new Error('Invalid clusterPlanning policy');
  const resources=parseClusterResources(v.resources),registry=parseExternalRegistry(v.registry),seen=new Set<string>();
  const candidates=v.candidates.map(c=>{
    if(!isRecord(c)||!exact(c,['agentId','workloads','maxComplexity'])||!label(c.agentId)||seen.has(c.agentId)||!Array.isArray(c.workloads)||!c.workloads.length||c.workloads.length>WORKLOADS.length||new Set(c.workloads).size!==c.workloads.length||c.workloads.some(w=>!WORKLOADS.includes(w))||!complexity(c.maxComplexity))throw new Error('Invalid workload capability declaration');
    const a=registry.agents.find(a=>a.id===c.agentId),p=resources.profiles.find(p=>p.agentId===c.agentId),d=resources.devices.find(d=>d.deviceId===a?.deviceId);
    if(!a||a.transport!=='rdc'||a.executable!==resources.inventory.gateway.executable||JSON.stringify(a.args)!==JSON.stringify(resources.inventory.gateway.args)||!p||!d||p.ramMiB>d.budget.ramMiB||p.vramMiB>d.budget.vramMiB)throw new Error('Cluster planning requires matching RDC route and profile');
    seen.add(c.agentId);return {agentId:c.agentId,workloads:[...c.workloads] as Workload[],maxComplexity:c.maxComplexity};
  });
  let quality:ClusterPlanningPolicy['quality'];
  if(v.quality!==undefined){
    const q=v.quality;
    if(!isRecord(q)||!exact(q,['manifestHash','report'])||!hash(q.manifestHash)||!isRecord(q.report)||q.report.schemaVersion!==1||q.report.manifestHash!==q.manifestHash||q.report.scoring!=='exact-match-including-failures'||!Array.isArray(q.report.results)||!q.report.results.length||q.report.results.length>32)throw new Error('Invalid workload benchmark evidence');
    const unique=new Set<string>(),rows:QualityRow[]=[];
    for(const r of q.report.results){
      if(!isRecord(r)||!label(r.agentId)||!label(r.caseId)||!hash(r.routeKey)||typeof r.correct!=='boolean'||(r.correct&&r.status!=='completed'))throw new Error('Invalid benchmark observation');
      const a=registry.agents.find(a=>a.id===r.agentId);
      if(!a||r.routeKey!==externalRouteKey(a))throw new Error('Benchmark route fingerprint mismatch');
      const key=r.agentId+'\0'+r.caseId;
      if(unique.has(key))throw new Error('Duplicate benchmark observation');
      unique.add(key);rows.push({agentId:r.agentId,routeKey:r.routeKey,caseId:r.caseId,correct:r.correct});
    }
    quality={manifestHash:q.manifestHash,rows};
  }
  return {resources,registry,workload:v.workload as Workload,complexity:v.complexity,candidates,...(quality?{quality}:{})};
}
function lower(success:number,n:number){
  const z=1.96,p=success/n,z2=z*z;
  return (p+z2/(2*n)-z*Math.sqrt((p*(1-p)+z2/(4*n))/n))/(1+z2/n);
}
export function recommendClusterRoutes(policy:ClusterPlanningPolicy,observations:readonly ClusterObservation[],now=Date.now()){
  const rows=policy.candidates.map(c=>{
    const a=policy.registry.agents.find(a=>a.id===c.agentId)!;
    const d=policy.resources.devices.find(d=>d.deviceId===a.deviceId)!;
    const profile=policy.resources.profiles.find(p=>p.agentId===c.agentId)!;
    const matching=observations.filter(o=>o.deviceId===a.deviceId);
    const observed=matching.length===1?matching[0]:undefined;
    const age=now-Date.parse(observed?.sampledAt??'');
    const fresh=observed?.status==='ok'&&Number.isFinite(age)&&age>=0&&age<=30000;
    const snapshot=fresh?observed.snapshot:undefined;
    const admission=clusterAdmission(d,profile,snapshot);
    const matches=c.workloads.includes(policy.workload)&&c.maxComplexity>=policy.complexity;
    const resident=a.remoteAgent==='opencode'&&isOllamaTextModel(a.model)&&snapshot?.residency.ollamaStatus==='known'?(snapshot.residency.ollamaLoaded.includes(a.model!)?'reported-loaded':'not-reported-loaded'):'unknown';
    const samples=policy.quality?.rows.filter(r=>r.agentId===c.agentId)??[];
    const n=samples.length,correct=samples.filter(r=>r.correct).length;
    const headroom=admission.available?Math.min((admission.available.ramMiB-profile.ramMiB)/Math.max(profile.ramMiB,1),profile.vramMiB?(admission.available.vramMiB-profile.vramMiB)/profile.vramMiB:Infinity):null;
    return {agentId:a.id,deviceId:a.deviceId,workloadMatch:matches,admission,residency:resident,headroom,eligible:matches&&admission.decision==='admitted',quality:{samples:n,correct,lowerBound95:n>=5?lower(correct,n):null,caseIds:samples.map(s=>s.caseId).sort()}};
  });
  const eligible=rows.filter(r=>r.eligible);
  const comparable=eligible.length>0&&eligible.every(r=>r.quality.lowerBound95!==null&&JSON.stringify(r.quality.caseIds)===JSON.stringify(eligible[0].quality.caseIds));
  eligible.sort((a,b)=>(comparable?b.quality.lowerBound95!-a.quality.lowerBound95!:0)||Number(b.residency==='reported-loaded')-Number(a.residency==='reported-loaded')||(b.headroom??-Infinity)-(a.headroom??-Infinity)||a.agentId.localeCompare(b.agentId));
  return {schemaVersion:1,advisory:true,execution:false,workload:policy.workload,complexity:policy.complexity,qualityComparable:comparable,qualityTrust:'operator-supplied-unverified',manifestHash:policy.quality?.manifestHash??null,recommended:eligible.map(r=>r.agentId),candidates:rows,limitations:['no-lease-acquired','no-residency-discount','no-model-loading','capabilities-operator-declared','quality-only-for-selected-benchmark']};
}
export async function inspectAndPlanCluster(value:unknown,transport?:ClusterTransport){
  const policy=parseClusterPlanning(value);
  const inventory=await inspectCluster(policy.resources.inventory,{},transport);
  return {...inventory,plan:recommendClusterRoutes(policy,inventory.observations)};
}
