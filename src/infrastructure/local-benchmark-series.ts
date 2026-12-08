/** Repeat a bounded local benchmark against an explicitly selected, existing endpoint. */
import {isRecord} from '../shared/record.js';
import {parseLocalBenchmarkCase,type LocalBenchmarkCase} from '../domain/models/local-benchmark.js';
import {parseModelOperation,executeModelOperation} from './model-lifecycle.js';
import {parseLocalProviderOperation,executeLocalProviderOperation} from './local-provider-management.js';
import type {ProviderTransport} from './provider-api.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const label=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(v);
export async function benchmarkLocalSeries(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},transport?:ProviderTransport){
  if(!isRecord(input)||Object.keys(input).some(k=>!['operation','cases','warmup','repetitions','deadlineMs'].includes(k))||!Array.isArray(input.cases)||input.cases.length<3||input.cases.length>16||!int(input.repetitions,1,8)||input.cases.length*input.repetitions>64||!int(input.deadlineMs,1000,600000))throw new Error('Invalid local benchmark series');
  const op=isRecord(input.operation)&&input.operation.provider!==undefined?parseLocalProviderOperation(input.operation):parseModelOperation(input.operation);
  if(op.action!=='benchmark'||op.benchmarkCase!==undefined)throw new Error('Series requires benchmark operation without case');
  const seen=new Set<string>();
  const cases=input.cases.map(c=>{
    if(!isRecord(c)||Object.keys(c).length!==3||!label(c.id)||seen.has(c.id))throw new Error('Invalid series case');
    seen.add(c.id);return {id:c.id,...parseLocalBenchmarkCase({task:c.task,expected:c.expected})};
  });
  const warmup=input.warmup===undefined?undefined:parseLocalBenchmarkCase(input.warmup);
  const base={schemaVersion:1,model:op.model,provider:'provider'in op?op.provider:'ollama',uniqueCases:cases.length,repetitions:input.repetitions,planned:cases.length*input.repetitions};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
  const start=performance.now(),controller=new AbortController(),cancel=()=>controller.abort();
  options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
  const timer=setTimeout(cancel,input.deadlineMs);
  const rows:Record<string,unknown>[]=[];let halted=false,executed=false;
  const one=async(c:LocalBenchmarkCase)=>{
    const remaining=Math.floor(Number(input.deadlineMs)-(performance.now()-start));
    if(halted||controller.signal.aborted||remaining<1000)return {status:'skipped',execution:false};
    try{
      const v={...op,timeoutMs:Math.min(op.timeoutMs,remaining),benchmarkCase:{task:c.task,expected:c.expected}};
      const r='provider'in op?await executeLocalProviderOperation(v,{signal:controller.signal},transport):await executeModelOperation(v,{signal:controller.signal});
      if(r.execution===true)executed=true;
      if(r.status!=='completed'||r.leaseStatus!=='released')halted=true;
      return r;
    }catch{halted=true;return {status:'unconfirmed',execution:false};}
  };
  try{
    const warmupResult=warmup?await one(warmup):undefined;
    for(let i=0;i<input.repetitions;i++)for(const c of cases)rows.push({trial:i+1,caseId:c.id,receipt:await one(c)});
    const receipts=rows.map(r=>r.receipt as Record<string,unknown>),completed=receipts.filter(r=>r.status==='completed').length;
    return {...base,status:completed===base.planned?'completed':'partial',execution:executed,completed,correct:receipts.filter(r=>r.status==='completed'&&isRecord(r.metrics)&&r.metrics.exactMatch===true).length,warmup:warmupResult,rows,limitations:['per-request-lease','no-exclusive-series-reservation','no-service-start','repeated-cases-not-independent','no-raw-answers']};
  }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);}
}
