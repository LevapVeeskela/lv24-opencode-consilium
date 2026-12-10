import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {runSupervisedManagedService,parseSupervisedManagedService,tryDeviceLease} from '../dist/index.js';
import {parseManagedCouncil,managedCouncilIdentity} from '../dist/infrastructure/managed-council.js';
async function port(){
 const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;
}
async function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w29-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'one',port:await port(),gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 let servicePort=await port();while(servicePort===a.port)servicePort=await port();
 const council={launches:[a],experts:[{name:'review',profileId:'one'}],chair:'one',service:{port:servicePort,idleMs:1000,maxJobs:2,queueLimit:1,jobTimeoutMs:1000},deadlineMs:5000,allowLaunch:true};
 const spec={council,maxStarts:2,backoffMs:100,deadlineMs:15000,allowRestart:true};
 function receipt(reason='listener-error',accepted=0,overrides={}){
  const runId=randomUUID(),{caseHash,configurationHash}=managedCouncilIdentity(parseManagedCouncil(council));
  const intent={schemaVersion:1,runId,caseHash,configurationHash,mode:'service',deviceId:'test',leaseId:randomUUID(),ports:[a.port],servicePort};
  const r={...intent,status:reason==='listener-error'?'partial':reason==='deadline-or-cancelled'?'unconfirmed':'completed',execution:true,ownedProcessesExited:true,portsClosed:true,leaseStatus:'released',evidenceRecorded:true,...(reason==='deadline-or-cancelled'?{unexpectedServerExit:true}:{}),service:{accepted,completed:0,reason,rows:Array.from({length:accepted},()=>({requestId:randomUUID(),status:'unconfirmed'}))},...overrides};
  const path=join(dir,'managed-council-'+runId+'.json');writeFileSync(path,JSON.stringify(intent));writeFileSync(path+'.result',JSON.stringify(r));
  return r;
 }
 return {dir,a,spec,receipt};
}
test('supervisor dry run validates local service, never dispatches, and rejects unsafe bounds',async t=>{
 const {spec}=await fixture(t);let calls=0;
 const r=await runSupervisedManagedService(spec,{dryRun:true},async()=>{calls++;throw Error('must not dispatch')});
 assert.equal(r.status,'planned');assert.equal(r.automaticReplay,false);assert.equal(calls,0);
 assert.throws(()=>parseSupervisedManagedService({...spec,maxStarts:5}));
 assert.throws(()=>parseSupervisedManagedService({...spec,allowRestart:false}));
 assert.throws(()=>parseSupervisedManagedService({...spec,council:{...spec.council,service:undefined,task:'test'}}));
});
test('supervisor restarts exactly once after correlated zero-job terminal listener or model loss',async t=>{
 const {spec,receipt}=await fixture(t);
 for(const reason of ['listener-error','deadline-or-cancelled']){
  let calls=0;
  const r=await runSupervisedManagedService(spec,{},async()=>++calls===1?receipt(reason):receipt('idle'));
  assert.equal(r.status,'completed');assert.equal(r.restarts,1);assert.equal(r.automaticReplay,false);assert.equal(calls,2);assert.ok(r.attempts.every(x=>x.cleanupVerified));
 }
});
test('supervisor never retries after accepted work, clean idle, stop, missing receipt or contradictory evidence',async t=>{
 const {spec,receipt,dir}=await fixture(t);
 for(const [make,expected] of [
  [()=>receipt('listener-error',1),'restart-not-safe'],
  [()=>receipt('operator-stop'),'operator-stop'],
  [()=>receipt('idle'),'idle'],
  [()=>receipt('listener-error',0,{leaseStatus:'retained'}),'cleanup-or-service-state-unconfirmed'],
  [()=>receipt('listener-error',0,{service:{accepted:0,completed:0,reason:'listener-error',rows:[{requestId:randomUUID(),status:'completed'}]}}),'cleanup-or-service-state-unconfirmed'],
  [()=>{const r=receipt();rmSync(join(dir,'managed-council-'+r.runId+'.json.result'));return r;},'cleanup-or-service-state-unconfirmed'],
  [()=>{const r=receipt();const path=join(dir,'managed-council-'+r.runId+'.json.result');const t=JSON.parse(readFileSync(path,'utf8'));t.configurationHash='c'.repeat(64);writeFileSync(path,JSON.stringify(t));return r;},'cleanup-or-service-state-unconfirmed'],
  [()=>{const r=receipt();const path=join(dir,'managed-council-'+r.runId+'.json');const j=JSON.parse(readFileSync(path,'utf8')),terminal=JSON.parse(readFileSync(path+'.result','utf8'));r.configurationHash=j.configurationHash=terminal.configurationHash='c'.repeat(64);writeFileSync(path,JSON.stringify(j));writeFileSync(path+'.result',JSON.stringify(terminal));return r;},'cleanup-or-service-state-unconfirmed'],
  [()=>{const r=receipt('listener-error',1);const path=join(dir,'managed-council-'+r.runId+'.json.result');const terminal=JSON.parse(readFileSync(path,'utf8'));terminal.service.rows[0].requestId=randomUUID();writeFileSync(path,JSON.stringify(terminal));return r;},'cleanup-or-service-state-unconfirmed']
 ]){
  let calls=0;const r=await runSupervisedManagedService(spec,{},async()=>{calls++;return make()});
  assert.equal(r.reason,expected);assert.equal(calls,1);
 }
});
test('supervisor refuses occupied foreign port or new lease and never mutates either',async t=>{
 const {spec,receipt,dir}=await fixture(t);const s=createServer();
 await new Promise(r=>s.listen(spec.council.service.port,'127.0.0.1',r));t.after(()=>s.close());
 let calls=0;const run=async()=>{calls++;return receipt()};
 const occupied=await runSupervisedManagedService(spec,{},run);
 assert.equal(occupied.reason,'port-not-free');assert.equal(s.listening,true);assert.equal(calls,1);
 const lease=tryDeviceLease(dir,'test');assert.ok(lease);t.after(()=>lease.release());
 const busy=await runSupervisedManagedService(spec,{},run);assert.equal(busy.reason,'device-lease-not-free');assert.equal(calls,2);assert.equal(tryDeviceLease(dir,'test'),undefined);
});
test('supervisor bounds attempts and honors cancellation during restart delay',async t=>{
 const {spec,receipt}=await fixture(t);let calls=0;
 const r=await runSupervisedManagedService(spec,{},async()=>{calls++;return receipt()});
 assert.equal(r.reason,'restart-limit');assert.equal(calls,2);
 const missing=await runSupervisedManagedService(spec,{},async()=>{throw Error('unknown execution');});assert.equal(missing.executionUnknown,true);assert.equal(missing.starts,1);assert.equal(missing.restarts,0);
 const same=receipt();const stale=await runSupervisedManagedService(spec,{},async()=>same);
 assert.equal(stale.reason,'cleanup-or-service-state-unconfirmed');
 const ctl=new AbortController();let cancelledCalls=0;
 const c=await runSupervisedManagedService({...spec,backoffMs:1000},{signal:ctl.signal},async()=>{cancelledCalls++;const r=receipt();setTimeout(()=>ctl.abort(),50);return r;});
 assert.equal(c.status,'cancelled');assert.equal(cancelledCalls,1);
});

