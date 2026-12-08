/** Native local server lifecycle. Only explicit model/instance IDs and fixed loopback APIs. */
import {isAbsolute,posix,win32} from 'node:path';
import {isRecord} from '../shared/record.js';
import {parseProviderRoute,type ProviderRoute} from '../domain/models/providers.js';
import {providerRequest,buildProviderInference,parseProviderInference,type ProviderTransport} from './provider-api.js';
import {sampleResourceFree} from './hardware.js';
import {tryDeviceLease} from './device-lease.js';
import {startMemorySampler} from './memory-sampler.js';
import {DEFAULT_LOCAL_BENCHMARK,parseLocalBenchmarkCase,scoreLocalBenchmark,type LocalBenchmarkCase} from '../domain/models/local-benchmark.js';
export interface LocalProviderOperation extends ProviderRoute {
  provider:'lmstudio'|'llamacpp'|'vllm'|'local-compatible';
  action:'load'|'unload'|'pull'|'benchmark';allowMutation:true;allowDownload?:true;
  timeoutMs:number;leaseDir:string;deviceId:string;gpuIndex:number;
  need:{vramMiB:number;ramMiB:number};reserve:{vramMiB:number;ramMiB:number};
  instanceId?:string;contextLength?:number;sampleIntervalMs?:number;benchmarkCase?:LocalBenchmarkCase;
}
const integer=(x:unknown,min:number,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
const label=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(x)&&!x.includes('..');
export function parseLocalProviderOperation(v:unknown):LocalProviderOperation{
  if(!isRecord(v)||typeof v.action!=='string'||typeof v.provider!=='string'||Object.keys(v).some(k=>!['provider','model','port','maxOutputTokens','action','allowMutation','allowDownload','timeoutMs','leaseDir','deviceId','gpuIndex','need','reserve','instanceId','contextLength','stream','sampleIntervalMs','benchmarkCase'].includes(k))||!['lmstudio','llamacpp','vllm','local-compatible'].includes(String(v.provider))||!['load','unload','pull','benchmark'].includes(String(v.action))||v.allowMutation!==true||!integer(v.timeoutMs,1000,120000)||typeof v.leaseDir!=='string'||v.leaseDir.length>1024||/[\x00-\x1f]/.test(v.leaseDir)||!(win32.isAbsolute(v.leaseDir)||posix.isAbsolute(v.leaseDir))||typeof v.deviceId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(v.deviceId)||!integer(v.gpuIndex,0,63))throw new Error('Invalid local provider operation');
  const route=parseProviderRoute({provider:v.provider,model:v.model,port:v.port,maxOutputTokens:v.maxOutputTokens,...(v.stream===undefined?{}:{stream:v.stream})});
  if(v.stream!==undefined&&v.action!=='benchmark')throw new Error('Streaming only applies to benchmark');
  if(v.action==='pull'?(v.provider!=='lmstudio'||v.allowDownload!==true):v.allowDownload!==undefined)throw new Error('Only explicit LM Studio catalog download supported');
  if(['vllm','local-compatible'].includes(route.provider)&&v.action!=='benchmark')throw new Error('Provider has no supported weight lifecycle API');
  if(v.instanceId!==undefined&&(v.provider!=='lmstudio'||v.action!=='unload'||!label(v.instanceId)))throw new Error('Invalid explicit instance');
  if(v.contextLength!==undefined&&(v.provider!=='lmstudio'||v.action!=='load'||!integer(v.contextLength,128,1048576)))throw new Error('Invalid context length');
  if(v.action==='benchmark'&&route.maxOutputTokens>64)throw new Error('Local smoke benchmark caps output at 64 tokens');
  const env=(x:unknown)=>{if(!isRecord(x)||Object.keys(x).length!==2||!integer(x.vramMiB,0,1048576)||!integer(x.ramMiB,0,1048576))throw new Error('Invalid memory envelope');return {vramMiB:x.vramMiB,ramMiB:x.ramMiB};};
  if(v.sampleIntervalMs!==undefined&&(v.action!=='benchmark'||!integer(v.sampleIntervalMs,100,5000)))throw new Error('Memory sampling requires benchmark and 100..5000 ms interval');
  const need=env(v.need),reserve=env(v.reserve);
  if((v.action==='load'||v.action==='benchmark')&&!need.ramMiB)throw new Error('Positive RAM envelope required');
  if(v.benchmarkCase!==undefined&&v.action!=='benchmark')throw new Error('Case requires benchmark');
  const benchmarkCase=v.benchmarkCase===undefined?undefined:parseLocalBenchmarkCase(v.benchmarkCase);
  return {...v,...route,need,reserve,...(benchmarkCase?{benchmarkCase}:{})} as unknown as LocalProviderOperation;
}
export function parseNativeLocalCatalog(provider:'lmstudio'|'llamacpp',value:unknown){
  if(!isRecord(value))throw new Error('Invalid local catalog');
  const rows=provider==='lmstudio'?value.models:value.data;
  if(!Array.isArray(rows)||rows.length>2000)throw new Error('Invalid local catalog');
  const models:{model:string;instances:string[];state:'loaded'|'unloaded'|'other'}[]=[],seen=new Set<string>(),instances=new Set<string>();
  for(const r of rows){
    if(!isRecord(r))throw new Error('Invalid local model');
    const id=provider==='lmstudio'?r.key:r.id;
    if(!label(id)||seen.has(id))throw new Error('Invalid or duplicate model');seen.add(id);
    if(provider==='lmstudio'){
      if(!Array.isArray(r.loaded_instances)||r.loaded_instances.length>64)throw new Error('Missing residency');
      const ids=r.loaded_instances.map(i=>{if(!isRecord(i)||!label(i.id)||instances.has(i.id))throw new Error('Invalid instance');instances.add(i.id);return i.id;});
      models.push({model:id,instances:ids,state:ids.length?'loaded':'unloaded'});
    }else{
      if(!isRecord(r.status)||typeof r.status.value!=='string')throw new Error('Router mode required');
      models.push({model:id,instances:[],state:r.status.value==='loaded'?'loaded':r.status.value==='unloaded'?'unloaded':'other'});
    }
  }
  return models;
}
export async function executeLocalProviderOperation(value:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},transport:ProviderTransport=providerRequest){
  const op=parseLocalProviderOperation(value),base={schemaVersion:1,provider:op.provider,action:op.action,model:op.model};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
  if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
  if(!isAbsolute(op.leaseDir))throw new Error('Local lease directory must be absolute on target');
  const lease=tryDeviceLease(op.leaseDir,op.deviceId);
  if(!lease)return {...base,status:'busy',execution:false};
  const started=performance.now(),remaining=()=>Math.floor(op.timeoutMs-(performance.now()-started));
  const result:Record<string,unknown>={...base,status:'unconfirmed',execution:false};
  let release=true,sampler:ReturnType<typeof startMemorySampler>|undefined;
  const call=async(path:string,body?:unknown,streamRoute?:ProviderRoute)=>{
    const ms=remaining();if(ms<1||options.signal?.aborted)throw new Error('Deadline');
    const r=await transport({provider:op.provider,port:op.port,path,...(body===undefined?{}:{body}),...(streamRoute?{streamRoute}:{})},ms,options.signal);
    if(r.status!==200||!isRecord(r.value)||r.value.error!==undefined)throw new Error('Invalid provider receipt');
    return r;
  };
  const native=op.provider==='lmstudio'||op.provider==='llamacpp';
  const catalog=async()=>parseNativeLocalCatalog(op.provider as 'lmstudio'|'llamacpp',(await call(op.provider==='lmstudio'?'/api/v1/models':'/models')).value);
  try{
    let existing:(Awaited<ReturnType<typeof catalog>>)[number]|undefined;
    if(native){
      existing=(await catalog()).find(r=>r.model===op.model);
      if(op.action==='pull'&&existing){result.status='already-installed';return result;}
      if(op.action!=='pull'&&!existing){result.status='not-installed';return result;}
      if(op.action==='load'&&existing?.state==='loaded'){result.status='already-loaded';return result;}
      if(op.action==='unload'&&existing?.state==='unloaded'){result.status='already-unloaded';return result;}
      if(existing?.state==='other'){result.status='inventory-unavailable';return result;}
    }
    const needGpu=op.need.vramMiB+op.reserve.vramMiB>0;
    let before:Awaited<ReturnType<typeof sampleResourceFree>>;
    if(op.action==='load'||op.action==='benchmark'){
      before=await sampleResourceFree(needGpu?op.gpuIndex:undefined);
      if(!before||before.vramMiB<op.need.vramMiB+op.reserve.vramMiB||before.ramMiB<op.need.ramMiB+op.reserve.ramMiB){result.status='resource-denied';return result;}
    }
    if(options.signal?.aborted||remaining()<1){result.status='cancelled';return result;}
    if(op.action==='benchmark'){
      release=false;result.execution=true;
      const route={provider:op.provider,model:op.model,port:op.port,maxOutputTokens:op.maxOutputTokens,...(op.stream?{stream:true}:{})};
      const benchmarkCase=op.benchmarkCase??DEFAULT_LOCAL_BENCHMARK;
      const request=buildProviderInference(route,benchmarkCase.task);
      if(op.sampleIntervalMs!==undefined)sampler=startMemorySampler(op.gpuIndex,op.sampleIntervalMs);
      const r=await call(request.path,request.body,request.streamRoute),answer=parseProviderInference(route,r.value);
      const peakMemory=sampler?await sampler.stop():null;sampler=undefined;
      release=true;
      const after=await sampleResourceFree(needGpu?op.gpuIndex:undefined);
      result.status='completed';result.metrics={...answer,text:undefined,...scoreLocalBenchmark(answer.text,benchmarkCase.expected),wallMs:r.wallMs,endToEndTokensPerSecond:answer.outputTokens!==null&&r.wallMs>0?answer.outputTokens*1000/r.wallMs:null,ttftMs:r.ttftMs??null,peakMemory,freeBefore:before,freeAfter:after};
      return result;
    }
    if(op.action==='pull'){
      release=false;result.execution=true;
      let v=(await call('/api/v1/models/download',{model:op.model})).value;
      if(!isRecord(v))throw new Error('Invalid job');
      const job=v.job_id;
      if(v.status!=='already_downloaded'&&v.status!=='completed'){
        if(typeof job!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(job))throw new Error('Missing download job');
        result.jobId=job;
        while(v.status==='downloading'&&remaining()>1000&&!options.signal?.aborted){
          await new Promise(resolve=>setTimeout(resolve,250));
          v=(await call('/api/v1/models/download/status/'+job)).value;
          if(!isRecord(v)||v.job_id!==job)throw new Error('Job mismatch');
        }
        if(v.status==='failed'){release=true;result.status='failed';return result;}
        if(v.status!=='completed'){result.status='download-unconfirmed';return result;}
      }
      release=true;
      result.status=(await catalog()).some(m=>m.model===op.model)?'completed':'terminal-unverified';return result;
    }
    const instance=op.instanceId??(existing?.instances.length===1?existing.instances[0]:undefined);
    if(op.provider==='lmstudio'&&op.action==='unload'&&(!instance||!existing?.instances.includes(instance))){result.status='instance-selection-required';return result;}
    release=false;result.execution=true;
    const path=(op.provider==='lmstudio'?'/api/v1/models/':'/models/')+op.action;
    const body=op.provider==='lmstudio'?(op.action==='unload'?{instance_id:instance}:{model:op.model,...(op.contextLength?{context_length:op.contextLength}:{})}):{model:op.model};
    const v=(await call(path,body)).value;
    if(!isRecord(v)||(op.provider==='llamacpp'?v.success!==true:op.action==='load'?v.status!=='loaded'||!label(v.instance_id):v.instance_id!==instance))throw new Error('Unconfirmed lifecycle receipt');
    const updated=(await catalog()).find(m=>m.model===op.model);
    const verified=op.provider==='lmstudio'?(op.action==='load'?updated?.instances.includes(v.instance_id as string):!!updated&&!updated.instances.includes(instance!)):updated?.state===(op.action==='load'?'loaded':'unloaded');
    if(!verified){result.status='terminal-unverified';return result;}
    release=true;result.status='completed';return result;
  }catch{result.status=options.signal?.aborted?'cancelled':'unconfirmed';return result;}
  finally{if(sampler)result.memoryObservation=await sampler.stop();result.leaseStatus=release?(lease.release()?'released':'release-unconfirmed'):'retained';}
}
