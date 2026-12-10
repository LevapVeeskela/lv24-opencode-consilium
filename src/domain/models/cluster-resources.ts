/** Explicit cluster inventory targets; no arbitrary commands from discovery results. */
import {isAbsolute} from 'node:path';
import {isRecord} from '../../shared/record.js';
import {isOllamaTextModel,isLmStudioTextModel} from '../runtime.js';
import type {ResourceEnvelope,ResourceAdmission} from './local-resources.js';
export interface ClusterTarget {deviceId:string;nodePath:string;cliPath:string}
export interface ClusterInventoryPolicy {gateway:{executable:string;args:string[]};targets:ClusterTarget[]}
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const path=(v:unknown):v is string=>typeof v==='string'&&v.length<=1024&&/^(?:[A-Za-z]:[\\/]|\/)/.test(v)&&!/[\x00-\x1f]/.test(v);
const keys=(v:Record<string,unknown>,k:string[])=>Object.keys(v).every(x=>k.includes(x))&&k.every(x=>Object.hasOwn(v,x));
const int=(v:unknown,max=1048576):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
export function parseClusterInventory(v:unknown):ClusterInventoryPolicy{
  if(!isRecord(v)||!keys(v,['gateway','targets'])||!isRecord(v.gateway)||!keys(v.gateway,['executable','args'])||!path(v.gateway.executable)||!isAbsolute(v.gateway.executable)||/\.(cmd|bat|ps1)$/i.test(v.gateway.executable)||!Array.isArray(v.gateway.args)||v.gateway.args.length>16||v.gateway.args.some(a=>typeof a!=='string'||a.length>4096||/[\x00-\x1f]/.test(a))||!Array.isArray(v.targets)||v.targets.length<1||v.targets.length>16)throw new Error('Invalid clusterInventory policy');
  const seen=new Set<string>();
  const targets=v.targets.map(t=>{
    if(!isRecord(t)||!keys(t,['deviceId','nodePath','cliPath'])||!id(t.deviceId)||seen.has(t.deviceId)||!path(t.nodePath)||!/(?:^|[\\/])node(?:\.exe)?$/i.test(t.nodePath)||!path(t.cliPath)||!/[\\/]main\.js$/.test(t.cliPath))throw new Error('Invalid cluster target');
    seen.add(t.deviceId);return {deviceId:t.deviceId,nodePath:t.nodePath,cliPath:t.cliPath};
  });
  return {gateway:{executable:v.gateway.executable,args:[...v.gateway.args] as string[]},targets};
}
export interface ClusterSnapshot {
  hardware:{host:{platform:string;arch:string;logicalCpus:number;availableParallelism:number;ramTotalBytes:number;ramFreeBytes:number};nvidia:{status:'ok'|'not-detected'|'unavailable';gpus:{index:number;name:string;totalMiB:number;freeMiB:number;usedMiB:number;utilizationPercent:number|null}[]}};
  residency:{ollamaLoaded:string[];ollamaStatus:'known'|'unknown';ollamaInstalled:string[];ollamaInstalledStatus:'known'|'unknown';lmstudioAdvertised:string[];lmstudioAdvertisedStatus:'known'|'unknown'};
}
export function parseClusterSnapshot(v:unknown):ClusterSnapshot{
  if(!isRecord(v)||v.schemaVersion!==1||!isRecord(v.hardware)||!isRecord(v.hardware.host)||!isRecord(v.hardware.nvidia)||!isRecord(v.providers)||!isRecord(v.providers.ollama)||!isRecord(v.providers.lmstudio))throw new Error('Invalid remote inventory');
  const h=v.hardware.host,n=v.hardware.nvidia;
  if(typeof h.platform!=='string'||!/^[a-z0-9_-]{1,32}$/.test(h.platform)||typeof h.arch!=='string'||!/^[a-z0-9_-]{1,32}$/.test(h.arch)||!int(h.logicalCpus,4096)||!h.logicalCpus||!int(h.availableParallelism,4096)||!h.availableParallelism||h.availableParallelism>h.logicalCpus||!int(h.ramTotalBytes,Number.MAX_SAFE_INTEGER)||!h.ramTotalBytes||!int(h.ramFreeBytes,h.ramTotalBytes)||(typeof n.status!=='string'||!['ok','not-detected','unavailable'].includes(n.status))||!Array.isArray(n.gpus)||n.gpus.length>64||(n.status==='ok')!==Boolean(n.gpus.length))throw new Error('Invalid remote hardware');
  const seen=new Set<number>();
  const gpus=n.gpus.map(g=>{
    if(!isRecord(g)||!int(g.index,63)||seen.has(g.index)||typeof g.name!=='string'||!g.name||g.name.length>200||/[\x00-\x1f\x7f]/.test(g.name)||!int(g.totalMiB)||!g.totalMiB||!int(g.freeMiB,g.totalMiB)||!int(g.usedMiB,g.totalMiB)||g.freeMiB+g.usedMiB>g.totalMiB+2||(g.utilizationPercent!==null&&!int(g.utilizationPercent,100)))throw new Error('Invalid remote GPU');
    seen.add(g.index);return {index:g.index,name:g.name,totalMiB:g.totalMiB,freeMiB:Math.min(g.freeMiB,g.totalMiB-g.usedMiB),usedMiB:g.usedMiB,utilizationPercent:g.utilizationPercent as number|null};
  });
  const catalog=(entry:unknown,guard:(v:unknown)=>boolean)=>{
    if(!isRecord(entry)||entry.status!=='ok'||entry.truncated!==false||entry.rejected!==0||!Array.isArray(entry.models)||entry.models.length>200||entry.count!==entry.models.length)return undefined;
    const ids:string[]=[];
    for(const m of entry.models){if(!isRecord(m)||typeof m.id!=='string'||!guard(m.id)||ids.includes(m.id))return undefined;ids.push(m.id);}
    return ids;
  };
  const loaded=catalog(v.providers.ollama.loaded,isOllamaTextModel);
  const installed=catalog(v.providers.ollama.installed,isOllamaTextModel);
  const advertised=catalog(v.providers.lmstudio.advertised,isLmStudioTextModel);
  return {hardware:{host:{platform:h.platform,arch:h.arch,logicalCpus:h.logicalCpus,availableParallelism:h.availableParallelism,ramTotalBytes:h.ramTotalBytes,ramFreeBytes:h.ramFreeBytes},nvidia:{status:n.status as ClusterSnapshot['hardware']['nvidia']['status'],gpus}},residency:{ollamaLoaded:loaded??[],ollamaStatus:loaded?'known':'unknown',ollamaInstalled:installed??[],ollamaInstalledStatus:installed?'known':'unknown',lmstudioAdvertised:advertised??[],lmstudioAdvertisedStatus:advertised?'known':'unknown'}};
}
export interface ClusterResourcePolicy {
  inventory:ClusterInventoryPolicy;leaseDir:string;
  devices:{deviceId:string;gpuIndex:number;budget:ResourceEnvelope;reserve:ResourceEnvelope}[];
  profiles:{agentId:string;vramMiB:number;ramMiB:number}[];
}
function envelope(v:unknown):ResourceEnvelope{
  if(!isRecord(v)||!keys(v,['vramMiB','ramMiB'])||!int(v.vramMiB)||!int(v.ramMiB))throw new Error('Invalid cluster memory envelope');
  return {vramMiB:v.vramMiB,ramMiB:v.ramMiB};
}
export function parseClusterResources(v:unknown):ClusterResourcePolicy{
  if(!isRecord(v)||!keys(v,['inventory','leaseDir','devices','profiles'])||!path(v.leaseDir)||!isAbsolute(v.leaseDir)||!Array.isArray(v.devices)||!v.devices.length||v.devices.length>16||!Array.isArray(v.profiles)||!v.profiles.length||v.profiles.length>32)throw new Error('Invalid clusterResourcePolicy');
  const inventory=parseClusterInventory(v.inventory),seen=new Set<string>();
  const devices=v.devices.map(d=>{
    if(!isRecord(d)||!keys(d,['deviceId','gpuIndex','budget','reserve'])||!id(d.deviceId)||seen.has(d.deviceId)||!inventory.targets.some(t=>t.deviceId===d.deviceId)||!int(d.gpuIndex,63))throw new Error('Invalid cluster resource device');
    seen.add(d.deviceId);const budget=envelope(d.budget),reserve=envelope(d.reserve);
    if(!budget.ramMiB)throw new Error('Positive RAM budget required');
    return {deviceId:d.deviceId,gpuIndex:d.gpuIndex,budget,reserve};
  });
  seen.clear();const profiles=v.profiles.map(p=>{
    if(!isRecord(p)||!keys(p,['agentId','vramMiB','ramMiB'])||!id(p.agentId)||seen.has(p.agentId)||!int(p.vramMiB)||!int(p.ramMiB)||!p.ramMiB)throw new Error('Invalid cluster resource profile');
    seen.add(p.agentId);return {agentId:p.agentId,vramMiB:p.vramMiB,ramMiB:p.ramMiB};
  });
  return {inventory,leaseDir:v.leaseDir,devices,profiles};
}
export function clusterAdmission(device:ClusterResourcePolicy['devices'][number],need:ResourceEnvelope,snapshot:ClusterSnapshot|undefined):ResourceAdmission{
  const base={requested:{vramMiB:need.vramMiB,ramMiB:need.ramMiB},active:{vramMiB:0,ramMiB:0}};
  const gpu=snapshot?.hardware.nvidia.status==='ok'?snapshot.hardware.nvidia.gpus.find(g=>g.index===device.gpuIndex):undefined;
  if(!snapshot||((need.vramMiB>0||device.budget.vramMiB>0||device.reserve.vramMiB>0)&&!gpu))return {...base,decision:'telemetry-unavailable'};
  const available={vramMiB:Math.min(device.budget.vramMiB,Math.max(0,(gpu?.freeMiB??0)-device.reserve.vramMiB)),ramMiB:Math.min(device.budget.ramMiB,Math.max(0,Math.floor(snapshot.hardware.host.ramFreeBytes/1048576)-device.reserve.ramMiB))};
  return {...base,available,decision:need.vramMiB<=available.vramMiB&&need.ramMiB<=available.ramMiB?'admitted':'insufficient-live-memory'};
}
