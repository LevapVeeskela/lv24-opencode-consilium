/** Offline execution reliability, not correctness or agent independence. */
import {parseExternalRegistry} from '../external-agent.js';
import {externalRouteKey,externalAliasKey} from './external-review.js';
import {isRecord} from '../../shared/record.js';

const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function wilson(success:number,n:number){
  if(!n)return null;
  const p=success/n,z=1.96,z2=z*z;
  return (p+z2/(2*n)-z*Math.sqrt((p*(1-p)+z2/(4*n))/n))/(1+z2/n);
}
export function summarizeExternalReviewHistory(registryInput:unknown,reports:unknown){
  const registry=parseExternalRegistry(registryInput);
  if(!Array.isArray(reports)||reports.length>100)throw new Error('Expected up to 100 external review reports');
  const agents=registry.agents.map(a=>({agentId:a.id,routeKey:externalRouteKey(a),aliasKey:externalAliasKey(a),valid:0,invalid:0,unavailable:0,skipped:0,durations:[] as number[]}));
  const index=new Map(agents.map(a=>[a.agentId,a]));
  // Duplicate request IDs are counted once; conflicting duplicates are excluded.
  const seen=new Map<string,{agent:typeof agents[number];status:'valid'|'invalid'|'unavailable';durationMs:number;signature:string}>();
  const conflict=new Set<string>();
  let ignored=0;
  for(const report of reports){
    if(!isRecord(report)||report.schemaVersion!==1||report.advisory!==true||!Array.isArray(report.observations)||report.observations.length>8){ignored++;continue;}
    for(const o of report.observations){
      const a=isRecord(o)&&typeof o.agentId==='string'?index.get(o.agentId):undefined;
      if(!a||!isRecord(o)||o.routeKey!==a.routeKey){ignored++;continue;}
      if(o.status==='skipped'){a.skipped++;continue;}
      if(!id(o.requestId)||(typeof o.status!=='string'||!['valid','invalid','unavailable'].includes(o.status))||typeof o.durationMs!=='number'||!Number.isSafeInteger(o.durationMs)||o.durationMs<0||o.durationMs>610000){ignored++;continue;}
      const status=o.status as 'valid'|'invalid'|'unavailable';
      const signature=JSON.stringify([a.agentId,a.routeKey,status,o.durationMs]);
      const old=seen.get(o.requestId);
      if(old){if(old.signature!==signature)conflict.add(o.requestId);else ignored++;continue;}
      seen.set(o.requestId,{agent:a,status,durationMs:o.durationMs,signature});
    }
  }
  for(const [request,r] of seen){
    if(conflict.has(request)){ignored++;continue;}
    r.agent[r.status]++;r.agent.durations.push(r.durationMs);
  }
  const metrics=agents.map(({durations,...a})=>{
    const n=a.valid+a.invalid+a.unavailable;
    const sorted=durations.sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
    const medianMs=sorted.length?(sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2):null;
    return {...a,samples:n,validRate:n?a.valid/n:null,lowerBound95:wilson(a.valid,n),medianMs,eligibility:n>=5?'sampled':'insufficient-samples'};
  });
  const ranked=metrics.filter(a=>a.samples>=5).sort((a,b)=>b.lowerBound95!-a.lowerBound95!||(a.medianMs??Infinity)-(b.medianMs??Infinity)||a.agentId.localeCompare(b.agentId));
  const distinct=new Set<string>();
  const recommended=ranked.filter(a=>{if(distinct.has(a.aliasKey))return false;distinct.add(a.aliasKey);return true;}).map(a=>a.agentId);
  return {schemaVersion:1,advisory:true,metric:'valid-correlated-assessment-rate',historyTrust:'caller-supplied-unverified',ignored,conflictingRequestIds:conflict.size,metrics,recommended};
}
