import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {appendFileSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,renameSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {verifyEndurance,verifyNextEnduranceGeneration,summarizeW39PeakTrend} from '../scripts/verify-w39-endurance.mjs';
import {openEnduranceJournal} from '../scripts/w39-campaign-journal.mjs';
import {managedCouncilIdentity,parseManagedCouncil} from '../dist/infrastructure/managed-council.js';
import {createServiceRequestLedger} from '../dist/infrastructure/managed-service-ledger.js';
import {tryDeviceLease} from '../dist/infrastructure/device-lease.js';

const hash=v=>createHash('sha256').update(v).digest('hex');
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2));
function fixture(t,tempParent=tmpdir()){
 const root=mkdtempSync(join(tempParent,'w39-verify-test-'));t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const dir=join(root,'campaign'),lease=join(root,'lease'),evidenceDir=join(root,'consilium-service-soak-fixture');
 for(const d of [dir,lease,evidenceDir])mkdirSync(d);
 const manifest=join(root,'manifest.json'),profile={profileId:'fixture',leaseDir:lease,deviceId:'device',port:12345,
  executable:join(root,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(root,'test.gguf'),gpuIndex:0,gpuLayers:0,
  contextTokens:4096,kv:'f16',cpuMoe:false,need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const council={allowLaunch:true,deadlineMs:240000,launches:[profile],experts:[{name:'fixture',profileId:'fixture'}],chair:'fixture',service:{port:12346,maxJobs:12,jobTimeoutMs:20000,queueLimit:1,idleMs:15000}};
 put(manifest,{maxStarts:1,deadlineMs:240000,council});
 const plan={schemaVersion:1,head:'a'.repeat(40),targetSeconds:60,maxGenerations:2,jobsPerGeneration:12,maxJobs:24,noRetry:true,manifest,manifestSha256:hash(readFileSync(manifest)),runnerSha256:'b'.repeat(64),leaseDir:lease,deviceId:'device',releaseAuthorized:false};
 const planPath=join(dir,'plan.json');put(planPath,plan);const pin=hash(readFileSync(planPath));
 const runId=randomUUID(),leaseId=randomUUID();
 const rows=Array.from({length:12},(_,i)=>({index:i+1,requestId:randomUUID(),status:'completed',wallMs:100+i,answerPresent:true}));
 const terminal={schemaVersion:1,automaticReplay:false,maxStarts:1,status:'completed',reason:'job-limit',execution:true,executionUnknown:false,starts:1,restarts:0,attempts:[{runId,status:'completed',execution:true,cleanupVerified:true,accepted:12,completed:12,reason:'job-limit'}]};
 const evidence={mode:'bounded-live-service-idle-resume',qualification:'operational-smoke-not-long-duration',profile:'fixture',jobs:12,gapMs:5000,status:'completed',automaticReplay:false,elapsedMs:60000,rows,duplicate:'busy',unauthorized:'unauthorized',terminal};
 const evidencePath=join(evidenceDir,'result.json'),logPath=join(dir,'generation-001.log'),receiptPath=join(dir,'generation-001.json'),resultPath=join(dir,'result.json');
 const journalPath=join(lease,'managed-council-'+runId+'.json');
 const journal={schemaVersion:1,runId,leaseId,mode:'service',profiles:['fixture'],deviceId:'device',ports:[12345],servicePort:12346,caseHash:'c'.repeat(64),configurationHash:'d'.repeat(64)};
 const disk={...journal,status:'completed',execution:true,ownedProcessesExited:true,portsClosed:true,leaseStatus:'released',serverLaunches:1,service:{reason:'job-limit',accepted:12,completed:12,rows:rows.map(x=>({requestId:x.requestId,status:x.status}))}};
 put(journalPath,journal);put(journalPath+'.result',disk);
 writeFileSync(journalPath+'.events',[{kind:'server-start',profileId:'fixture',pid:1,at:new Date().toISOString()},...rows.map((_,i)=>({kind:'worker-start',pid:i+2,at:new Date().toISOString()}))].map(x=>JSON.stringify(x)).join('\n')+'\n');
 const refresh=()=>{
  put(evidencePath,evidence);
  const tail={evidenceDir,status:'completed',completed:12,elapsedMs:evidence.elapsedMs,duplicate:evidence.duplicate,unauthorized:evidence.unauthorized,terminal:evidence.terminal};
  writeFileSync(logPath,['EVIDENCE_DIR='+evidenceDir,...evidence.rows.map(x=>JSON.stringify(x)),JSON.stringify(tail)].join('\r\n')+'\r\n');
  const receipt={generation:1,runId,jobs:12,elapsedSeconds:61,evidence:evidencePath,evidenceSha256:hash(readFileSync(evidencePath)),logSha256:hash(readFileSync(logPath)),cleanupVerified:true};
  put(receiptPath,receipt);
  put(resultPath,{schemaVersion:1,head:plan.head,planSha256:pin,status:'completed',failure:null,elapsedSeconds:62,generations:1,completedJobs:12,p50Ms:105,p95Ms:111,rows:[receipt],releaseAuthorized:false});
 };
 refresh();
 return {dir,pin,planPath,manifest,council,lease,leaseDir:lease,evidence,evidencePath,logPath,receiptPath,resultPath,journalPath,disk,refresh};
}
test('verifies correlated complete W39 evidence and computes nearest-rank latency',t=>{
 const f=fixture(t),r=verifyEndurance(f.dir,f.pin);
 assert.equal(r.status,'verified-completed');assert.equal(r.enduranceCompleted,true);
 assert.equal(r.verifiedJobs,12);assert.equal(r.p50Ms,105);assert.equal(r.p95Ms,111);
 assert.equal(r.releaseReady,false);
});

test('W39 refuses a completed terminal summary without a verified generation',t=>{
 const f=fixture(t),summary=JSON.parse(readFileSync(f.resultPath));
 rmSync(f.receiptPath);rmSync(f.logPath);
 put(f.resultPath,{...summary,generations:0,completedJobs:0,p50Ms:null,p95Ms:null,rows:[]});
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/requires verified jobs/);
});

function prepareCheckpointFixture(t,tempParent){
 const f=fixture(t,tempParent),receipt=JSON.parse(readFileSync(f.receiptPath,'utf8')),log=readFileSync(f.logPath,'utf8');
 const plan=JSON.parse(readFileSync(f.planPath,'utf8')),request='{"stage":"smoke"}\n';
 plan.manifest=join(f.dir,'manifest.json');plan.requestSha256=hash(request);
 writeFileSync(plan.manifest,readFileSync(f.manifest));
 writeFileSync(join(f.dir,'request.json'),request);put(f.planPath,plan);
 for(const path of [f.logPath,f.receiptPath,f.resultPath])rmSync(path);
 return {...f,receipt,log,pin:hash(readFileSync(f.planPath))};
}

test('campaign journal checkpoints a verified generation and publishes one terminal result',t=>{
 const f=prepareCheckpointFixture(t),campaign=openEnduranceJournal(f.dir,f.pin);
 const generation=campaign.startGeneration();
 assert.equal(generation.generation,1);
 assert.throws(()=>openEnduranceJournal(f.dir,f.pin),/already used/);
 assert.throws(()=>campaign.startGeneration(),/No generation/);
 generation.append(f.log);
 assert.equal(verifyEndurance(f.dir,f.pin,{allowIncomplete:true}).verifiedJobs,0);
 generation.checkpoint(f.receipt);
 assert.throws(()=>generation.checkpoint(f.receipt),/already attempted/);
 assert.equal(campaign.finish(62).completedJobs,12);
 assert.equal(verifyEndurance(f.dir,f.pin).status,'verified-completed');
 assert.throws(()=>campaign.finish(62),/closed/);
 assert.throws(()=>openEnduranceJournal(f.dir,f.pin),/already used/);
});

test('campaign journal verifies evidence created through a temporary parent alias',t=>{
 const root=mkdtempSync(join(tmpdir(),'w39-verify-parent-'));t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const physical=join(root,'physical'),alias=join(root,'alias');
 mkdirSync(physical);symlinkSync(physical,alias,process.platform==='win32'?'junction':'dir');
 const f=prepareCheckpointFixture(t,alias),campaign=openEnduranceJournal(f.dir,f.pin);
 const generation=campaign.startGeneration();
 generation.append(f.log);generation.checkpoint(f.receipt);
 assert.equal(campaign.finish(62).completedJobs,12);
 assert.equal(verifyEndurance(f.dir,f.pin).verifiedJobs,12);
});

test('interrupted or invalid checkpoint cannot be counted or restarted',t=>{
 const f=prepareCheckpointFixture(t),campaign=openEnduranceJournal(f.dir,f.pin);
 const generation=campaign.startGeneration();
 generation.append('partial line');
 assert.throws(()=>generation.checkpoint(f.receipt),/Generation log digest mismatch/);
 assert.throws(()=>campaign.startGeneration(),/No generation/);
 assert.throws(()=>campaign.finish(62),/unresolved generation/);
 assert.equal(campaign.finish(62,'generation-unconfirmed').completedJobs,0);
 assert.equal(verifyEndurance(f.dir,f.pin,{allowIncomplete:true}).status,'verified-prefix-of-failed-campaign');
 assert.throws(()=>openEnduranceJournal(f.dir,f.pin),/already used/);
});

test('a process exit leaves its generation unqualified and closes admission across processes',t=>{
 const f=prepareCheckpointFixture(t),journalUrl=new URL('../scripts/w39-campaign-journal.mjs',import.meta.url);
 const program=`import {openEnduranceJournal} from ${JSON.stringify(journalUrl.href)};
 openEnduranceJournal(process.argv[1],process.argv[2]).startGeneration().append('partial');`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',program,f.dir,f.pin],{encoding:'utf8',timeout:5000});
 assert.equal(child.status,0,child.stderr);
 const recovery=inspectInterruption(f.dir,f.pin);
 assert.equal(recovery.verified.verifiedGenerations,0);
 assert.deepEqual(recovery.unreceiptedLogs,['generation-001.log']);
 assert.equal(recovery.retryAuthorized,false);
 assert.throws(()=>openEnduranceJournal(f.dir,f.pin),/already used/);
});
test('prefix inspection excludes an unfinished mutable log; requires explicit flag',t=>{
 const f=fixture(t);rmSync(f.resultPath);
 writeFileSync(join(f.dir,'generation-002.log'),'EVIDENCE_DIR=unfinished\n');
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/no terminal result/);
 const r=verifyEndurance(f.dir,f.pin,{allowIncomplete:true});
 assert.equal(r.status,'verified-prefix');assert.equal(r.verifiedGenerations,1);assert.equal(r.enduranceCompleted,false);
});
test('hash pins include exact bytes, reject BOM and modified evidence',t=>{
 const f=fixture(t);
 assert.throws(()=>verifyEndurance(f.dir,'f'.repeat(64)),/Plan digest mismatch/);
 const original=readFileSync(f.planPath);writeFileSync(f.planPath,Buffer.concat([Buffer.from([239,187,191]),original]));
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Plan digest mismatch/);
 writeFileSync(f.planPath,original);
 const b=readFileSync(f.evidencePath);writeFileSync(f.evidencePath,Buffer.concat([Buffer.from([239,187,191]),b]));
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Service receipt digest mismatch/);
 writeFileSync(f.evidencePath,b);writeFileSync(f.logPath,'tampered');
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Generation log digest mismatch/);
});
test('coherently rehashed duplicate request and mismatched durable journal fail closed',t=>{
 const f=fixture(t),previous=f.evidence.rows[1].requestId;
 f.evidence.rows[1].requestId=f.evidence.rows[0].requestId;f.refresh();
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Repeated or invalid request ID/);
 f.evidence.rows[1].requestId=previous;f.refresh();
 f.disk.service.rows[1].requestId=randomUUID();put(f.journalPath+'.result',f.disk);
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Durable request identity mismatch/);
});
test('requires correct summary and records failed campaign only as prefix',t=>{
 const f=fixture(t),r=JSON.parse(readFileSync(f.resultPath));
 r.p95Ms=999;put(f.resultPath,r);assert.throws(()=>verifyEndurance(f.dir,f.pin));
 r.p95Ms=111;r.elapsedSeconds=59;put(f.resultPath,r);assert.throws(()=>verifyEndurance(f.dir,f.pin));
 r.elapsedSeconds=62;r.status='failed';r.failure='admission denied';put(f.resultPath,r);
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Campaign failed/);
 const v=verifyEndurance(f.dir,f.pin,{allowIncomplete:true});assert.equal(v.status,'verified-prefix-of-failed-campaign');assert.equal(v.enduranceCompleted,false);
});
test('refuses malformed generation identity, unconfirmed cleanup and duplicate JSON',t=>{
 const f=fixture(t),receipt=JSON.parse(readFileSync(f.receiptPath));
 receipt.generation=2;put(f.receiptPath,receipt);assert.throws(()=>verifyEndurance(f.dir,f.pin));
 receipt.generation=1;put(f.receiptPath,receipt);f.disk.leaseStatus='retained';put(f.journalPath+'.result',f.disk);
 assert.throws(()=>verifyEndurance(f.dir,f.pin));
 f.disk.leaseStatus='released';put(f.journalPath+'.result',f.disk);
 writeFileSync(f.receiptPath,JSON.stringify(receipt).replace('"jobs":12','"jobs":1,"jobs":12'));
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Duplicate JSON/);
});

