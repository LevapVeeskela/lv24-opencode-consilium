/** Standalone advisory dispatcher; never grants workspace/tools or chains tasks. */
import {statSync} from 'node:fs';
import {PROVIDERS} from '../domain/models/providers.js';
import {parseExternalRegistry,buildExternalPacket,parseExternalResult,type ExternalRegistry} from '../domain/external-agent.js';
import {invokeExternalStdio} from '../infrastructure/external-stdio.js';
import {createRelayStdioTransport,createRdcStdioTransport,type RdcTransport} from '../infrastructure/opencode/relay-stdio.js';
import {invokeNativeAgent,probeNativeAgent} from '../infrastructure/external-native.js';
import {invokeRdcAgent} from '../infrastructure/external-rdc.js';
import {invokeProviderPacket,inspectProvider,type ProviderTransport} from '../infrastructure/provider-api.js';
import {reserveApiRequest,blockApiBudget,type ApiAdmission} from '../infrastructure/api-budget-ledger.js';
import {recordApiAccounting} from '../infrastructure/api-accounting.js';
import type {ProviderQuota,ProviderUsageReceipt} from '../domain/models/provider-telemetry.js';
import {requestRelayReview,type RelayTransport} from './relay-review.js';
import {redactSecrets,stripControlSequences} from '../shared/redact.js';
export interface ExternalDispatchOptions {agentId:string;task:string;timeoutMs:number;localOnly?:boolean;signal?:AbortSignal}
export type ExternalDispatchStatus='completed'|'declined'|'timeout'|'cancelled'|'failed'|'invalid-result'|'closed';
export type ExternalCleanup='exited'|'termination-requested'|'not-started'|'thread-closed'|'unconfirmed'|'remote-terminal'|'remote-stop-confirmed';
export interface ExternalRelayReceipt {threadId:string;requestId:string;replyId?:string}
const cleanId=(id:string)=>stripControlSequences(redactSecrets(id));
export function listExternalAgents(value:unknown){
  const registry=parseExternalRegistry(value);
  return {schemaVersion:1,allowExport:registry.allowExport,agents:registry.agents.map(a=>{
    let available=false;try{if(a.transport!=='api')available=statSync(a.executable).isFile();}catch{}
    return {id:a.id,kind:a.kind,transport:a.transport,executablePresent:a.transport==='api'?null:available,...(a.api?{provider:a.api.provider,model:a.api.model}:{}),health:'unverified' as const,capabilities:{advisoryText:true,workspaceProvided:a.transport==='rdc',verifiedIsolation:false,remoteCancellation:a.transport==='rdc',reportedCost:false}};
  })};
}
export function prepareExternalDispatch(value:unknown,options:ExternalDispatchOptions){
  const registry=parseExternalRegistry(value);
  if(options.localOnly||!registry.allowExport)throw new Error('External dispatch requires explicit export consent and localOnly disabled');
  const agent=registry.agents.find(a=>a.id===options.agentId);
  if(!agent)throw new Error('External agent is not in the trusted registry');
  if(agent.transport==='rdc'&&options.timeoutMs<5000)throw new Error('RDC deadline must be at least 5000 ms');
  const packet=buildExternalPacket(agent,options.task,options.timeoutMs);
  const body=JSON.stringify(packet);
  if(redactSecrets(body)!==body)throw new Error('External packet requires additional redaction');
  return {agent,packet,body};
}
export async function dispatchExternalAgent(value:ExternalRegistry,options:ExternalDispatchOptions,dependencies:{relay?:RelayTransport;rdc?:RdcTransport;provider?:ProviderTransport}={}){
  const {agent,packet,body}=prepareExternalDispatch(value,options);
  const registry=parseExternalRegistry(value);
  const budget=registry.apiBudgetScope==='cloud'&&agent.api&&PROVIDERS[agent.api.provider].host==='127.0.0.1'?undefined:registry.apiBudget;
  const started=performance.now();
  const base={schemaVersion:1,agentId:agent.id,kind:agent.kind,transport:agent.transport,requestId:packet.requestId,packetId:packet.packetId,advisory:true as const,identity:agent.transport==='native'||agent.transport==='rdc'||agent.transport==='api'?'execution-bound-not-model-authenticated' as const:'correlated-not-authenticated' as const};
  const signal=options.signal??new AbortController().signal;
  let relayReceipt:ExternalRelayReceipt|undefined;
  let remoteRunId:string|undefined;
  let apiAdmission:ApiAdmission|undefined;
  const receipt=(status:ExternalDispatchStatus,cleanup:ExternalCleanup,extra:{text?:string;providerUsage?:ProviderUsageReceipt;httpStatus?:number;retryAfterSeconds?:number;quota?:ProviderQuota}={})=>({...base,status,cleanup,...(apiAdmission?{apiAdmission}:{}),durationMs:Math.round(performance.now()-started),...(relayReceipt?{relay:relayReceipt}:{}),...(remoteRunId?{remoteRunId}:{}),...extra});
  if(signal.aborted)return receipt('cancelled','not-started');
  let raw:string|undefined,cleanup:ExternalCleanup;
  let providerUsage:ProviderUsageReceipt|undefined;
  let quota:ProviderQuota|undefined;
  if(agent.transport==='api'){
    if(budget){
      try{apiAdmission=reserveApiRequest(budget,agent.api!,packet.requestId,Buffer.byteLength(packet.task)+256);}catch{return receipt('failed','not-started');}
      if(!apiAdmission.admitted)return receipt('failed','not-started');
    }
    const result=await invokeProviderPacket(agent.api!,packet,signal,options.timeoutMs,dependencies.provider);
    cleanup=result.cleanup;providerUsage=result.providerUsage;quota=result.quota;
    if(budget&&apiAdmission?.admitted&&providerUsage){try{providerUsage={...providerUsage,accountingRecorded:recordApiAccounting(budget,packet.requestId,providerUsage)};}catch{providerUsage={...providerUsage,accountingRecorded:false};}}
    if(apiAdmission?.admitted&&((!providerUsage&&(result.status==='completed'||result.httpStatus===200))||(providerUsage&&(providerUsage.inputTokens===null||providerUsage.outputTokens===null||providerUsage.inputTokens>apiAdmission.inputTokenCeiling||providerUsage.outputTokens>apiAdmission.outputTokenCeiling||(providerUsage.reportedProviderUsd!==undefined&&providerUsage.reportedProviderUsd>apiAdmission.reservedMicrousd/1e6))))){blockApiBudget(budget!);return receipt('failed','unconfirmed',{providerUsage,quota});}
    if(result.status!=='completed')return receipt(result.status,cleanup,{httpStatus:result.httpStatus,retryAfterSeconds:result.retryAfterSeconds,quota,providerUsage});
    raw=result.raw;
  }else if(agent.transport==='stdio'||agent.transport==='native'){
    const result=await (agent.transport==='native'?invokeNativeAgent:invokeExternalStdio)(agent,packet,signal,options.timeoutMs);
    cleanup=result.cleanup;
    if(result.status!=='completed')return receipt(result.status,cleanup);
    raw=result.raw;
  }else if(agent.transport==='rdc'){
    const result=await invokeRdcAgent(agent,packet,dependencies.rdc??createRdcStdioTransport(agent.executable,agent.args),signal,options.timeoutMs);
    cleanup=result.cleanup;remoteRunId=result.runId;
    if(result.status!=='completed')return receipt(result.status,cleanup);
    raw=result.raw;
  }else{
    try{
      const relay=await requestRelayReview(dependencies.relay??createRelayStdioTransport(agent.executable,agent.args),{reviewer:agent.reviewer!,body,timeoutMs:options.timeoutMs,signal});
      cleanup=relay.cleanup==='closed'?'thread-closed':'unconfirmed';
      relayReceipt={threadId:cleanId(relay.threadId),requestId:cleanId(relay.requestId),...(relay.replyId===undefined?{}:{replyId:cleanId(relay.replyId)})};
      if(relay.status!=='completed')return receipt(relay.status,cleanup);
      raw=relay.review;
    }catch{return receipt(signal.aborted?'cancelled':performance.now()-started>=options.timeoutMs?'timeout':'failed','unconfirmed');}
  }
  if(signal.aborted)return receipt('cancelled',cleanup,{...(providerUsage?{providerUsage}:{}),...(quota?{quota}:{})});
  if(raw===undefined)return receipt('invalid-result',cleanup,{providerUsage,quota});
  try{
    const result=parseExternalResult(raw,packet);
    return receipt(result.status,cleanup,{text:result.text,...(providerUsage?{providerUsage}:{}),...(quota?{quota}:{})});
  }catch{return receipt('invalid-result',cleanup,{providerUsage,quota});}
}

