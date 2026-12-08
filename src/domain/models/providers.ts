/** Fixed provider origins. Credentials are read only from provider-specific env variables. */
import {isRecord} from '../../shared/record.js';
export const PROVIDERS={
  openai:{host:'api.openai.com',prefix:'/v1',protocol:'openai',env:'OPENAI_API_KEY'},
  anthropic:{host:'api.anthropic.com',prefix:'/v1',protocol:'anthropic',env:'ANTHROPIC_API_KEY'},
  gemini:{host:'generativelanguage.googleapis.com',prefix:'/v1beta',protocol:'gemini',env:'GEMINI_API_KEY'},
  openrouter:{host:'openrouter.ai',prefix:'/api/v1',protocol:'chat',env:'OPENROUTER_API_KEY'},
  groq:{host:'api.groq.com',prefix:'/openai/v1',protocol:'openai',env:'GROQ_API_KEY'},
  cerebras:{host:'api.cerebras.ai',prefix:'/v1',protocol:'openai',env:'CEREBRAS_API_KEY'},
  mistral:{host:'api.mistral.ai',prefix:'/v1',protocol:'chat',env:'MISTRAL_API_KEY'},
  deepseek:{host:'api.deepseek.com',prefix:'',protocol:'chat',env:'DEEPSEEK_API_KEY'},
  nvidia:{host:'integrate.api.nvidia.com',prefix:'/v1',protocol:'chat',env:'NVIDIA_API_KEY'},
  huggingface:{host:'router.huggingface.co',prefix:'/v1',protocol:'chat',env:'HF_TOKEN'},
  'opencode-zen':{host:'opencode.ai',prefix:'/zen/v1',protocol:'chat',env:'OPENCODE_API_KEY'},
  lmstudio:{host:'127.0.0.1',prefix:'/v1',protocol:'chat',env:'CONSILIUM_LMSTUDIO_TOKEN'},
  llamacpp:{host:'127.0.0.1',prefix:'/v1',protocol:'chat',env:'CONSILIUM_LLAMACPP_TOKEN'},
  vllm:{host:'127.0.0.1',prefix:'/v1',protocol:'chat',env:'CONSILIUM_VLLM_TOKEN'},
  'local-compatible':{host:'127.0.0.1',prefix:'/v1',protocol:'chat',env:'CONSILIUM_LOCAL_API_TOKEN'}
} as const;
for(const p of Object.values(PROVIDERS))Object.freeze(p);
Object.freeze(PROVIDERS);
export type ProviderId=keyof typeof PROVIDERS;
export interface ProviderRoute {provider:ProviderId;model:string;maxOutputTokens:number;port?:number;expectedReportedModel?:string;stream?:boolean}
export function providerId(v:unknown):v is ProviderId{return typeof v==='string'&&Object.hasOwn(PROVIDERS,v);}
export function modelId(v:unknown):v is string{return typeof v==='string'&&v.length<=256&&/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(v)&&!v.includes('..');}
export function parseProviderRoute(v:unknown):ProviderRoute{
  if(!isRecord(v)||Object.keys(v).some(k=>!['provider','model','maxOutputTokens','port','expectedReportedModel','stream'].includes(k))||!providerId(v.provider)||!modelId(v.model)||typeof v.maxOutputTokens!=='number'||!Number.isSafeInteger(v.maxOutputTokens)||v.maxOutputTokens<1||v.maxOutputTokens>8192)throw new Error('Invalid provider route');
  if(v.stream!==undefined&&typeof v.stream!=='boolean')throw new Error('Invalid stream setting');
  if(v.expectedReportedModel!==undefined&&!modelId(v.expectedReportedModel))throw new Error('Invalid expected reported model');
  const p=PROVIDERS[v.provider];
  if(p.host==='127.0.0.1'?(typeof v.port!=='number'||!Number.isSafeInteger(v.port)||v.port<1||v.port>65535):v.port!==undefined)throw new Error('Local provider requires explicit port; cloud origin is fixed');
  if(p.protocol==='gemini'&&!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v.model))throw new Error('Gemini requires exact bare model ID');
  return {provider:v.provider,model:v.model,maxOutputTokens:v.maxOutputTokens,...(v.port===undefined?{}:{port:v.port as number}),...(v.expectedReportedModel===undefined?{}:{expectedReportedModel:v.expectedReportedModel as string}),...(v.stream===undefined?{}:{stream:v.stream as boolean})};
}
export function listProviderCapabilities(){
  return Object.entries(PROVIDERS).map(([id,p])=>({id,scope:p.host==='127.0.0.1'?'loopback':'cloud',protocol:p.protocol,credentialEnv:p.env,catalog:true,textInference:true,weightManagement:id==='lmstudio'||id==='llamacpp',monetaryBudget:false,authentication:'unverified'}));
}