import {inspectInterruption} from '../scripts/inspect-w39-interruption.mjs';
test('interruption inventory excludes unreceipted rows from qualification',t=>{
 const f=fixture(t);rmSync(f.resultPath);
 writeFileSync(join(f.dir,'generation-002.log'),'untrusted partial bytes');
 const r=inspectInterruption(f.dir,f.pin);
 assert.deepEqual(r.unreceiptedLogs,['generation-002.log']);
 assert.equal(r.verified.verifiedJobs,12);
 assert.equal(r.terminalObserved,false);
 assert.equal(r.executionState,'unknown');
 assert.equal(r.retryAuthorized,false);
 assert.equal(r.leaseReleaseAuthorized,false);
});
test('completed inventory never authorizes retry or lease release',t=>{
 const f=fixture(t),r=inspectInterruption(f.dir,f.pin);
 assert.deepEqual(r.unreceiptedLogs,[]);
 assert.equal(r.terminalObserved,true);
 assert.equal(r.executionState,'recorded-completed');
 assert.equal(r.retryAuthorized,false);
 assert.equal(r.leaseReleaseAuthorized,false);
});
test('inventory fails closed on invalid pin',t=>{
 const f=fixture(t);
 assert.throws(()=>inspectInterruption(f.dir,'f'.repeat(64)),/Plan digest mismatch/);
});

