/** Explicit bounded benchmark; no execution of generated code, no automatic model selection. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {parseExternalRegistry,type ExternalRegistry} from '../domain/external-agent.js';
import {redactSecrets,stripControlSequences} from '../shared/redact.js';
import {dispatchExternalAgent,prepareExternalDispatch,successfulExternalReceipt} from './external-dispatch.js';
import {externalRouteKey} from '../domain/council/external-review.js';

export interface ExternalBenchmarkCase {id:string;task:string;expected:string}
export interface ExternalBenchmarkManifest {schemaVersion:1;cases:ExternalBenchmarkCase[];caseTimeoutMs:number}
const label=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
function exact(v:Record<string,unknown>,keys:string[]){return Object.keys(v).every(k=>keys.includes(k));}
export function parseExternalBenchmarkManifest(v:unknown):ExternalBenchmarkManifest{
  if(!isRecord(v)||!exact(v,['schemaVersion','cases','caseTimeoutMs'])||v.schemaVersion!==1||!Array.isArray(v.cases)||v.cases.length<1||v.cases.length>16||typeof v.caseTimeoutMs!=='number'||!Number.isSafeInteger(v.caseTimeoutMs)||v.caseTimeoutMs<1000||v.caseTimeoutMs>120000)throw new Error('Invalid external benchmark manifest');
  const seen=new Set<string>();
  const cases=v.cases.map(c=>{
    if(!isRecord(c)||!exact(c,['id','task','expected'])||!label(c.id)||seen.has(c.id)||typeof c.task!=='string'||!c.task.trim()||Buffer.byteLength(c.task)>16000||typeof c.expected!=='string'||!c.expected.trim()||Buffer.byteLength(c.expected)>4096||stripControlSequences(redactSecrets(c.task)).trim()!==c.task||stripControlSequences(redactSecrets(c.expected)).trim()!==c.expected)throw new Error('Invalid or noncanonical benchmark case');
    seen.add(c.id);return {id:c.id,task:c.task,expected:c.expected};
  });
  return {schemaVersion:1,cases,caseTimeoutMs:v.caseTimeoutMs};
}
export function prepareExternalBenchmark(registryInput:unknown,manifestInput:unknown,options:{agentIds:string[];timeoutMs:number;localOnly?:boolean}){
  const registry=parseExternalRegistry(registryInput),manifest=parseExternalBenchmarkManifest(manifestInput);
  const ids=options.agentIds;
  if(options.localOnly||!registry.allowExport)throw new Error('Benchmark requires explicit export consent and localOnly disabled');
  if(!Array.isArray(ids)||ids.length<1||ids.length>8||new Set(ids).size!==ids.length||ids.length*manifest.cases.length>32||!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1000||options.timeoutMs>600000)throw new Error('Benchmark requires 1..8 agents, at most 32 attempts and a bounded deadline');
  for(const id of ids)for(const c of manifest.cases)prepareExternalDispatch(registry,{agentId:id,task:c.task,timeoutMs:manifest.caseTimeoutMs});
  const manifestHash=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  return {registry,manifest,manifestHash,agentIds:[...ids],attempts:ids.length*manifest.cases.length,timeoutMs:options.timeoutMs};
}
export async function benchmarkExternalAgents(registryInput:ExternalRegistry,manifestInput:unknown,options:{agentIds:string[];timeoutMs:number;signal?:AbortSignal;localOnly?:boolean}){
  const plan=prepareExternalBenchmark(registryInput,manifestInput,options);
  const started=performance.now(),deadline=started+plan.timeoutMs;
  const results:{caseId:string;agentId:string;routeKey:string;status:string;correct:boolean;reason?:string;durationMs?:number;requestId?:string;packetId?:string;cleanup?:string;providerUsage?:import('../domain/models/provider-telemetry.js').ProviderUsageReceipt;apiAdmission?:import('../infrastructure/api-budget-ledger.js').ApiAdmission;quota?:import('../domain/models/provider-telemetry.js').ProviderQuota}[]=[];
  const uncertain=new Set<string>();
  for(const c of plan.manifest.cases){
    for(const id of plan.agentIds){
      const agent=plan.registry.agents.find(a=>a.id===id)!;
      const group=agent.transport==='rdc'?'rdc:'+agent.deviceId:agent.transport==='relay'?'relay:unknown':agent.transport==='api'&&agent.api!.port===undefined?'api:'+agent.api!.provider:'local';
      const base={caseId:c.id,agentId:id,routeKey:externalRouteKey(agent)};
      const remaining=Math.min(plan.manifest.caseTimeoutMs,Math.ceil(deadline-performance.now()));
      if(options.signal?.aborted||remaining<(agent.transport==='rdc'?5000:1000)||uncertain.has(group)){
        results.push({...base,status:'skipped',reason:options.signal?.aborted?'cancelled':uncertain.has(group)?'uncertain-cleanup':'deadline',correct:false});continue;
      }
      try{
        const r=await dispatchExternalAgent(plan.registry,{agentId:id,task:c.task,timeoutMs:remaining,signal:options.signal});
        if(!['exited','thread-closed','remote-terminal','remote-stop-confirmed','not-started'].includes(r.cleanup)||(agent.transport==='relay'&&r.status!=='completed'&&r.status!=='declined'))uncertain.add(group);
        const valid=successfulExternalReceipt(r)&&!options.signal?.aborted;
        results.push({...base,status:valid?'completed':r.status==='completed'?'unconfirmed':r.status,correct:valid&&r.text===c.expected,durationMs:r.durationMs,requestId:r.requestId,packetId:r.packetId,cleanup:r.cleanup,...(r.providerUsage?{providerUsage:r.providerUsage}:{}),...(r.apiAdmission?{apiAdmission:r.apiAdmission}:{}),...(r.quota?{quota:r.quota}:{})});
      }catch{uncertain.add(group);results.push({...base,status:'failed',correct:false});}
    }
  }
  const metrics=plan.agentIds.map(agentId=>{
    const rows=results.filter(r=>r.agentId===agentId);
    const completed=rows.filter(r=>r.status==='completed'),correct=rows.filter(r=>r.correct).length;
    const durations=completed.flatMap(r=>'durationMs'in r&&typeof r.durationMs==='number'?[r.durationMs]:[]).sort((a,b)=>a-b);
    const middle=Math.floor(durations.length/2);
    const ttfts=completed.flatMap(r=>typeof r.providerUsage?.ttftMs==='number'?[r.providerUsage.ttftMs]:[]).sort((a,b)=>a-b);
    const median=(xs:number[])=>xs.length?(xs.length%2?xs[Math.floor(xs.length/2)]:(xs[xs.length/2-1]+xs[xs.length/2])/2):null;
    const knownCosts=rows.flatMap(r=>typeof r.providerUsage?.reportedProviderUsd==='number'?[r.providerUsage.reportedProviderUsd]:[]);
    const knownUsage=rows.filter(r=>r.providerUsage?.inputTokens!=null&&r.providerUsage?.outputTokens!=null);
    return {medianTtftMs:median(ttfts),ttftSamples:ttfts.length,reportedProviderUsdSubtotal:knownCosts.length?knownCosts.reduce((a,b)=>a+b,0):null,reportedCostSamples:knownCosts.length,usageSamples:knownUsage.length,inputTokensSubtotal:knownUsage.reduce((s,r)=>s+r.providerUsage!.inputTokens!,0),outputTokensSubtotal:knownUsage.reduce((s,r)=>s+r.providerUsage!.outputTokens!,0),agentId,planned:rows.length,completed:completed.length,correct,exactMatchRate:correct/rows.length,medianCompletedMs:durations.length?(durations.length%2?durations[middle]:(durations[middle-1]+durations[middle])/2):null,reportedCost:null};
  });
  return {schemaVersion:1,manifestHash:plan.manifestHash,scoring:'exact-match-including-failures',costTelemetry:'missing',modelIdentity:'unverified',durationMs:Math.round(performance.now()-started),cancelled:options.signal?.aborted===true,metrics,results};
}
