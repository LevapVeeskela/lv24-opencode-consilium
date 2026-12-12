/** Operator-gated multi-generation W39 runner. Dry-run is verification only. */
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,openSync,writeFileSync} from 'node:fs';
import {cpus,freemem} from 'node:os';
import {dirname,isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {verifyPreparedEnduranceCampaign} from './prepare-w39-endurance.mjs';
import {readEndurancePlan,readEvidence} from './verify-w39-endurance.mjs';
import {openEnduranceJournal} from './w39-campaign-journal.mjs';
import {runW39Campaign,w39ObservationTimeoutMs,w39TelemetryVersion,createW39ProcessSampler} from './w39-campaign-runner.mjs';
import {runManagedServiceSoak} from './soak-managed-service.mjs';
import {observeProcessRssAsync} from '../dist/infrastructure/managed-process-identity.js';

const exec=promisify(execFile);
const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const cpu=()=>cpus().reduce((a,c)=>({idle:a.idle+c.times.idle,total:a.total+Object.values(c.times).reduce((x,y)=>x+y,0)}),{idle:0,total:0});
export function parseW39GpuSample(stdout){
 // Exactly one GPU row; unsupported fields and multiple devices are ambiguous.
 const match=/^[ \t]*(\d+)[ \t]*,[ \t]*(\d+)[ \t]*,[ \t]*(\d+)[ \t]*(?:\r?\n)?$/.exec(stdout);
 if(!match||match[0].length!==stdout.length)return null;
 const [vramFreeMiB,gpuTempC,gpuUtilPercent]=match.slice(1).map(Number);
 if(!Number.isSafeInteger(vramFreeMiB)||vramFreeMiB>1048576||gpuTempC>150||gpuUtilPercent>100)return null;
 return {vramFreeMiB,gpuTempC,gpuUtilPercent};
}
export async function observeW39Host(){
 const before=cpu();
 const [gpu]=await Promise.all([exec('nvidia-smi',['--query-gpu=memory.free,temperature.gpu,utilization.gpu','--format=csv,noheader,nounits'],
  {timeout:w39ObservationTimeoutMs,maxBuffer:8192,windowsHide:true,encoding:'utf8'}),delay(250)]);
 const after=cpu(),total=after.total-before.total,idle=after.idle-before.idle;
 // No guessing which accelerator is bound to a logical device on a multi-GPU host.
 const sample=parseW39GpuSample(gpu.stdout);
 if(!sample||total<=0||idle<0||idle>total)return null;
 return {ramFreeMiB:Math.floor(freemem()/1048576),...sample,
  hostCpuPercent:100*(1-idle/total),coordinatorRssBytes:process.memoryUsage.rss()};
}

export async function executeW39(dir,pin,{execute=false,historyReconciled=false,resourceApproved=false,signal}={}){
 assert.ok(isAbsolute(dir),'Absolute campaign directory required');
 const {plan}=readEndurancePlan(dir,pin);
 if(!execute)return verifyPreparedEnduranceCampaign(dir,pin);
 assert.ok(historyReconciled&&resourceApproved,'Explicit operator history reconciliation and resource approval required');
 assert.equal(plan.telemetryVersion,w39TelemetryVersion,'Prepare a new telemetry-bound campaign');
 const name=(index,suffix)=>join(dir,'generation-'+String(index).padStart(3,'0')+suffix);
 const opened=new Set();
 const record=(index,value)=>{
  const path=name(index,'.telemetry.jsonl'),line=JSON.stringify(value)+'\n';
  const fd=openSync(path,opened.has(index)?'a':'wx',0o600);
  opened.add(index);
  try{writeFileSync(fd,line);fsyncSync(fd);}finally{closeSync(fd);}
 };
 return runW39Campaign({plan,signal,verify:()=>verifyPreparedEnduranceCampaign(dir,pin),
  openJournal:()=>openEnduranceJournal(dir,pin),observe:observeW39Host,
  recordObservation:row=>record(row.generation,{kind:'host',...row}),
  drill:async({generation,signal,append})=>{
   assert.equal(sha(readEvidence(plan.manifest,128*1024)),plan.manifestSha256,'Frozen manifest changed');
   const sampler=createW39ProcessSampler(observeProcessRssAsync);
   let summary;
   try{
    summary=await runManagedServiceSoak(plan.manifest,{execute:true,signal,evidenceParent:dirname(dir),onOwnedProcess:sampler.track,
     log:line=>append(line+'\n'),onQueue:row=>record(generation,{kind:'queue',accepted:row.accepted,
      completed:row.completed,queued:row.queued,active:row.active,closing:row.closing})});
   }finally{
    record(generation,{kind:'process-memory',processes:await sampler.finish()});
   }
   assert.equal(summary.status,'completed','Service drill unconfirmed');
   const evidence=join(summary.evidenceDir,'result.json'),text=readEvidence(evidence),result=parseStrictJson(text);
   const latencyMs=result.rows.map(row=>row.wallMs);
   record(generation,{kind:'throughput',completedJobs:12,elapsedMs:result.elapsedMs,
    jobsPerSecond:12000/result.elapsedMs,latencyMs});
   const runId=summary.terminal.attempts[0].runId;
   const terminalPath=join(plan.leaseDir,'managed-council-'+runId+'.json.result');
   return {generation,runId,jobs:12,cleanupVerified:true,terminalSha256:sha(readEvidence(terminalPath,131072)),
    elapsedSeconds:result.elapsedMs/1000,evidence,evidenceSha256:sha(text),logSha256:sha(readEvidence(name(generation,'.log')))};
  },
  finalizeReceipt:(receipt,index)=>({...receipt,telemetrySha256:sha(readEvidence(name(index,'.telemetry.jsonl')))})});
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [dir,pin,...flags]=process.argv.slice(2);
 const execute=flags.length===3&&new Set(flags).size===3&&['--execute','--history-reconciled','--resource-approved'].every(x=>flags.includes(x));
 assert.ok(flags.length===0||execute,'Usage: run-w39-endurance.mjs <absolute-dir> <pin> [--execute --history-reconciled --resource-approved]');
 const ctl=new AbortController(),cancel=()=>ctl.abort();
 process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 try{
  const result=await executeW39(dir,pin,{execute,historyReconciled:execute,resourceApproved:execute,signal:ctl.signal});
  console.log(JSON.stringify(result,null,2));if(result.status==='failed')process.exitCode=1;
 }finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
