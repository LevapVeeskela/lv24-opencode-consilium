/** Explicit authority to export complete role prompts. Separate from claim review. */
import {isAbsolute} from 'node:path';
import {isRecord} from '../../shared/record.js';
import {parseExternalRegistry,type ExternalRegistry,type ExternalAgent} from '../external-agent.js';
import type {ConsiliumConfig,ModelAttempt} from '../types.js';
import {parseClusterResources,type ClusterResourcePolicy} from '../models/cluster-resources.js';
export const EXTERNAL_PHASES=['expert','debate','skeptic','chair','judge','revision'] as const;
export type ExternalPhase=typeof EXTERNAL_PHASES[number];
export interface ExternalRolePolicy {
  registry:ExternalRegistry;
  allowFullPrompt:true;
  roles:{agentId:string;phases:ExternalPhase[]}[];
  concurrency:number;
  perDeviceConcurrency:number;
  historyDir?:string;
  clusterResources?:ClusterResourcePolicy;
  adaptiveRoutes?:{primary:string;candidates:string[]}[];
}
export interface ExternalRoleReceipt {
  agentId:string;routeKey:string;phase:ExternalPhase;status:string;cleanup:string;
  durationMs:number;requestId?:string;packetId?:string;remoteRunId?:string;
  identity:string;advisory:true;historyRecorded?:boolean;
  leaseStatus?:'released'|'retained'|'release-unconfirmed';
  providerUsage?:import('../models/provider-telemetry.js').ProviderUsageReceipt;
  apiAdmission?:import('../../infrastructure/api-budget-ledger.js').ApiAdmission;
  quota?:import('../models/provider-telemetry.js').ProviderQuota;
}
export const isExternalModel=(v:unknown):v is string=>typeof v==='string'&&/^external\/[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(v);
const integer=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=max;
export function parseExternalRolePolicy(v:unknown):ExternalRolePolicy{
  if(!isRecord(v)||Object.keys(v).some(k=>!['registry','allowFullPrompt','roles','concurrency','perDeviceConcurrency','historyDir','adaptiveRoutes','clusterResources'].includes(k))||v.allowFullPrompt!==true||!Array.isArray(v.roles)||v.roles.length<1||v.roles.length>32||!integer(v.concurrency,4)||!integer(v.perDeviceConcurrency,4)||v.perDeviceConcurrency>v.concurrency||(v.historyDir!==undefined&&(typeof v.historyDir!=='string'||!isAbsolute(v.historyDir)||v.historyDir.length>4096||/[\x00-\x1f]/.test(v.historyDir))))throw new Error('Invalid externalRolePolicy: explicit full prompt consent and bounded slots required');
  const registry=parseExternalRegistry(v.registry);
  if(!registry.allowExport)throw new Error('externalRolePolicy registry forbids export');
  const seen=new Set<string>();
  const roles=v.roles.map(row=>{
    if(!isRecord(row)||Object.keys(row).some(k=>!['agentId','phases'].includes(k))||typeof row.agentId!=='string'||seen.has(row.agentId)||!registry.agents.some(a=>a.id===row.agentId)||!Array.isArray(row.phases)||row.phases.length<1||row.phases.length>6||new Set(row.phases).size!==row.phases.length||row.phases.some(p=>!EXTERNAL_PHASES.includes(p)))throw new Error('Invalid external role authorization');
    seen.add(row.agentId);return {agentId:row.agentId,phases:[...row.phases] as ExternalPhase[]};
  });
  let adaptiveRoutes:ExternalRolePolicy['adaptiveRoutes'];
  if(v.adaptiveRoutes!==undefined){
    if(!v.historyDir||!Array.isArray(v.adaptiveRoutes)||v.adaptiveRoutes.length<1||v.adaptiveRoutes.length>32)throw new Error('Adaptive external routes require historyDir and bounded groups');
    const primaries=new Set<string>();
    adaptiveRoutes=v.adaptiveRoutes.map(g=>{
      if(!isRecord(g)||Object.keys(g).some(k=>!['primary','candidates'].includes(k))||typeof g.primary!=='string'||primaries.has(g.primary)||!seen.has(g.primary)||!Array.isArray(g.candidates)||g.candidates.length<1||g.candidates.length>7||new Set(g.candidates).size!==g.candidates.length||g.candidates.some(id=>typeof id!=='string'||id===g.primary||!seen.has(id)))throw new Error('Invalid adaptive external route group');
      primaries.add(g.primary);
      const phases=roles.find(r=>r.agentId===g.primary)!.phases;
      for(const id of g.candidates)if(!phases.every(p=>roles.find(r=>r.agentId===id)!.phases.includes(p)))throw new Error('Adaptive external candidate lacks primary phase authorization');
      return {primary:g.primary,candidates:[...g.candidates] as string[]};
    });
  }
  const clusterResources=v.clusterResources===undefined?undefined:parseClusterResources(v.clusterResources);
  if(clusterResources){
    if(v.perDeviceConcurrency!==1)throw new Error('Cluster resources require one device-wide lease slot');
    const gateway=clusterResources.inventory.gateway;
    for(const role of roles){
      const a=registry.agents.find(a=>a.id===role.agentId)!;
      const d=clusterResources.devices.find(d=>d.deviceId===a.deviceId),p=clusterResources.profiles.find(p=>p.agentId===a.id);
      if(a.transport!=='rdc'||a.executable!==gateway.executable||JSON.stringify(a.args)!==JSON.stringify(gateway.args)||!d||!p||p.vramMiB>d.budget.vramMiB||p.ramMiB>d.budget.ramMiB)throw new Error('Cluster resource roles require matching RDC gateway, device and bounded profile');
    }
    if(clusterResources.profiles.some(p=>!seen.has(p.agentId)))throw new Error('Cluster resource profile has no authorized role');
  }
  return {registry,allowFullPrompt:true,roles,concurrency:v.concurrency,perDeviceConcurrency:v.perDeviceConcurrency,...(v.historyDir===undefined?{}:{historyDir:v.historyDir}),...(adaptiveRoutes?{adaptiveRoutes}:{}),...(clusterResources?{clusterResources}:{})};
}
export function resolveExternalRole(policy:ExternalRolePolicy,model:unknown,phase:ModelAttempt['phase']):ExternalAgent{
  if(!isExternalModel(model))throw new Error('External role requires external/agent-id');
  const id=model.slice(9);
  if(!policy.roles.some(r=>r.agentId===id&&r.phases.includes(phase)))throw new Error('External agent not authorized for phase '+phase);
  return policy.registry.agents.find(a=>a.id===id)!;
}
export function assertExternalRoleConfig(config:ConsiliumConfig):ExternalRolePolicy|undefined{
  const routes=Array.isArray(config.hybridRoutes)?config.hybridRoutes.filter(r=>r?.runtime==='external-agent'):[];
  if(config.externalRolePolicy===undefined){
    if(routes.length)throw new Error('External routes require externalRolePolicy');
    return undefined;
  }
  const p=parseExternalRolePolicy(config.externalRolePolicy);
  if(config.runtime!=='hybrid'||config.hybridAllowCloud!==true||config.localOnly===true||config.readOnly!==true||!routes.length||config.externalReviewPolicy!==undefined)throw new Error('externalRolePolicy requires hybrid, readOnly, explicit cloud consent, and no separate externalReviewPolicy');
  if(p.registry.apiBudget&&config.hybridRoutes?.some(r=>r.runtime==='opencode'))throw new Error('Budgeted API council cannot include unmetered OpenCode routes');
  for(const r of routes)if(!isExternalModel(r.model)||!p.roles.some(x=>x.agentId===r.model.slice(9)))throw new Error('External route lacks explicit authorization');
  for(const g of p.adaptiveRoutes??[])for(const id of [g.primary,...g.candidates])if(!routes.some(r=>r.model==='external/'+id))throw new Error('Adaptive external routes must all be explicitly mapped');
  if(config.fallbackModels?.some(isExternalModel))throw new Error('External routes cannot be fallback models');
  return p;
}
