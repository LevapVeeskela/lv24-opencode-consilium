// Read-only verifier for a bounded multi-generation live service campaign.
// Checks recorded bytes and correlation, not live execution attestation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync,lstatSync,fstatSync,readSync,closeSync,constants} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCheckedFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {inspectServiceRequest} from '../dist/infrastructure/managed-service-ledger.js';
import {managedCouncilIdentity,parseManagedCouncil} from '../dist/infrastructure/managed-council.js';
import {checkW39Telemetry,w39SampleGapWithinBudget,hasW39Cadence,hasW39GpuUtil,w39ProcessSampleLimit} from './w39-campaign-runner.mjs';

const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const int=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
const num=(x,a,b)=>typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b;
// Preserve the exact UTF-8 bytes (including any BOM) for digest checks.
export function readEvidence(p,max=1024*1024){
 const {fd,stat}=openCheckedFile(p,constants.O_RDONLY,max);
 const same=x=>x.isFile()&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>x[k]===stat[k]);
 try{
  const bytes=Buffer.alloc(Number(stat.size)+1);let n=0;
  while(n<bytes.length){const got=readSync(fd,bytes,n,bytes.length-n,null);if(!got)break;n+=got;}
  assert.ok(n===Number(stat.size)&&same(fstatSync(fd,{bigint:true}))&&same(lstatSync(p,{bigint:true})),'Evidence file changed');
  return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
 }finally{closeSync(fd);}
}
const read=readEvidence;
const json=(p,max)=>parseStrictJson(read(p,max));
const exists=p=>{try{lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
const lines=s=>s.split(/\r?\n/).filter(x=>x.length);
const quantile=(xs,q)=>xs.length?[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*q)-1]:null;
function containedPath(root,p){
 assert.ok(typeof p==='string'&&isAbsolute(p),'Absolute evidence path required');
 const rel=relative(resolve(root),resolve(p));
 assert.ok(rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel),'Evidence path outside campaign parent');
 return resolve(p);
}
function evidenceLocation(dir,plan,copyOf){
 if(copyOf===undefined)return {originalDir:dir,manifest:plan.manifest,leaseDir:plan.leaseDir,serviceReceipt:path=>path};
 assert.ok(isAbsolute(copyOf)&&resolve(copyOf)!==resolve(dir),'Expected a distinct absolute original campaign directory');
 const archiveDirectory=(parent,name)=>{
  const path=join(parent,name);
  assert.ok(lstatSync(path).isDirectory(),'Historical evidence directory must be a real directory');
  return path;
 };
 const archive=archiveDirectory(dir,'historical-evidence');
 const soaks=archiveDirectory(archive,'soaks');
 const originalDir=resolve(copyOf);
 return {originalDir,manifest:join(archive,'manifest.json'),leaseDir:archiveDirectory(archive,'leases'),
  serviceReceipt(recorded){
   const folder=relative(dirname(originalDir),dirname(recorded));
   assert.ok(folder,'Historical service receipt must be in a separate directory');
   return join(folder.split(sep).reduce(archiveDirectory,soaks),'result.json');
  }};
}
function summarizeCoordinatorRss(startBytes,peakBytes,endBytes){
 return {startBytes,peakBytes,endBytes,peakGrowthBytes:peakBytes-startBytes,retainedGrowthBytes:endBytes-startBytes};
}
function summarizeFreeMemory(startMiB,minMiB,endMiB){
 return {startMiB,minMiB,endMiB,peakConsumptionDeltaMiB:startMiB-minMiB,endConsumptionDeltaMiB:startMiB-endMiB};
}
function summarizeHostResources(samples,version){
 const memory=key=>summarizeFreeMemory(samples[0][key],Math.min(...samples.map(s=>s[key])),samples.at(-1)[key]);
 return {ramFree:memory('ramFreeMiB'),vramFree:memory('vramFreeMiB'),
  peakHostCpuPercent:Math.max(...samples.map(s=>s.hostCpuPercent)),peakGpuTempC:Math.max(...samples.map(s=>s.gpuTempC)),
  ...(hasW39GpuUtil(version)?{peakGpuUtilPercent:Math.max(...samples.map(s=>s.gpuUtilPercent))}:{})};
}
function combineHostResources(generations,version){
 if(!generations.length)return null;
 const memory=key=>summarizeFreeMemory(generations[0][key].startMiB,Math.min(...generations.map(s=>s[key].minMiB)),generations.at(-1)[key].endMiB);
 return {ramFree:memory('ramFree'),vramFree:memory('vramFree'),
  peakHostCpuPercent:Math.max(...generations.map(s=>s.peakHostCpuPercent)),peakGpuTempC:Math.max(...generations.map(s=>s.peakGpuTempC)),
  ...(hasW39GpuUtil(version)?{peakGpuUtilPercent:Math.max(...generations.map(s=>s.peakGpuUtilPercent))}:{})};
}
const exactKeys=(row,keys)=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const processFields=['runId','role','wrapperPid','profileId','requestId','target'];
const rssIdentity=value=>typeof value==='string'&&/^(?:win32:\d{17,19}|linux:[a-f0-9-]{36}:\d+)$/.test(value);
function combineProcessMemory(processes){
 const summarize=role=>{
  const rows=processes.filter(p=>p.role===role),measured=rows.filter(p=>p.rss!==null);
  return {expected:rows.length,measured:measured.length,unmeasured:rows.length-measured.length,
   unavailableSamples:rows.reduce((n,p)=>n+p.unavailableSamples,0),
   peakRssBytes:measured.length?Math.max(...measured.map(p=>p.rss.peakBytes)):null};
 };
 const model=summarize('model'),worker=summarize('worker');
 return {complete:processes.length>0&&model.unmeasured===0&&worker.unmeasured===0,model,worker};
}
/** Descriptive trend of sampled peaks from separate generations, not a leak test.
 * Only a generation with measurements for every process of a role contributes. */
