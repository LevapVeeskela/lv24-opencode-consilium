import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyEndurance} from '../scripts/verify-w39-endurance.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const put=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2));
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'w39-verify-test-'));t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const dir=join(root,'campaign'),lease=join(root,'lease'),evidenceDir=join(root,'consilium-service-soak-fixture');
 for(const d of [dir,lease,evidenceDir])mkdirSync(d);
 const manifest=join(root,'manifest.json'),profile={profileId:'fixture',leaseDir:lease,deviceId:'device',port:12345};
 put(manifest,{maxStarts:1,deadlineMs:240000,council:{deadlineMs:240000,launches:[profile],experts:[{profileId:'fixture'}],chair:'fixture',service:{port:12346,maxJobs:12,jobTimeoutMs:20000}}});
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
 return {dir,pin,planPath,manifest,evidence,evidencePath,logPath,receiptPath,resultPath,journalPath,disk,refresh};
}
test('verifies correlated complete W39 evidence and computes nearest-rank latency',t=>{
 const f=fixture(t),r=verifyEndurance(f.dir,f.pin);
 assert.equal(r.status,'verified-completed');assert.equal(r.enduranceCompleted,true);
 assert.equal(r.verifiedJobs,12);assert.equal(r.p50Ms,105);assert.equal(r.p95Ms,111);
 assert.equal(r.releaseReady,false);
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
