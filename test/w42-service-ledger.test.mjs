import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createServiceRequestLedger, inspectServiceRequest} from '../dist/infrastructure/managed-service-ledger.js';
import {serveCouncilQueue, submitServiceTask} from '../dist/infrastructure/managed-service-queue.js';

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'w42-request-ledger-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const scope={deviceId:'fixture',runId:randomUUID(),leaseId:randomUUID(),configurationHash:'a'.repeat(64),caseHash:'b'.repeat(64)};
 return {dir,scope,requestId:randomUUID()};
}

test('process exit after a durable request claim prevents admission in another generation',t=>{
 const {dir,scope,requestId}=fixture(t),moduleUrl=new URL('../dist/infrastructure/managed-service-ledger.js',import.meta.url);
 const code=`import {createServiceRequestLedger} from ${JSON.stringify(moduleUrl.href)};\n`+
  `if(!createServiceRequestLedger(${JSON.stringify(dir)},${JSON.stringify(scope)})(${JSON.stringify(requestId)}))process.exit(1);`;
 execFileSync(process.execPath,['--input-type=module','--eval',code]);
 const later={...scope,runId:randomUUID(),leaseId:randomUUID()};
 assert.equal(createServiceRequestLedger(dir,later)(requestId),null);
 assert.deepEqual(inspectServiceRequest(dir,scope.deviceId,requestId),{...scope,status:null});
 // Ambiguous claims still occupy their slot.
 const [file]=readdirSync(dir);
 writeFileSync(join(dir,file),'{"schemaVersion":');
 assert.equal(createServiceRequestLedger(dir,later)(requestId),null);
 assert.throws(()=>inspectServiceRequest(dir,scope.deviceId,requestId));
});

test('independent listeners share durable admission and return no previous answer',async t=>{
 const {dir,scope,requestId}=fixture(t),previous=process.env.CONSILIUM_SERVICE_TOKEN;
 process.env.CONSILIUM_SERVICE_TOKEN='e'.repeat(64);
 t.after(()=>{if(previous===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=previous;});
 const getPort=()=>new Promise((resolve,reject)=>{
  const server=createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{
   const {port}=server.address();server.close(()=>resolve(port));
  });
 });
 let calls=0;
 for(const generation of [1,2]){
  const port=await getPort(),ctl=new AbortController();
  const policy={port,idleMs:5000,maxJobs:1,queueLimit:1,jobTimeoutMs:2000};
  const current=generation===1?scope:{...scope,runId:randomUUID(),leaseId:randomUUID()};
  const serving=serveCouncilQueue(policy,async()=>{calls++;return {status:'completed',answer:'private response',cleanupConfirmed:true};},ctl.signal,createServiceRequestLedger(dir,current));
  try{
   // Node schedules the listener bind on next tick. Wait for readiness before
   // the single submission so a connect failure cannot be retried as work.
   await delay(20);
   const response=await submitServiceTask({port,timeoutMs:2000,task:'private task',requestId});
   assert.equal(response.status,generation===1?'completed':'busy');
   if(generation===2)assert.equal(response.answer,undefined);
  }finally{ctl.abort();await serving;}
 }
 assert.equal(calls,1);
 assert.deepEqual(inspectServiceRequest(dir,scope.deviceId,requestId),{...scope,status:'completed'});
 for(const file of readdirSync(dir))assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/private (?:task|response)/);
});
