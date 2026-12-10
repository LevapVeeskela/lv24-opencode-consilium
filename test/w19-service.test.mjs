import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,createConnection} from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {serveCouncilQueue,submitServiceTask,controlManagedService,parseManagedCouncil,runManagedCouncil} from '../dist/index.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function ready(p){for(let i=0;i<100;i++){if(await new Promise(r=>{const s=createConnection({host:'127.0.0.1',port:p});s.once('connect',()=>{s.destroy();r(true)});s.once('error',()=>r(false));}))return;await sleep(20);}throw Error('Listener not ready');}
function key(t){const old=process.env.CONSILIUM_SERVICE_TOKEN;process.env.CONSILIUM_SERVICE_TOKEN='a'.repeat(64);t.after(()=>{if(old===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=old;});}
test('foreground service serializes clients, refuses duplicate IDs and returns answers without persisting them',async t=>{
 key(t);const p=await port(),ctl=new AbortController();t.after(()=>ctl.abort());
 const policy={port:p,idleMs:5000,maxJobs:2,queueLimit:2,jobTimeoutMs:2000};let active=0,peak=0,calls=0,release,entered;
 const gate=new Promise(r=>release=r),first=new Promise(r=>entered=r);
 const serving=serveCouncilQueue(policy,async task=>{calls++;active++;peak=Math.max(peak,active);if(calls===1){entered();await gate;}active--;return {status:'completed',answer:task,cleanupConfirmed:true,report:{completed:1}};},ctl.signal);
 await ready(p);
 const id=randomUUID(),a=submitServiceTask({port:p,task:'alpha',timeoutMs:10000,requestId:id});await first;
 const duplicate=await submitServiceTask({port:p,task:'duplicate',timeoutMs:10000,requestId:id});assert.equal(duplicate.status,'busy');
 const b=submitServiceTask({port:p,task:'beta',timeoutMs:10000});release();
 const result=await Promise.all([a,b]);assert.deepEqual(result.map(x=>x.answer),['alpha','beta']);const receipt=await serving;
 assert.equal(receipt.completed,2);assert.equal(receipt.reason,'job-limit');assert.equal(peak,1);assert.equal(calls,2);assert.ok(!JSON.stringify(receipt).includes('alpha'));assert.ok(!JSON.stringify(receipt).includes('beta'));
});
test('service rejects wrong key and halts after uncertain job without dispatching queued task',async t=>{
 key(t);const p=await port(),ctl=new AbortController();t.after(()=>ctl.abort());
 let calls=0,release,entered;const gate=new Promise(r=>release=r),first=new Promise(r=>entered=r);
 const serving=serveCouncilQueue({port:p,idleMs:5000,maxJobs:4,queueLimit:1,jobTimeoutMs:2000},async()=>{calls++;entered();await gate;return {status:'unconfirmed'};},ctl.signal);
 await ready(p);process.env.CONSILIUM_SERVICE_TOKEN='b'.repeat(64);
 const unauthorized=await submitServiceTask({port:p,task:'unauthorized',timeoutMs:2000});assert.equal(unauthorized.status,'unauthorized');process.env.CONSILIUM_SERVICE_TOKEN='a'.repeat(64);
 const a=submitServiceTask({port:p,task:'first',timeoutMs:5000});await first;
 const b=submitServiceTask({port:p,task:'queued',timeoutMs:5000});await sleep(100);
 assert.equal((await submitServiceTask({port:p,task:'overflow',timeoutMs:2000})).status,'busy');release();await Promise.all([a,b]);const r=await serving;
 assert.equal(r.status,'partial');assert.equal(r.reason,'job-unconfirmed');assert.equal(calls,1);assert.equal(r.accepted,2);assert.ok(r.rows.some(x=>x.status==='skipped'));
});

test('service mode is explicit local-only, bounded and mutually exclusive with task modes',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'consilium-service-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'local',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const base={launches:[a],experts:[{name:'review',profileId:'local'}],chair:'local',deadlineMs:5000,allowLaunch:true,service:{port:18085,idleMs:1000,maxJobs:2,queueLimit:1,jobTimeoutMs:2000}};
 const r=await runManagedCouncil(base,{dryRun:true});assert.equal(r.mode,'service');assert.equal(r.execution,false);
 assert.throws(()=>parseManagedCouncil({...base,task:'conflict'}));assert.throws(()=>parseManagedCouncil({...base,service:{...base.service,port:a.port}}));assert.throws(()=>parseManagedCouncil({...base,service:{...base.service,jobTimeoutMs:6000}}));
 const old=process.env.CONSILIUM_SERVICE_TOKEN;delete process.env.CONSILIUM_SERVICE_TOKEN;try{const r=await runManagedCouncil(base);assert.equal(r.status,'credential-missing');assert.equal(r.execution,false);}finally{if(old!==undefined)process.env.CONSILIUM_SERVICE_TOKEN=old;}
});

