/** Run-scoped FIFO and per-device slots for explicitly authorized external roles. */
import type {ProcessCallOptions} from './opencode/spawn.js';
import type {RunController} from './opencode/controller.js';
import type {AgentResult} from '../domain/types.js';
import {assertExternalRoleConfig,resolveExternalRole,type ExternalRoleReceipt} from '../domain/council/external-roles.js';
import {externalRouteKey} from '../domain/council/external-review.js';
import {dispatchExternalAgent,successfulExternalReceipt} from '../application/external-dispatch.js';
import {recordExternalRoleReceipt} from './external-role-history.js';

type Queue={policy:string;active:number;waiting:symbol[];devices:Map<string,number>;uncertain:Set<string>};
const queues=new WeakMap<RunController,Queue>();
export async function invokeExternalRole(options:ProcessCallOptions):Promise<AgentResult>{
  const policy=assertExternalRoleConfig(options.config);
  if(!policy||!options.phase||options.session!==undefined||options.cwdOverride!==undefined)throw new Error('External role requires explicit phase and no session/worktree');
  const agent=resolveExternalRole(policy,options.model,options.phase);
  const started=performance.now(),deadline=started+Math.min(options.timeoutMs,600000);
  const remaining=()=>Math.min(options.timeoutMs,600000,Math.ceil(deadline-performance.now()));
  const base={agent:options.agentName,model:options.model,attempt:options.attempt};
  const skipped=(errorCode:NonNullable<AgentResult['errorCode']>,errorMessage:string):AgentResult=>({...base,text:'',success:false,errorCode,errorMessage,dispatchSkipped:true,queueMs:Math.round(performance.now()-started)});
  const policyKey=JSON.stringify(policy);
  let queue=queues.get(options.controller);
  if(queue&&queue.policy!==policyKey)throw new Error('External role policy changed during run');
  if(!queue){queue={policy:policyKey,active:0,waiting:[],devices:new Map(),uncertain:new Set()};queues.set(options.controller,queue);}
  // Native/stdio share the local host; relay placement is unknown, so all relays share one group.
  const device=agent.transport==='rdc'?'rdc:'+agent.deviceId:agent.transport==='relay'?'relay:unknown':'local';
  const min=agent.transport==='rdc'?5000:1000;
  const ticket=Symbol();queue.waiting.push(ticket);
  let acquired=false;
  try{
    for(;;){
      if(options.controller.isCancelled())return skipped('CANCELLED','External role cancelled before dispatch');
      if(remaining()<min)return skipped('TIMEOUT','External role queue deadline reached');
      if(queue.uncertain.has(device))return skipped('EXTERNAL_FAILED','Previous dispatch cleanup uncertain for this execution group');
      if(queue.waiting[0]===ticket&&queue.active<policy.concurrency&&(queue.devices.get(device)??0)<policy.perDeviceConcurrency){
        queue.waiting.shift();queue.active++;queue.devices.set(device,(queue.devices.get(device)??0)+1);acquired=true;break;
      }
      await new Promise<void>(resolve=>setTimeout(resolve,Math.min(20,Math.max(1,remaining()))));
    }
    if(remaining()<min)return skipped('TIMEOUT','External role deadline reached before dispatch');
    const queueMs=Math.round(performance.now()-started);
    const signal=new AbortController();
    const watch=setInterval(()=>{if(options.controller.isCancelled())signal.abort();},20);
    if(options.controller.isCancelled())signal.abort();
    try{
      const r=await dispatchExternalAgent(policy.registry,{agentId:agent.id,task:options.prompt,timeoutMs:remaining(),signal:signal.signal});
      if(!['exited','thread-closed','remote-terminal','remote-stop-confirmed','not-started'].includes(r.cleanup))queue.uncertain.add(device);
      // A relay thread closure is not evidence that a timed-out/cancelled remote execution stopped.
      if(agent.transport==='relay'&&r.status!=='completed'&&r.status!=='declined')queue.uncertain.add(device);
      const success=successfulExternalReceipt(r)&&!options.controller.isCancelled();
      const receipt:ExternalRoleReceipt={agentId:agent.id,routeKey:externalRouteKey(agent),phase:options.phase,status:r.status,cleanup:r.cleanup,durationMs:r.durationMs,requestId:r.requestId,packetId:r.packetId,remoteRunId:r.remoteRunId,identity:r.identity,advisory:true};
      if(policy.historyDir&&r.cleanup!=='not-started'&&r.status!=='cancelled')receipt.historyRecorded=recordExternalRoleReceipt(policy.historyDir,receipt,success);
      return {...base,queueMs,externalReceipt:receipt,text:success?r.text??'':'',success,...(success?{}:{errorCode:options.controller.isCancelled()?'CANCELLED' as const:'EXTERNAL_FAILED' as const,errorMessage:'External role did not complete with confirmed transport receipt'})};
    }catch{
      // Preparation errors and lost acknowledgments are never retried. Conservatively block this group.
      queue.uncertain.add(device);
      return {...base,queueMs,text:'',success:false,errorCode:'EXTERNAL_FAILED',errorMessage:'External role dispatch failed or exceeded packet limits'};
    }finally{clearInterval(watch);}
  }finally{
    if(acquired){queue.active--;queue.devices.set(device,(queue.devices.get(device)??1)-1);}
    else{const i=queue.waiting.indexOf(ticket);if(i>=0)queue.waiting.splice(i,1);}
  }
}
