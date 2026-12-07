/** Shared invocation boundary; admission, retry and provenance remain in calls.ts. */
import { request } from 'node:http';
import type { AgentResult, AgentUsage, ConsiliumConfig } from '../domain/types.js';
import { isOllamaTextModel, isLmStudioTextModel, resolveRuntime, resolveTextBackend, RUNTIME_CAPABILITIES, type RuntimeId, type RuntimeCapabilities, type TextBackend } from '../domain/runtime.js';
import { runAgentProcess, type ProcessCallOptions } from './opencode/spawn.js';
import { checkOpenCodeAvailable } from './opencode/version.js';
import { assertExecutionPolicy } from './opencode/project-config-risk.js';
import { resolveCwd } from './opencode/spawn.js';
import { isRecord } from '../shared/record.js';
import {parseLocalResourcePolicy, fitsEnvelope, decideResourceAdmission, type ResourceAdmission, type ResourceEnvelope} from '../domain/models/local-resources.js';
import {sampleResourceFree} from './hardware.js';
import type { RunController } from './opencode/controller.js';

export interface RuntimeAdapter {
  readonly id:RuntimeId;
  readonly capabilities:Readonly<RuntimeCapabilities>;
  preflight(config:ConsiliumConfig,controller:RunController):Promise<boolean>;
  invoke(options:ProcessCallOptions):Promise<AgentResult>;
}
export function assertTextRuntimeConfig(config:ConsiliumConfig):void {
  const runtime=resolveRuntime(config.runtime);
  if(config.localRuntimeFailover!==undefined&&(typeof config.localRuntimeFailover!=='boolean'||(config.localRuntimeFailover&&runtime!=='mixed-text')))throw new Error('localRuntimeFailover requires mixed-text and a boolean');
  if(config.localInferenceConcurrency!==undefined&&(!Number.isInteger(config.localInferenceConcurrency)||config.localInferenceConcurrency<1||config.localInferenceConcurrency>8||runtime==='opencode'))throw new Error('localInferenceConcurrency requires a text runtime and integer 1..8');
  if(config.localResourcePolicy!==undefined){
    if(runtime==='opencode')throw new Error('localResourcePolicy requires a text runtime');
    const policy=parseLocalResourcePolicy(config.localResourcePolicy);
    for(const model of configuredTextModels(config))if(!policy.models.some(p=>p.model===model))throw new Error('localResourcePolicy requires a profile for every configured model');
  }
  if(runtime==='opencode')return;
  if(config.localOnly!==true||config.readOnly!==true)throw new Error(runtime+' requires localOnly and readOnly');
  if(config.isolate||config.session!==undefined||config.autoApprove||config.opencodeArgs?.length||config.variant!==undefined||config.autoDiscoverAgents!==false)throw new Error(runtime+' does not support isolation, sessions, autoApprove, raw arguments or agent discovery');
  if(config.maxCost!==undefined||config.budgetPolicy!==undefined)throw new Error(runtime+' cannot enforce monetary budget: cost telemetry unavailable');
  const models=configuredTextModels(config);
  const backends=runtime==='mixed-text'?new Set(models.map(resolveTextBackend)):new Set([runtime]);
  if(runtime!=='mixed-text'&&!models.every(runtime==='ollama-text'?isOllamaTextModel:isLmStudioTextModel))throw new Error(runtime+' requires explicit compatible model IDs without variants');
  for(const backend of backends){
    const port=backend==='ollama-text'?config.ollamaPort??11434:config.lmstudioPort??1234;
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error(backend==='ollama-text'?'Invalid ollamaPort':'Invalid lmstudioPort');
  }

}
function configuredTextModels(config:ConsiliumConfig):Array<string|undefined>{
  return [...config.experts.map(e=>e.model),config.chair.model,...(config.fallbackModels??[]),...(config.skepticModel===undefined?[]:[config.skepticModel]),...(config.judgeModel===undefined?[]:[config.judgeModel])];
}
const MAX_BODY=1024*1024;
type HttpResult={status:number;value:unknown};
function localJson(port:number,path:'/api/version'|'/api/generate'|'/api/tags'|'/api/ps'|'/v1/models'|'/v1/chat/completions',body:unknown,timeoutMs:number,controller:RunController,token?:string):Promise<HttpResult>{
  return new Promise((resolve,reject)=>{
    if(controller.isCancelled()){reject(new Error('CANCELLED'));return;}
    const data=body===undefined?undefined:JSON.stringify(body);
    if(data!==undefined&&Buffer.byteLength(data)>MAX_BODY){reject(new Error('REQUEST_TOO_LARGE'));return;}
    const req=request({hostname:'127.0.0.1',port,path,method:data===undefined?'GET':'POST',agent:false,
      headers:{'accept':'application/json',...(data===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(data)}),...(token===undefined?{}:{authorization:'Bearer '+token})}},res=>{
      const chunks:Buffer[]=[];let size=0;
      res.on('data',(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>MAX_BODY){finishError(new Error('RESPONSE_TOO_LARGE'));req.destroy();return;}
        chunks.push(chunk);
      });
      res.on('error',finishError);
      res.on('aborted',()=>finishError(new Error('RESPONSE_ABORTED')));
      res.on('end',()=>{
        if(done)return;
        try{
          const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
          const value=JSON.parse(text);
          finish({status:res.statusCode??0,value});
        }catch{finishError(new Error('INVALID_JSON'));}
      });
    });
    let done=false;
    const cleanup=()=>{clearTimeout(timer);clearInterval(poll);};
    const finish=(v:HttpResult)=>{if(done)return;done=true;cleanup();resolve(v);};
    function finishError(error:Error){if(done)return;done=true;cleanup();reject(error);}
    const timer=setTimeout(()=>{finishError(new Error('TIMEOUT'));req.destroy();},timeoutMs);
    const poll=setInterval(()=>{if(controller.isCancelled()){finishError(new Error('CANCELLED'));req.destroy();}},25);
    req.on('error',error=>finishError((error as NodeJS.ErrnoException).code==='ECONNREFUSED'?new Error('CONNECTION_REFUSED'):error));
    req.end(data);
  });
}
function usage(value:Record<string,unknown>):AgentUsage|undefined{
  const result:AgentUsage={};
  if(typeof value.prompt_eval_count==='number'&&Number.isSafeInteger(value.prompt_eval_count)&&value.prompt_eval_count>=0)result.inputTokens=value.prompt_eval_count;
  if(typeof value.eval_count==='number'&&Number.isSafeInteger(value.eval_count)&&value.eval_count>=0)result.outputTokens=value.eval_count;
  return Object.keys(result).length?result:undefined;
}
async function invokeOllama(options:ProcessCallOptions):Promise<AgentResult>{
  assertTextRuntimeConfig(options.config);
  if(!isOllamaTextModel(options.model)||options.session!==undefined)throw new Error('Unsupported ollama-text invocation');
  const base:AgentResult={agent:options.agentName,model:options.model,attempt:options.attempt,text:'',success:false};
  const fail=(errorCode:NonNullable<AgentResult['errorCode']>,errorMessage:string)=>({...base,errorCode,errorMessage});
  try{
    const reply=await localJson(options.config.ollamaPort??11434,'/api/generate',{model:options.model.slice(7),prompt:'Text-only runtime: you have no filesystem or tool access. Review only the supplied text; do not claim to have inspected other files.\n\n'+options.prompt,stream:false},options.timeoutMs,options.controller);
    if(options.controller.isCancelled())return fail('CANCELLED','Run cancelled');
    if(reply.status===404)return fail('MODEL_UNAVAILABLE','Ollama model not available');
    if(reply.status===429)return fail('RATE_LIMITED','Ollama rate limited');
    if(reply.status!==200)return fail('EXIT_ERROR','Ollama HTTP '+reply.status);
    const v=reply.value;
    if(!isRecord(v)||v.done!==true||v.done_reason==='length'||typeof v.response!=='string')return fail('PARSE_ERROR','Invalid or incomplete Ollama response');
    base.usage=usage(v);
    if(typeof v.model!=='string'||!isOllamaTextModel('ollama/'+v.model))return fail('PARSE_ERROR','Missing or unsupported reported model identity');
    base.observedModels=['ollama/'+v.model];
    if(base.observedModels[0]!==options.model)return fail('PARSE_ERROR','Ollama reported a different model');
    if(!v.response.trim())return fail('EMPTY_RESPONSE','Empty Ollama response');
    return {...base,text:v.response,success:true};
  }catch(e){
    const reason=e instanceof Error?e.message:'';
    if(options.controller.isCancelled()||reason==='CANCELLED')return fail('CANCELLED','Run cancelled');
    if(reason==='CONNECTION_REFUSED'&&options.config.localRuntimeFailover===true)return {...fail('RUNTIME_UNAVAILABLE','Ollama loopback connection refused'),dispatchSkipped:true};
    if(reason==='TIMEOUT')return fail('TIMEOUT','Ollama request timed out');
    if(['INVALID_JSON','RESPONSE_TOO_LARGE','REQUEST_TOO_LARGE','RESPONSE_ABORTED'].includes(reason))return fail('PARSE_ERROR','Invalid, oversized or interrupted Ollama response');
    return fail('SPAWN_ERROR','Ollama loopback request failed');
  }
}
const opencode:RuntimeAdapter={id:'opencode',capabilities:RUNTIME_CAPABILITIES.opencode,
  async preflight(config,controller){assertExecutionPolicy(config,resolveCwd(config));return checkOpenCodeAvailable(config,controller);},invoke:runAgentProcess};