export function summarizeW39PeakTrend(generations,role){
 const points=generations.map(row=>{
  const resource=row.processMemory[role];
  return {generation:row.generation,peakRssBytes:resource.expected>0&&resource.unmeasured===0?resource.peakRssBytes:null};
 });
 const measured=points.filter(p=>p.peakRssBytes!==null),n=measured.length;
 let slope=null;
 if(n>=2){
  const meanX=measured.reduce((sum,p)=>sum+p.generation,0)/n,meanY=measured.reduce((sum,p)=>sum+p.peakRssBytes,0)/n;
  const denominator=measured.reduce((sum,p)=>sum+(p.generation-meanX)**2,0);
  if(denominator>0)slope=Math.round(measured.reduce((sum,p)=>sum+(p.generation-meanX)*(p.peakRssBytes-meanY),0)/denominator);
 }
 return {points,measuredGenerations:n,missingGenerations:points.length-n,
  deltaBytes:n>=2?measured.at(-1).peakRssBytes-measured[0].peakRssBytes:null,slopeBytesPerGeneration:slope};
}
function verifyProcessMemory(row,receipt,terminal,events,result){
 assert.ok(exactKeys(row,['kind','processes'])&&Array.isArray(row.processes)&&row.processes.length===13,'Missing process memory records');
 assert.ok(Array.isArray(terminal.processTargets)&&terminal.processTargets.length===13,'Missing durable process targets');
 const seen=new Set();
 const processes=row.processes.map((p,i)=>{
  assert.ok(exactKeys(p,[...processFields,'samples']),'Invalid process memory record');
  const event=events[i],role=i===0?'model':'worker';
  assert.equal(p.runId,receipt.runId,'Process run mismatch');assert.equal(p.role,role);
  assert.equal(p.wrapperPid,event.pid,'Process wrapper mismatch');
  assert.equal(p.profileId,i===0?event.profileId:null);assert.equal(p.requestId,i===0?null:result.rows[i-1].requestId);
  const {samples,...source}=p;
  assert.deepEqual(source,terminal.processTargets[i],'Durable process target mismatch');
  assert.ok(Array.isArray(samples)&&samples.length<=w39ProcessSampleLimit,'Invalid process samples');
  if(p.target===null)assert.equal(samples.length,0,'Samples without a target');
  else{
   assert.ok(exactKeys(p.target,['pid','identity'])&&int(p.target.pid,1,2147483647)&&p.target.pid!==p.wrapperPid&&rssIdentity(p.target.identity),'Invalid process target identity');
   const key=p.target.pid+'|'+p.target.identity;
   assert.ok(!seen.has(key),'Repeated process identity');seen.add(key);
  }
  let previous=-1;const values=[];let unavailableSamples=0;
  for(const sample of samples){
   assert.ok(int(sample?.elapsedMs,0,result.elapsedMs+5000)&&sample.elapsedMs>=previous,'Invalid process observation time');
   previous=sample.elapsedMs;
   if(sample.status==='observed'){
    assert.ok(exactKeys(sample,['elapsedMs','status','rssBytes'])&&int(sample.rssBytes,1,Number.MAX_SAFE_INTEGER),'Invalid process RSS');
    values.push(sample.rssBytes);
   }else{
    assert.ok(exactKeys(sample,['elapsedMs','status'])&&sample.status==='unavailable','Unconfirmed process identity or invalid observation');
    unavailableSamples++;
   }
  }
  return {...source,observedSamples:values.length,unavailableSamples,rss:values.length?summarizeCoordinatorRss(values[0],Math.max(...values),values.at(-1)):null};
 });
 return {...combineProcessMemory(processes),processes};
}
function verifyTelemetry(dir,receipt,p,result,terminal,events){
 assert.ok(hash(receipt.telemetrySha256),'Telemetry digest required');
 const text=read(join(dir,'generation-'+String(receipt.generation).padStart(3,'0')+'.telemetry.jsonl'));
 assert.equal(sha(text),receipt.telemetrySha256,'Telemetry digest mismatch');
 assert.ok(text.endsWith('\n'),'Unfinished telemetry record');
 const rows=text.slice(0,-1).split('\n').map(parseStrictJson);
 assert.ok(rows.every(row=>['host','queue','throughput',...(p.telemetryVersion===4?['process-memory']:[])].includes(row.kind)),'Unknown telemetry row');
 const processRows=rows.filter(row=>row.kind==='process-memory');
 if(p.telemetryVersion===4)assert.equal(processRows.length,1,'Expected one process memory envelope');
 const hosts=rows.filter(row=>row.kind==='host'),queues=rows.filter(row=>row.kind==='queue'),throughputs=rows.filter(row=>row.kind==='throughput');
 assert.ok(hosts.length>=3&&rows[0]===hosts[0]&&rows.at(-1)===hosts.at(-1),'Missing host telemetry envelope');
 const verifyCadence=hasW39Cadence(p.telemetryVersion);
 let maxGapMs=0;
 for(const [i,row] of hosts.entries()){
  assert.equal(row.generation,receipt.generation);
  assert.equal(row.phase,i===0?'preflight':i===hosts.length-1?'terminal':'running');
  assert.equal(row.reason,null);assert.equal(checkW39Telemetry(row.sample,p.limits,p.telemetryVersion),null,'Invalid host telemetry sample');
  assert.ok(num(row.elapsedSeconds,0,p.targetSeconds+300)&&(!i||row.elapsedSeconds>=hosts[i-1].elapsedSeconds),'Invalid telemetry time');
  if(verifyCadence&&i){
   const previous=hosts[i-1].elapsedSeconds;
   assert.ok(w39SampleGapWithinBudget(previous,row.elapsedSeconds,p.limits),'Host telemetry gap exceeds polling budget');
   maxGapMs=Math.max(maxGapMs,(row.elapsedSeconds-previous)*1000);
  }
 }
 assert.equal(queues.length,12);
 for(const [i,row] of queues.entries()){
  assert.equal(row.accepted,i);assert.equal(row.completed,i);
  assert.equal(row.queued,0);assert.equal(row.active,false);assert.equal(row.closing,false);
 }
 assert.equal(throughputs.length,1);
 const throughput=throughputs[0];
 assert.equal(throughput.completedJobs,12);assert.equal(throughput.elapsedMs,result.elapsedMs);
 assert.equal(throughput.jobsPerSecond,12000/result.elapsedMs);
 assert.deepEqual(throughput.latencyMs,result.rows.map(row=>row.wallMs));
 if(!verifyCadence)return undefined;
 const startSeconds=hosts[0].elapsedSeconds,endSeconds=hosts.at(-1).elapsedSeconds;
 const spanMs=(endSeconds-startSeconds)*1000;
 assert.ok(spanMs+1>=result.elapsedMs,'Host telemetry does not cover the drill duration');
 const rss=hosts.map(row=>row.sample.coordinatorRssBytes);
 return {generation:receipt.generation,startSeconds,endSeconds,samples:hosts.length,maxGapMs:Math.round(maxGapMs),
  coordinatorRss:summarizeCoordinatorRss(rss[0],Math.max(...rss),rss.at(-1)),
  hostResources:summarizeHostResources(hosts.map(row=>row.sample),p.telemetryVersion),
  ...(p.telemetryVersion===4?{processMemory:verifyProcessMemory(processRows[0],receipt,terminal,events,result)}:{})};
}
function appendTelemetry(telemetry,observation){
 if(!observation)return;
 const previous=telemetry.at(-1);
 if(previous)assert.ok(observation.startSeconds>=previous.endSeconds,'Host telemetry overlaps the previous generation');
 telemetry.push(observation);
}
function verifyGeneration(dir,receipt,index,{plan:p,manifest,profile,service,location},runs,ids,latencies,requests){
 assert.equal(receipt.generation,index);
 assert.ok(uuid(receipt.runId)&&!runs.has(receipt.runId),'Repeated or invalid run ID');
 assert.equal(receipt.jobs,12);assert.equal(receipt.cleanupVerified,true);
 assert.ok(num(receipt.elapsedSeconds,55,300),'Generation duration outside declared service bounds');
 assert.ok(hash(receipt.evidenceSha256)&&hash(receipt.logSha256));
 const recordedEvidence=containedPath(dirname(location.originalDir),receipt.evidence);
 assert.ok(basename(recordedEvidence)==='result.json'&&basename(dirname(recordedEvidence)).startsWith('consilium-service-soak-'),'Unexpected service evidence path');
 const evidence=read(location.serviceReceipt(recordedEvidence)),log=read(join(dir,'generation-'+String(index).padStart(3,'0')+'.log'));
 assert.equal(sha(evidence),receipt.evidenceSha256,'Service receipt digest mismatch');
 assert.equal(sha(log),receipt.logSha256,'Generation log digest mismatch');
 const r=parseStrictJson(evidence);
 assert.equal(r.mode,'bounded-live-service-idle-resume');
 assert.equal(r.qualification,'operational-smoke-not-long-duration');
 assert.equal(r.profile,profile.profileId);assert.equal(r.jobs,12);assert.equal(r.gapMs,5000);
 assert.equal(r.status,'completed');assert.equal(r.automaticReplay,false);
 assert.equal(r.duplicate,'busy');assert.equal(r.unauthorized,'unauthorized');
 assert.ok(int(r.elapsedMs,55000,300000)&&r.elapsedMs<=receipt.elapsedSeconds*1000+1,'Invalid service duration');
 assert.ok(Array.isArray(r.rows)&&r.rows.length===12);
 const t=r.terminal;
 assert.equal(t.schemaVersion,1);assert.equal(t.automaticReplay,false);assert.equal(t.maxStarts,1);
 assert.equal(t.status,'completed');assert.equal(t.reason,'job-limit');
 assert.equal(t.execution,true);assert.equal(t.executionUnknown,false);
 assert.equal(t.starts,1);assert.equal(t.restarts,0);
 assert.ok(Array.isArray(t.attempts)&&t.attempts.length===1);
 const a=t.attempts[0];
 assert.equal(a.runId,receipt.runId);assert.equal(a.status,'completed');assert.equal(a.execution,true);
 assert.equal(a.cleanupVerified,true);assert.equal(a.accepted,12);assert.equal(a.completed,12);assert.equal(a.reason,'job-limit');
 for(const [i,row] of r.rows.entries()){
  assert.equal(row.index,i+1);assert.equal(row.status,'completed');assert.equal(row.answerPresent,true);
  assert.ok(uuid(row.requestId)&&!ids.has(row.requestId),'Repeated or invalid request ID');
  assert.ok(int(row.wallMs,0,service.jobTimeoutMs+5000));
  ids.add(row.requestId);latencies.push(row.wallMs);
 }
 const output=lines(log);
 assert.equal(output.length,14,'Unexpected generation log shape');
 assert.equal(resolve(output[0].slice('EVIDENCE_DIR='.length)),dirname(recordedEvidence));
 assert.ok(output[0].startsWith('EVIDENCE_DIR='));
 assert.deepEqual(output.slice(1,13).map(parseStrictJson),r.rows,'Logged requests differ from receipt');
 const tail=parseStrictJson(output[13]);
 assert.equal(resolve(tail.evidenceDir),dirname(recordedEvidence));
 assert.equal(tail.status,'completed');assert.equal(tail.completed,12);assert.equal(tail.elapsedMs,r.elapsedMs);
 assert.equal(tail.duplicate,r.duplicate);assert.equal(tail.unauthorized,r.unauthorized);assert.deepEqual(tail.terminal,t);
 // Verify historical journal, never infer current lease ownership from it.
 const journal=join(location.leaseDir,'managed-council-'+receipt.runId+'.json');
 const j=json(journal,8192),terminalText=read(journal+'.result',131072),terminal=parseStrictJson(terminalText);
 if(p.telemetryVersion===4)assert.equal(sha(terminalText),receipt.terminalSha256,'Durable terminal receipt digest mismatch');
 assert.equal(j.schemaVersion,1);assert.equal(terminal.schemaVersion,1);
 assert.equal(j.runId,receipt.runId);assert.equal(terminal.runId,receipt.runId);
 assert.ok(uuid(j.leaseId));assert.equal(terminal.leaseId,j.leaseId);
 assert.equal(j.deviceId,p.deviceId);assert.equal(j.mode,'service');assert.equal(terminal.mode,'service');
 assert.deepEqual(j.profiles,[profile.profileId]);assert.deepEqual(terminal.profiles,j.profiles);
 assert.deepEqual(j.ports,[profile.port]);assert.equal(j.servicePort,service.port);
 for(const key of ['caseHash','configurationHash']){assert.ok(hash(j[key]));assert.equal(terminal[key],j[key]);}
 assert.equal(terminal.status,'completed');assert.equal(terminal.execution,true);
 assert.equal(terminal.ownedProcessesExited,true);assert.equal(terminal.portsClosed,true);
 assert.equal(terminal.leaseStatus,'released');assert.equal(terminal.serverLaunches,1);
 assert.ok(terminal.unexpectedServerExit!==true);
 const ts=terminal.service;
 assert.equal(ts.reason,'job-limit');assert.equal(ts.accepted,12);assert.equal(ts.completed,12);
 assert.ok(Array.isArray(ts.rows)&&ts.rows.length===12);
 assert.deepEqual(ts.rows.map(x=>[x.requestId,x.status]),r.rows.map(x=>[x.requestId,x.status]),'Durable request identity mismatch');
 const eventText=read(journal+'.events',8192);
 assert.ok(eventText.endsWith('\n'),'Unfinished launch event');
 const events=eventText.trimEnd().split(/\r?\n/).map(parseStrictJson);
 assert.equal(events.length,13);assert.equal(events[0].kind,'server-start');
 assert.equal(events[0].profileId,profile.profileId);
 assert.ok(events.slice(1).every(e=>e.kind==='worker-start'));
 assert.ok(events.every(e=>int(e.pid,1,2147483647)&&typeof e.at==='string'&&Number.isFinite(Date.parse(e.at))));
 assert.ok(events.every((e,i)=>i===0||Date.parse(e.at)>=Date.parse(events[i-1].at)),'Out of order launch event');
 const usesLedger=j.requestLedgerVersion!==undefined||terminal.requestLedgerVersion!==undefined||events.some(e=>e.requestId!==undefined);
 if(p.telemetryVersion===4)assert.ok(usesLedger,'Process telemetry requires the durable request ledger');
 if(usesLedger){
  assert.equal(j.requestLedgerVersion,1);assert.equal(terminal.requestLedgerVersion,1);
  const identity=managedCouncilIdentity(parseManagedCouncil(manifest.council));
  assert.equal(j.caseHash,identity.caseHash);assert.equal(j.configurationHash,identity.configurationHash);
  assert.deepEqual(events.slice(1).map(e=>e.requestId),r.rows.map(row=>row.requestId),'Worker request identity mismatch');
  for(const {requestId} of r.rows){
   assert.deepEqual(inspectServiceRequest(location.leaseDir,p.deviceId,requestId),{runId:j.runId,leaseId:j.leaseId,deviceId:j.deviceId,...identity,status:'completed'},'Request ledger mismatch');
  }
 }
 runs.add(receipt.runId);
 requests.push(...r.rows.map(({requestId})=>({requestId,generation:index,runId:j.runId,leaseId:j.leaseId,state:'qualified-in-prefix'})));
 return p.telemetryVersion===undefined?undefined:verifyTelemetry(dir,receipt,p,r,terminal,events);
}
export function readEndurancePlan(dir,expectedPlanSha256,copyOf){
 assert.ok(isAbsolute(dir)&&hash(expectedPlanSha256),'Absolute directory and externally retained plan digest required');
 if(copyOf!==undefined)assert.ok(lstatSync(dir).isDirectory(),'Historical campaign must be a real directory');
 const planText=read(join(dir,'plan.json'),32768);
 assert.equal(sha(planText),expectedPlanSha256,'Plan digest mismatch');
 const p=parseStrictJson(planText);
 assert.equal(p.schemaVersion,1);assert.ok(/^[a-f0-9]{40}$/.test(p.head));
 assert.ok(int(p.targetSeconds,60,86400)&&int(p.maxGenerations,1,120));
 assert.ok(p.stage===undefined||['smoke','load','endurance'].includes(p.stage),'Invalid campaign stage');
 assert.equal(p.jobsPerGeneration,12);assert.equal(p.maxJobs,p.maxGenerations*12);
 assert.equal(p.noRetry,true);assert.equal(p.releaseAuthorized,false);
 if(p.telemetryVersion!==undefined){
  assert.ok(p.telemetryVersion===1||hasW39Cadence(p.telemetryVersion),'Unsupported telemetry version');assert.ok(hash(p.campaignRunnerSha256));
  const l=p.limits;assert.ok(l&&int(l.pollIntervalMs,1000,30000)&&int(l.minRamFreeMiB,1,1048576)&&int(l.minVramFreeMiB,1,1048576)&&int(l.maxGpuTempC,1,100)&&int(l.maxHostCpuPercent,1,100),'Invalid telemetry limits');
 }
 assert.ok(hash(p.manifestSha256)&&hash(p.runnerSha256)&&isAbsolute(p.manifest)&&isAbsolute(p.leaseDir));
 assert.ok(typeof p.deviceId==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(p.deviceId));
 const location=evidenceLocation(dir,p,copyOf);
 const manifestText=read(location.manifest,128*1024);
 assert.equal(sha(manifestText),p.manifestSha256,'Service manifest digest mismatch');
 const m=parseStrictJson(manifestText),c=m.council,service=c.service;
 assert.equal(m.maxStarts,1);assert.equal(c.launches.length,1);assert.equal(c.experts.length,1);
 const profile=c.launches[0];
 assert.equal(c.chair,profile.profileId);assert.equal(c.experts[0].profileId,profile.profileId);
 assert.equal(profile.leaseDir,p.leaseDir);assert.equal(profile.deviceId,p.deviceId);
 assert.equal(service.maxJobs,12);assert.ok(int(service.jobTimeoutMs,15000,120000));
 assert.ok(int(m.deadlineMs,120000,240000)&&int(c.deadlineMs,120000,m.deadlineMs));
 return {plan:p,manifest:m,profile,service,location};
}
function readVerifiedPrefix(dir,expectedPlanSha256,copyOf){
 const context=readEndurancePlan(dir,expectedPlanSha256,copyOf);
 const {plan:p}=context;
 // Snapshot names first: never read the active generation's mutable log.
 const names=readdirSync(dir);
 const completed=names.filter(x=>/^generation-\d{3}\.json$/.test(x)).sort();
 assert.ok(completed.length<=p.maxGenerations);
 const runs=new Set(),ids=new Set(),latencies=[],rows=[],requests=[],telemetry=[];
 for(const [i,name] of completed.entries()){
  const index=i+1;assert.equal(name,'generation-'+String(index).padStart(3,'0')+'.json','Noncontiguous generations');
  const r=json(join(dir,name),32768);
  appendTelemetry(telemetry,verifyGeneration(dir,r,index,context,runs,ids,latencies,requests));
  rows.push(r);
 }
 return {...context,names,completed,runs,ids,latencies,rows,requests,telemetry};
}

