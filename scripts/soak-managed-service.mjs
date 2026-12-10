/** Explicit, bounded live local service drill. No answer or token persistence. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseSupervisedManagedService,runSupervisedManagedService} from '../dist/application/supervised-managed-service.js';
import {controlManagedService,submitServiceTask} from '../dist/infrastructure/managed-service-queue.js';
import {inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
const [file,...flags]=process.argv.slice(2),execute=flags.length===1&&flags[0]==='--execute';
if(!file||!isAbsolute(file)||(flags.length&&!execute))throw Error('Usage: node scripts/soak-managed-service.mjs <absolute-manifest> [--execute]');
const raw=JSON.parse(readBoundedRegularFile(file,128*1024).text),p=parseSupervisedManagedService(raw),service=p.p.service,launch=p.p.launches[0];
assert.ok(p.maxStarts===1&&p.p.launches.length===1&&p.p.experts.length===1&&p.p.chair===p.p.experts[0].profileId&&service.maxJobs===12&&service.idleMs>=15000&&service.jobTimeoutMs>=15000&&p.deadlineMs>=120000);
const plan={mode:'bounded-live-service-idle-resume',jobs:12,gapMs:5000,qualification:'operational-smoke-not-long-duration',automaticReplay:false,profile:launch.profileId};
if(!execute){console.log(JSON.stringify({...plan,status:'planned',execution:false}));process.exit(0);}
const dir=mkdtempSync(join(tmpdir(),'consilium-service-soak-'));
console.log('EVIDENCE_DIR='+dir);
const ctl=new AbortController(),cancel=()=>ctl.abort(),started=performance.now(),previous=process.env.CONSILIUM_SERVICE_TOKEN,key=randomBytes(32).toString('hex');
process.env.CONSILIUM_SERVICE_TOKEN=key;
process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
const rows=[];let terminal,failure,duplicate,unauthorized,done=false;
const run=runSupervisedManagedService(raw,{signal:ctl.signal}).then(r=>{terminal=r;done=true;return r;},e=>{done=true;throw e;});
const status=()=>controlManagedService({port:service.port,action:'status',timeoutMs:1000},{signal:ctl.signal});
try{
 let ready=false;
 while(!done&&!ctl.signal.aborted&&performance.now()-started<75000){
  const r=await status();if(r.status==='completed'&&r.state==='serving'&&r.accepted===0){ready=true;break;}await delay(400,undefined,{signal:ctl.signal});
 }
 assert.ok(ready,'Service not ready');
 process.env.CONSILIUM_SERVICE_TOKEN=randomBytes(32).toString('hex');
 try{unauthorized=(await submitServiceTask({port:service.port,task:'Unauthorized synthetic task',timeoutMs:2000},{signal:ctl.signal})).status;}
 finally{process.env.CONSILIUM_SERVICE_TOKEN=key;}
 assert.equal(unauthorized,'unauthorized');
 for(let i=0;i<12;i++){
  const requestId=randomUUID(),t=performance.now(),answer=await submitServiceTask({port:service.port,task:'Compute '+(i+1)+' + 2. Give a concise answer.',requestId,timeoutMs:service.jobTimeoutMs+5000},{signal:ctl.signal});
  rows.push({index:i+1,requestId,status:answer.status,wallMs:Math.round(performance.now()-t),answerPresent:typeof answer.answer==='string'&&!!answer.answer.trim()});
  console.log(JSON.stringify(rows.at(-1)));
  assert.equal(answer.status,'completed');assert.equal(answer.requestId,requestId);assert.ok(rows.at(-1).answerPresent);
  if(i===0){duplicate=(await submitServiceTask({port:service.port,task:'Duplicate synthetic task',requestId,timeoutMs:2000},{signal:ctl.signal})).status;assert.equal(duplicate,'busy');}
  if(i<11){const s=await status();assert.equal(s.status,'completed');assert.equal(s.accepted,i+1);assert.equal(s.completed,i+1);await delay(5000,undefined,{signal:ctl.signal});}
 }
 terminal=await run;
 assert.equal(terminal.status,'completed');assert.equal(terminal.reason,'job-limit');assert.equal(terminal.starts,1);assert.equal(terminal.restarts,0);
 const a=terminal.attempts[0];assert.equal(a.cleanupVerified,true);assert.equal(a.accepted,12);assert.equal(a.completed,12);
 const base=join(launch.leaseDir,'managed-council-'+a.runId+'.json'),events=readBoundedRegularFile(base+'.events',8192).text.trim().split('\n').map(s=>JSON.parse(s));
 assert.equal(events.filter(x=>x.kind==='server-start').length,1);assert.equal(events.filter(x=>x.kind==='worker-start').length,12);
 assert.equal(inspectDeviceLease(launch.leaseDir,launch.deviceId).status,'missing');
 assert.ok((await Promise.all([service.port,launch.port].map(confirmLoopbackClosed))).every(Boolean));
}catch(e){failure=e instanceof Error?e.message:'Unknown failure';process.exitCode=1;ctl.abort();try{terminal=await run;}catch{}}
finally{
 process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
 if(previous===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=previous;
 const evidence={...plan,status:failure?'failed':'completed',failure,elapsedMs:Math.round(performance.now()-started),rows,duplicate,unauthorized,terminal};
 writeFileSync(join(dir,'result.json'),JSON.stringify(evidence,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify({evidenceDir:dir,status:evidence.status,failure,elapsedMs:evidence.elapsedMs,completed:rows.filter(r=>r.status==='completed').length,duplicate,unauthorized,terminal}));
}
