/** Explicit hybrid routing and trust classes. No inference from ambiguous model IDs. */
import {isExternalModel} from '../domain/council/external-roles.js';
import {isRecord} from '../shared/record.js';
import {isOllamaTextModel,isLmStudioTextModel,type HybridRoute,type PhysicalRuntime} from '../domain/runtime.js';
import {isExplicitLocalModel} from './local-models.js';
import type {ConsiliumConfig} from '../domain/types.js';

export function parseHybridRoutes(value:unknown):HybridRoute[]{
  if(!Array.isArray(value)||value.length<1||value.length>200)throw new Error('hybridRoutes requires 1..200 explicit routes');
  const seen=new Set<string>();
  const routes=value.map(row=>{
    if(!isRecord(row)||Object.keys(row).length!==2||typeof row.model!=='string'||row.model.length>256||typeof row.runtime!=='string'||!['opencode','ollama-text','lmstudio-text','external-agent'].includes(row.runtime)||seen.has(row.model))throw new Error('Invalid or duplicate hybridRoutes entry');
    const model=row.model,runtime=row.runtime as PhysicalRuntime;
    if((runtime==='external-agent')!==model.startsWith('external/')||(runtime==='external-agent'&&!isExternalModel(model)))throw new Error('External aliases require explicit external-agent routes');
    if(runtime==='ollama-text'?!isOllamaTextModel(model):runtime==='lmstudio-text'?!isLmStudioTextModel(model):!(/^[A-Za-z0-9][A-Za-z0-9._:@-]*\/[A-Za-z0-9][A-Za-z0-9._:@/+-]*$/.test(model)))throw new Error('Invalid hybrid route model');
    if(runtime==='opencode'&&isExplicitLocalModel(model)&&model.toLowerCase().startsWith('ollama/')&&/(?:^|[/:._-])cloud(?:$|[/:._-])/i.test(model.slice(7)))throw new Error('hybrid forbids ambiguous Ollama cloud route');
    seen.add(model);return {model,runtime};
  });
  if(!routes.some(r=>r.runtime==='external-agent')&&(!routes.some(r=>r.runtime==='opencode')||!routes.some(r=>r.runtime!=='opencode')))throw new Error('hybridRoutes requires OpenCode and a direct text backend, or explicit external routes');
  return routes;
}
export function hybridRuntime(config:Pick<ConsiliumConfig,'hybridRoutes'>,model:unknown):PhysicalRuntime{
  const route=parseHybridRoutes(config.hybridRoutes).find(r=>r.model===model);
  if(!route)throw new Error('hybrid requires an explicit route for every model');
  return route.runtime;
}
export function hybridTrustClass(config:Pick<ConsiliumConfig,'hybridRoutes'>,model:string):'direct-local'|'opencode-local'|'opencode-cloud'|'external'{
  if(hybridRuntime(config,model)==='external-agent')return 'external';
  return hybridRuntime(config,model)!=='opencode'?'direct-local':isExplicitLocalModel(model)?'opencode-local':'opencode-cloud';
}
export function allowsHybridFallback(config:ConsiliumConfig,primary:string|undefined,candidate:string):boolean{
  return config.runtime!=='hybrid'||(primary!==undefined&&hybridTrustClass(config,primary)!=='external'&&hybridTrustClass(config,primary)===hybridTrustClass(config,candidate));
}
export function assertHybridCloudPolicy(config:ConsiliumConfig,routes:HybridRoute[]):void{
  if(config.hybridAllowCloud!==undefined&&typeof config.hybridAllowCloud!=='boolean')throw new Error('hybridAllowCloud must be boolean');
  if(config.localOnly===true&&config.hybridAllowCloud===true)throw new Error('hybridAllowCloud conflicts with localOnly');
  if(config.localOnly!==true&&config.hybridAllowCloud!==true)throw new Error('hybrid requires localOnly or explicit hybridAllowCloud');
  if(routes.some(r=>r.runtime==='external-agent')&&(config.localOnly===true||config.hybridAllowCloud!==true))throw new Error('External role requires explicit cloud consent');
  if(routes.some(r=>r.runtime==='opencode'&&!isExplicitLocalModel(r.model))&&(config.localOnly===true||config.hybridAllowCloud!==true))throw new Error('hybrid cloud route requires explicit hybridAllowCloud and localOnly false');
}