/** Validate an unpublished candidate against the committed prefix. */
export function verifyNextEnduranceGeneration(dir,pin,receipt){
 const prefix=readVerifiedPrefix(dir,pin);
 const {plan,names,runs,ids,latencies,rows,requests,telemetry}=prefix;
 assert.ok(!names.includes('result.json')&&rows.length<plan.maxGenerations,'Campaign is closed or at its generation limit');
 appendTelemetry(telemetry,verifyGeneration(dir,receipt,rows.length+1,prefix,runs,ids,latencies,requests));
}

export function verifyEndurance(dir,expectedPlanSha256,{allowIncomplete=false,collectIdentity,copyOf}={}){
 const {plan:p,manifest,profile,service,location,names,completed,runs,ids,latencies,rows,requests,telemetry}=readVerifiedPrefix(dir,expectedPlanSha256,copyOf);
 const terminalPresent=names.includes('result.json');
 const sumSeconds=rows.reduce((n,r)=>n+r.elapsedSeconds,0);
 const report={schemaVersion:1,head:p.head,planSha256:expectedPlanSha256,stage:p.stage??null,verifiedGenerations:rows.length,verifiedJobs:ids.size,generationSeconds:Math.round(sumSeconds*1000)/1000,p50Ms:quantile(latencies,.5),p95Ms:quantile(latencies,.95),status:'verified-prefix',enduranceCompleted:false,releaseReady:false,releaseAuthorized:false,limitations:['recorded-evidence-correlation-not-execution-attestation','multi-generation-not-continuous-residency','not-answer-quality','no-model-launch-or-mutation']};
 if(copyOf!==undefined){
  report.evidenceSource='historical-copy';
  report.limitations.push('copied-lease-and-journal-do-not-describe-live-state');
 }
 if(hasW39Cadence(p.telemetryVersion)){
  const rss=telemetry.map(row=>row.coordinatorRss);
  report.telemetry={generations:telemetry,coordinatorRss:rss.length?
   summarizeCoordinatorRss(rss[0].startBytes,Math.max(...rss.map(sample=>sample.peakBytes)),rss.at(-1).endBytes):null,
   hostResources:combineHostResources(telemetry.map(row=>row.hostResources),p.telemetryVersion),
   ...(p.telemetryVersion===4?{processMemory:{...combineProcessMemory(telemetry.flatMap(row=>row.processMemory.processes)),
    peakTrend:{model:summarizeW39PeakTrend(telemetry,'model'),worker:summarizeW39PeakTrend(telemetry,'worker')}}}:{})};
  if(p.telemetryVersion===4&&!report.telemetry.processMemory.complete)report.limitations.push('process-memory-coverage-incomplete');
 }
 // Expose only identities from the verified prefix for cross-generation duplicate detection.
 collectIdentity?.({plan:p,manifest,profile,service,leaseDir:location.leaseDir,runIds:[...runs],requests,receipts:rows});
 if(!terminalPresent){
  assert.ok(allowIncomplete,'Campaign has no terminal result; use --allow-incomplete for prefix inspection');
  return report;
 }
 const result=json(join(dir,'result.json'));
 assert.equal(result.schemaVersion,1);assert.equal(result.head,p.head);assert.equal(result.planSha256,expectedPlanSha256);
 assert.equal(result.releaseAuthorized,false);assert.ok(['completed','failed'].includes(result.status));
 assert.deepEqual(result.rows,rows,'Campaign summary rows differ from verified receipts');
 assert.equal(result.generations,rows.length);
 assert.ok(num(result.elapsedSeconds,Math.max(0,sumSeconds-rows.length*.001),p.targetSeconds+300),'Invalid campaign duration');
 assert.ok(result.elapsedSeconds>=(telemetry.at(-1)?.endSeconds??0),'Campaign ended before its last host sample');
 if(result.status==='failed'){
  assert.ok(allowIncomplete&&typeof result.failure==='string'&&result.failure.length>0,'Campaign failed');
  // A failed generation may contain additional attempted work, not credited.
  return {...report,status:'verified-prefix-of-failed-campaign',elapsedSeconds:result.elapsedSeconds};
 }
 assert.equal(result.failure,null);assert.ok(result.elapsedSeconds>=p.targetSeconds);
 assert.ok(ids.size>0,'A completed campaign requires verified jobs');
 assert.equal(result.completedJobs,ids.size);assert.equal(result.p50Ms,report.p50Ms);assert.equal(result.p95Ms,report.p95Ms);
 assert.deepEqual(names.filter(x=>/^generation-\d{3}\.log$/.test(x)).sort(),completed.map(x=>x.replace('.json','.log')));
 return {...report,status:'verified-completed',enduranceCompleted:true,elapsedSeconds:result.elapsedSeconds};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [dir,pin,...flags]=process.argv.slice(2);
 const options={};
 const usage='Usage: verify-w39-endurance.mjs <absolute-directory> <plan-sha256> [--allow-incomplete] [--historical-copy-of <absolute-original-directory>]';
 for(let i=0;i<flags.length;i++){
  if(flags[i]==='--allow-incomplete'&&!options.allowIncomplete)options.allowIncomplete=true;
  else if(flags[i]==='--historical-copy-of'&&options.copyOf===undefined&&flags[i+1])options.copyOf=flags[++i];
  else assert.fail(usage);
 }
 console.log(JSON.stringify(verifyEndurance(dir,pin,options),null,2));
}
