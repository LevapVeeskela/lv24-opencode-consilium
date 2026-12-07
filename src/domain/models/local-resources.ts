/** Explicit operator-supplied memory envelopes; MiB, not GB. */
import {isRecord} from '../../shared/record.js';
import {isOllamaTextModel,isLmStudioTextModel} from '../runtime.js';
export interface ResourceEnvelope {vramMiB:number;ramMiB:number}
export interface ResourceProfile extends ResourceEnvelope {model:string}
export interface LocalResourcePolicy {
  gpuIndex:number;budget:ResourceEnvelope;reserve:ResourceEnvelope;models:ResourceProfile[];
}
const MAX_MIB=1048576;
function integer(value:unknown,max=MAX_MIB):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;}
function keys(value:Record<string,unknown>,allowed:string[]){return Object.keys(value).every(k=>allowed.includes(k))&&allowed.every(k=>Object.hasOwn(value,k));}
function envelope(value:unknown):ResourceEnvelope{
  if(!isRecord(value)||!keys(value,['vramMiB','ramMiB'])||!integer(value.vramMiB)||!integer(value.ramMiB))throw new Error('Invalid localResourcePolicy memory envelope');
  return {vramMiB:value.vramMiB,ramMiB:value.ramMiB};
}
export function parseLocalResourcePolicy(value:unknown):LocalResourcePolicy{
  if(!isRecord(value)||!keys(value,['gpuIndex','budget','reserve','models'])||!integer(value.gpuIndex,63)||!Array.isArray(value.models)||!value.models.length||value.models.length>200)throw new Error('Invalid localResourcePolicy');
  const budget=envelope(value.budget),reserve=envelope(value.reserve);
  if(!budget.ramMiB)throw new Error('localResourcePolicy requires positive RAM budget');
  const seen=new Set<string>();
  const models=value.models.map(row=>{
    if(!isRecord(row)||!keys(row,['model','vramMiB','ramMiB'])||!(isOllamaTextModel(row.model)||isLmStudioTextModel(row.model))||seen.has(row.model))throw new Error('Invalid or duplicate localResourcePolicy model');
    const memory=envelope({vramMiB:row.vramMiB,ramMiB:row.ramMiB});
    if(!memory.ramMiB||memory.vramMiB>budget.vramMiB||memory.ramMiB>budget.ramMiB)throw new Error('localResourcePolicy profile exceeds budget or has no RAM estimate');
    seen.add(row.model);return {model:row.model,...memory};
  });
  return {gpuIndex:value.gpuIndex,budget,reserve,models};
}
export function fitsEnvelope(need:ResourceEnvelope,active:ResourceEnvelope,limit:ResourceEnvelope):boolean{
  return need.vramMiB+active.vramMiB<=limit.vramMiB&&need.ramMiB+active.ramMiB<=limit.ramMiB;
}
export interface ResourceAdmission {
  requested:ResourceEnvelope;active:ResourceEnvelope;available?:ResourceEnvelope;
  decision:'admitted'|'insufficient-live-memory'|'telemetry-unavailable'|'uncertain-previous-dispatch';
}
export function decideResourceAdmission(policy:LocalResourcePolicy,need:ResourceEnvelope,active:ResourceEnvelope,free:ResourceEnvelope|undefined):ResourceAdmission{
  const base={requested:{...need},active:{...active}};
  if(!free)return {...base,decision:'telemetry-unavailable'};
  const available={vramMiB:Math.min(policy.budget.vramMiB,Math.max(0,free.vramMiB-policy.reserve.vramMiB)),ramMiB:Math.min(policy.budget.ramMiB,Math.max(0,free.ramMiB-policy.reserve.ramMiB))};
  return {...base,available,decision:fitsEnvelope(need,active,available)?'admitted':'insufficient-live-memory'};
}

/** Advisory dense-transformer estimate; caller supplies actual resident weights
 * (including quantization metadata) and KV dimensions. No MoE/MLA inference. */
export interface TransformerMemoryInput {
  residentWeightMiB:number;layers:number;kvHeads:number;headDim:number;contextTokens:number;
  sequences:number;kvBits:4|8|16|32;workspaceMiB:number;overheadPercent:number;
}
export function estimateTransformerMemory(input:TransformerMemoryInput){
  if(!isRecord(input)||!keys(input,['residentWeightMiB','layers','kvHeads','headDim','contextTokens','sequences','kvBits','workspaceMiB','overheadPercent']))throw new Error('Invalid memory estimate input');
  for(const key of ['residentWeightMiB','layers','kvHeads','headDim','contextTokens','sequences','workspaceMiB','overheadPercent'] as const){
    const value=input[key];
    if(!integer(value)||(!['workspaceMiB','overheadPercent'].includes(key)&&value===0))throw new Error('Invalid memory estimate '+key);
  }
  if(![4,8,16,32].includes(input.kvBits)||input.overheadPercent>100)throw new Error('Invalid KV precision or overhead');
  const kvBytes=2n*BigInt(input.layers)*BigInt(input.kvHeads)*BigInt(input.headDim)*BigInt(input.contextTokens)*BigInt(input.sequences)*BigInt(input.kvBits)/8n;
  const kvMiB=Number((kvBytes+1048575n)/1048576n);
  const totalMiB=Math.ceil((input.residentWeightMiB+kvMiB+input.workspaceMiB)*(100+input.overheadPercent)/100);
  if(!integer(kvMiB)||!integer(totalMiB))throw new Error('Memory estimate exceeds supported range');
  return {weightMiB:input.residentWeightMiB,kvMiB,workspaceMiB:input.workspaceMiB,totalMiB,kind:'advisory-dense-transformer' as const};
}

/** Advisory weight estimate from TOTAL resident parameter count and effective
 * bits per weight (include quantization block metadata in the bit rate).
 * Extra MiB covers tensors not represented by the parameter-count estimate. */
export function estimateQuantizedWeightMiB(parameters:number,effectiveBitsPerWeight:number,extraMiB=0):number{
  if(!Number.isSafeInteger(parameters)||parameters<1||parameters>1e12||!Number.isFinite(effectiveBitsPerWeight)||effectiveBitsPerWeight<0.5||effectiveBitsPerWeight>64||!integer(extraMiB))throw new Error('Invalid quantized weight estimate');
  const estimated=Math.ceil(parameters*effectiveBitsPerWeight/8388608)+extraMiB;
  if(!integer(estimated))throw new Error('Weight estimate exceeds supported range');
  return estimated;
}
