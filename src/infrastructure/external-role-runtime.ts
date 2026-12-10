/** Run-scoped FIFO and per-device slots for explicitly authorized external roles. */
import type {ProcessCallOptions} from './opencode/spawn.js';
import type {RunController} from './opencode/controller.js';
import type {AgentResult} from '../domain/types.js';
import {assertExternalRoleConfig,resolveExternalRole,type ExternalRoleReceipt} from '../domain/council/external-roles.js';
import {externalRouteKey} from '../domain/council/external-review.js';
import {dispatchExternalAgent,prepareExternalDispatch,successfulExternalReceipt} from './external-dispatch.js';
import {recordExternalRoleReceipt} from './external-role-history.js';
import {acquireDeviceLease} from './device-lease.js';
import {inspectCluster} from './cluster-inventory.js';
import {clusterAdmission} from '../domain/models/cluster-resources.js';
import type {ResourceAdmission} from '../domain/models/local-resources.js';
import {currentManagedRoleScope} from './managed-role-scope.js';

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
  const device=agent.transport==='rdc'?'rdc:'+agent.deviceId:agent.transport==='relay'?'relay:unknown':agent.transport==='api'&&agent.api!.port===undefined?'api:'+agent.api!.provider:'local';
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
    let queueMs=Math.round(performance.now()-started);
    const signal=new AbortController();
    const watch=setInterval(()=>{if(options.controller.isCancelled())signal.abort();},20);
    if(options.controller.isCancelled())signal.abort();
    let lease:Awaited<ReturnType<typeof acquireDeviceLease>>,admission:ResourceAdmission|undefined,receipt:ExternalRoleReceipt|undefined;
    let releaseAllowed=true;
    try{
      if(policy.clusterResources){
        const resources=policy.clusterResources;
        const budget=remaining()-min;
        if(budget<1)return skipped('TIMEOUT','No time for cluster resource admission');
        lease=await acquireDeviceLease(resources.leaseDir,agent.deviceId!,{timeoutMs:budget,signal:signal.signal});
        if(!lease)return skipped(signal.signal.aborted?'CANCELLED':'TIMEOUT','Cluster device lease unavailable');
        if(signal.signal.aborted)return skipped('CANCELLED','Cancelled before cluster inventory');
        const time=remaining()-min;
        if(time<1)return skipped('TIMEOUT','No time for cluster inventory');
        const inventory=await inspectCluster(resources.inventory,{deviceId:agent.deviceId,timeoutMs:Math.min(time,15000),signal:signal.signal});
        const observed=inventory.observations[0];
        const d=resources.devices.find(d=>d.deviceId===agent.deviceId)!;
        const profile=resources.profiles.find(p=>p.agentId===agent.id)!;
        const age=Date.now()-Date.parse(observed.sampledAt??'');
        admission=clusterAdmission(d,profile,observed.status==='ok'&&observed.deviceId===agent.deviceId&&Number.isFinite(age)&&age>=0&&age<=30000?observed.snapshot:undefined);
        if(signal.signal.aborted)return skipped('CANCELLED','Cancelled during cluster inventory');
        if(remaining()<min)return skipped('TIMEOUT','Cluster inventory consumed remaining deadline');
        if(admission.decision!=='admitted')return {...skipped('RESOURCE_LIMIT','Cluster admission: '+admission.decision),resourceAdmission:admission};
        queueMs=Math.round(performance.now()-started);
        // Validate packet before marking a possible remote dispatch. A rejected packet cannot orphan a run.
        prepareExternalDispatch(policy.registry,{agentId:agent.id,task:options.prompt,timeoutMs:remaining()});
        if(signal.signal.aborted)return skipped('CANCELLED','Cancelled before remote dispatch');
        if(remaining()<min)return skipped('TIMEOUT','No time after packet validation');
        releaseAllowed=false;
      }
      const scope=currentManagedRoleScope();
      if(!scope&&agent.api?.provider==='local-compatible'&&agent.api.model.startsWith('managed-w22-'))throw Error('Managed route requires private execution scope');
      if(scope){const managed=await scope.invoke(options,agent,remaining,signal.signal);if(!managed.success)queue.uncertain.add(device);return {...managed,queueMs};}
      const r=await dispatchExternalAgent(policy.registry,{agentId:agent.id,task:options.prompt,timeoutMs:remaining(),signal:signal.signal});
      if(!['exited','thread-closed','remote-terminal','remote-stop-confirmed','not-started'].includes(r.cleanup))queue.uncertain.add(device);
      // A relay thread closure is not evidence that a timed-out/cancelled remote execution stopped.
      if(agent.transport==='relay'&&r.status!=='completed'&&r.status!=='declined')queue.uncertain.add(device);
      releaseAllowed=['exited','remote-terminal','remote-stop-confirmed','not-started'].includes(r.cleanup);
      // A remote terminal reply is not sufficient when the local coordinator
      // cannot prove release of its own cluster admission. Decide success and
      // history only after that final receipt. Never retry a retained lease.
      let leaseStatus:ExternalRoleReceipt['leaseStatus'];
      if(lease){
        const released=releaseAllowed&&lease.release();
        lease=undefined;
        leaseStatus=released?'released':releaseAllowed?'release-unconfirmed':'retained';
        if(!released)queue.uncertain.add(device);
      }
      const success=successfulExternalReceipt(r)&&!options.controller.isCancelled()&&(leaseStatus===undefined||leaseStatus==='released');
      receipt={agentId:agent.id,routeKey:externalRouteKey(agent),phase:options.phase,status:leaseStatus==='release-unconfirmed'&&r.status==='completed'?'failed':r.status,cleanup:r.cleanup,durationMs:r.durationMs,requestId:r.requestId,packetId:r.packetId,remoteRunId:r.remoteRunId,identity:r.identity,advisory:true,...(leaseStatus?{leaseStatus}:{}),...(r.providerUsage?{providerUsage:r.providerUsage}:{}),...(r.apiAdmission?{apiAdmission:r.apiAdmission}:{}),...(r.quota?{quota:r.quota}:{})};
      if(policy.historyDir&&r.cleanup!=='not-started'&&r.status!=='cancelled')receipt.historyRecorded=recordExternalRoleReceipt(policy.historyDir,receipt,success);
      return {...base,queueMs,...(admission?{resourceAdmission:admission}:{}),externalReceipt:receipt,...(r.providerUsage?{usage:{...(r.providerUsage.inputTokens===null?{}:{inputTokens:r.providerUsage.inputTokens}),...(r.providerUsage.outputTokens===null?{}:{outputTokens:r.providerUsage.outputTokens})}}:{}),text:success?r.text??'':'',success,...(success?{}:{errorCode:options.controller.isCancelled()?'CANCELLED' as const:r.apiAdmission&&!r.apiAdmission.admitted?'COST_LIMIT' as const:'EXTERNAL_FAILED' as const,errorMessage:'External role did not complete with confirmed transport receipt'})};
    }catch{
      // Preparation errors and lost acknowledgments are never retried. Conservatively block this group.
      queue.uncertain.add(device);
      return {...base,queueMs,text:'',success:false,errorCode:'EXTERNAL_FAILED',errorMessage:'External role dispatch failed or exceeded packet limits'};
    }finally{
      clearInterval(watch);
      if(lease){
        const released=releaseAllowed&&lease.release();
        if(!released)queue.uncertain.add(device);
        if(receipt)receipt.leaseStatus=released?'released':releaseAllowed?'release-unconfirmed':'retained';
      }
    }
  }finally{
    if(acquired){queue.active--;queue.devices.set(device,(queue.devices.get(device)??1)-1);}
    else{const i=queue.waiting.indexOf(ticket);if(i>=0)queue.waiting.splice(i,1);}
  }
}
