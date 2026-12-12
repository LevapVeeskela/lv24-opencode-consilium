import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes,createHmac} from 'node:crypto';
import {once} from 'node:events';
import {cpSync,existsSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {createConnection,createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {submitServiceTask} from '../dist/infrastructure/managed-service-queue.js';
import {inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {observeProcessRssAsync} from '../dist/infrastructure/managed-process-identity.js';
import {createW39ProcessSampler} from '../scripts/w39-campaign-runner.mjs';

const host='127.0.0.1';
async function freePort(){
 const s=createServer().listen(0,host);await once(s,'listening');
 const {port}=s.address();await new Promise(r=>s.close(r));return port;
}
async function probeListener(port){
 const s=createConnection({host,port});
 const result=new Promise((resolve,reject)=>{
  s.setTimeout(300);
  s.once('connect',()=>resolve(true));
  s.once('timeout',()=>resolve(undefined));
  s.once('error',e=>{
   if(e.code==='ECONNREFUSED')resolve(false);
   else if(e.code==='ECONNRESET')resolve(undefined);
   else reject(e);
  });
 });
 try{return await result;}finally{s.destroy();}
}
// Darwin may reset a connection already pending when the owning process
// group dies. Reset/timeout is inconclusive, never evidence of closure.
async function listening(port,probe=probeListener){
 for(let i=0;i<5;i++){
  const result=await probe(port);
  if(result===true||result===false)return result;
  if(i<4)await pause(50);
 }
 throw Error('Loopback listener observation unconfirmed');
}
test('worker listener probe retries uncertainty without treating reset as closure',async()=>{
 const probe=states=>async()=>states.shift();
 assert.equal(await listening(12345,probe([undefined,true])),true);
 assert.equal(await listening(12345,probe([undefined,false])),false);
 await assert.rejects(listening(12345,probe([undefined,undefined,undefined,undefined,undefined])),/unconfirmed/);
 await assert.rejects(listening(12345,async()=>{throw Error('unexpected socket error');}),/unexpected socket error/);
});
async function until(check,ms=90000){
 const end=Date.now()+ms;
 do{if(await check())return;await pause(50);}while(Date.now()<end);
 assert.fail('Timed out waiting for owned fixture');
}

// Replace only the model executable in an isolated copy. Exercise real coordinator,
// worker, projection, queue, lease, Job/watchdog and loopback provider transport.
function fakeModel(){
 const arg=k=>process.argv[process.argv.indexOf(k)+1],model=arg('--alias');
 const frame=value=>'data: '+JSON.stringify({model,...value})+'\n\n';
 require('node:http').createServer((req,res)=>{
  req.resume();
  if(req.method==='GET'){res.end(JSON.stringify({data:[{id:model}]}));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end(frame({choices:[{index:0,delta:{role:'assistant',content:'private answer'},finish_reason:null}]})+
   frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+frame({choices:[],usage:{prompt_tokens:7,completion_tokens:2}})+'data: [DONE]\n\n');
 }).listen(Number(arg('--port')),'127.0.0.1');
}
function listener(port,stopKey){
 const server=require('node:net').createServer(s=>s.on('data',b=>{if(b.toString()===stopKey)process.exit(0);}));
 server.listen(port,'127.0.0.1',()=>process.send('ready'));
 setTimeout(()=>process.exit(1),120000);
}
async function fixture(t,mode){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w34-')),root=join(dir,'dist'),infra=join(root,'infrastructure');
 const port=await freePort(),stopKey=randomBytes(32).toString('hex');
 t.after(async()=>{
  // The red baseline leaves this synthetic listener behind. No stored PID kills.
  if(await listening(port)){
   const s=createConnection({host,port});s.on('error',()=>{});s.end(stopKey);
   await until(async()=>!await listening(port),5000);
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 cpSync(new URL('../dist/',import.meta.url),root,{recursive:true,filter:path=>!path.endsWith('.map')&&!path.endsWith('.ts')});
 writeFileSync(join(root,'package.json'),'{"type":"module"}');
 const owner=join(infra,'managed-server-owner.js'),worker=join(root,'interfaces','worker','managed-council-worker.js');
 renameSync(owner,owner+'.mjs');renameSync(worker,worker+'.mjs');
 const fake=join(dir,'fake.cjs');writeFileSync(fake,'('+fakeModel+')()');
 writeFileSync(owner,[
  "import * as real from './managed-server-owner.js.mjs';",
  'export function launchManagedServer(exe,args,cwd,env){',
  ' const worker=exe===process.execPath;',
  ' const owner=real.launchManagedServer(process.execPath,worker?args:['+JSON.stringify(fake)+',...args],cwd,env);',
  ' return Object.assign(owner,{worker});',
  '}',
  'export async function awaitManagedServerCleanup(owner){',
  ' const cleaned=await real.awaitManagedServerCleanup(owner);',
  ' if(owner.worker && '+(mode==='gate')+'){',
  '  const {writeFileSync,existsSync}=await import("node:fs");',
  '  writeFileSync('+JSON.stringify(join(dir,'waiting'))+',"1");',
  '  for(let i=0;i<600&&!existsSync('+JSON.stringify(join(dir,'release'))+');i++)await new Promise(r=>setTimeout(r,50));',
  '  return false;',
  ' }',
  ' return cleaned && !(owner.worker && '+(mode==='uncertain')+');',
  '}'
 ].join('\n'));
 const grand='('+listener+')('+port+','+JSON.stringify(stopKey)+')';
 writeFileSync(worker,[
  "import {spawn} from 'node:child_process';import {once} from 'node:events';",
  "if(process.env.CONSILIUM_SERVICE_TOKEN||process.env.W34_FOREIGN_SECRET)throw Error('broad environment');",
  'const c=spawn(process.execPath,["-e",'+JSON.stringify(grand)+'],{env:{SystemRoot:process.env.SystemRoot},detached:process.platform==="win32",windowsHide:true,stdio:["ignore","ignore","ignore","ipc"]});',
  "await once(c,'message');c.disconnect();c.unref();",
  mode==='recover'?[
   "import {writeFileSync,existsSync} from 'node:fs';import {serveWorkerChannel} from '../../infrastructure/managed-worker-channel.js';",
   "if(!existsSync('timed-out'))await serveWorkerChannel(async()=>{writeFileSync('timed-out','1');await new Promise(()=>{});});",
   "else if(!existsSync('malformed'))await serveWorkerChannel(async()=>{writeFileSync('malformed','1');return {schemaVersion:1};});",
   "else await import('./managed-council-worker.js.mjs');"
  ].join('\n'):mode==='hang'?'setInterval(()=>{},1000);':mode==='telemetry'?"await new Promise(r=>setTimeout(r,4000));await import('./managed-council-worker.js.mjs');":"await import('./managed-council-worker.js.mjs');",
  mode==='bad-exit'?"process.exitCode=7;":''
 ].join('\n'));
 const executable=join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile=join(dir,'model.gguf');
 writeFileSync(executable,'fixture');const header=Buffer.alloc(24);header.write('GGUF');header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(1n,16);writeFileSync(modelFile,header);
 const launch={executable,modelFile,profileId:'local',port:await freePort(),gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:90000,requestTimeoutMs:10000,allowLaunch:true};
 const input={launches:[launch],experts:[{name:'review',profileId:'local'}],chair:'local',task:'private prompt',deadlineMs:180000,allowLaunch:true};
 const module=pathToFileURL(join(infra,'managed-council.js')).href;
 return {module,run:(await import(module)).runManagedCouncil,input,dir,port};
}
test('W39 process telemetry follows real synthetic supervised model and worker through durable cleanup',{skip:!['win32','linux'].includes(process.platform),timeout:150000},async t=>{
 const {module,input,dir}=await fixture(t,'telemetry'),port=await freePort(),ctl=new AbortController();
 const {runSupervisedManagedService}=await import(new URL('../application/supervised-managed-service.js',module).href);
 const {task,...base}=input;
 const requestId=randomBytes(16).toString('hex');
 const uuid=requestId.slice(0,8)+'-'+requestId.slice(8,12)+'-4'+requestId.slice(13,16)+'-a'+requestId.slice(17,20)+'-'+requestId.slice(20);
 const sources=[],observed=new Set();
 const sampler=createW39ProcessSampler(async target=>{
  const result=await observeProcessRssAsync(target);if(result.status==='observed')observed.add(target.pid+'|'+target.identity);return result;
 },{intervalMs:100});
 const previous=process.env.CONSILIUM_SERVICE_TOKEN;process.env.CONSILIUM_SERVICE_TOKEN='c'.repeat(64);
 t.after(()=>{if(previous===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=previous;});
 const serving=runSupervisedManagedService({allowRestart:true,maxStarts:1,backoffMs:100,deadlineMs:180000,
  council:{...base,deadlineMs:150000,service:{port,maxJobs:1,queueLimit:1,idleMs:30000,jobTimeoutMs:120000}}},
  {signal:ctl.signal,onOwnedProcess:source=>{sources.push(source);sampler.track(source);}});
 let rows;
 try{
  await until(async()=>await listening(port)&&sources.length===1&&observed.size>0);
  const response=await submitServiceTask({port,task,requestId:uuid,timeoutMs:120000});
  assert.equal(response.status,'completed');
  const result=await serving;
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.equal(result.attempts[0].cleanupVerified,true);
  assert.equal(sources.length,2);
  rows=await sampler.finish();
  assert.deepEqual(rows.map(row=>row.role),['model','worker']);
  assert.equal(rows[1].requestId,uuid);
  for(const row of rows){
   assert.equal(row.runId,result.attempts[0].runId);
   assert.ok(row.target&&row.target.pid!==row.wrapperPid);
   assert.ok(row.samples.some(s=>s.status==='observed'&&s.rssBytes>0),JSON.stringify(row));
  }
  const terminal=JSON.parse(readFileSync(join(dir,'managed-council-'+result.attempts[0].runId+'.json.result'),'utf8'));
  assert.deepEqual(terminal.processTargets,rows.map(({samples,...row})=>row));
  assert.equal(inspectDeviceLease(dir,'test').status,'missing');
 }finally{ctl.abort();await serving;if(!rows)await sampler.finish().catch(()=>{});}
});
test('worker success waits for owned descendant listener closure',{timeout:150000},async t=>{
 const {run,input,dir,port}=await fixture(t,'success');
 const result=await run(input);
 assert.equal(result.status,'completed',JSON.stringify(result));assert.equal(result.answer,'private answer');
 assert.equal(await listening(port),false,'worker exit left its listening descendant alive');
 assert.equal(result.ownedProcessesExited,true);assert.equal(result.leaseStatus,'released');
 for(const file of readdirSync(dir).filter(f=>f.startsWith('managed-council-')))assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/private prompt|private answer/);
});
test('cancelling a live worker cleans its listener before release',{timeout:150000},async t=>{
 const {run,input,port}=await fixture(t,'hang'),ctl=new AbortController();
 const result=run(input,{signal:ctl.signal});
 try{await until(()=>listening(port));}finally{ctl.abort();}
 const r=await result;
 assert.equal(r.status,'unconfirmed');assert.equal(r.leaseStatus,'released');assert.equal(await listening(port),false);
});
test('coordinator death closes the worker tree and preserves the incomplete lease',{timeout:150000},async t=>{
 const {module,input,dir,port}=await fixture(t,'hang');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','userprofile','home'].includes(k.toLowerCase())));
 const code='import {runManagedCouncil} from '+JSON.stringify(module)+'; await runManagedCouncil('+JSON.stringify(input)+');';
 const c=spawn(process.execPath,['--input-type=module','-e',code],{windowsHide:true,env,stdio:'ignore'});
 const exit=once(c,'exit');
 try{await until(()=>listening(port));}finally{c.kill();await exit;}
 await until(async()=>!await listening(port)&&!await listening(input.launches[0].port),15000);
 assert.equal(inspectDeviceLease(dir,'test').status,'present');assert.ok(!readdirSync(dir).some(f=>f.endsWith('.result')));
});
test('missing worker cleanup proof suppresses a valid report and retains evidence and lease',{timeout:150000},async t=>{
 const {run,input,dir,port}=await fixture(t,'uncertain');
 const r=await run(input);
 assert.equal(r.status,'unconfirmed');assert.equal(r.answer,undefined);assert.equal(r.report,undefined);
 assert.equal(r.ownedProcessesExited,false);assert.equal(r.leaseStatus,'retained');assert.equal(await listening(port),false);
 assert.equal(inspectDeviceLease(dir,'test').leaseId,r.leaseId);
 assert.ok(readdirSync(dir).some(f=>f.startsWith('council-owned-')));assert.ok(!readdirSync(dir).some(f=>f.endsWith('.result')));
 assert.equal((await run(input)).status,'busy');assert.equal(inspectDeviceLease(dir,'test').leaseId,r.leaseId);
});
test('a valid report cannot mask nonzero worker exit',{timeout:150000},async t=>{
 const {run,input,port}=await fixture(t,'bad-exit');
 const r=await run(input);
 assert.equal(r.status,'unconfirmed');assert.equal(r.answer,undefined);
 assert.equal(r.ownedProcessesExited,true);assert.equal(r.leaseStatus,'released');assert.equal(await listening(port),false);
});
test('service waits for proof before replying and skips queued work if proof is missing',{timeout:150000},async t=>{
 const {run,input,dir}=await fixture(t,'gate'),port=await freePort();
 process.env.CONSILIUM_SERVICE_TOKEN='a'.repeat(64);
 t.after(()=>{delete process.env.CONSILIUM_SERVICE_TOKEN;});
 const {task,...base}=input,ctl=new AbortController();
 const serving=run({...base,service:{port,maxJobs:2,queueLimit:2,idleMs:30000,jobTimeoutMs:120000}},{signal:ctl.signal});
 let firstDone=false;
 try{
  await until(()=>listening(port));
  const a=submitServiceTask({port,task,timeoutMs:120000}).finally(()=>firstDone=true);
  await until(()=>existsSync(join(dir,'waiting')));
  const b=submitServiceTask({port,task:'queued',timeoutMs:120000});
  const {controlManagedService}=await import('../dist/infrastructure/managed-service-queue.js');
  await until(async()=>(await controlManagedService({action:'status',port,timeoutMs:2000})).queued===1,5000);
  assert.equal(firstDone,false);
  writeFileSync(join(dir,'release'),'1');
  const [first,second,r]=await Promise.all([a,b,serving]);
  assert.equal(first.status,'unconfirmed');assert.equal(second.status,'unconfirmed');
  assert.equal(r.status,'unconfirmed');assert.equal(r.leaseStatus,'retained');
  assert.equal(r.service.completed,0);
  assert.deepEqual(r.service.rows.map(x=>x.status).sort(),['skipped','unconfirmed']);
  assert.equal(readFileSync(join(dir,'managed-council-'+r.runId+'.json.events'),'utf8').match(/worker-start/g).length,1);
 }finally{writeFileSync(join(dir,'release'),'1');ctl.abort();await serving;}
});
test('service continues after confirmed worker timeout and rejected report',{timeout:180000},async t=>{
 const {run,input,port:childPort,dir}=await fixture(t,'recover'),port=await freePort(),ctl=new AbortController();
 process.env.CONSILIUM_SERVICE_TOKEN='b'.repeat(64);
 t.after(()=>{delete process.env.CONSILIUM_SERVICE_TOKEN;});
 const {task,...base}=input;
 const serving=run({...base,service:{port,maxJobs:3,queueLimit:2,idleMs:30000,jobTimeoutMs:12000}},{signal:ctl.signal});
 try{
  await until(()=>listening(port));
  const submit=()=>submitServiceTask({port,task,timeoutMs:60000});
  const first=await submit();
  assert.equal(first.status,'unconfirmed');assert.equal(await listening(childPort),false);
  assert.equal(await listening(port),true,'service stopped after confirmed job timeout');
  const second=await submit();
  assert.equal(second.status,'unconfirmed');assert.equal(await listening(childPort),false);
  assert.equal(await listening(port),true,'service stopped after confirmed invalid report');
  const last=await submit();assert.equal(last.answer,'private answer');assert.equal(await listening(childPort),false);
  const r=await serving;assert.equal(r.service.completed,1);assert.equal(r.status,'partial');assert.equal(r.leaseStatus,'released');
  assert.deepEqual(r.service.rows.map(x=>x.status),['unconfirmed','unconfirmed','completed']);
  assert.equal(readFileSync(join(dir,'managed-council-'+r.runId+'.json.events'),'utf8').match(/worker-start/g).length,3);
 }finally{ctl.abort();await serving;}
});
test('worker refuses an alternate listener without exposing the shared key or executing its manifest',{timeout:5000},async()=>{
 const {serveWorkerChannel}=await import('../dist/infrastructure/managed-worker-channel.js');
 const key=randomBytes(32),received=[];let called=false;
 const server=createServer(socket=>{
  socket.on('error',()=>{});
  socket.on('end',()=>socket.end());
  socket.on('data',chunk=>{
   received.push(chunk);
   if(received.length===1)socket.write(Buffer.concat([Buffer.alloc(32),Buffer.from('{"task":"forged"}\n')]));
  });
 }).listen(0,host);await once(server,'listening');
 process.env.CONSILIUM_WORKER_KEY=key.toString('hex');process.env.CONSILIUM_WORKER_PORT=String(server.address().port);
 try{
  await assert.rejects(serveWorkerChannel(async()=>{called=true;return {}}));
  assert.equal(called,false);assert.equal(Buffer.concat(received).includes(key),false);
 }finally{server.close();}
});
test('worker channel rejects unauthenticated, premature, oversized and duplicate messages',{timeout:15000},async()=>{
 const {openWorkerChannel}=await import('../dist/infrastructure/managed-worker-channel.js');
 await assert.rejects(openWorkerChannel('x'.repeat(512*1024)),/limit/);
 for(const mode of ['wrong-key','premature','oversize','duplicate','bad-challenge']){
  const channel=await openWorkerChannel({task:'private prompt'}),port=Number(channel.env.CONSILIUM_WORKER_PORT);
  const s=createConnection({host,port}),key=Buffer.from(channel.env.CONSILIUM_WORKER_KEY,'hex');
  try{
   await once(s,'connect');
   if(mode==='wrong-key'||mode==='premature'){
    let received=0;s.on('data',b=>received+=b.length);
    s.end(mode==='wrong-key'?Buffer.alloc(64):Buffer.concat([key,Buffer.from('{}')]));
    await once(s,'close');assert.equal(received,0);
   }else{
    const nonce=randomBytes(32);
    const tag=(role,context,body=Buffer.alloc(0))=>createHmac('sha256',key).update('consilium-worker-v1/'+role+'\0').update(context).update(body).digest();
    s.write(Buffer.concat([nonce,tag('hello',nonce)]));
    let data=Buffer.alloc(0);
    for await(const chunk of (async function*(){while(!data.subarray(32).includes(10)){const [b]=await once(s,'data');yield b;}})()){data=Buffer.concat([data,chunk]);}
    assert.deepEqual(data.subarray(0,32),tag('request',nonce,data.subarray(32,-1)));
    const body=Buffer.from(mode==='oversize'?'x'.repeat(65537):mode==='duplicate'?'{}{}':'{}');
    const proof=mode==='bad-challenge'?Buffer.alloc(32):tag('report',data.subarray(0,32),body);
    s.end(Buffer.concat([proof,body]));await once(s,'close');
   }
   assert.equal(channel.failed,true);assert.equal(channel.report,undefined);assert.equal(await listening(port),false);
  }finally{s.destroy();await channel.close();}
 }
});
