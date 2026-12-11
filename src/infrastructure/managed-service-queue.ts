/** Authenticated, bounded foreground service queue. No task persistence, cloud or automatic retries. */
import {createServer,request,type ServerResponse} from 'node:http';
import {timingSafeEqual,randomUUID} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {parseStrictJson} from '../shared/strict-json.js';
import {parseLocalBenchmarkCase} from '../domain/models/local-benchmark.js';
import type {ServiceRequestLedger} from './managed-service-ledger.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
export function parseServicePolicy(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==5||!int(v.port,1024,65535)||!int(v.idleMs,1000,120000)||!int(v.maxJobs,1,16)||!int(v.queueLimit,1,4)||!int(v.jobTimeoutMs,1000,120000))throw Error('Invalid service policy');
 return {port:v.port,idleMs:v.idleMs,maxJobs:v.maxJobs,queueLimit:v.queueLimit,jobTimeoutMs:v.jobTimeoutMs};
}
export type ServicePolicy=ReturnType<typeof parseServicePolicy>;
function serviceKey(){const k=process.env.CONSILIUM_SERVICE_TOKEN;if(typeof k!=='string'||!/^[a-f0-9]{64}$/.test(k))throw Error('Explicit 64-hex service token required');return k;}
export function checkServiceCredential(){serviceKey();}
const validId=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
function parseTask(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==2||!validId(v.requestId))throw Error('Invalid service task');
 const task=parseLocalBenchmarkCase({task:v.task,expected:'_'}).task;
 if(Buffer.byteLength(task)>8192)throw Error('Service task too long');
 return {requestId:v.requestId,task};
}
type JobResult={status:string;answer?:string;report?:unknown;cleanupConfirmed?:boolean};
type Job={requestId:string;task:string;res:ServerResponse;queuedAt:number;disconnected:boolean;record?:Exclude<ReturnType<ServiceRequestLedger>,null>};
export async function serveCouncilQueue(policy:ServicePolicy,run:(task:string,timeoutMs:number,requestId:string)=>Promise<JobResult>,signal:AbortSignal,admit?:ServiceRequestLedger){
 const p=parseServicePolicy(policy),key=Buffer.from('Bearer '+serviceKey()),queue:Job[]=[],seen=new Set<string>(),rows:Record<string,unknown>[]=[];
 let active=false,closing=false,accepted=0,completed=0,reason='idle',last=performance.now(),resolveDone:()=>void=()=>{};
 const done=new Promise<void>(r=>resolveDone=r);
 const reply=(res:ServerResponse,status:number,value:unknown)=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'});res.end(JSON.stringify(value));}};
 const skip=(j:Job)=>{
  let status='skipped';
  try{j.record?.('skipped');}catch{status='unconfirmed';}
  rows.push({requestId:j.requestId,status,queueMs:Math.round(performance.now()-j.queuedAt)});
  reply(j.res,503,{requestId:j.requestId,status});
 };
 const finish=(why:string)=>{if(closing)return;closing=true;reason=why;for(const j of queue.splice(0))skip(j);server.close();server.closeIdleConnections?.();if(!active)resolveDone();};
 const drain=async()=>{
  if(active||closing)return;
  const j=queue.shift();if(!j)return;
  active=true;const start=performance.now();
  try{
   if(j.disconnected){skip(j);return;}
   const r=await run(j.task,p.jobTimeoutMs,j.requestId);
   const ok=r.status==='completed'&&r.cleanupConfirmed===true&&typeof r.answer==='string'&&r.answer.trim().length>0&&Buffer.byteLength(r.answer)<=30000;
   j.record?.(ok?'completed':'unconfirmed');
   rows.push({requestId:j.requestId,status:ok?'completed':'unconfirmed',queueMs:Math.round(start-j.queuedAt),wallMs:Math.round(performance.now()-start),...(r.report===undefined?{}:{report:r.report})});
   if(ok){completed++;reply(j.res,200,{requestId:j.requestId,status:'completed',answer:r.answer});}
   else{reply(j.res,502,{requestId:j.requestId,status:'unconfirmed'});if(r.cleanupConfirmed!==true)finish('job-unconfirmed');}
  }catch{
   try{j.record?.('unconfirmed');}catch{/* Retain the incomplete claim. */}
   rows.push({requestId:j.requestId,status:'unconfirmed',queueMs:Math.round(start-j.queuedAt)});reply(j.res,502,{requestId:j.requestId,status:'unconfirmed'});finish('job-unconfirmed');
  }
  finally{active=false;last=performance.now();if(closing)resolveDone();else if(accepted>=p.maxJobs&&!queue.length)finish('job-limit');else void drain();}
 };

 const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:4096},async(req,res)=>{
  const auth=Buffer.from(req.headers.authorization??'');
  if(auth.length!==key.length||!timingSafeEqual(auth,key)){reply(res,401,{status:'unauthorized'});return;}
  if(req.method==='GET'&&req.url==='/v1/status'){reply(res,200,{status:'serving',active,closing,accepted,completed,queued:queue.length,maxJobs:p.maxJobs});return;}
  if(req.method==='POST'&&req.url==='/v1/stop'&&req.headers['content-length']==='0'&&!req.headers['transfer-encoding']){reply(res,202,{status:'stop-requested',active,queued:queue.length,cleanupConfirmed:false});finish('operator-stop');return;}
  if(req.method!=='POST'||req.url!=='/v1/task'||req.headers['content-type']!=='application/json'){reply(res,400,{status:'invalid'});return;}
  if(closing||accepted>=p.maxJobs||queue.length>=p.queueLimit){reply(res,429,{status:'busy'});return;}
  try{
   const chunks:Buffer[]=[];let n=0;
   const bodyTimer=setTimeout(()=>req.destroy(),5000);
   try{for await(const b of req){n+=b.length;if(n>32768){req.destroy();return;}chunks.push(b);}}finally{clearTimeout(bodyTimer);}
   const job=parseTask(parseStrictJson(new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks))));
   if(closing||accepted>=p.maxJobs||queue.length>=p.queueLimit||seen.has(job.requestId)){reply(res,429,{status:'busy'});return;}
   let record:ReturnType<ServiceRequestLedger>|undefined;
   try{record=admit?.(job.requestId);}catch{reply(res,503,{requestId:job.requestId,status:'unconfirmed'});finish('job-unconfirmed');return;}
   if(record===null){reply(res,429,{status:'busy'});return;}
   seen.add(job.requestId);accepted++;last=performance.now();
   const j={...job,res,queuedAt:last,disconnected:false,record};
   res.once('close',()=>{if(!res.writableEnded)j.disconnected=true;});
   queue.push(j);void drain();
  }catch{reply(res,400,{status:'invalid'});}
 });
 server.maxConnections=8;server.keepAliveTimeout=1000;
 const abort=()=>finish('deadline-or-cancelled');
 signal.addEventListener('abort',abort,{once:true});
 let timer:ReturnType<typeof setInterval>|undefined;
 try{
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(p.port,'127.0.0.1',()=>resolve());});
  server.on('error',()=>finish('listener-error'));
  last=performance.now();
  timer=setInterval(()=>{if(!active&&!queue.length&&performance.now()-last>=p.idleMs)finish('idle');},100);
  if(signal.aborted)abort();
  await done;
  // Allow the final response to flush, then close idle sockets. Bound lingering peers.
  await new Promise<void>(resolve=>{const t=setTimeout(()=>{server.closeAllConnections?.();resolve();},1000);server.close(()=>{clearTimeout(t);resolve();});});
  return {status:reason==='job-unconfirmed'||reason==='listener-error'||accepted!==completed?'partial':'completed',reason,accepted,completed,rows};
 }finally{if(timer)clearInterval(timer);signal.removeEventListener('abort',abort);server.close();server.closeAllConnections?.();}
}
export async function submitServiceTask(v:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 if(!isRecord(v)||Object.keys(v).some(k=>!['port','task','timeoutMs','requestId'].includes(k))||!int(v.port,1024,65535)||!int(v.timeoutMs,1000,600000))throw Error('Invalid service submission');
 const job=parseTask({requestId:v.requestId??randomUUID(),task:v.task}),base={schemaVersion:1,requestId:job.requestId};
 if(options.dryRun)return {...base,status:'planned',execution:false};
 const key=serviceKey(),body=JSON.stringify(job);
 if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
 return new Promise<Record<string,unknown>>(resolve=>{
  let settled=false;const finish=(r:Record<string,unknown>)=>{if(settled)return;settled=true;clearTimeout(timer);options.signal?.removeEventListener('abort',abort);resolve({...base,execution:true,...r});};
  const req=request({host:'127.0.0.1',port:v.port as number,path:'/v1/task',method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json','content-length':Buffer.byteLength(body)},agent:false},res=>{
   const chunks:Buffer[]=[];let bytes=0;
   res.on('data',(b:Buffer)=>{bytes+=b.length;if(bytes>65536){res.destroy();finish({status:'unconfirmed'});}else chunks.push(b);});
   res.on('error',()=>finish({status:'unconfirmed'}));res.on('end',()=>{try{const r:unknown=parseStrictJson(new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));if(res.statusCode===200&&isRecord(r)&&r.requestId===job.requestId&&r.status==='completed'&&typeof r.answer==='string'&&r.answer.trim().length>0&&Buffer.byteLength(r.answer)<=30000)finish({status:'completed',answer:r.answer});else finish({status:res.statusCode===429?'busy':res.statusCode===401?'unauthorized':'unconfirmed'});}catch{finish({status:'unconfirmed'});}});
  });
  const abort=()=>{req.destroy();finish({status:'unconfirmed'});};
  const timer=setTimeout(abort,v.timeoutMs as number);
  options.signal?.addEventListener('abort',abort,{once:true});req.on('error',()=>finish({status:'unconfirmed'}));req.end(body);if(options.signal?.aborted)abort();
 });
}