export function successfulExternalReceipt(r:Awaited<ReturnType<typeof dispatchExternalAgent>>):boolean{
  return r.status==='completed'&&['exited','thread-closed','remote-terminal'].includes(r.cleanup);
}
export async function probeExternalAgents(value:unknown,signal:AbortSignal=new AbortController().signal){
  const registry=parseExternalRegistry(value);
  // Sequential, explicitly requested version probes; no provider credentials.
  const results=[];
  for(const a of registry.agents){
    if(signal.aborted)break;
    results.push(a.transport==='native'?await probeNativeAgent(a,signal):{id:a.id,status:'unverified',authentication:'unverified',inference:'unverified'});
  }
  return {schemaVersion:1,results,cancelled:signal.aborted};
}
export interface ExternalBatchOptions {agentIds:string[];task:string;timeoutMs:number;concurrency:number;localOnly?:boolean;signal?:AbortSignal}
export async function dispatchExternalBatch(value:ExternalRegistry,options:ExternalBatchOptions,dependencies:{relay?:RelayTransport;rdc?:RdcTransport;provider?:ProviderTransport}={}){
  const registry=parseExternalRegistry(value);
  const {agentIds,task,timeoutMs,concurrency}=options;
  if(!Array.isArray(agentIds)||agentIds.length<1||agentIds.length>8||new Set(agentIds).size!==agentIds.length||!Number.isInteger(concurrency)||concurrency<1||concurrency>4)throw new Error('External batch requires 1..8 unique agents and concurrency 1..4');
  // Validate ALL routes and consent before any task can leave the process.
  for(const agentId of agentIds)prepareExternalDispatch(registry,{agentId,task,timeoutMs,localOnly:options.localOnly});
  const started=performance.now(),deadline=started+timeoutMs;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  options.signal?.addEventListener('abort',cancel,{once:true});
  if(options.signal?.aborted)cancel();
  const timer=setTimeout(cancel,timeoutMs);
  type Receipt=Awaited<ReturnType<typeof dispatchExternalAgent>>;
  type Slot={agentId:string;receipt?:Receipt;skipped?:'deadline'|'cancelled'|'uncertain-cleanup';failure?:'dispatch-error'};
  const slots:Slot[]=agentIds.map(agentId=>({agentId}));
  let next=0,uncertain=false;
  try{
    await Promise.all(Array.from({length:Math.min(concurrency,slots.length)},async()=>{
      for(;;){
        const index=next++;if(index>=slots.length)return;
        const slot=slots[index],agent=registry.agents.find(a=>a.id===slot.agentId)!;
        const remaining=Math.min(timeoutMs,Math.ceil(deadline-performance.now()));
        if(uncertain){slot.skipped='uncertain-cleanup';continue;}
        if(controller.signal.aborted||remaining<(agent.transport==='rdc'?5000:1000)){
          slot.skipped=options.signal?.aborted?'cancelled':'deadline';continue;
        }
        try{slot.receipt=await dispatchExternalAgent(registry,{agentId:slot.agentId,task,timeoutMs:remaining,signal:controller.signal,localOnly:options.localOnly},dependencies);
          if(['unconfirmed','termination-requested'].includes(slot.receipt.cleanup)||(agent.transport==='relay'&&!['completed','declined'].includes(slot.receipt.status)))uncertain=true;
        }
        catch{slot.failure='dispatch-error';uncertain=true;}
      }
    }));
  }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
  const successful=slots.filter(s=>s.receipt&&successfulExternalReceipt(s.receipt)).length;
  return {schemaVersion:1,advisory:true,successful,total:slots.length,durationMs:Math.round(performance.now()-started),deadlineReached:performance.now()>=deadline,cancelled:options.signal?.aborted===true,results:slots};
}