type LocalQueue={active:number;waiting:symbol[];reserved:ResourceEnvelope;uncertain:boolean;policyKey?:string;limit:number};
const localQueues=new WeakMap<RunController,LocalQueue>();
/** A single FIFO slot pool shared by all text backends for one run controller. */
async function invokeLocal(id:TextBackend,options:ProcessCallOptions,invoke:(options:ProcessCallOptions)=>Promise<AgentResult>):Promise<AgentResult>{
  assertTextRuntimeConfig(options.config);
  const started=performance.now();
  const skipped=(errorCode:NonNullable<AgentResult['errorCode']>,errorMessage:string):AgentResult=>({
    agent:options.agentName,model:options.model,attempt:options.attempt,text:'',success:false,errorCode,errorMessage,
    dispatchSkipped:true,queueMs:Math.round(performance.now()-started)
  });
  if(options.controller.isCancelled())return skipped('CANCELLED','Run cancelled before local dispatch');
  if(options.config.localRuntimeFailover===true&&refusedBackends.get(options.controller)?.has(id))return skipped('RUNTIME_UNAVAILABLE','Backend refused preflight connection');
  const policy=options.config.localResourcePolicy===undefined?undefined:parseLocalResourcePolicy(options.config.localResourcePolicy);
  const profile=policy?.models.find(p=>p.model===options.model);
  if(policy&&!profile)throw new Error('localResourcePolicy missing actual dispatch profile');
  const limit=options.config.localInferenceConcurrency??(policy?1:undefined);
  const policyKey=policy?JSON.stringify(policy):undefined;
  let queue=localQueues.get(options.controller);
  if(queue&&(policyKey!==undefined||queue.policyKey!==undefined)&&(queue.policyKey!==policyKey||queue.limit!==limit))throw new Error('localResourcePolicy cannot change within a run controller');
  if(limit===undefined)return invoke(options);
  if(!queue){queue={active:0,waiting:[],reserved:{vramMiB:0,ramMiB:0},uncertain:false,policyKey,limit};localQueues.set(options.controller,queue);}
  const ticket=Symbol();
  queue.waiting.push(ticket);
  let acquired=false;
  let admission:ResourceAdmission|undefined;
  const denied=(report:ResourceAdmission):AgentResult=>({...skipped('RESOURCE_LIMIT','Local resource admission: '+report.decision),resourceAdmission:report});
  try{
    for(;;){
      if(options.controller.isCancelled())return skipped('CANCELLED','Run cancelled in local inference queue');
      const remaining=options.timeoutMs-(performance.now()-started);
      if(remaining<=0)return skipped('TIMEOUT','Local inference queue deadline reached');
      if(policy&&profile&&queue.uncertain)return denied({requested:{vramMiB:profile.vramMiB,ramMiB:profile.ramMiB},active:{...queue.reserved},decision:'uncertain-previous-dispatch'});
      if(queue.waiting[0]===ticket&&queue.active<limit&&(!policy||!profile||fitsEnvelope(profile,queue.reserved,policy.budget))){
        if(policy&&profile){
          // Keep the FIFO ticket at the head while sampling. No second admission
          // can observe the same free-memory snapshot before reservation.
          const needsGpu=policy.budget.vramMiB>0||policy.reserve.vramMiB>0;
          const free=await sampleResourceFree(needsGpu?policy.gpuIndex:undefined);
          if(options.controller.isCancelled())return skipped('CANCELLED','Run cancelled during resource sampling');
          if(options.timeoutMs-(performance.now()-started)<=0)return skipped('TIMEOUT','Local resource sampling deadline reached');
          if(queue.uncertain)return denied({requested:{vramMiB:profile.vramMiB,ramMiB:profile.ramMiB},active:{...queue.reserved},decision:'uncertain-previous-dispatch'});
          admission=decideResourceAdmission(policy,{vramMiB:profile.vramMiB,ramMiB:profile.ramMiB},queue.reserved,free);
          if(admission.decision!=='admitted')return denied(admission);
          queue.reserved.vramMiB+=profile.vramMiB;queue.reserved.ramMiB+=profile.ramMiB;
        }
        queue.waiting.shift();queue.active++;acquired=true;
        const queueMs=Math.round(performance.now()-started);
        try{
          const result=await invoke({...options,timeoutMs:Math.max(1,Math.floor(options.timeoutMs-(performance.now()-started)))});
          if(policy&&!result.success&&!result.dispatchSkipped&&!['MODEL_UNAVAILABLE','RATE_LIMITED','EMPTY_RESPONSE'].includes(result.errorCode??''))queue.uncertain=true;
          return {...result,queueMs,...(admission?{resourceAdmission:admission}:{})};
        }catch(error){if(policy)queue.uncertain=true;throw error;}
      }
      await new Promise<void>(resolve=>setTimeout(resolve,Math.min(20,Math.max(1,remaining))));
    }
  }finally{
    if(acquired){queue.active--;if(profile){queue.reserved.vramMiB-=profile.vramMiB;queue.reserved.ramMiB-=profile.ramMiB;}}
    else{const index=queue.waiting.indexOf(ticket);if(index>=0)queue.waiting.splice(index,1);}
  }
}
type ProbeHealth='ready'|'refused'|'invalid';
async function probeBackend(id:TextBackend,config:ConsiliumConfig,controller:RunController):Promise<ProbeHealth>{
  try{
    const r=id==='ollama-text'?await localJson(config.ollamaPort??11434,'/api/version',undefined,5000,controller):await localJson(config.lmstudioPort??1234,'/v1/models',undefined,5000,controller,lmToken());
    const valid=r.status===200&&isRecord(r.value)&&(id==='ollama-text'?typeof r.value.version==='string':Array.isArray(r.value.data));
    return valid?'ready':'invalid';
  }catch(e){return e instanceof Error&&e.message==='CONNECTION_REFUSED'?'refused':'invalid';}
}
const refusedBackends=new WeakMap<RunController,ReadonlySet<TextBackend>>();
const ollama:RuntimeAdapter={id:'ollama-text',capabilities:RUNTIME_CAPABILITIES['ollama-text'],
  async preflight(config,controller){assertTextRuntimeConfig(config);return (await probeBackend('ollama-text',config,controller))==='ready';},
  invoke:options=>invokeLocal('ollama-text',options,invokeOllama)};
