/** Shared invocation boundary; admission, retry and provenance remain in calls.ts. */
import { request } from 'node:http';
import type { AgentResult, AgentUsage, ConsiliumConfig } from '../domain/types.js';
import { isOllamaTextModel, isLmStudioTextModel, resolveRuntime, resolveTextBackend, RUNTIME_CAPABILITIES, type RuntimeId, type RuntimeCapabilities } from '../domain/runtime.js';
import { runAgentProcess, type ProcessCallOptions } from './opencode/spawn.js';
import { checkOpenCodeAvailable } from './opencode/version.js';
import { assertExecutionPolicy } from './opencode/project-config-risk.js';
import { resolveCwd } from './opencode/spawn.js';
import { isRecord } from '../shared/record.js';
import type { RunController } from './opencode/controller.js';

export interface RuntimeAdapter {
  readonly id:RuntimeId;
  readonly capabilities:Readonly<RuntimeCapabilities>;
  preflight(config:ConsiliumConfig,controller:RunController):Promise<boolean>;
  invoke(options:ProcessCallOptions):Promise<AgentResult>;
}
export function assertTextRuntimeConfig(config:ConsiliumConfig):void {
  const runtime=resolveRuntime(config.runtime);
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
function localJson(port:number,path:'/api/version'|'/api/generate'|'/v1/models'|'/v1/chat/completions',body:unknown,timeoutMs:number,controller:RunController,token?:string):Promise<HttpResult>{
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
    req.on('error',finishError);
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
    if(reason==='TIMEOUT')return fail('TIMEOUT','Ollama request timed out');
    if(['INVALID_JSON','RESPONSE_TOO_LARGE','REQUEST_TOO_LARGE','RESPONSE_ABORTED'].includes(reason))return fail('PARSE_ERROR','Invalid, oversized or interrupted Ollama response');
    return fail('SPAWN_ERROR','Ollama loopback request failed');
  }
}
const opencode:RuntimeAdapter={id:'opencode',capabilities:RUNTIME_CAPABILITIES.opencode,
  async preflight(config,controller){assertExecutionPolicy(config,resolveCwd(config));return checkOpenCodeAvailable(config,controller);},invoke:runAgentProcess};
const ollama:RuntimeAdapter={id:'ollama-text',capabilities:RUNTIME_CAPABILITIES['ollama-text'],
  async preflight(config,controller){
    assertTextRuntimeConfig(config);
    try{const r=await localJson(config.ollamaPort??11434,'/api/version',undefined,5000,controller);return r.status===200&&isRecord(r.value)&&typeof r.value.version==='string';}catch{return false;}
  },invoke:invokeOllama};
function lmToken():string|undefined {
  const token=process.env.CONSILIUM_LMSTUDIO_TOKEN;
  if(token!==undefined&&(!token||token.length>4096||!/^[\x21-\x7e]+$/.test(token)))throw new Error('Invalid LM Studio authentication token');
  return token;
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
    if(reason==='TIMEOUT')return fail('TIMEOUT','Local compatible request timed out');
    if(['INVALID_JSON','RESPONSE_TOO_LARGE','REQUEST_TOO_LARGE','RESPONSE_ABORTED'].includes(reason))return fail('PARSE_ERROR','Invalid, oversized or interrupted compatible response');
    return fail('SPAWN_ERROR','Local compatible loopback request failed');
  }
}
const lmstudio:RuntimeAdapter={id:'lmstudio-text',capabilities:RUNTIME_CAPABILITIES['lmstudio-text'],
  async preflight(config,controller){
    assertTextRuntimeConfig(config);
    try{
      const r=await localJson(config.lmstudioPort??1234,'/v1/models',undefined,5000,controller,lmToken());
      return r.status===200&&isRecord(r.value)&&Array.isArray(r.value.data);
    }catch{return false;}
  },invoke:invokeLmStudio};
const mixed:RuntimeAdapter={id:'mixed-text',capabilities:RUNTIME_CAPABILITIES['mixed-text'],
  async preflight(config,controller){
    assertTextRuntimeConfig(config);
    const backends=new Set(configuredTextModels(config).map(resolveTextBackend));
    const ready=await Promise.all([...backends].map(id=>REGISTRY[id].preflight(config,controller)));
    return ready.every(Boolean);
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
