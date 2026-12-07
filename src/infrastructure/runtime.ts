/** Shared invocation boundary; admission, retry and provenance remain in calls.ts. */
import { request } from 'node:http';
import type { AgentResult, AgentUsage, ConsiliumConfig } from '../domain/types.js';
import { isOllamaTextModel, resolveRuntime, RUNTIME_CAPABILITIES, type RuntimeId, type RuntimeCapabilities } from '../domain/runtime.js';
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
  if(resolveRuntime(config.runtime)!=='ollama-text')return;
  if(config.localOnly!==true||config.readOnly!==true)throw new Error('ollama-text requires localOnly and readOnly');
  if(config.isolate||config.session!==undefined||config.autoApprove||config.opencodeArgs?.length||config.variant!==undefined||config.autoDiscoverAgents!==false)throw new Error('ollama-text does not support isolation, sessions, autoApprove, raw arguments or agent discovery');
  if(config.maxCost!==undefined||config.budgetPolicy!==undefined)throw new Error('ollama-text cannot enforce monetary budget: cost telemetry unavailable');
  const port=config.ollamaPort??11434;
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid ollamaPort');
  const models=[...config.experts.map(e=>e.model),config.chair.model,...(config.fallbackModels??[])];
  if(config.skepticModel!==undefined)models.push(config.skepticModel);
  if(config.judgeModel!==undefined)models.push(config.judgeModel);
  if(!models.every(isOllamaTextModel))throw new Error('ollama-text requires explicit tagged ollama/provider-local model IDs, without cloud or variants');
}
const MAX_BODY=1024*1024;
type HttpResult={status:number;value:unknown};
function localJson(port:number,path:'/api/version'|'/api/generate',body:unknown,timeoutMs:number,controller:RunController):Promise<HttpResult>{
  return new Promise((resolve,reject)=>{
    if(controller.isCancelled()){reject(new Error('CANCELLED'));return;}
    const data=body===undefined?undefined:JSON.stringify(body);
    if(data!==undefined&&Buffer.byteLength(data)>MAX_BODY){reject(new Error('REQUEST_TOO_LARGE'));return;}
    const req=request({hostname:'127.0.0.1',port,path,method:data===undefined?'GET':'POST',agent:false,
      headers:data===undefined?{'accept':'application/json'}:{'content-type':'application/json','content-length':Buffer.byteLength(data),'accept':'application/json'}},res=>{
      const chunks:Buffer[]=[];let size=0;
      res.on('data',(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>MAX_BODY){req.destroy(new Error('RESPONSE_TOO_LARGE'));return;}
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
    const timer=setTimeout(()=>req.destroy(new Error('TIMEOUT')),timeoutMs);
    const poll=setInterval(()=>{if(controller.isCancelled())req.destroy(new Error('CANCELLED'));},25);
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
export function getRuntimeAdapter(config:Pick<ConsiliumConfig,'runtime'>):RuntimeAdapter{
  return resolveRuntime(config.runtime)==='opencode'?opencode:ollama;
}
