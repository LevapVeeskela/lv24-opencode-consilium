/** Bounded advisory dense/GQA allocation. Explicit offload fraction; no architecture guessing. */
import {estimateTransformerMemory,estimateQuantizedWeightMiB,type ResourceEnvelope} from './local-resources.js';
import {isRecord} from '../../shared/record.js';
import {isOllamaTextModel,isLmStudioTextModel} from '../runtime.js';
export function planModelMemory(input:unknown){
  if(!isRecord(input)||Object.keys(input).some(k=>!['model','parameters','bitsPerWeight','extraWeightMiB','layers','kvHeads','headDim','contextTokens','sequences','kvBits','workspaceMiB','overheadPercent','gpuWeightPercent','gpuKvPercent','free','reserve'].includes(k))||!(isOllamaTextModel(input.model)||isLmStudioTextModel(input.model)))throw new Error('Invalid memory plan');
  const n=(v:unknown,min:number,max:number)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||v>max)throw new Error('Invalid memory plan integer');return v;};
  const env=(v:unknown):ResourceEnvelope=>{if(!isRecord(v)||Object.keys(v).length!==2)throw new Error('Invalid memory envelope');return {vramMiB:n(v.vramMiB,0,1048576),ramMiB:n(v.ramMiB,0,1048576)};};
  const free=env(input.free),reserve=env(input.reserve);
  const weight=estimateQuantizedWeightMiB(n(input.parameters,1,1e12),input.bitsPerWeight as number,n(input.extraWeightMiB,0,1048576));
  const layers=n(input.layers,1,1024),kvHeads=n(input.kvHeads,1,1024),headDim=n(input.headDim,1,8192),sequences=n(input.sequences,1,64),context=n(input.contextTokens,1,1048576),kvBits=n(input.kvBits,4,32) as 4|8|16|32;
  const workspace=n(input.workspaceMiB,0,1048576),overhead=n(input.overheadPercent,0,100),weightGpu=n(input.gpuWeightPercent,0,100),kvGpu=n(input.gpuKvPercent,0,100);
  const available={vramMiB:Math.max(0,free.vramMiB-reserve.vramMiB),ramMiB:Math.max(0,free.ramMiB-reserve.ramMiB)};
  const at=(ctx:number)=>{
    const m=estimateTransformerMemory({residentWeightMiB:weight,layers,kvHeads,headDim,contextTokens:ctx,sequences,kvBits,workspaceMiB:workspace,overheadPercent:overhead});
    // Conservatively charge all weights in RAM (possible mmap/staging), full workspace in both.
    const overheadFactor=1+overhead/100;
    const requested={vramMiB:Math.ceil((weight*weightGpu/100+m.kvMiB*kvGpu/100+(weightGpu||kvGpu?workspace:0))*overheadFactor),ramMiB:Math.ceil((weight+m.kvMiB+workspace)*overheadFactor)};
    return {contextTokens:ctx,weightMiB:weight,kvMiB:m.kvMiB,requested,fits:requested.vramMiB<=available.vramMiB&&requested.ramMiB<=available.ramMiB};
  };
  const desired=at(context);let lo=0,hi=context;
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(at(mid).fits)lo=mid;else hi=mid-1;}
  return {schemaVersion:1,advisory:true,model:input.model,available,desired,maxFittingContextTokens:lo,fitting:lo?at(lo):null,limitations:['dense-gqa-kv-only','full-host-weight-and-kv-charge','operator-supplied-effective-bits-and-offload','not-runtime-placement']};
}
/** Assemble a deterministic, local-only text council from approved models and declared roles. */
export function buildLocalCouncil(input:unknown){
  if(!isRecord(input)||Object.keys(input).some(k=>!['models','budget','roles','expertCount'].includes(k))||!Array.isArray(input.models)||!input.models.length||input.models.length>32||!Array.isArray(input.roles)||!input.roles.length||input.roles.length>8||input.roles.some(r=>typeof r!=='string'||r==='chair'||!/^[a-z][a-z0-9-]{0,31}$/.test(r))||new Set(input.roles).size!==input.roles.length||typeof input.expertCount!=='number'||!Number.isSafeInteger(input.expertCount)||input.expertCount<1||input.expertCount>input.roles.length||!isRecord(input.budget))throw new Error('Invalid council plan');
  const amount=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=1048576;
  const budget=input.budget;
  if(Object.keys(budget).length!==2||!amount(budget.vramMiB)||!amount(budget.ramMiB)||budget.ramMiB===0)throw new Error('Invalid council budget');
  const seen=new Set<string>();
  const models=input.models.map(m=>{
    if(!isRecord(m)||Object.keys(m).some(k=>!['model','roles','vramMiB','ramMiB','rank','resident'].includes(k))||!(isOllamaTextModel(m.model)||isLmStudioTextModel(m.model))||seen.has(m.model)||!Array.isArray(m.roles)||m.roles.some(r=>typeof r!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(r))||!amount(m.vramMiB)||!amount(m.ramMiB)||m.ramMiB===0||typeof m.rank!=='number'||!Number.isSafeInteger(m.rank)||m.rank<0||m.rank>100||typeof m.resident!=='boolean')throw new Error('Invalid council candidate');
    seen.add(m.model);return {model:m.model,roles:m.roles as string[],vramMiB:m.vramMiB as number,ramMiB:m.ramMiB as number,rank:m.rank,resident:m.resident};
  }).filter(m=>m.ramMiB<=(budget.ramMiB as number)&&m.vramMiB<=(budget.vramMiB as number)).sort((a,b)=>b.rank-a.rank||Number(b.resident)-Number(a.resident)||a.model.localeCompare(b.model));
  const roles=['chair',...input.roles as string[]];
  type Assignment={score:number;assigned:number[]};
  // At most 512 masks. Each candidate is used at most once.
  let dp=new Map<number,Assignment>([[0,{score:0,assigned:roles.map(()=>-1)}]]);
  for(const [i,m] of models.entries()){
    const next=new Map(dp);
    for(const [mask,state] of dp)for(const [j,role] of roles.entries()){
      if((mask&(1<<j))||!m.roles.includes(role))continue;
      const key=mask|(1<<j),score=state.score+m.rank*100+Number(m.resident);
      const old=next.get(key);
      if(!old||score>old.score){const assigned=[...state.assigned];assigned[j]=i;next.set(key,{score,assigned});}
    }
    dp=next;
  }
  const eligible=[...dp.entries()].filter(([mask,s])=>(mask&1)!==0&&s.assigned.filter(i=>i>=0).length===Number(input.expertCount)+1).sort((a,b)=>b[1].score-a[1].score||a[0]-b[0]);
  const chosen=eligible[0]?.[1];
  if(!chosen)return {schemaVersion:1,status:'insufficient',reason:'distinct-experts-or-chair-unavailable',execution:false};
  const chair=models[chosen.assigned[0]],experts=roles.slice(1).flatMap((name,j)=>chosen.assigned[j+1]<0?[]:[{name,model:models[chosen.assigned[j+1]].model}]);
  const used=new Set([chair.model,...experts.map(e=>e.model)]);
  return {schemaVersion:1,status:'planned',execution:false,config:{runtime:'mixed-text',localOnly:true,readOnly:true,autoDiscoverAgents:false,standalone:true,localInferenceConcurrency:1,experts,chair:{agent:'chair',model:chair.model},localResourcePolicy:{gpuIndex:0,budget,reserve:{ramMiB:0,vramMiB:0},models:models.filter(m=>used.has(m.model)).map(({model,ramMiB,vramMiB})=>({model,ramMiB,vramMiB}))}},limitations:['operator-declared-rank-and-residency','single-gpu-index-0','serialized-direct-text','fresh-admission-required','no-automatic-dispatch']};
}