// Real OS-owned synthetic runtime (not LLM inference): first launch exits
// after authenticated readiness; second remains until the service idle gate.
test('POSIX supervisor restarts a real self-terminating owned server before any accepted job',{skip:process.platform==='win32',timeout:45000},async t=>{
 const {spec,dir,a}=await fixture(t);
 const header=Buffer.alloc(24);header.write('GGUF');header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(1n,16);writeFileSync(a.modelFile,header);
 const marker=join(dir,'started-once');
 const script='#!/usr/bin/env node\n'+
  'const fs=require("node:fs"),http=require("node:http");const args=process.argv.slice(2),get=k=>args[args.indexOf(k)+1];'+
  'const first=!fs.existsSync('+JSON.stringify(marker)+');fs.writeFileSync('+JSON.stringify(marker)+',"started");'+
  'const key=fs.readFileSync(get("--api-key-file"),"utf8").trim(),alias=get("--alias");let scheduled=false;'+
  'http.createServer((req,res)=>{if(req.headers.authorization!=="Bearer "+key){res.writeHead(401);return res.end();}if(req.url!=="/v1/models"){res.writeHead(404);return res.end();}res.setHeader("content-type","application/json");res.end(JSON.stringify({data:[{id:alias}]}));if(first&&!scheduled){scheduled=true;setTimeout(()=>process.exit(17),700);}}).listen(Number(get("--port")),"127.0.0.1");\n';
 writeFileSync(a.executable,script,{mode:0o700});
 const old=process.env.CONSILIUM_SERVICE_TOKEN;process.env.CONSILIUM_SERVICE_TOKEN=randomBytes(32).toString('hex');
 t.after(()=>{if(old===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=old;});
 const input={...spec,council:{...spec.council,launches:[{...a,startupMs:5000,requestTimeoutMs:2000}],service:{...spec.council.service,idleMs:2500},deadlineMs:12000},deadlineMs:25000};
 const r=await runSupervisedManagedService(input);
 assert.equal(r.status,'completed',JSON.stringify(r));assert.equal(r.starts,2);assert.equal(r.restarts,1);
 assert.equal(r.attempts[0].reason,'deadline-or-cancelled');assert.equal(r.attempts[0].accepted,0);
 assert.equal(r.attempts[1].reason,'idle');assert.ok(r.attempts.every(a=>a.cleanupVerified));
});