import {planRecovery} from '../scripts/inspect-w39-interruption.mjs';
test('recovery plan requires manual reconciliation for interrupted evidence',t=>{
 const f=fixture(t);rmSync(f.resultPath);
 writeFileSync(join(f.dir,'generation-002.log'),'partial');
 const p=planRecovery(inspectInterruption(f.dir,f.pin));
 assert.equal(p.disposition,'manual-reconciliation-required');
 assert.equal(p.verifiedJobs,12);
 assert.deepEqual(p.unverifiedLogs,['generation-002.log']);
 assert.equal(p.retryAuthorized,false);
 assert.equal(p.leaseReleaseAuthorized,false);
});
test('completed campaign requires no recovery but grants no authority',t=>{
 const f=fixture(t),p=planRecovery(inspectInterruption(f.dir,f.pin));
 assert.equal(p.disposition,'no-recovery-needed');
 assert.deepEqual(p.actions,[]);
 assert.equal(p.retryAuthorized,false);
});

function interrupted(t,{completed=false}={}){
 const f=fixture(t),lease=tryDeviceLease(f.lease,'device'),runId=randomUUID(),requestId=randomUUID();
 rmSync(f.resultPath);
 const scope={runId,leaseId:lease.leaseId,deviceId:'device',...managedCouncilIdentity(parseManagedCouncil(f.council))};
 const record=createServiceRequestLedger(f.lease,scope)(requestId);
 if(completed)record('completed');
 const at='2026-12-10T10:00:00.000Z',startedAt='2026-12-10T09:59:54.000Z',identity='win32:639009000000000000';
 const intent={schemaVersion:1,...scope,mode:'service',profiles:['fixture'],ports:[12345],servicePort:12346,
  coordinatorPid:20,coordinatorIdentity:identity,createdAt:at,requestLedgerVersion:1};
 const journal=join(f.lease,`managed-council-${runId}.json`),log=join(f.dir,'generation-002.log');
 const events=[{kind:'server-start',profileId:'fixture',pid:21,at},{kind:'worker-start',pid:22,at,requestId}];
 const writeEvents=()=>writeFileSync(journal+'.events',events.map(e=>JSON.stringify(e)).join('\n')+'\n');
 const row={index:1,requestId,status:completed?'completed':'unconfirmed',answerPresent:completed};
 const writeLog=(rows=[row])=>writeFileSync(log,['EVIDENCE_DIR=untrusted-path',...rows.map(r=>JSON.stringify(r))].join('\n')+'\n');
 const terminal={...intent,status:completed?'completed':'partial',execution:true,ownedProcessesExited:true,portsClosed:true,leaseStatus:'released',service:{reason:'operator-stop',accepted:1,completed:Number(completed),rows:[{requestId,status:row.status}]}};
 put(journal,intent);writeEvents();writeLog();
 const diagnose=observe=>planRecovery(inspectInterruption(f.dir,f.pin,{observe}));
 return {...f,runId,requestId,leaseDir:f.lease,lease,at,startedAt,identity,scope,intent,terminal,journal,log,row,events,writeEvents,writeLog,diagnose};
}
const absent=()=>({status:'observed',processes:[],listeners:[]});
const listening=f=>({status:'observed',processes:[{pid:20,startedAt:f.startedAt,identity:f.identity}],listeners:[{port:12346,pid:20}]});

function moveToHistoricalArchive(f,additionalSoaks=[]){
 const dir=join(dirname(f.dir),'historical-campaign');
 renameSync(f.dir,dir);
 const root=join(dir,'historical-evidence'),soaks=join(root,'soaks'),leases=join(root,'leases');
 mkdirSync(soaks,{recursive:true});
 renameSync(f.manifest,join(root,'manifest.json'));
 renameSync(f.leaseDir,leases);
 const soak=join(soaks,basename(dirname(f.evidencePath)));
 renameSync(dirname(f.evidencePath),soak);
 for(const path of additionalSoaks)renameSync(path,join(soaks,basename(path)));
 return {dir,root,soak,options:{copyOf:f.dir}};
}

