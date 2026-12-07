/** Explicit one-shot worker, not a daemon; no automatic thread discovery or delegation loop. */
import {isRecord} from '../shared/record.js';
import {parseExternalPacket,parseExternalResult,parseExternalRegistry,type ExternalRegistry} from '../domain/external-agent.js';
import {dispatchExternalAgent,successfulExternalReceipt} from './external-dispatch.js';
import {boundedTransport,type RelayTransport} from './relay-review.js';
import {createRelayStdioTransport,type RdcTransport} from '../infrastructure/opencode/relay-stdio.js';

export interface RelayWorkerOptions {relayAgentId:string;executorId:string;threadId:string;packetId:string;timeoutMs:number;localOnly?:boolean;signal?:AbortSignal}
const SENDER='local:consilium';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
function record(v:unknown){if(!isRecord(v))throw new Error('Invalid worker relay response');return v;}
export async function runExternalRelayWorker(value:ExternalRegistry,options:RelayWorkerOptions,deps:{relay?:RelayTransport;rdc?:RdcTransport}={}){
  const registry=parseExternalRegistry(value);
  if(options.localOnly||!registry.allowExport)throw new Error('Relay worker requires explicit export consent and localOnly disabled');
  if(!id(options.threadId)||!/^[a-f0-9]{64}$/.test(options.packetId)||!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1000||options.timeoutMs>600000)throw new Error('Invalid worker request');
  const route=registry.agents.find(a=>a.id===options.relayAgentId);
  const executor=registry.agents.find(a=>a.id===options.executorId);
  if(!route||route.transport!=='relay'||!route.reviewer||!executor||executor.transport==='relay')throw new Error('Worker requires relay route and non-relay executor');
  const signal=options.signal??new AbortController().signal;
  const deadline=performance.now()+options.timeoutMs;
  const remaining=()=>Math.max(0,Math.floor(deadline-performance.now()));
  const transport=deps.relay??createRelayStdioTransport(route.executable,route.args);
  const invoke=async(tool:'relay_read'|'relay_post',args:Record<string,unknown>)=>{
    const ms=remaining();
    if(ms<=0||signal.aborted)throw new Error('Worker deadline or cancellation');
    return record(await boundedTransport(transport,tool,args,ms,signal));
  };
  const read=async()=>{
    const page=await invoke('relay_read',{threadId:options.threadId,afterSeq:0,limit:100,waitMs:0});
    const thread=record(page.thread);
    if(thread.id!==options.threadId||thread.status!=='open'||!Array.isArray(thread.participants)||thread.participants.length!==2||!thread.participants.includes(SENDER)||!thread.participants.includes(route.reviewer)||!Array.isArray(page.messages)||page.messages.length>100)throw new Error('Worker thread not eligible');
    let cursor=0;const messages=[];
    for(const value of page.messages){
      const m=record(value);
      if(!id(m.id)||m.threadId!==options.threadId||typeof m.seq!=='number'||!Number.isSafeInteger(m.seq)||m.seq!==cursor+1)throw new Error('Invalid worker message sequence');
      cursor=m.seq;messages.push(m);
    }
    if(page.nextSeq!==cursor||thread.turnCount!==messages.length)throw new Error('Incomplete worker thread history');
    return messages;
  };
  const before=await read();
  const requests=before.filter(m=>m.fromAgent===SENDER&&m.toAgent===route.reviewer&&m.intent==='review'&&(m.replyTo===undefined||m.replyTo===''));
  if(requests.length!==1||typeof requests[0].body!=='string')throw new Error('Worker requires exactly one original review request');
  const request=requests[0],packet=parseExternalPacket(request.body as string);
  if(packet.packetId!==options.packetId||packet.agentId!==route.id)throw new Error('Worker packet identity mismatch');
  const priorReply=(messages:Record<string,unknown>[])=>{
    const replies=messages.filter(m=>m.replyTo===request.id&&m.fromAgent===route.reviewer&&m.toAgent===SENDER&&(m.intent==='result'||m.intent==='review'));
    if(!replies.length)return undefined;
    if(replies.length!==1||typeof replies[0].body!=='string')return 'prior-reply-unverified';
    try{const parsed=parseExternalResult(replies[0].body,packet);return parsed.status==='completed'?'already-replied':'prior-reply-declined';}catch{return 'prior-reply-unverified';}
  };
  const base={schemaVersion:1,threadId:options.threadId,packetId:packet.packetId,executorId:executor.id,advisory:true};
  const prior=priorReply(before);
  if(prior)return {...base,status:prior};
  // No server-side atomic claim exists. The caller must ensure a single worker.
  const budget=Math.min(remaining(),packet.timeoutMs);
  if(budget<(executor.transport==='rdc'?5000:1000)||signal.aborted)return {...base,status:'not-dispatched'};
  const result=await dispatchExternalAgent(registry,{agentId:executor.id,task:packet.task,timeoutMs:budget,signal},deps);
  if(!successfulExternalReceipt(result)||!result.text||signal.aborted||remaining()<=0)return {...base,status:'not-posted',executionStatus:result.status,cleanup:result.cleanup};
  let after:Record<string,unknown>[];
  try{after=await read();}catch{return {...base,status:'thread-unavailable-after-execution'};}
  const concurrentReply=priorReply(after);
  if(concurrentReply)return {...base,status:concurrentReply==='already-replied'?'already-replied-after-execution':concurrentReply};
  if(after.length!==before.length||after.some((m,i)=>m.id!==before[i].id||m.body!==before[i].body))return {...base,status:'thread-changed'};
  const body=JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:packet.requestId,packetId:packet.packetId,agentId:packet.agentId,status:'completed',text:result.text});
  if(Buffer.byteLength(body)>32768)return {...base,status:'not-posted',executionStatus:'result-too-large'};
  try{
    const reply=record((await invoke('relay_post',{threadId:options.threadId,fromAgent:route.reviewer,toAgent:SENDER,intent:'result',replyTo:request.id,body})).message);
    if(!id(reply.id)||reply.threadId!==options.threadId||reply.fromAgent!==route.reviewer||reply.toAgent!==SENDER||reply.replyTo!==request.id||reply.intent!=='result'||reply.seq!==before.length+1)throw new Error('Worker post not confirmed');
    return {...base,status:'posted',replyId:reply.id};
  }catch{return {...base,status:'post-unconfirmed'};}
}
