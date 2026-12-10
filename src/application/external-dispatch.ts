/** Batch orchestration; single-dispatch adapters retain their public exports. */
import {parseExternalRegistry,type ExternalRegistry} from '../domain/external-agent.js';
import type {RelayTransport} from '../domain/council/relay-transport.js';
import type {RdcTransport} from '../infrastructure/opencode/relay-stdio.js';
import type {ProviderTransport} from '../infrastructure/provider-api.js';
import {dispatchExternalAgent,prepareExternalDispatch,successfulExternalReceipt} from '../infrastructure/external-dispatch.js';
export * from '../infrastructure/external-dispatch.js';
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
