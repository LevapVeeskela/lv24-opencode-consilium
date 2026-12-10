/** Bounded CPU-only queue endurance drill. No inference, GPU sampling,
 * external network, provider credentials or existing service targets. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {serveCouncilQueue,submitServiceTask,controlManagedService} from '../dist/infrastructure/managed-service-queue.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';

const PLAN=Object.freeze({generations:32,jobsPerGeneration:16,clients:4,jobDelayMs:50,deadlineMs:90000,expectedFailures:16,execution:'synthetic-callbacks-only',modelInference:false,gpuSampling:false,externalNetwork:false});
const flags=process.argv.slice(2);
if(!flags.length){console.log(JSON.stringify({status:'planned',...PLAN}));process.exit(0);}
if(flags.length!==1||flags[0]!=='--execute')throw Error('Usage: soak-synthetic-service.mjs [--execute]');
const dir=mkdtempSync(join(tmpdir(),'consilium-cpu-soak-'));
console.log('EVIDENCE_DIR='+dir);
const previous=process.env.CONSILIUM_SERVICE_TOKEN,key=randomBytes(32).toString('hex');
process.env.CONSILIUM_SERVICE_TOKEN=key;
const start=performance.now(),controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),PLAN.deadlineMs);
const cancel=()=>controller.abort();
process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
const generations=[],before=process.memoryUsage();
let failure;
async function freePort(){
 const s=createServer().listen(0,'127.0.0.1');await once(s,'listening');
 const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
const quantile=(xs,f)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1]??null;
try{
 for(let g=0;g<PLAN.generations;g++){
  if(controller.signal.aborted)throw Error('CPU soak interrupted');
  const port=await freePort(),jobs=Array.from({length:PLAN.jobsPerGeneration},(_,i)=>({id:randomUUID(),task:'synthetic-'+g+'-'+i,fail:g%4===0&&[5,10].includes(i)}));
  const map=new Map(jobs.map(x=>[x.task,x])),seen=new Set(),rows=[];
  let active=0,peak=0,calls=0,duplicateRejected=false,unauthorizedRejected=false,terminal;
  const serving=serveCouncilQueue({port,idleMs:10000,maxJobs:16,queueLimit:4,jobTimeoutMs:2000},async task=>{
   const job=map.get(task);assert.ok(job&&!seen.has(task),'unexpected or repeated dispatch');
   seen.add(task);calls++;active++;peak=Math.max(peak,active);
   try{await delay(PLAN.jobDelayMs,undefined,{signal:controller.signal});
    return job.fail?{status:'unconfirmed',cleanupConfirmed:true}:{status:'completed',answer:task,cleanupConfirmed:true};
   }finally{active--;}
  },controller.signal);
  let stopNeeded=true;
  try{
   let ready=false;
   for(let i=0;i<100&&!controller.signal.aborted;i++){
    const r=await controlManagedService({action:'status',port,timeoutMs:1000},{signal:controller.signal});
    if(r.status==='completed'&&r.accepted===0){ready=true;break;}await delay(20);
   }
   assert.ok(ready,'synthetic service not ready');
   process.env.CONSILIUM_SERVICE_TOKEN=randomBytes(32).toString('hex');
   try{const r=await submitServiceTask({port,task:'unauthorized',timeoutMs:2000},{signal:controller.signal});unauthorizedRejected=r.status==='unauthorized';}
   finally{process.env.CONSILIUM_SERVICE_TOKEN=key;}
   assert.equal(unauthorizedRejected,true);
   for(let i=0;i<jobs.length;i+=PLAN.clients){
    const batch=jobs.slice(i,i+PLAN.clients);
    const results=await Promise.all(batch.map(async job=>{
     const t=performance.now(),r=await submitServiceTask({port,task:job.task,requestId:job.id,timeoutMs:5000},{signal:controller.signal});
     return {job,r,wallMs:Math.round(performance.now()-t)};
    }));
    for(const {job,r,wallMs} of results){
     assert.equal(r.status,job.fail?'unconfirmed':'completed');
     if(!job.fail){assert.equal(r.requestId,job.id);assert.equal(r.answer,job.task);}else assert.equal(r.answer,undefined);
     rows.push({requestId:job.id,status:r.status,wallMs,expectedFailure:job.fail});
    }
    if(i===0){
     duplicateRejected=(await submitServiceTask({port,task:'duplicate',requestId:jobs[0].id,timeoutMs:2000},{signal:controller.signal})).status==='busy';
     assert.equal(duplicateRejected,true);
    }
    if(i+PLAN.clients<jobs.length){
     const r=await controlManagedService({action:'status',port,timeoutMs:1000},{signal:controller.signal});
     assert.equal(r.status,'completed');assert.equal(r.accepted,i+PLAN.clients);assert.equal(r.completed,rows.filter(x=>x.status==='completed').length);
    }
   }
   terminal=await serving;stopNeeded=false;
   assert.equal(terminal.reason,'job-limit');assert.equal(terminal.accepted,16);
   assert.equal(terminal.completed,rows.filter(x=>x.status==='completed').length);
   assert.equal(terminal.status,g%4===0?'partial':'completed');
   assert.equal(calls,16);assert.equal(peak,1);assert.equal(await confirmLoopbackClosed(port),true);
   assert.equal(new Set(terminal.rows.map(x=>x.requestId)).size,16);
   generations.push({generation:g+1,status:terminal.status,calls,completed:terminal.completed,expectedFailures:16-terminal.completed,peak,duplicateRejected,unauthorizedRejected,portClosed:true,rows});
   if((g+1)%8===0)console.log(JSON.stringify({generations:g+1,attempted:(g+1)*16,completed:generations.reduce((n,x)=>n+x.completed,0)}));
  }finally{if(stopNeeded){controller.abort();try{await serving;}catch{}}}
 }
 assert.equal(generations.length,PLAN.generations);
 assert.equal(generations.reduce((n,x)=>n+x.expectedFailures,0),PLAN.expectedFailures);
}catch(e){failure=e instanceof Error?e.message:'Unknown failure';process.exitCode=1;controller.abort();}
finally{
 clearTimeout(timeout);process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
 if(previous===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=previous;
 const rows=generations.flatMap(g=>g.rows),evidence={schemaVersion:1,...PLAN,status:failure?'failed':'completed',failure,wallMs:Math.round(performance.now()-start),attempted:rows.length,completed:rows.filter(r=>r.status==='completed').length,observedExpectedFailures:rows.filter(r=>r.expectedFailure&&r.status==='unconfirmed').length,p50Ms:quantile(rows.map(r=>r.wallMs),.5),p95Ms:quantile(rows.map(r=>r.wallMs),.95),memoryBefore:before,memoryAfter:process.memoryUsage(),generations};
 writeFileSync(join(dir,'result.json'),JSON.stringify(evidence,null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify({...evidence,generations:generations.length,evidenceDir:dir}));
}