/** Acknowledgement of stop is not process exit or lease release. */
export async function controlManagedService(v:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 if(!isRecord(v)||Object.keys(v).length!==3||(v.action!=='status'&&v.action!=='stop')||!int(v.port,1024,65535)||!int(v.timeoutMs,1000,10000))throw Error('Invalid service control');
 const action=v.action,base={schemaVersion:1,action,cleanupConfirmed:false};
 if(options.dryRun)return {...base,status:'planned',execution:false};
 const key=serviceKey();
 if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
 return new Promise<Record<string,unknown>>(resolve=>{
  let settled=false;const finish=(r:Record<string,unknown>)=>{if(settled)return;settled=true;clearTimeout(timer);options.signal?.removeEventListener('abort',abort);resolve({...base,execution:action==='stop',...r});};
  const req=request({host:'127.0.0.1',port:v.port as number,path:action==='status'?'/v1/status':'/v1/stop',method:action==='status'?'GET':'POST',headers:{authorization:'Bearer '+key,'content-length':'0'},agent:false},res=>{
   let bytes=0;const chunks:Buffer[]=[];
   res.on('data',(b:Buffer)=>{bytes+=b.length;if(bytes>2048){res.destroy();finish({status:'unconfirmed'});}else chunks.push(b);});res.on('error',()=>finish({status:'unconfirmed'}));
   res.on('end',()=>{try{
    if(res.statusCode===401){finish({status:'unauthorized'});return;}
    const r:unknown=parseStrictJson(new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));
    if(!isRecord(r)||typeof r.active!=='boolean'||!int(r.queued,0,4))throw Error('Invalid control receipt');
    if(action==='stop'&&res.statusCode===202&&r.status==='stop-requested'&&r.cleanupConfirmed===false)finish({status:'completed',state:'stop-requested',active:r.active,queued:r.queued});
    else if(action==='status'&&res.statusCode===200&&r.status==='serving'&&typeof r.closing==='boolean'&&int(r.maxJobs,1,16)&&int(r.accepted,0,r.maxJobs)&&int(r.completed,0,r.accepted)&&r.completed+r.queued+Number(r.active)<=r.accepted)finish({status:'completed',state:'serving',active:r.active,queued:r.queued,closing:r.closing,accepted:r.accepted,completed:r.completed,maxJobs:r.maxJobs});
    else finish({status:'unconfirmed'});
   }catch{finish({status:'unconfirmed'});}});
  });
  const abort=()=>{req.destroy();finish({status:'unconfirmed'});},timer=setTimeout(abort,v.timeoutMs as number);
  options.signal?.addEventListener('abort',abort,{once:true});req.on('error',()=>finish({status:'unconfirmed'}));req.end();if(options.signal?.aborted)abort();
 });
}