test('historical copy verifies pinned original bytes and correlates archived requests without live inputs',t=>{
 const f=interrupted(t,{completed:true});
 assert.ok(f.lease.release());put(f.journal+'.result',f.terminal);
 const {dir,options}=moveToHistoricalArchive(f);
 assert.throws(()=>verifyEndurance(dir,f.pin,{allowIncomplete:true}),{code:'ENOENT'});
 const report=inspectInterruption(dir,f.pin,options),recovery=planRecovery(report);
 assert.equal(report.verified.evidenceSource,'historical-copy');
 assert.equal(recovery.state,'confirmed-interrupted');
 assert.equal(recovery.verifiedJobs,12);assert.equal(recovery.generation,2);
 assert.equal(recovery.requests.at(-1).state,'recorded-completed');
 assert.equal(recovery.retryAuthorized,false);assert.equal(recovery.leaseReleaseAuthorized,false);
 assert.throws(()=>inspectInterruption(dir,f.pin,{...options,observe:()=>assert.fail('live observer invoked')}),/cannot be combined/);
 const cli=fileURLToPath(new URL('../scripts/inspect-w39-interruption.mjs',import.meta.url));
 const child=spawnSync(process.execPath,[cli,dir,f.pin,'--historical-copy-of',f.dir],{encoding:'utf8'});
 assert.equal(child.status,0,child.stderr);
 assert.deepEqual(JSON.parse(child.stdout).recoveryPlan,recovery);
});

test('historical copy rejects original paths outside the pinned campaign parent and linked evidence folders',t=>{
 const f=fixture(t),{dir,soak,options}=moveToHistoricalArchive(f);
 assert.equal(verifyEndurance(dir,f.pin,options).status,'verified-completed');
 assert.throws(()=>verifyEndurance(dir,f.pin,{copyOf:join(dir,'not-the-original')}),/outside campaign parent/);
 const actual=soak+'-relocated';renameSync(soak,actual);
 symlinkSync(actual,soak,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>verifyEndurance(dir,f.pin,options),/must be a real directory/);
});

test('historical archive keeps 67 generations and 804 jobs separate from four legacy terminal rows',t=>{
 const f=fixture(t),plan=JSON.parse(readFileSync(f.planPath)),soaks=[];
 Object.assign(plan,{targetSeconds:4500,maxGenerations:68,maxJobs:816});
 put(f.planPath,plan);const pin=hash(readFileSync(f.planPath));
 rmSync(f.resultPath);
 const at='2026-12-10T10:00:00.000Z';
 const writeEvents=(journal,count)=>writeFileSync(journal+'.events',[
  {kind:'server-start',profileId:'fixture',pid:21,at},
  ...Array.from({length:count},(_,i)=>({kind:'worker-start',pid:22+i,at})),
 ].map(row=>JSON.stringify(row)).join('\n')+'\n');
 for(let generation=2;generation<=67;generation++){
  const stem='generation-'+String(generation).padStart(3,'0');
  const evidenceDir=join(dirname(f.dir),'consilium-service-soak-'+generation);
  mkdirSync(evidenceDir);soaks.push(evidenceDir);
  const evidence=structuredClone(f.evidence),runId=randomUUID(),leaseId=randomUUID();
  for(const row of evidence.rows)row.requestId=randomUUID();
  evidence.terminal.attempts[0].runId=runId;
  const evidencePath=join(evidenceDir,'result.json');put(evidencePath,evidence);
  const summary={evidenceDir,status:evidence.status,completed:12,elapsedMs:evidence.elapsedMs,duplicate:evidence.duplicate,unauthorized:evidence.unauthorized,terminal:evidence.terminal};
  const log=['EVIDENCE_DIR='+evidenceDir,...evidence.rows.map(row=>JSON.stringify(row)),JSON.stringify(summary)].join('\n')+'\n';
  writeFileSync(join(f.dir,stem+'.log'),log);
  put(join(f.dir,stem+'.json'),{generation,runId,jobs:12,elapsedSeconds:61,evidence:evidencePath,
   evidenceSha256:hash(readFileSync(evidencePath)),logSha256:hash(log),cleanupVerified:true});
  const journal=join(f.leaseDir,'managed-council-'+runId+'.json');
  const terminal={...f.disk,runId,leaseId,service:{...f.disk.service,rows:evidence.rows.map(({requestId,status})=>({requestId,status}))}};
  put(journal,terminal);put(journal+'.result',terminal);writeEvents(journal,12);
 }
 const partial=['completed','completed','unconfirmed','completed'].map((status,i)=>({index:i+1,requestId:randomUUID(),status,answerPresent:status==='completed'}));
 writeFileSync(join(f.dir,'generation-068.log'),['EVIDENCE_DIR=unreceipted',...partial.map(row=>JSON.stringify(row))].join('\n')+'\n');
 const lease=tryDeviceLease(f.leaseDir,'device'),runId=randomUUID(),leaseName='device-'+hash('device')+'.lease';
 const heldLease=readFileSync(join(f.leaseDir,leaseName));assert.ok(lease.release());
 const journal=join(f.leaseDir,'managed-council-'+runId+'.json');
 const intent={...f.disk,...managedCouncilIdentity(parseManagedCouncil(f.council)),runId,leaseId:lease.leaseId,coordinatorPid:20,createdAt:at};
 const terminal={...intent,status:'partial',service:{reason:'operator-stop',accepted:4,completed:3,rows:partial.map(({requestId,status})=>({requestId,status}))}};
 put(journal,intent);put(journal+'.result',terminal);writeEvents(journal,4);
 const {dir,root,options}=moveToHistoricalArchive(f,soaks);
 const archiveTerminal=join(root,'leases',basename(journal)+'.result');
 const cli=fileURLToPath(new URL('../scripts/inspect-w39-interruption.mjs',import.meta.url));
 const inspect=(...flags)=>{
  const child=spawnSync(process.execPath,[cli,dir,pin,'--historical-copy-of',options.copyOf,...flags],{encoding:'utf8',timeout:15000});
  assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
 };
 const unresolved=inspect();assert.equal(unresolved.recoveryPlan.state,'execution-unconfirmed');
 const report=inspect('--run-id',runId);
 assert.equal(report.verified.verifiedGenerations,67);assert.equal(report.verified.verifiedJobs,804);
 assert.equal(report.verifiedRequests.length,804);assert.deepEqual(report.unreceiptedLogs,['generation-068.log']);
 assert.equal(report.recoveryPlan.state,'confirmed-interrupted');assert.equal(report.evidence.generation,68);
 assert.equal(report.evidence.confirmed.archivedLegacyTerminalBound,true);
 assert.equal(report.evidence.confirmed.lease.status,'missing');
 assert.deepEqual(report.evidence.requests.map(row=>[row.requestId,row.state]),partial.map(row=>[
  row.requestId,row.status==='completed'?'recorded-legacy-terminal-completed':'execution-unconfirmed']));
 assert.equal(report.retryAuthorized,false);assert.equal(report.leaseReleaseAuthorized,false);
 rmSync(archiveTerminal);
 const missingReceipt=inspect('--run-id',runId);
 assert.equal(missingReceipt.recoveryPlan.state,'execution-unconfirmed');
 assert.ok(missingReceipt.recoveryPlan.missing.includes('terminal-receipt'));
 assert.equal(missingReceipt.recoveryPlan.verifiedJobs,804);
 put(archiveTerminal,{...terminal,service:{...terminal.service,rows:[...terminal.service.rows].reverse()}});
 assert.equal(inspect('--run-id',runId).evidence.confirmed.archivedLegacyTerminalBound,false);
 put(archiveTerminal,terminal);writeFileSync(join(root,'leases',leaseName),heldLease);
 const contradicted=inspect('--run-id',runId);
 assert.equal(contradicted.evidence.confirmed.archivedLegacyTerminalBound,false);
 assert.ok(contradicted.recoveryPlan.conflicts.includes('released-lease-still-present'));
 assert.equal(contradicted.recoveryPlan.verifiedJobs,804);
 rmSync(join(root,'leases',leaseName));
 const logPath=join(dir,'generation-068.log'),log=readFileSync(logPath,'utf8');
 writeFileSync(logPath,log.replace('"answerPresent":true','"answerPresent":false'));
 assert.equal(inspect('--run-id',runId).recoveryPlan.state,'evidence-corrupt');
});

