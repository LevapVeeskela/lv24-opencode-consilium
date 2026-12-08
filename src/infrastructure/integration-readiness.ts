/** Readiness diagnosis is not an inference test, never sends tasks or starts services. */
import {isRecord} from '../shared/record.js';
import {PROVIDERS,parseProviderRoute,type ProviderRoute} from '../domain/models/providers.js';
import {inspectProvider,type ProviderTransport} from './provider-api.js';
import {inspectLocalInventory} from './inventory.js';
export function parseReadiness(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['routes','allowCatalogNetwork','ollamaPort','lmstudioPort','timeoutMs'].includes(k))||typeof v.allowCatalogNetwork!=='boolean'||!Array.isArray(v.routes)||v.routes.length>32||typeof v.timeoutMs!=='number'||!Number.isSafeInteger(v.timeoutMs)||v.timeoutMs<1000||v.timeoutMs>60000)throw new Error('Invalid readiness manifest');
  const port=(x:unknown,fallback:number)=>{const p=x??fallback;if(typeof p!=='number'||!Number.isSafeInteger(p)||p<1||p>65535)throw new Error('Invalid readiness port');return p;};
  const routes=v.routes.map(parseProviderRoute);
  if(new Set(routes.map(r=>JSON.stringify([r.provider,r.port,r.model]))).size!==routes.length)throw new Error('Duplicate readiness route');
  return {routes,allowCatalogNetwork:v.allowCatalogNetwork,ollamaPort:port(v.ollamaPort,11434),lmstudioPort:port(v.lmstudioPort,1234),timeoutMs:v.timeoutMs};
}
export function credentialReadiness(){
  return Object.entries(PROVIDERS).map(([provider,p])=>{
    const v=process.env[p.env];
    return {provider,scope:p.host==='127.0.0.1'?'loopback':'cloud',credentialEnv:p.env,credentialState:v===undefined?'missing':v.length>0&&v.length<=8192&&!/[\r\n\x00]/.test(v)?'configured':'invalid',authentication:'unverified'};
  });
}
export async function inspectIntegrationReadiness(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},transport?:ProviderTransport){
  const plan=parseReadiness(input);
  const credentials=credentialReadiness();
  if(options.dryRun)return {schemaVersion:1,status:'planned',execution:false,network:false,routeCount:plan.routes.length,allowCatalogNetwork:plan.allowCatalogNetwork};
  const controller=new AbortController(),cancel=()=>controller.abort();
  options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
  const timer=setTimeout(cancel,plan.timeoutMs);
  try{
    const rows:Record<string,unknown>[]=[];
    const invPromise=inspectLocalInventory({ollamaPort:plan.ollamaPort,lmstudioPort:plan.lmstudioPort});
    for(const route of plan.routes){
      const base={provider:route.provider,model:route.model,port:route.port,inference:'unverified'};
      if(controller.signal.aborted){rows.push({...base,status:'cancelled'});continue;}
      const cloud=PROVIDERS[route.provider].host!=='127.0.0.1',cred=credentials.find(c=>c.provider===route.provider)!;
      if(cloud&&cred.credentialState!=='configured'){rows.push({...base,status:'credential-'+cred.credentialState});continue;}
      if(cloud&&!plan.allowCatalogNetwork){rows.push({...base,status:'cloud-catalog-not-authorized'});continue;}
      rows.push(await inspectProvider(route,{signal:controller.signal},transport));
    }
    const local=await invPromise;
    return {schemaVersion:1,status:controller.signal.aborted?'partial':'completed',inferenceExecuted:false,credentials,local,routeChecks:rows,limitations:['catalog-is-not-inference','no-paid-generation','no-service-start','no-model-download','credential-presence-is-not-authentication']};
  }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
}
