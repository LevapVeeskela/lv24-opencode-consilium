/** Restricted local-only replay: artifact metadata compares, never grants authority. */
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import type {ConsiliumConfig,ModelAttempt} from '../domain/types.js';
import {parseHybridRoutes,hybridRuntime} from '../infrastructure/hybrid-routing.js';
import {isExplicitLocalModel} from '../infrastructure/local-models.js';
import {isRecord} from '../shared/record.js';

function canonical(v:unknown):unknown{
  if(Array.isArray(v))return v.map(canonical);
  if(isRecord(v))return Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonical(v[k])]));
  return v;
}
/** Only fixed topology, no fallback, reviewers, adaptive selection or executable prompt callbacks.
 * Hash is a comparison key, NOT a signature or proof of unchanged model weights. */
export function localHybridReplayFingerprint(config:ConsiliumConfig):string|undefined{
  if(config.runtime!=='hybrid'||config.localOnly!==true||config.hybridAllowCloud===true||config.readOnly!==true||config.isolate||config.session!==undefined||config.autoApprove||config.opencodeArgs?.length||config.variant!==undefined||config.autoDiscoverAgents!==false||config.standalone===false||config.externalRolePolicy!==undefined||config.externalReviewPolicy!==undefined||config.smartExperts||config.adaptiveDeliberation||config.skepticModel!==undefined||config.judgeModel!==undefined||(config.revisionRounds??0)!==0||config.fallbackModels?.length||config.localRuntimeFailover||config.maxCost!==undefined||config.budgetPolicy!==undefined||config.plugins?.length||typeof config.chair.promptTemplate==='function'||config.experts.some(e=>typeof e.prompt==='function'))return undefined;
  if(config.rounds!==undefined&&config.rounds!==1&&config.rounds!==2)return undefined;
  const routes=parseHybridRoutes(config.hybridRoutes);
  if(routes.some(r=>r.runtime==='external-agent'||(r.runtime==='opencode'&&!isExplicitLocalModel(r.model))))return undefined;
  const experts=config.experts.filter(e=>e.enabled!==false);
  if(!experts.length||new Set(experts.map(e=>e.name)).size!==experts.length||experts.some(e=>typeof e.model!=='string')||typeof config.chair.model!=='string')return undefined;
  const descriptor={schemaVersion:1,routes,experts,chair:config.chair,cwd:resolve(config.cwd??process.cwd()),opencodePath:config.opencodePath??null,opencodeConfigPath:config.opencodeConfigPath??null,ollamaPort:config.ollamaPort??11434,lmstudioPort:config.lmstudioPort??1234,localInferenceConcurrency:config.localInferenceConcurrency??null,localResourcePolicy:config.localResourcePolicy??null,rounds:config.rounds??1,findings:config.findings===true,consensus:config.consensus===true,promptProfile:config.promptProfile??'auto',context:config.context??'off',timeouts:config.timeouts,retry:config.retry,deadlineMs:config.deadlineMs??null,runDeadlineMs:config.runDeadlineMs??null};
  return createHash('sha256').update(JSON.stringify(canonical(descriptor))).digest('hex');
}
export function localHybridAttemptsMatch(config:ConsiliumConfig,value:unknown):boolean{
  const experts=config.experts.filter(e=>e.enabled!==false);
  const expected:{phase:ModelAttempt['phase'];agent:string;model:string}[]=[];
  for(const phase of (config.rounds===2?['expert','debate']:['expert']) as ModelAttempt['phase'][]){
    for(const expert of experts)expected.push({phase,agent:expert.name,model:expert.model!});
  }
  expected.push({phase:'chair',agent:config.chair.agent,model:config.chair.model!});
  if(!Array.isArray(value)||value.length!==expected.length)return false;
  const pending=[...expected];
  for(const a of value){
    if(!isRecord(a)||a.success!==true||a.retry!==0||!Array.isArray(a.observedModels)||a.observedModels.length!==1||a.observedModels[0]!==a.requestedModel)return false;
    const i=pending.findIndex(e=>e.phase===a.phase&&e.agent===a.agent&&e.model===a.requestedModel&&hybridRuntime(config,e.model)===a.runtime);
    if(i<0)return false;pending.splice(i,1);
  }
  return pending.length===0;
}