function lmToken():string|undefined {
  const token=process.env.CONSILIUM_LMSTUDIO_TOKEN;
  if(token!==undefined&&(!token||token.length>4096||!/^[\x21-\x7e]+$/.test(token)))throw new Error('Invalid LM Studio authentication token');
  return token;
}
/** Inventory-only fixed loopback GETs; no generation, redirects or raw server error bodies. */
export async function readLocalInventoryEndpoint(endpoint:'ollama-tags'|'ollama-ps'|'lmstudio-models',ports:Pick<ConsiliumConfig,'ollamaPort'|'lmstudioPort'>,controller:RunController):Promise<{status:'ok';value:unknown}|{status:'unavailable'|'timeout'|'invalid'|'unauthorized'|'cancelled'}>{
  const lm=endpoint==='lmstudio-models';
  const port=lm?ports.lmstudioPort??1234:ports.ollamaPort??11434;
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid inventory TCP port');
  try{
    const r=await localJson(port,lm?'/v1/models':endpoint==='ollama-tags'?'/api/tags':'/api/ps',undefined,2000,controller,lm?lmToken():undefined);
    if(r.status===401||r.status===403)return {status:'unauthorized'};
    return r.status===200?{status:'ok',value:r.value}:{status:'invalid'};
  }catch(e){
    const reason=e instanceof Error?e.message:'';
    return {status:controller.isCancelled()?'cancelled':reason==='CONNECTION_REFUSED'?'unavailable':reason==='TIMEOUT'?'timeout':'invalid'};
  }
}
async function invokeLmStudio(options:ProcessCallOptions):Promise<AgentResult>{
  assertTextRuntimeConfig(options.config);
  if(!isLmStudioTextModel(options.model)||options.session!==undefined)throw new Error('Unsupported lmstudio-text invocation');
  const base:AgentResult={agent:options.agentName,model:options.model,attempt:options.attempt,text:'',success:false};
  const fail=(errorCode:NonNullable<AgentResult['errorCode']>,errorMessage:string)=>({...base,errorCode,errorMessage});
  try{
    const reply=await localJson(options.config.lmstudioPort??1234,'/v1/chat/completions',{
      model:options.model.slice(9),stream:false,n:1,messages:[{role:'system',content:'Text-only runtime: you have no filesystem or tool access. Review only supplied text; do not claim to have inspected other files.'},{role:'user',content:options.prompt}]
    },options.timeoutMs,options.controller,lmToken());
    if(options.controller.isCancelled())return fail('CANCELLED','Run cancelled');
    if(reply.status===404)return fail('MODEL_UNAVAILABLE','Local compatible model not available');
    if(reply.status===429)return fail('RATE_LIMITED','Local compatible API rate limited');
    if(reply.status!==200)return fail('EXIT_ERROR','Local compatible API HTTP '+reply.status);
    const v=reply.value;
    if(!isRecord(v))return fail('PARSE_ERROR','Invalid compatible response');
    if(isRecord(v.usage)){
      const u:AgentUsage={};
      if(typeof v.usage.prompt_tokens==='number'&&Number.isSafeInteger(v.usage.prompt_tokens)&&v.usage.prompt_tokens>=0)u.inputTokens=v.usage.prompt_tokens;
      if(typeof v.usage.completion_tokens==='number'&&Number.isSafeInteger(v.usage.completion_tokens)&&v.usage.completion_tokens>=0)u.outputTokens=v.usage.completion_tokens;
      if(Object.keys(u).length)base.usage=u;
    }
    if(typeof v.model!=='string'||!isLmStudioTextModel('lmstudio/'+v.model))return fail('PARSE_ERROR','Missing or unsupported reported model identity');
    base.observedModels=['lmstudio/'+v.model];
    if(base.observedModels[0]!==options.model)return fail('PARSE_ERROR','Local compatible API reported a different model');
    if(!Array.isArray(v.choices)||v.choices.length!==1||!isRecord(v.choices[0]))return fail('PARSE_ERROR','Invalid compatible choice');
    const choice=v.choices[0];
    if(choice.finish_reason!=='stop'||!isRecord(choice.message)||choice.message.role!=='assistant'||typeof choice.message.content!=='string'||(choice.message.tool_calls!==undefined&&choice.message.tool_calls!==null&&!(Array.isArray(choice.message.tool_calls)&&choice.message.tool_calls.length===0))||(choice.message.function_call!==undefined&&choice.message.function_call!==null))return fail('PARSE_ERROR','Incomplete or non-text compatible response');
    if(!choice.message.content.trim())return fail('EMPTY_RESPONSE','Empty compatible response');
    return {...base,text:choice.message.content,success:true};
  }catch(e){
    const reason=e instanceof Error?e.message:'';
    if(options.controller.isCancelled()||reason==='CANCELLED')return fail('CANCELLED','Run cancelled');
    if(reason==='CONNECTION_REFUSED'&&options.config.localRuntimeFailover===true)return {...fail('RUNTIME_UNAVAILABLE','Local compatible loopback connection refused'),dispatchSkipped:true};
    if(reason==='TIMEOUT')return fail('TIMEOUT','Local compatible request timed out');
    if(['INVALID_JSON','RESPONSE_TOO_LARGE','REQUEST_TOO_LARGE','RESPONSE_ABORTED'].includes(reason))return fail('PARSE_ERROR','Invalid, oversized or interrupted compatible response');
    return fail('SPAWN_ERROR','Local compatible loopback request failed');
  }
}
const lmstudio:RuntimeAdapter={id:'lmstudio-text',capabilities:RUNTIME_CAPABILITIES['lmstudio-text'],
  async preflight(config,controller){assertTextRuntimeConfig(config);return (await probeBackend('lmstudio-text',config,controller))==='ready';},
  invoke:options=>invokeLocal('lmstudio-text',options,invokeLmStudio)};