test('run, lease and request are correlated, with active and absent process observations kept distinct',t=>{
 const f=interrupted(t);
 const r=f.diagnose(()=>listening(f));
 assert.equal(r.state,'active-execution');assert.equal(r.runId,f.runId);assert.equal(r.leaseId,f.scope.leaseId);
 assert.equal(r.generation,2);assert.equal(r.campaign.id,f.pin);assert.equal(r.requests.at(-1).state,'execution-unconfirmed');
 assert.equal(r.configurationHash,f.scope.configurationHash);assert.equal(r.caseHash,f.scope.caseHash);
 assert.equal(f.diagnose(absent).state,'execution-unconfirmed');
 assert.ok(f.diagnose(absent).missing.includes('terminal-cleanup'));
});

test('correlated request completion remains partial until the campaign has its own receipt',t=>{
 const f=interrupted(t,{completed:true}),r=f.diagnose(absent);
 assert.equal(r.state,'partial-execution');assert.equal(r.verifiedJobs,12);
 assert.equal(r.requests.at(-1).state,'recorded-completed');assert.equal(r.retryAuthorized,false);
 assert.ok(f.lease.release());put(f.journal+'.result',f.terminal);
 assert.equal(f.diagnose(absent).state,'confirmed-interrupted');
 assert.ok(f.diagnose(()=>listening(f)).conflicts.includes('released-coordinator-still-listening'));
});

test('contradictory request, run, lease, event sequence and duplicate IDs block recovery',t=>{
 const f=interrupted(t,{completed:true});
 f.writeLog([f.row,{...f.row,index:2}]);assert.ok(f.diagnose(absent).conflicts.includes('duplicate-request-id'));f.writeLog();
 put(f.journal,{...f.intent,runId:randomUUID()});assert.ok(f.diagnose(absent).conflicts.includes('journal-intent-identity'));
 put(f.journal,{...f.intent,leaseId:randomUUID()});assert.ok(f.diagnose(absent).conflicts.includes('different-lease-owner-without-cleanup'));put(f.journal,f.intent);
 f.events.reverse();f.writeEvents();assert.ok(f.diagnose(absent).conflicts.includes('journal-event-sequence'));
 f.events.reverse();f.events[1].requestId=randomUUID();f.writeEvents();assert.ok(f.diagnose(absent).conflicts.includes('request-evidence-mismatch'));
 assert.equal(f.diagnose(absent).state,'contradictory-evidence');
});

test('PID reuse and foreign listeners cannot be taken as ownership',t=>{
 const f=interrupted(t);
 const r=f.diagnose(()=>({status:'observed',processes:[{pid:20,startedAt:'2026-12-10T10:01:00Z'}],listeners:[{port:12346,pid:99}]}));
 assert.equal(r.state,'contradictory-evidence');assert.ok(r.conflicts.includes('listener-owner-unresolved'));
 assert.ok(r.conflicts.includes('coordinator-pid-reused'));assert.equal(r.leaseReleaseAuthorized,false);
});

test('active state demands a stable OS identity and affirmative port ownership',t=>{
 const f=interrupted(t);
 const unknown=listening(f);
 delete unknown.processes[0].identity;
 assert.equal(f.diagnose(()=>unknown).state,'execution-unconfirmed');
 const reused=listening(f);
 reused.processes[0].identity='win32:639009000000000001';
 assert.equal(f.diagnose(()=>reused).state,'contradictory-evidence');
 const changed={...listening(f),unstablePids:[20]};
 assert.equal(f.diagnose(()=>changed).state,'evidence-unavailable');
 const ambiguous=listening(f);ambiguous.listeners.push({port:12346,pid:null});
 assert.equal(f.diagnose(()=>ambiguous).state,'execution-unconfirmed');
 assert.equal(f.diagnose(()=>{assert.ok(f.lease.release());return listening(f);}).state,'evidence-unavailable');
});

