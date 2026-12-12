/** Explicit, bounded live local service drill. No answer or token persistence. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,mkdtempSync,openSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseSupervisedManagedService,runSupervisedManagedService} from '../dist/application/supervised-managed-service.js';
import {controlManagedService,submitServiceTask} from '../dist/infrastructure/managed-service-queue.js';
import {inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
export async function runManagedServiceSoak(file,{execute=false,signal,log=console.log,evidenceParent=tmpdir(),onQueue=()=>{},onOwnedProcess}={}){
assert.ok(isAbsolute(file),'Absolute manifest required');
const raw=JSON.parse(readBoundedRegularFile(file,128*1024).text),p=parseSupervisedManagedService(raw),service=p.p.service,launch=p.p.launches[0];
assert.ok(p.maxStarts===1&&p.p.launches.length===1&&p.p.experts.length===1&&p.p.chair===p.p.experts[0].profileId&&service.maxJobs===12&&service.idleMs>=15000&&service.jobTimeoutMs>=15000&&p.deadlineMs>=120000);
const plan={mode:'bounded-live-service-idle-resume',jobs:12,gapMs:5000,qualification:'operational-smoke-not-long-duration',automaticReplay:false,profile:launch.profileId};
if(!execute){const result={...plan,status:'planned',execution:false};log(JSON.stringify(result));return result;}
assert.ok(!signal?.aborted,'Cancelled before service start');
const dir=mkdtempSync(join(evidenceParent,'consilium-service-soak-'));
log('EVIDENCE_DIR='+dir);
const ctl=new AbortController(),cancel=()=>ctl.abort(),started=performance.now(),previous=process.env.CONSILIUM_SERVICE_TOKEN,key=randomBytes(32).toString('hex');
process.env.CONSILIUM_SERVICE_TOKEN=key;
signal?.addEventListener('abort',cancel,{once:true});
if(signal?.aborted)cancel();
const rows=[];let terminal,failure,duplicate,unauthorized,done=false;
const run=runSupervisedManagedService(raw,{signal:ctl.signal,onOwnedProcess}).then(r=>{terminal=r;done=true;return r;},e=>{done=true;throw e;});
void run.catch(()=>{});
const status=()=>controlManagedService({port:service.port,action:'status',timeoutMs:1000},{signal:ctl.signal});
try{
 let ready=false;
 while(!done&&!ctl.signal.aborted&&performance.now()-started<75000){
  const r=await status();if(r.status==='completed'&&r.state==='serving'&&r.accepted===0){await onQueue(r);ready=true;break;}await delay(400,undefined,{signal:ctl.signal});
 }
 assert.ok(ready,'Service not ready');
 process.env.CONSILIUM_SERVICE_TOKEN=randomBytes(32).toString('hex');
 try{unauthorized=(await submitServiceTask({port:service.port,task:'Unauthorized synthetic task',timeoutMs:2000},{signal:ctl.signal})).status;}
 finally{process.env.CONSILIUM_SERVICE_TOKEN=key;}
 assert.equal(unauthorized,'unauthorized');
 for(let i=0;i<12;i++){
  const requestId=randomUUID(),t=performance.now(),answer=await submitServiceTask({port:service.port,task:'Compute '+(i+1)+' + 2. Give a concise answer.',requestId,timeoutMs:service.jobTimeoutMs+5000},{signal:ctl.signal});
  rows.push({index:i+1,requestId,status:answer.status,wallMs:Math.round(performance.now()-t),answerPresent:typeof answer.answer==='string'&&!!answer.answer.trim()});
  log(JSON.stringify(rows.at(-1)));
  assert.equal(answer.status,'completed');assert.equal(answer.requestId,requestId);assert.ok(rows.at(-1).answerPresent);
  if(i===0){duplicate=(await submitServiceTask({port:service.port,task:'Duplicate synthetic task',requestId,timeoutMs:2000},{signal:ctl.signal})).status;assert.equal(duplicate,'busy');}
  if(i<11){const s=await status();assert.equal(s.status,'completed');assert.equal(s.accepted,i+1);assert.equal(s.completed,i+1);await onQueue(s);await delay(5000,undefined,{signal:ctl.signal});}
 }
 terminal=await run;
 assert.equal(terminal.status,'completed');assert.equal(terminal.reason,'job-limit');assert.equal(terminal.starts,1);assert.equal(terminal.restarts,0);
 const a=terminal.attempts[0];assert.equal(a.cleanupVerified,true);assert.equal(a.accepted,12);assert.equal(a.completed,12);
 const base=join(launch.leaseDir,'managed-council-'+a.runId+'.json'),events=readBoundedRegularFile(base+'.events',8192).text.trim().split('\n').map(s=>JSON.parse(s));
 assert.equal(events.filter(x=>x.kind==='server-start').length,1);assert.equal(events.filter(x=>x.kind==='worker-start').length,12);
 assert.equal(inspectDeviceLease(launch.leaseDir,launch.deviceId).status,'missing');
 assert.ok((await Promise.all([service.port,launch.port].map(confirmLoopbackClosed))).every(Boolean));
}catch(e){failure=e instanceof Error?e.message:'Unknown failure';ctl.abort();try{terminal=await run;}catch{}}
finally{
 signal?.removeEventListener('abort',cancel);
 if(previous===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=previous;
 const evidence={...plan,status:failure?'failed':'completed',failure,elapsedMs:Math.round(performance.now()-started),rows,duplicate,unauthorized,terminal};
 const fd=openSync(join(dir,'result.json'),'wx',0o600);
 try{writeFileSync(fd,JSON.stringify(evidence,null,2));fsyncSync(fd);}finally{closeSync(fd);}
 const summary={evidenceDir:dir,status:evidence.status,failure,elapsedMs:evidence.elapsedMs,completed:rows.filter(r=>r.status==='completed').length,duplicate,unauthorized,terminal};
 log(JSON.stringify(summary));
 return summary;
}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [file,...flags]=process.argv.slice(2),execute=flags.length===1&&flags[0]==='--execute';
 if(!file||!isAbsolute(file)||(flags.length&&!execute))throw Error('Usage: node scripts/soak-managed-service.mjs <absolute-manifest> [--execute]');
 const ctl=new AbortController(),cancel=()=>ctl.abort();
 process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 try{const result=await runManagedServiceSoak(file,{execute,signal:ctl.signal});if(result.status==='failed')process.exitCode=1;}
 finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
