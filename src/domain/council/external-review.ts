/** Trusted opt-in post-chair external review policy. No authorization from artifacts. */
import {createHash} from 'node:crypto';
import {parseExternalRegistry,type ExternalRegistry,type ExternalAgent} from '../external-agent.js';
import {isRecord} from '../../shared/record.js';
import type {EvidenceGraph} from './evidence-graph.js';

export interface ExternalReviewPolicy {
  registry:ExternalRegistry;
  agentIds:string[];
  maxClaims:number;
  timeoutMs:number;
  concurrency:number;
}
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
/** Conservative aliases: same model/kind or same relay label do not imply independent reviews. */
export function externalAliasKey(a:ExternalAgent):string{
  const identity=a.transport==='api'?['api',a.api?.provider,a.api?.port,a.api?.model]:a.transport==='native'?['native',a.kind,a.model]:a.transport==='rdc'?['rdc',a.deviceId,a.remoteAgent,a.model]:a.transport==='relay'?['relay',a.reviewer]:['stdio',a.executable,a.args];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
/** Full configured route fingerprint, separate from the conservative alias class. */
export function externalRouteKey(a:ExternalAgent):string{
  const descriptor=[a.transport,a.kind,a.executable,a.args,a.model??null,a.authEnv??null,a.reviewer??null,a.deviceId??null,a.remoteAgent??null,a.remoteCwd??null,...(a.api?[a.api]:[])];
  return createHash('sha256').update(JSON.stringify(descriptor)).digest('hex');
}
export function parseExternalReviewPolicy(value:unknown):ExternalReviewPolicy{
  if(!isRecord(value)||Object.keys(value).some(k=>!['registry','agentIds','maxClaims','timeoutMs','concurrency'].includes(k))||!Array.isArray(value.agentIds)||value.agentIds.length<1||value.agentIds.length>8||new Set(value.agentIds).size!==value.agentIds.length||!integer(value.maxClaims,1,5)||!integer(value.timeoutMs,1000,600000)||!integer(value.concurrency,1,4))throw new Error('Invalid externalReviewPolicy');
  const registry=parseExternalRegistry(value.registry);
  if(!registry.allowExport)throw new Error('externalReviewPolicy requires explicit export consent');
  const keys=new Set<string>(),agentIds:string[]=[];
  for(const id of value.agentIds){
    const a=registry.agents.find(a=>a.id===id);
    if(!a)throw new Error('externalReviewPolicy agent not in trusted registry');
    if(a.transport==='rdc'&&value.timeoutMs<5000)throw new Error('externalReviewPolicy RDC requires at least 5000 ms');
    const key=externalAliasKey(a);
    if(keys.has(key))throw new Error('externalReviewPolicy duplicate execution route');
    keys.add(key);agentIds.push(a.id);
  }
  return {registry,agentIds,maxClaims:value.maxClaims,timeoutMs:value.timeoutMs,concurrency:value.concurrency};
}
const severity:Record<string,number>={critical:4,high:3,medium:2,low:1,info:0};
export function selectExternalClaims(graph:EvidenceGraph,limit:number):string[]{
  if(!integer(limit,1,5))throw new Error('Invalid external claim limit');
  const scores=new Map<string,number>();
  for(const a of graph.assertions)scores.set(a.claimId,Math.max(scores.get(a.claimId)??0,severity[a.severity??'info']??0));
  return [...graph.claims].sort((a,b)=>Number(b.status==='contested')-Number(a.status==='contested')||(scores.get(b.id)??0)-(scores.get(a.id)??0)||a.id.localeCompare(b.id)).slice(0,limit).map(c=>c.id);
}
export type ExternalClaimVerdict='supported'|'unsupported'|'uncertain';
export interface ExternalVerdict {claimId:string;verdict:ExternalClaimVerdict;reason:string}
export interface ExternalReviewerObservation {
  agentId:string;routeKey:string;status:'valid'|'invalid'|'unavailable'|'skipped';durationMs?:number;
  receiptStatus?:string;cleanup?:string;requestId?:string;packetId?:string;remoteRunId?:string;
  verdicts?:ExternalVerdict[];
}
export function aggregateExternalClaims(ids:readonly string[],observations:readonly ExternalReviewerObservation[]){
  // Counts describe reported assessments only; not truth, confidence or independent votes.
  return ids.map(claimId=>{
    const verdicts=observations.filter(o=>o.status==='valid').flatMap(o=>(o.verdicts??[]).filter(v=>v.claimId===claimId));
    const supported=verdicts.filter(v=>v.verdict==='supported').length,unsupported=verdicts.filter(v=>v.verdict==='unsupported').length,uncertain=verdicts.filter(v=>v.verdict==='uncertain').length;
    const pattern=supported&&unsupported?'contradictory':supported?'support-reported':unsupported?'objection-reported':uncertain?'uncertain':'no-assessment';
    return {claimId,supported,unsupported,uncertain,pattern,advisory:true as const};
  });
}
export interface ExternalReviewReport {
  schemaVersion:1;advisory:true;status:'completed'|'partial'|'unavailable'|'skipped';
  reason?:string;packetId?:string;graphIncomplete:boolean;claimIds:string[];omittedClaims:number;
  observations:ExternalReviewerObservation[];claims:ReturnType<typeof aggregateExternalClaims>;
}
export function emptyExternalReview(graph:EvidenceGraph|undefined,reason:string):ExternalReviewReport{
  return {schemaVersion:1,advisory:true,status:'skipped',reason,graphIncomplete:!graph||graph.truncated||graph.excluded.length>0,claimIds:[],omittedClaims:graph?.claims.length??0,observations:[],claims:[]};
}