test('client completion and worker launch contradict a skipped durable request',t=>{
 const f=interrupted(t);
 const request=inspectDurableIntentPath(f);
 put(request.replace('.intent.json','.terminal.json'),{...JSON.parse(readFileSync(request,'utf8')),status:'skipped'});
 f.writeLog([{...f.row,status:'completed',answerPresent:true}]);
 assert.ok(f.diagnose(absent).conflicts.includes('request-evidence-mismatch'));
 assert.equal(f.diagnose(absent).requests.at(-1).state,'contradictory');
});

function inspectDurableIntentPath(f){
 const key=hash(JSON.stringify([f.scope.deviceId,f.requestId]));
 return join(f.leaseDir,`managed-service-request-${key}.intent.json`);
}

test('partial JSON, duplicate decoded keys and unfinished journal lines fail closed',t=>{
 const f=interrupted(t);
 writeFileSync(f.journal,'{"runId":');assert.ok(f.diagnose(absent).corrupt.includes('journal-intent'));
 writeFileSync(f.journal,'{"runId":"ignored",'+JSON.stringify(f.intent).slice(1));assert.equal(f.diagnose(absent).state,'evidence-corrupt');
 put(f.journal,f.intent);appendFileSync(f.journal+'.events','{"kind":');assert.ok(f.diagnose(absent).corrupt.includes('journal-events'));
});

test('evidence written during a read is unqualified and repeated inspection makes no writes',t=>{
 const f=interrupted(t);
 const snapshot=()=>[f.dir,f.leaseDir].flatMap(dir=>readdirSync(dir).sort().map(name=>hash(readFileSync(join(dir,name)))));
 const before=snapshot();assert.deepEqual(f.diagnose(absent),f.diagnose(absent));assert.deepEqual(snapshot(),before);
 const r=f.diagnose(()=>{appendFileSync(f.log,'{}\n');return absent();});
 assert.equal(r.state,'evidence-unavailable');assert.ok(r.unavailable.includes('snapshot-changed'));assert.equal(r.retryAuthorized,false);
});

test('complete request lines survive an unfinished tail and inaccessible campaigns do not imply missing receipts',t=>{
 const f=interrupted(t,{completed:true});
 appendFileSync(f.log,'{"index":2');
 const r=f.diagnose(absent);
 assert.equal(r.state,'evidence-corrupt');assert.equal(r.requests.at(-1).state,'recorded-completed');
 const script=fileURLToPath(new URL('../scripts/inspect-w39-interruption.mjs',import.meta.url));
 const child=spawnSync(process.execPath,[script,join(f.dir,'missing'),f.pin],{encoding:'utf8'});
 assert.equal(child.status,2);
 const plan=JSON.parse(child.stdout).recoveryPlan;
 assert.equal(plan.state,'evidence-unavailable');assert.deepEqual(plan.unavailable,['campaign-evidence']);
 assert.equal(plan.confirmed.campaignTerminalObserved,null);assert.deepEqual(plan.missing,[]);
});

