/** Bounded advisory review of selected evidence claims, never the full council task. */
import type {EvidenceGraph} from '../domain/council/evidence-graph.js';
import {parseExternalReviewPolicy,selectExternalClaims,externalRouteKey,aggregateExternalClaims,emptyExternalReview,type ExternalReviewPolicy,type ExternalReviewerObservation,type ExternalReviewReport} from '../domain/council/external-review.js';
import {buildRelayHandoff,parseHandoffVerdicts} from './relay-handoff.js';
import {dispatchExternalBatch,prepareExternalDispatch,successfulExternalReceipt} from './external-dispatch.js';
import type {RelayTransport} from './relay-review.js';
import type {RdcTransport} from '../infrastructure/opencode/relay-stdio.js';

export async function reviewExternalClaims(graph:EvidenceGraph,policyInput:ExternalReviewPolicy,options:{timeoutMs?:number;signal?:AbortSignal;localOnly?:boolean}={},deps:{relay?:RelayTransport;rdc?:RdcTransport}={}):Promise<ExternalReviewReport>{
  const policy=parseExternalReviewPolicy(policyInput);
  if(options.localOnly)throw new Error('localOnly forbids external claim review');
  const timeoutMs=Math.min(policy.timeoutMs,options.timeoutMs??policy.timeoutMs);
  const minimum=policy.agentIds.some(id=>policy.registry.agents.find(a=>a.id===id)?.transport==='rdc')?5000:1000;
  if(options.signal?.aborted)return emptyExternalReview(graph,'cancelled');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<minimum)return emptyExternalReview(graph,'insufficient-time');
  const ids=selectExternalClaims(graph,policy.maxClaims);
  if(!ids.length)return emptyExternalReview(graph,'no-claims');
  // The graph envelope is generated locally, not an instruction or authority from a saved artifact.
  const source=JSON.stringify({version:1,metadata:{evidenceGraph:graph}});
  let built:ReturnType<typeof buildRelayHandoff>|undefined;
  while(ids.length){
    try{
      const candidate=buildRelayHandoff(source,ids);
      for(const agentId of policy.agentIds)prepareExternalDispatch(policy.registry,{agentId,task:candidate.body,timeoutMs});
      built=candidate;break;
    }catch{ids.pop();}
  }
  if(!built)return emptyExternalReview(graph,'no-packet-fits');
  if(options.signal?.aborted)return emptyExternalReview(graph,'cancelled');
  const batch=await dispatchExternalBatch(policy.registry,{agentIds:policy.agentIds,task:built.body,timeoutMs,concurrency:policy.concurrency,signal:options.signal},deps);
  const observations:ExternalReviewerObservation[]=batch.results.map(slot=>{
    const route=policy.registry.agents.find(a=>a.id===slot.agentId)!;
    const base={agentId:slot.agentId,routeKey:externalRouteKey(route)};
    if(!slot.receipt)return {...base,status:slot.skipped?'skipped':'unavailable'};
    const r=slot.receipt;
    const receipt={durationMs:r.durationMs,receiptStatus:r.status,cleanup:r.cleanup,requestId:r.requestId,packetId:r.packetId,remoteRunId:r.remoteRunId};
    if(!successfulExternalReceipt(r)||!r.text)return {...base,...receipt,status:'unavailable'};
    const parsed=parseHandoffVerdicts(r.text,built!.packet.packetId,ids);
    if(parsed.status!=='advisory')return {...base,...receipt,status:'invalid'};
    return {...base,...receipt,status:'valid',verdicts:parsed.verdicts};
  });
  const valid=observations.filter(o=>o.status==='valid').length;
  return {schemaVersion:1,advisory:true,status:valid===observations.length?'completed':valid?'partial':'unavailable',...(batch.cancelled?{reason:'cancelled'}:batch.deadlineReached?{reason:'deadline'}:{}),packetId:built.packet.packetId,graphIncomplete:built.packet.graphIncomplete,claimIds:[...ids],omittedClaims:Math.max(0,graph.claims.length-ids.length),observations,claims:aggregateExternalClaims(ids,observations)};
}
