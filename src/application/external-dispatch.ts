/** Standalone advisory dispatcher; never grants workspace/tools or chains tasks. */
import {statSync} from 'node:fs';
import {parseExternalRegistry,buildExternalPacket,parseExternalResult,type ExternalRegistry} from '../domain/external-agent.js';
import {invokeExternalStdio} from '../infrastructure/external-stdio.js';
import {createRelayStdioTransport} from '../infrastructure/opencode/relay-stdio.js';
import {requestRelayReview,type RelayTransport} from './relay-review.js';
import {redactSecrets,stripControlSequences} from '../shared/redact.js';
export interface ExternalDispatchOptions {agentId:string;task:string;timeoutMs:number;localOnly?:boolean;signal?:AbortSignal}
export type ExternalDispatchStatus='completed'|'declined'|'timeout'|'cancelled'|'failed'|'invalid-result'|'closed';
export type ExternalCleanup='exited'|'termination-requested'|'not-started'|'thread-closed'|'unconfirmed';
export interface ExternalRelayReceipt {threadId:string;requestId:string;replyId?:string}
const cleanId=(id:string)=>stripControlSequences(redactSecrets(id));
export function listExternalAgents(value:unknown){
  const registry=parseExternalRegistry(value);
  return {schemaVersion:1,allowExport:registry.allowExport,agents:registry.agents.map(a=>{
    let available=false;try{available=statSync(a.executable).isFile();}catch{}
    return {id:a.id,kind:a.kind,transport:a.transport,executablePresent:available,health:'unverified' as const,capabilities:{advisoryText:true,workspaceProvided:false,verifiedIsolation:false,remoteCancellation:false,reportedCost:false}};
  })};
}
export function prepareExternalDispatch(value:unknown,options:ExternalDispatchOptions){
  const registry=parseExternalRegistry(value);
  if(options.localOnly||!registry.allowExport)throw new Error('External dispatch requires explicit export consent and localOnly disabled');
  const agent=registry.agents.find(a=>a.id===options.agentId);
  if(!agent)throw new Error('External agent is not in the trusted registry');
  const packet=buildExternalPacket(agent,options.task,options.timeoutMs);
  const body=JSON.stringify(packet);
  if(redactSecrets(body)!==body)throw new Error('External packet requires additional redaction');
  return {agent,packet,body};
}
export async function dispatchExternalAgent(value:ExternalRegistry,options:ExternalDispatchOptions,dependencies:{relay?:RelayTransport}={}){
  const {agent,packet,body}=prepareExternalDispatch(value,options);
  const started=performance.now();
  const base={schemaVersion:1,agentId:agent.id,kind:agent.kind,transport:agent.transport,requestId:packet.requestId,packetId:packet.packetId,advisory:true as const,identity:'correlated-not-authenticated' as const};
  const signal=options.signal??new AbortController().signal;
  let relayReceipt:ExternalRelayReceipt|undefined;
  const receipt=(status:ExternalDispatchStatus,cleanup:ExternalCleanup,extra:{text?:string}={})=>({...base,status,cleanup,durationMs:Math.round(performance.now()-started),...(relayReceipt?{relay:relayReceipt}:{}),...extra});
  if(signal.aborted)return receipt('cancelled','not-started');
  let raw:string|undefined,cleanup:ExternalCleanup;
  if(agent.transport==='stdio'){
    const result=await invokeExternalStdio(agent,packet,signal,options.timeoutMs);
    cleanup=result.cleanup;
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
  if(signal.aborted)return receipt('cancelled',cleanup);
  if(raw===undefined)return receipt('invalid-result',cleanup);
  try{
    const result=parseExternalResult(raw,packet);
    return receipt(result.status,cleanup,{text:result.text});
  }catch{return receipt('invalid-result',cleanup);}
}