const mixed:RuntimeAdapter={id:'mixed-text',capabilities:RUNTIME_CAPABILITIES['mixed-text'],
  async preflight(config,controller){
    assertTextRuntimeConfig(config);
    refusedBackends.delete(controller);
    const backends=[...new Set(configuredTextModels(config).map(resolveTextBackend))];
    const health=await Promise.all(backends.map(id=>probeBackend(id,config,controller)));
    if(config.localRuntimeFailover!==true)return health.every(h=>h==='ready');
    if(controller.isCancelled()||health.includes('invalid')||!health.includes('ready'))return false;
    refusedBackends.set(controller,new Set(backends.filter((_,i)=>health[i]==='refused')));
    return true;
  },
  invoke(options){
    assertTextRuntimeConfig(options.config);
    return REGISTRY[resolveTextBackend(options.model)].invoke(options);
  }
};
const REGISTRY:Readonly<Record<RuntimeId,RuntimeAdapter>>=Object.freeze({opencode,'ollama-text':ollama,'lmstudio-text':lmstudio,'mixed-text':mixed});
/** Run-level adapter when model is omitted, actual backend for an individual dispatch. */
export function getRuntimeAdapter(config:Pick<ConsiliumConfig,'runtime'>,model?:string):RuntimeAdapter{
  const runtime=resolveRuntime(config.runtime);
  return REGISTRY[runtime==='mixed-text'&&model!==undefined?resolveTextBackend(model):runtime];
}