test('residency-aware scheduler groups independent tasks only with explicit permission and halts on uncertain cleanup',async t=>{
 const {runManagedTaskSchedule}=await import('../dist/index.js');
 const dir=mkdtempSync(join(tmpdir(),'consilium-schedule-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'local',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const topology={launches:[a],experts:[{name:'review',profileId:'local'}],chair:'local'};
 const input={variants:[{id:'one',...topology},{id:'two',...topology,launches:[{...a,contextTokens:8192}]}],tasks:[{id:'a',variantId:'one',task:'Return A.'},{id:'b',variantId:'two',task:'Return B.'},{id:'c',variantId:'one',task:'Return C.'}],order:'fifo',deadlineMs:60000,perBatchDeadlineMs:10000,allowLaunch:true};
 assert.equal((await runManagedTaskSchedule(input,{dryRun:true})).plannedBatches,3);
 const grouped={...input,order:'group-independent'};const preview=await runManagedTaskSchedule(grouped,{dryRun:true});assert.deepEqual(preview.batches.map(x=>x.taskIds),[['a','c'],['b']]);
 let calls=0;
 const r=await runManagedTaskSchedule(grouped,{},async m=>{calls++;const r=await runManagedCouncil(m,{dryRun:true});return {...r,status:'completed',execution:true,ownedProcessesExited:true,leaseStatus:'released',evidenceRecorded:true,report:{status:'completed',completed:m.tasks?.length??1,correct:null},...(m.tasks?{answers:m.tasks.map(t=>({caseId:t.id,answer:t.task}))}:{answer:m.task})};});
 assert.equal(r.status,'completed');assert.equal(calls,2);assert.deepEqual(r.answers.map(x=>x.taskId),['a','b','c']);assert.deepEqual(r.answers.map(x=>x.answer),['Return A.','Return B.','Return C.']);
 calls=0;const bad=await runManagedTaskSchedule(grouped,{},async()=>{calls++;return {status:'unconfirmed',execution:true,leaseStatus:'retained'};});assert.equal(calls,1);assert.equal(bad.status,'partial');assert.deepEqual(bad.receipts.map(x=>x.status),['unconfirmed','skipped']);
});

test('service never releases an answer without affirmative worker cleanup proof',async t=>{
 key(t);const p=await port(),ctl=new AbortController();t.after(()=>ctl.abort());
 let calls=0,release,entered;
 const gate=new Promise(r=>release=r),first=new Promise(r=>entered=r);
 t.after(()=>release());
 const serving=serveCouncilQueue({port:p,idleMs:5000,maxJobs:3,queueLimit:2,jobTimeoutMs:2000},async()=>{
  calls++;entered();await gate;return {status:'completed',answer:'must-not-escape'};
 },ctl.signal);
 await ready(p);
 const a=submitServiceTask({port:p,task:'first',timeoutMs:5000});await first;
 const b=submitServiceTask({port:p,task:'queued',timeoutMs:5000});
 for(let i=0;i<100;i++){if((await controlManagedService({action:'status',port:p,timeoutMs:1000})).queued===1)break;await sleep(20);}
 assert.equal((await controlManagedService({action:'status',port:p,timeoutMs:1000})).queued,1);
 release();const answers=await Promise.all([a,b]),receipt=await serving;
 assert.ok(answers.every(x=>x.status!=='completed'&&x.answer===undefined));
 assert.equal(receipt.reason,'job-unconfirmed');assert.equal(receipt.completed,0);assert.equal(calls,1);
 assert.equal(receipt.rows.filter(r=>r.status==='skipped').length,1);
 assert.ok(!JSON.stringify(receipt).includes('must-not-escape'));
});
test('service rejects ambiguous request JSON without dispatch and still serves a valid request',async t=>{
 key(t);const p=await port(),ctl=new AbortController();t.after(()=>ctl.abort());let calls=0;
 const serving=serveCouncilQueue({port:p,idleMs:5000,maxJobs:1,queueLimit:1,jobTimeoutMs:2000},async(task)=>{
  calls++;return {status:'completed',answer:task,cleanupConfirmed:true};
 },ctl.signal);
 await ready(p);const requestId=randomUUID();
 const malformed=await fetch('http://127.0.0.1:'+p+'/v1/task',{method:'POST',headers:{authorization:'Bearer '+process.env.CONSILIUM_SERVICE_TOKEN,'content-type':'application/json'},body:'{"requestId":"'+requestId+'","task":"first","\\u0074ask":"second"}'});
 assert.equal(malformed.status,400);await malformed.text();assert.equal(calls,0);
 const accepted=await submitServiceTask({port:p,requestId,task:'valid',timeoutMs:2000});
 assert.equal(accepted.answer,'valid');assert.equal(calls,1);assert.equal((await serving).completed,1);
});
test('service clients reject ambiguous responses, empty answers and contradictory counters',async t=>{
 key(t);const p=await port();let mode='duplicate';
 const server=createHttpServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  res.setHeader('content-type','application/json');
  if(req.url==='/v1/status'){res.end(JSON.stringify({status:'serving',active:true,closing:false,queued:1,accepted:1,completed:1,maxJobs:4}));return;}
  const {requestId}=JSON.parse(body);
  res.end(mode==='duplicate'?'{"requestId":"'+requestId+'","status":"failed","status":"completed","answer":"ambiguous"}':JSON.stringify({requestId,status:'completed',answer:'  '}));
 });
 await new Promise((r,j)=>{server.once('error',j);server.listen(p,'127.0.0.1',r);});
 t.after(()=>{server.closeAllConnections();server.close();});
 assert.equal((await submitServiceTask({port:p,task:'synthetic',timeoutMs:2000})).status,'unconfirmed');
 mode='empty';assert.equal((await submitServiceTask({port:p,task:'synthetic',timeoutMs:2000})).status,'unconfirmed');
 assert.equal((await controlManagedService({action:'status',port:p,timeoutMs:2000})).status,'unconfirmed');
});
test('CPU-only queue churn: four full generations, 64 synthetic jobs and no leaked listener',async t=>{
 key(t);let total=0;
 for(let generation=0;generation<4;generation++){
  const p=await port(),ctl=new AbortController();t.after(()=>ctl.abort());let active=0,peak=0,calls=0;
  const serving=serveCouncilQueue({port:p,idleMs:5000,maxJobs:16,queueLimit:4,jobTimeoutMs:2000},async task=>{
   calls++;active++;peak=Math.max(peak,active);await sleep(2);active--;return {status:'completed',answer:task,cleanupConfirmed:true};
  },ctl.signal);
  await ready(p);
  for(let offset=0;offset<16;offset+=4){
   const tasks=Array.from({length:4},(_,i)=>'synthetic-'+generation+'-'+(offset+i));
   const replies=await Promise.all(tasks.map(task=>submitServiceTask({port:p,task,timeoutMs:5000})));
   assert.deepEqual(replies.map(r=>r.answer),tasks);
  }
  const r=await serving;assert.equal(r.status,'completed');assert.equal(r.reason,'job-limit');
  assert.equal(r.accepted,16);assert.equal(r.completed,16);assert.equal(calls,16);assert.equal(peak,1);total+=r.completed;
  assert.equal(new Set(r.rows.map(x=>x.requestId)).size,16);
  const listener=await new Promise(r=>{const s=createConnection({host:'127.0.0.1',port:p});s.once('connect',()=>{s.destroy();r(true)});s.once('error',()=>r(false));});
  assert.equal(listener,false);
 }
 assert.equal(total,64);
});