import {runW39Campaign} from '../scripts/w39-campaign-runner.mjs';
test('runner with real journal preserves unreceipted generation and refuses reopening',async t=>{
 const f=prepareCheckpointFixture(t),plan=JSON.parse(readFileSync(f.planPath));
 plan.limits={pollIntervalMs:1000,minRamFreeMiB:10,minVramFreeMiB:10,maxGpuTempC:80,maxHostCpuPercent:90};
 const good={ramFreeMiB:100,vramFreeMiB:100,gpuTempC:45,hostCpuPercent:15};
 let starts=0;
 const result=await runW39Campaign({plan,verify:()=>{},openJournal:()=>openEnduranceJournal(f.dir,f.pin),
  observe:()=>good,recordObservation:()=>{},drill:async({append})=>{starts++;append('partial');throw Error('interrupted');}});
 assert.equal(starts,1);assert.equal(result.completedJobs,0);assert.equal(result.failure,'generation-unconfirmed');
 assert.equal(verifyEndurance(f.dir,f.pin,{allowIncomplete:true}).verifiedJobs,0);
 assert.throws(()=>openEnduranceJournal(f.dir,f.pin),/already used/);
});
function telemetryFixture(t,version=1){
 const f=fixture(t),plan=JSON.parse(readFileSync(f.planPath)),receipt=JSON.parse(readFileSync(f.receiptPath)),result=JSON.parse(readFileSync(f.resultPath));
 plan.telemetryVersion=version;plan.campaignRunnerSha256='c'.repeat(64);
 plan.limits={pollIntervalMs:version>=2?30000:1000,minRamFreeMiB:10,minVramFreeMiB:10,maxGpuTempC:80,maxHostCpuPercent:90};
 put(f.planPath,plan);const pin=hash(readFileSync(f.planPath));result.planSha256=pin;
 const host=phase=>({kind:'host',generation:1,phase,elapsedSeconds:phase==='preflight'?0:phase==='terminal'?61:30,
  sample:{ramFreeMiB:100,vramFreeMiB:100,gpuTempC:45,hostCpuPercent:15,
   ...(version>=2?{coordinatorRssBytes:phase==='preflight'?40000000:phase==='terminal'?50000000:70000000}:{}),
   ...(version>=3?{gpuUtilPercent:phase==='preflight'?0:phase==='terminal'?1:97}:{})},reason:null});
 const rows=[host('preflight'),...Array.from({length:12},(_,i)=>({kind:'queue',accepted:i,completed:i,queued:0,active:false,closing:false})),
  host('running'),{kind:'throughput',completedJobs:12,elapsedMs:60000,jobsPerSecond:.2,latencyMs:f.evidence.rows.map(r=>r.wallMs)},host('terminal')];
 if(version===4){
  const identity=managedCouncilIdentity(parseManagedCouncil(f.council));
  const journal={...JSON.parse(readFileSync(f.journalPath)),...identity,requestLedgerVersion:1};
  const scope={runId:journal.runId,leaseId:journal.leaseId,deviceId:journal.deviceId,...identity};
  const admit=createServiceRequestLedger(f.lease,scope);
  f.evidence.rows.forEach(row=>admit(row.requestId)('completed'));
  const events=readFileSync(f.journalPath+'.events','utf8').trim().split('\n').map(JSON.parse);
  events.slice(1).forEach((event,i)=>{event.requestId=f.evidence.rows[i].requestId;});
  writeFileSync(f.journalPath+'.events',events.map(e=>JSON.stringify(e)).join('\n')+'\n');
  const processes=events.map((event,i)=>({runId:journal.runId,role:i===0?'model':'worker',wrapperPid:event.pid,
   profileId:i===0?event.profileId:null,requestId:i===0?null:event.requestId,
   target:{pid:100+i,identity:'win32:'+String(638000000000000000n+BigInt(i))},
   samples:[{elapsedMs:1000+i*4000,status:'observed',rssBytes:100000000+i*1000},{elapsedMs:1100+i*4000,status:'observed',rssBytes:110000000+i*1000}]}));
  put(f.journalPath,journal);
  put(f.journalPath+'.result',{...f.disk,...identity,requestLedgerVersion:1,processTargets:processes.map(({samples,...target})=>target)});
  rows.splice(-2,0,{kind:'process-memory',processes});
  receipt.terminalSha256=hash(readFileSync(f.journalPath+'.result'));
 }
 const path=join(f.dir,'generation-001.telemetry.jsonl');
 const save=()=>{writeFileSync(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');receipt.telemetrySha256=hash(readFileSync(path));put(f.receiptPath,receipt);result.rows=[receipt];put(f.resultPath,result);};
 return {...f,pin,path,rows,save};
}
test('telemetry-bound receipts require valid resource samples, queue sequence and throughput',t=>{
 const f=telemetryFixture(t),{pin,path,rows,save}=f;
 assert.throws(()=>verifyEndurance(f.dir,pin),/Telemetry digest required/);
 save();assert.equal(verifyEndurance(f.dir,pin).verifiedJobs,12);
 appendFileSync(path,'tampered');assert.throws(()=>verifyEndurance(f.dir,pin),/Telemetry digest mismatch/);
 rows.at(-1).sample.gpuTempC=90;save();assert.throws(()=>verifyEndurance(f.dir,pin));
 rows.at(-1).sample.gpuTempC=45;rows[2].queued=1;save();assert.throws(()=>verifyEndurance(f.dir,pin));
 rows[2].queued=0;rows.at(-2).jobsPerSecond=99;save();assert.throws(()=>verifyEndurance(f.dir,pin));
});

test('W39 telemetry verifies cadence and full duration and derives coordinator memory growth',t=>{
 const {dir,pin,rows,save}=telemetryFixture(t,2);
 const runningSample=rows.find(row=>row.phase==='running').sample;
 Object.assign(runningSample,{ramFreeMiB:40,vramFreeMiB:30,hostCpuPercent:75,gpuTempC:72});
 Object.assign(rows.at(-1).sample,{ramFreeMiB:120,vramFreeMiB:90});
 save();
 const report=verifyEndurance(dir,pin);
 const hostResources={ramFree:{startMiB:100,minMiB:40,endMiB:120,peakConsumptionDeltaMiB:60,endConsumptionDeltaMiB:-20},
  vramFree:{startMiB:100,minMiB:30,endMiB:90,peakConsumptionDeltaMiB:70,endConsumptionDeltaMiB:10},peakHostCpuPercent:75,peakGpuTempC:72};
 assert.deepEqual(report.telemetry,{generations:[{generation:1,startSeconds:0,endSeconds:61,samples:3,maxGapMs:31000,
  coordinatorRss:{startBytes:40000000,peakBytes:70000000,endBytes:50000000,peakGrowthBytes:30000000,retainedGrowthBytes:10000000},hostResources}],
  coordinatorRss:{startBytes:40000000,peakBytes:70000000,endBytes:50000000,peakGrowthBytes:30000000,retainedGrowthBytes:10000000},hostResources});
 const running=rows.find(row=>row.phase==='running'),terminal=rows.at(-1);
 running.elapsedSeconds=1;save();assert.throws(()=>verifyEndurance(dir,pin),/Host telemetry gap/);
 running.elapsedSeconds=15;terminal.elapsedSeconds=30;save();assert.throws(()=>verifyEndurance(dir,pin),/does not cover the drill duration/);
 running.elapsedSeconds=30;terminal.elapsedSeconds=61;delete running.sample.coordinatorRssBytes;
 save();assert.throws(()=>verifyEndurance(dir,pin),/Invalid host telemetry sample/);
});

test('W39 v3 validates GPU utilization in rehashed receipts and preserves v2 report shape',t=>{
 const f=telemetryFixture(t,3);
 f.save();const report=verifyEndurance(f.dir,f.pin);
 assert.equal(report.telemetry.hostResources.peakGpuUtilPercent,97);
 assert.equal(report.telemetry.generations[0].hostResources.peakGpuUtilPercent,97);
 const running=f.rows.find(row=>row.phase==='running');
 for(const value of [null,-1,101,'97']){
  running.sample.gpuUtilPercent=value;f.save();
  assert.throws(()=>verifyEndurance(f.dir,f.pin),/Invalid host telemetry sample/);
 }
 delete running.sample.gpuUtilPercent;f.save();
 assert.throws(()=>verifyEndurance(f.dir,f.pin),/Invalid host telemetry sample/);
 const v2=telemetryFixture(t,2);v2.save();
 assert.equal(Object.hasOwn(verifyEndurance(v2.dir,v2.pin).telemetry.hostResources,'peakGpuUtilPercent'),false);
});
test('W39 v4 binds process RSS to terminal digest, run, request, wrapper and actual child identity',t=>{
 const f=telemetryFixture(t,4),processes=f.rows.find(row=>row.kind==='process-memory').processes;
 f.save();const verified=verifyEndurance(f.dir,f.pin);
 assert.equal(verified.telemetry.processMemory.complete,true);
 assert.deepEqual(verified.telemetry.processMemory.model,{expected:1,measured:1,unmeasured:0,unavailableSamples:0,peakRssBytes:110000000});
 assert.equal(verified.telemetry.processMemory.worker.peakRssBytes,110012000);
 assert.equal(verified.telemetry.generations[0].processMemory.processes[0].rss.peakGrowthBytes,10000000);
 const worker=processes[1],sample=worker.samples[0],requestId=worker.requestId;
 worker.requestId=processes[2].requestId;f.save();assert.throws(()=>verifyEndurance(f.dir,f.pin));
 worker.requestId=requestId;worker.target.pid=worker.wrapperPid;f.save();assert.throws(()=>verifyEndurance(f.dir,f.pin),/Durable process target mismatch/);
 worker.target.pid=101;sample.rssBytes=0;f.save();assert.throws(()=>verifyEndurance(f.dir,f.pin),/Invalid process RSS/);
 sample.rssBytes=100001000;sample.status='identity-mismatch';delete sample.rssBytes;
 f.save();assert.throws(()=>verifyEndurance(f.dir,f.pin),/Unconfirmed process identity/);
 sample.status='unavailable';worker.samples.pop();f.save();
 const partial=verifyEndurance(f.dir,f.pin);
 assert.equal(partial.verifiedJobs,12);assert.equal(partial.telemetry.processMemory.complete,false);
 assert.equal(partial.telemetry.processMemory.worker.unmeasured,1);
 assert.equal(partial.telemetry.generations[0].processMemory.processes[1].rss,null);
 assert.ok(partial.limitations.includes('process-memory-coverage-incomplete'));
 appendFileSync(f.journalPath+'.result','\n');assert.throws(()=>verifyEndurance(f.dir,f.pin),/Durable terminal receipt digest mismatch/);
});
test('W39 v4 peak trend excludes missing coverage and uses generation indices, not compressed ranks',()=>{
 const row=(generation,peakRssBytes,unmeasured=0)=>({generation,processMemory:{worker:{expected:12,unmeasured,peakRssBytes}}});
 const trend=summarizeW39PeakTrend([row(1,1000),row(2,9000,1),row(3,1400)],'worker');
 assert.deepEqual(trend,{points:[{generation:1,peakRssBytes:1000},{generation:2,peakRssBytes:null},{generation:3,peakRssBytes:1400}],
  measuredGenerations:2,missingGenerations:1,deltaBytes:400,slopeBytesPerGeneration:200});
 assert.equal(summarizeW39PeakTrend([row(1,1000)],'worker').slopeBytesPerGeneration,null);
 assert.equal(summarizeW39PeakTrend([],'worker').deltaBytes,null);
});
test('W39 empty verified prefix reports unavailable resource summaries, not zero measurements',t=>{
 const f=telemetryFixture(t,2);
 rmSync(f.receiptPath);rmSync(f.resultPath);
 const report=verifyEndurance(f.dir,f.pin,{allowIncomplete:true});
 assert.equal(report.verifiedJobs,0);
 assert.deepEqual(report.telemetry,{generations:[],coordinatorRss:null,hostResources:null});
});

for(const version of [2,3])test(`W39 v${version} checkpoint rejects overlapping telemetry and premature terminal time`,t=>{
 const first=telemetryFixture(t,version),second=telemetryFixture(t,version);
 if(version===3){first.rows.find(row=>row.phase==='running').sample.gpuUtilPercent=99;second.rows.find(row=>row.phase==='running').sample.gpuUtilPercent=85;}
 Object.assign(first.rows.find(row=>row.phase==='running').sample,{ramFreeMiB:60,vramFreeMiB:70,hostCpuPercent:80,gpuTempC:50});
 Object.assign(second.rows[0].sample,{ramFreeMiB:130,vramFreeMiB:110});
 Object.assign(second.rows.find(row=>row.phase==='running').sample,{ramFreeMiB:20,vramFreeMiB:40,hostCpuPercent:65,gpuTempC:78});
 Object.assign(second.rows.at(-1).sample,{ramFreeMiB:90,vramFreeMiB:120});
 first.save();second.save();
 const campaign=JSON.parse(readFileSync(first.resultPath)),receipt=JSON.parse(readFileSync(second.receiptPath));
 rmSync(first.resultPath);
 for(const name of readdirSync(second.lease))renameSync(join(second.lease,name),join(first.lease,name));
 const evidenceDir=join(dirname(first.dir),'consilium-service-soak-second');
 renameSync(dirname(second.evidencePath),evidenceDir);
 receipt.evidence=join(evidenceDir,'result.json');
 receipt.generation=2;
 const log=readFileSync(second.logPath,'utf8').trimEnd().split(/\r?\n/),summary=JSON.parse(log.at(-1));
 log[0]='EVIDENCE_DIR='+evidenceDir;summary.evidenceDir=evidenceDir;log[log.length-1]=JSON.stringify(summary);
 const logPath=join(first.dir,'generation-002.log'),telemetryPath=join(first.dir,'generation-002.telemetry.jsonl');
 writeFileSync(logPath,log.join('\n')+'\n');receipt.logSha256=hash(readFileSync(logPath));
 const save=(start)=>{
  const rows=second.rows.map(row=>row.kind==='host'?{...row,generation:2,elapsedSeconds:row.elapsedSeconds+start}:row);
  writeFileSync(telemetryPath,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  receipt.telemetrySha256=hash(readFileSync(telemetryPath));
 };
 save(60);assert.throws(()=>verifyNextEnduranceGeneration(first.dir,first.pin,receipt),/overlaps the previous generation/);
 save(61);verifyNextEnduranceGeneration(first.dir,first.pin,receipt);
 put(join(first.dir,'generation-002.json'),receipt);
 Object.assign(campaign,{rows:[...campaign.rows,receipt],generations:2,completedJobs:24,elapsedSeconds:122});
 put(first.resultPath,campaign);
 const verified=verifyEndurance(first.dir,first.pin);
 assert.equal(verified.verifiedJobs,24);
 assert.deepEqual(verified.telemetry.hostResources,{
  ramFree:{startMiB:100,minMiB:20,endMiB:90,peakConsumptionDeltaMiB:80,endConsumptionDeltaMiB:10},
  vramFree:{startMiB:100,minMiB:40,endMiB:120,peakConsumptionDeltaMiB:60,endConsumptionDeltaMiB:-20},
  peakHostCpuPercent:80,peakGpuTempC:78,...(version===3?{peakGpuUtilPercent:99}:{})});
 save(60);put(join(first.dir,'generation-002.json'),receipt);put(first.resultPath,campaign);
 assert.throws(()=>verifyEndurance(first.dir,first.pin),/overlaps the previous generation/);
 save(61);put(join(first.dir,'generation-002.json'),receipt);
 campaign.elapsedSeconds=121.999;put(first.resultPath,campaign);
 assert.throws(()=>verifyEndurance(first.dir,first.pin),/ended before its last host sample/);
});
