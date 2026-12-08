/** Explicit local Ollama operations: no arbitrary endpoints or downloaded code execution. */
import {isAbsolute,win32,posix} from 'node:path';
import {isRecord} from '../shared/record.js';
import {isOllamaTextModel} from '../domain/runtime.js';
import {tryDeviceLease} from './device-lease.js';
import {startMemorySampler} from './memory-sampler.js';
import {DEFAULT_LOCAL_BENCHMARK,parseLocalBenchmarkCase,scoreLocalBenchmark,type LocalBenchmarkCase} from '../domain/models/local-benchmark.js';
import {inspectLocalInventory} from './inventory.js';
import {request} from 'node:http';
export type ModelAction='load'|'unload'|'pull'|'benchmark';
export interface ModelOperation {
  action:ModelAction;model:string;port:number;timeoutMs:number;leaseDir:string;deviceId:string;
  allowMutation:true;allowDownload?:true;keepAliveSeconds:number;gpuIndex:number;
  need:{vramMiB:number;ramMiB:number};reserve:{vramMiB:number;ramMiB:number};sampleIntervalMs?:number;benchmarkCase?:LocalBenchmarkCase;
}
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function parseModelOperation(v:unknown):ModelOperation{
  if(!isRecord(v)||typeof v.action!=='string'||Object.keys(v).some(k=>!['action','model','port','timeoutMs','leaseDir','deviceId','allowMutation','allowDownload','keepAliveSeconds','gpuIndex','need','reserve','sampleIntervalMs','benchmarkCase'].includes(k))||!['load','unload','pull','benchmark'].includes(String(v.action))||!isOllamaTextModel(v.model)||!/^ollama\/[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v.model)||!integer(v.port,1,65535)||!integer(v.timeoutMs,1000,120000)||typeof v.leaseDir!=='string'||!(win32.isAbsolute(v.leaseDir)||posix.isAbsolute(v.leaseDir))||v.leaseDir.length>1024||/[\x00-\x1f]/.test(v.leaseDir)||typeof v.deviceId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(v.deviceId)||v.allowMutation!==true||!integer(v.keepAliveSeconds,0,600)||!integer(v.gpuIndex,0,63)||(v.action==='pull'?v.allowDownload!==true:v.allowDownload!==undefined))throw new Error('Invalid explicit model operation');
  const env=(x:unknown)=>{if(!isRecord(x)||Object.keys(x).length!==2||!integer(x.vramMiB,0,1048576)||!integer(x.ramMiB,0,1048576))throw new Error('Invalid model operation memory envelope');return {vramMiB:x.vramMiB,ramMiB:x.ramMiB};};
  if(v.sampleIntervalMs!==undefined&&(v.action!=='benchmark'||!integer(v.sampleIntervalMs,100,5000)))throw new Error('Memory sampling requires benchmark and 100..5000 ms interval');
  const need=env(v.need),reserve=env(v.reserve);
  if((v.action==='load'||v.action==='benchmark')&&(!need.ramMiB||!v.keepAliveSeconds))throw new Error('Load/benchmark requires positive memory and bounded keepalive');
  if((v.action==='unload'||v.action==='pull')&&v.keepAliveSeconds!==0)throw new Error('Unload/pull requires zero keepalive');
  if(v.benchmarkCase!==undefined&&v.action!=='benchmark')throw new Error('Case requires benchmark');
  const benchmarkCase=v.benchmarkCase===undefined?undefined:parseLocalBenchmarkCase(v.benchmarkCase);
  return {...v,need,reserve,...(benchmarkCase?{benchmarkCase}:{})} as unknown as ModelOperation;
}
type ApiReply={value:unknown;ttftMs:number|null;wallMs:number;text?:string};
function post(op:ModelOperation,path:'/api/generate'|'/api/pull',body:unknown,stream:boolean,timeoutMs:number,signal?:AbortSignal):Promise<ApiReply>{
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('cancelled'));return;}
    const start=performance.now(),data=JSON.stringify(body);
    let bytes=0,buf='',text='',ttftMs:number|null=null,terminal:unknown,settled=false;
    const decoder=new TextDecoder('utf-8',{fatal:true});
    const finish=(err?:Error,v?:ApiReply)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(err){req.destroy();reject(err);}else resolve(v!);};
    const cancel=()=>finish(new Error('cancelled'));
    const req=request({hostname:'127.0.0.1',port:op.port,path,method:'POST',agent:false,headers:{'content-type':'application/json','content-length':Buffer.byteLength(data)}},res=>{
      if(res.statusCode!==200){finish(new Error('HTTP '+res.statusCode));return;}
      const line=(s:string)=>{
        if(!s.trim())return;
        if(terminal!==undefined)throw new Error('Unexpected data after terminal');
        const v:unknown=JSON.parse(s);
        if(!isRecord(v)||v.error!==undefined||v.model!==op.model.slice(7)||typeof v.response!=='string'||typeof v.done!=='boolean')throw new Error('Invalid generation event');
        if(v.response){if(ttftMs===null)ttftMs=Math.round(performance.now()-start);text+=v.response;if(text.length>16384)throw new Error('Output limit');}
        if(v.done)terminal=v;
      };
      res.on('data',(c:Buffer)=>{if(settled)return;try{
        bytes+=c.length;if(bytes>1024*1024)throw new Error('Response limit');
        buf+=decoder.decode(c,{stream:true});
        if(stream){for(;;){const i=buf.indexOf('\n');if(i<0)break;line(buf.slice(0,i));buf=buf.slice(i+1);}}
      }catch{finish(new Error('Invalid model response'));}});
      res.on('error',()=>finish(new Error('Response failed')));res.on('aborted',()=>finish(new Error('Response interrupted')));
      res.on('end',()=>{if(settled)return;try{
        buf+=decoder.decode();
        if(stream){line(buf);if(terminal===undefined)throw new Error('Missing terminal');}
        else terminal=JSON.parse(buf);
        finish(undefined,{value:terminal,ttftMs,wallMs:Math.round(performance.now()-start),...(stream?{text}:{})});
      }catch{finish(new Error('Invalid model response'));}});
    });
    const timer=setTimeout(()=>finish(new Error('deadline')),timeoutMs);
    req.on('error',()=>finish(new Error('Request failed')));
    signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted){cancel();return;}req.end(data);
  });
}
const mib=1048576;
const completeCatalog=(x:{status:string;truncated:boolean;rejected:number|null})=>x.status==='ok'&&!x.truncated&&x.rejected===0;
export async function executeModelOperation(value:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
  const op=parseModelOperation(value),base={schemaVersion:1,action:op.action,model:op.model};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false,need:op.need,reserve:op.reserve,downloadBytes:op.action==='pull'?null:undefined};
  if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
  if(!isAbsolute(op.leaseDir))throw new Error('Lease directory must be absolute on target host');
  const lease=tryDeviceLease(op.leaseDir,op.deviceId);
  if(!lease)return {...base,status:'busy',execution:false};
  const started=performance.now(),remaining=()=>Math.floor(op.timeoutMs-(performance.now()-started));
  let release=true,sampler:ReturnType<typeof startMemorySampler>|undefined;
  const result:Record<string,unknown>={...base,status:'failed',execution:false};
  try{
    const before=await inspectLocalInventory({ollamaPort:op.port});
    const {installed,loaded}=before.providers.ollama;
    if(!completeCatalog(installed)||!completeCatalog(loaded)){result.status='inventory-unavailable';return result;}
    const present=installed.models.some(m=>m.id===op.model),resident=loaded.models.some(m=>m.id===op.model);
    if(op.action==='pull'&&present){result.status='already-installed';return result;}
    if(op.action!=='pull'&&!present){result.status='not-installed';return result;}
    if(op.action==='load'&&resident){result.status='already-loaded';return result;}
    if(op.action==='unload'&&!resident){result.status='already-unloaded';return result;}
    const gpu=before.hardware.nvidia.gpus.find(g=>g.index===op.gpuIndex);
    const free={vramMiB:gpu?.freeMiB??0,ramMiB:Math.floor(before.hardware.host.ramFreeBytes/mib)};
    if((op.action==='load'||op.action==='benchmark')&&((op.need.vramMiB+op.reserve.vramMiB>0&&!gpu)||op.need.vramMiB+op.reserve.vramMiB>free.vramMiB||op.need.ramMiB+op.reserve.ramMiB>free.ramMiB)){result.status='resource-denied';return result;}
    if(options.signal?.aborted||remaining()<1){result.status='cancelled-or-deadline';return result;}
    release=false;result.execution=true;
    const stream=op.action==='benchmark';
    if(stream&&op.sampleIntervalMs!==undefined)sampler=startMemorySampler(op.gpuIndex,op.sampleIntervalMs);
    const benchmarkCase=op.benchmarkCase??DEFAULT_LOCAL_BENCHMARK;
    const body=op.action==='pull'?{model:op.model.slice(7),stream:false}:op.action==='benchmark'?{model:op.model.slice(7),prompt:benchmarkCase.task,stream:true,keep_alive:op.keepAliveSeconds,options:{num_predict:16,num_ctx:512,temperature:0}}:{model:op.model.slice(7),stream:false,keep_alive:op.keepAliveSeconds};
    const reply=await post(op,op.action==='pull'?'/api/pull':'/api/generate',body,stream,remaining(),options.signal);
    const peakMemory=sampler?await sampler.stop():null;sampler=undefined;
    const v=reply.value;
    if(!isRecord(v)||v.error!==undefined||(op.action==='pull'?v.status!=='success':v.model!==op.model.slice(7)||v.done!==true||(!stream&&v.response!=='')))throw new Error('Unconfirmed completion');
    release=true;
    const after=await inspectLocalInventory({ollamaPort:op.port});
    const catalog=op.action==='pull'?after.providers.ollama.installed:after.providers.ollama.loaded;
    const verified=completeCatalog(catalog)&&catalog.models.some(m=>m.id===op.model)===(op.action!=='unload');
    result.status=verified?'completed':'terminal-unverified';
    result.residencyBefore=resident;result.residencyAfter=completeCatalog(after.providers.ollama.loaded)?after.providers.ollama.loaded.models.some(m=>m.id===op.model):null;
    result.wallMs=reply.wallMs;
    if(stream){
      const metric=(key:string)=>integer(v[key],0,Number.MAX_SAFE_INTEGER)?v[key] as number:null;
      const tokens=metric('eval_count'),ns=metric('eval_duration'),load=metric('load_duration');
      result.metrics={ttftMs:reply.ttftMs,outputTokens:tokens,tokensPerSecond:tokens!==null&&ns!==null&&ns>0?tokens*1e9/ns:null,loadMs:load===null?null:load/1e6,inputTokens:metric('prompt_eval_count'),...scoreLocalBenchmark(reply.text??'',benchmarkCase.expected),doneReason:typeof v.done_reason==='string'&&['stop','length'].includes(v.done_reason)?v.done_reason:null,freeBefore:free,freeAfter:{vramMiB:after.hardware.nvidia.gpus.find(g=>g.index===op.gpuIndex)?.freeMiB??null,ramMiB:Math.floor(after.hardware.host.ramFreeBytes/mib)},peakMemory};
    }
    return result;
  }catch{result.status=options.signal?.aborted?'cancelled':'unconfirmed';return result;}
  finally{if(sampler)result.memoryObservation=await sampler.stop();result.leaseStatus=release?(lease.release()?'released':'release-unconfirmed'):'retained';}
}
