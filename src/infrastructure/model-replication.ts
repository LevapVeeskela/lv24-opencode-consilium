/** Explicit bounded desired-replica orchestration over the existing remote lifecycle contract. */
import {isAbsolute} from 'node:path';
import {isRecord} from '../shared/record.js';
import {parseClusterInventory} from '../domain/models/cluster-resources.js';
import {parseModelOperation} from './model-lifecycle.js';
import {parseLocalProviderOperation} from './local-provider-management.js';
import {deployModel} from './model-deployment.js';
import type {ClusterTransport} from './opencode/relay-stdio.js';
export function planReplicaDeployment(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['inventory','coordinatorLeaseDir','operations','desiredReplicas','deadlineMs'].includes(k))||typeof v.coordinatorLeaseDir!=='string'||!isAbsolute(v.coordinatorLeaseDir)||!Array.isArray(v.operations)||!v.operations.length||v.operations.length>8||typeof v.desiredReplicas!=='number'||!Number.isSafeInteger(v.desiredReplicas)||v.desiredReplicas<1||v.desiredReplicas>v.operations.length||typeof v.deadlineMs!=='number'||!Number.isSafeInteger(v.deadlineMs)||v.deadlineMs<1000||v.deadlineMs>600000)throw new Error('Invalid replica deployment manifest');
  const inventory=parseClusterInventory(v.inventory),seen=new Set<string>();
  const operations=v.operations.map(input=>{
    const op=isRecord(input)&&input.provider!==undefined?parseLocalProviderOperation(input):parseModelOperation(input);
    if(!['pull','load'].includes(op.action)||op.timeoutMs>100000||seen.has(op.deviceId)||!inventory.targets.some(t=>t.deviceId===op.deviceId))throw new Error('Replication requires explicit unique destinations and load/pull');
    seen.add(op.deviceId);return op;
  });
  const first=operations[0],provider=(x:typeof first)=>'provider'in x?x.provider:'ollama';
  if(operations.some(o=>o.model!==first.model||o.action!==first.action||provider(o)!==provider(first)))throw new Error('Replica operations must target same model, provider and action');
  return {inventory,coordinatorLeaseDir:v.coordinatorLeaseDir,operations,desiredReplicas:v.desiredReplicas,deadlineMs:v.deadlineMs,model:first.model,provider:provider(first),action:first.action};
}
export async function replicateModel(v:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},transport?:ClusterTransport){
  const plan=planReplicaDeployment(v),base={schemaVersion:1,provider:plan.provider,model:plan.model,action:plan.action,desiredReplicas:plan.desiredReplicas,deviceIds:plan.operations.map(o=>o.deviceId)};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
  const started=performance.now(),results:Record<string,unknown>[]=[];
  let confirmed=0,ambiguous=false,executed=false;
  const controller=new AbortController(),cancel=()=>controller.abort();
  options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
  const timer=setTimeout(cancel,plan.deadlineMs);
  try{
    for(const op of plan.operations){
      if(confirmed>=plan.desiredReplicas||ambiguous||controller.signal.aborted){results.push({deviceId:op.deviceId,status:'skipped',reason:confirmed>=plan.desiredReplicas?'desired-count-reached':ambiguous?'uncertain-cleanup':'deadline-or-cancelled'});continue;}
      const remaining=Math.floor(plan.deadlineMs-(performance.now()-started))-12000;
      if(remaining<1000){results.push({deviceId:op.deviceId,status:'skipped',reason:'deadline'});continue;}
      try{
        const r=await deployModel({inventory:plan.inventory,coordinatorLeaseDir:plan.coordinatorLeaseDir,operation:{...op,timeoutMs:Math.min(op.timeoutMs,remaining)}},{signal:controller.signal},transport);
        results.push(r);if(r.execution===true)executed=true;
        const row=r as Record<string,unknown>;
        if(row.coordinatorLeaseStatus==='retained'||row.coordinatorLeaseStatus==='release-unconfirmed'||r.status==='unconfirmed')ambiguous=true;
        if(!ambiguous&&['completed',plan.action==='pull'?'already-installed':'already-loaded'].includes(r.status as string))confirmed++;
      }catch{ambiguous=true;results.push({deviceId:op.deviceId,status:'unconfirmed'});}
    }
  }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
  return {...base,status:confirmed>=plan.desiredReplicas?'completed':ambiguous?'unconfirmed':'partial',execution:executed,confirmedReplicas:confirmed,results,limitations:['explicit-destinations','no-digest-attestation','no-auto-eviction','sequential-deployment','no-rollback']};
}
