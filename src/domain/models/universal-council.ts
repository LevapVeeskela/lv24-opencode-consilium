/** Mixed council planning from trusted candidates, never executes or grants new export authority. */
import {isRecord} from '../../shared/record.js';
import {parseExternalRegistry,type ExternalAgent} from '../external-agent.js';
import {externalAliasKey} from '../council/external-review.js';
import {isOllamaTextModel,isLmStudioTextModel} from '../runtime.js';
import {parseLocalResourcePolicy} from './local-resources.js';
import {PROVIDERS} from './providers.js';
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const label=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v);
type Candidate={model:string;kind:'local'|'cloud';roles:string[];rank:number;identity:string;agent?:ExternalAgent};
export function buildUniversalCouncil(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['registry','localResourcePolicy','candidates','roles','expertCount','minLocal','minCloud','allowCloud','ollamaPort','lmstudioPort'].includes(k))||v.allowCloud!==true||!Array.isArray(v.candidates)||!v.candidates.length||v.candidates.length>32||!Array.isArray(v.roles)||!v.roles.length||v.roles.length>8||v.roles.some(r=>!label(r)||r==='chair')||new Set(v.roles).size!==v.roles.length||!integer(v.expertCount,1,v.roles.length)||!integer(v.minLocal,1,v.expertCount+1)||!integer(v.minCloud,1,v.expertCount+1)||v.minLocal+v.minCloud>v.expertCount+1)throw new Error('Invalid mixed council plan');
  const registry=parseExternalRegistry(v.registry),resources=parseLocalResourcePolicy(v.localResourcePolicy);
  if(!registry.allowExport||!registry.apiBudget||registry.agents.some(a=>a.transport!=='api'||PROVIDERS[a.api!.provider].host==='127.0.0.1'))throw new Error('Mixed council requires approved cloud API agents and explicit budget');
  const ports={ollamaPort:v.ollamaPort??11434,lmstudioPort:v.lmstudioPort??1234};
  if(!integer(ports.ollamaPort,1,65535)||!integer(ports.lmstudioPort,1,65535))throw new Error('Invalid loopback ports');
  const seen=new Set<string>(),aliases=new Set<string>();
  const candidates:Candidate[]=v.candidates.map((c):Candidate=>{
    if(!isRecord(c)||Object.keys(c).some(k=>!['model','roles','rank'].includes(k))||typeof c.model!=='string'||seen.has(c.model)||!Array.isArray(c.roles)||!c.roles.length||c.roles.length>9||c.roles.some(r=>!label(r)||!['chair',...v.roles as string[]].includes(r))||new Set(c.roles).size!==c.roles.length||!integer(c.rank,0,100))throw new Error('Invalid mixed candidate');
    seen.add(c.model);
    if(isOllamaTextModel(c.model)||isLmStudioTextModel(c.model)){
      if(!resources.models.some(m=>m.model===c.model))throw new Error('Local candidate needs memory profile');
      return {model:c.model,kind:'local',roles:[...c.roles],rank:c.rank,identity:c.model};
    }
    const a=registry.agents.find(a=>'external/'+a.id===c.model);
    if(!a)throw new Error('Unknown cloud candidate');
    const identity=externalAliasKey(a);
    if(aliases.has(identity))throw new Error('Duplicate cloud model route');
    aliases.add(identity);return {model:c.model,kind:'cloud',roles:[...c.roles],rank:c.rank,identity,agent:a};
  }).sort((a,b)=>a.model.localeCompare(b.model));
  const roles=['chair',...v.roles as string[]],target=Number(v.expertCount)+1;
  type State={mask:number;locals:number;score:number;assigned:number[]};
  let dp=new Map<string,State>([['0:0',{mask:0,locals:0,score:0,assigned:roles.map(()=>-1)}]]);
  for(const [i,c] of candidates.entries()){
    const next=new Map(dp);
    for(const state of dp.values())for(const [j,role] of roles.entries()){
      if((state.mask&(1<<j))||!c.roles.includes(role))continue;
      const mask=state.mask|(1<<j),locals=state.locals+Number(c.kind==='local'),score=state.score+c.rank;
      if(state.assigned.filter(x=>x>=0).length>=target)continue;
      const key=mask+':'+locals,old=next.get(key);
      if(!old||score>old.score){const assigned=[...state.assigned];assigned[j]=i;next.set(key,{mask,locals,score,assigned});}
    }
    dp=next;
  }
  const eligible=[...dp.values()].filter(s=>(s.mask&1)!==0&&s.assigned.filter(x=>x>=0).length===target&&s.locals>=Number(v.minLocal)&&target-s.locals>=Number(v.minCloud)).sort((a,b)=>b.score-a.score||b.locals-a.locals||a.mask-b.mask);
  const chosen=eligible[0];
  if(!chosen)return {schemaVersion:1,status:'insufficient',execution:false,reason:'mixed-role-assignment-unavailable'};
  const assigned=roles.flatMap((name,j)=>chosen.assigned[j]<0?[]:[{name,...candidates[chosen.assigned[j]]}]);
  const cloud=assigned.filter(c=>c.kind==='cloud'),local=assigned.filter(c=>c.kind==='local');
  const expertRoles=assigned.filter(c=>c.name!=='chair');
  // One round only. Budget admission remains mandatory on every actual dispatch.
  const config={runtime:'hybrid',localOnly:false,hybridAllowCloud:true,readOnly:true,autoDiscoverAgents:false,standalone:true,rounds:1,localInferenceConcurrency:1,...ports,
    hybridRoutes:assigned.map(c=>({model:c.model,runtime:c.kind==='cloud'?'external-agent':isOllamaTextModel(c.model)?'ollama-text':'lmstudio-text'})),
    experts:expertRoles.map(c=>({name:c.name,model:c.model})),chair:{agent:'chair',model:assigned[0].model},
    localResourcePolicy:{...resources,models:resources.models.filter(p=>local.some(c=>c.model===p.model))},
    externalRolePolicy:{registry:{...registry,agents:registry.agents.filter(a=>cloud.some(c=>c.agent?.id===a.id))},allowFullPrompt:true,concurrency:1,perDeviceConcurrency:1,roles:cloud.map(c=>({agentId:c.agent!.id,phases:c.name==='chair'?['chair']:['expert']}))}};
  return {schemaVersion:1,status:'planned',execution:false,config,score:chosen.score,localCount:local.length,cloudCount:cloud.length,limitations:['operator-declared-rank','full-prompt-export','explicit-adoption-required','live-memory-and-api-admission-on-dispatch','estimated-budget-not-billing-guarantee']};
}
