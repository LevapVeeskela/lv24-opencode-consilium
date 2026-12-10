import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {runManagedPlacementStudy,runManagedBenchmark,parseManagedPlacementStudy,inspectLaunchRecovery,inspectDeviceLease} from '../dist/index.js';
import {openResidentSession} from '../dist/infrastructure/managed-resident-session.js';
import {createLaunchJournal} from '../dist/infrastructure/managed-launch-journal.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w23-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'cpu-experts',port:18083,gpuIndex:0,gpuLayers:99,contextTokens:4096,kv:'q8_0',cpuMoe:true,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:1},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 writeFileSync(a.executable,'synthetic runtime');writeFileSync(a.modelFile,'synthetic weights');
 return {dir,a,b:{...a,profileId:'partial',cpuMoe:false,cpuMoeLayers:24}};
}
test('resident session reuses one owned lifecycle, and close waits for its terminal receipt',async()=>{
 let launches=0,inferences=0;
 const run=async(_spec,serve,opts)=>{launches++;await serve(async(prompt)=>{inferences++;return {answer:prompt,metrics:{inputTokens:1,outputTokens:1,ttftMs:1,wallMs:2}};},opts.signal);return {status:'completed',execution:true,ownedProcessExited:true,leaseStatus:'released',evidenceRecorded:true};};
 const s=openResidentSession({},256,run),signal=new AbortController().signal;
 const a=await s.submit('one',1000,signal),b=await s.submit('two',1000,signal);
 assert.equal(a.reused,false);assert.equal(b.reused,true);assert.equal(a.sessionId,b.sessionId);assert.equal(b.answer,'two');
 const terminal=await s.close();assert.equal(terminal.calls,2);assert.equal(terminal.leaseStatus,'released');assert.equal(launches,1);assert.equal(inferences,2);
 await assert.rejects(()=>s.submit('three',1000,signal));
});
test('resident startup failure rejects pending work without retry',async()=>{
 let launches=0;const s=openResidentSession({},256,async()=>{launches++;return {status:'unconfirmed',execution:false};});
 await assert.rejects(()=>s.submit('one',1000,new AbortController().signal));assert.equal((await s.close()).status,'unconfirmed');assert.equal(launches,1);
});
test('a crashed coordinator leaves journal and lease, with no recovery mutation',t=>{
 const {dir}=fixture(t),code="import {tryDeviceLease} from './dist/infrastructure/device-lease.js';import {createLaunchJournal} from './dist/infrastructure/managed-launch-journal.js';const dir=process.argv[1];const lease=tryDeviceLease(dir,'test');const j=createLaunchJournal(dir,{deviceId:'test',leaseId:lease.leaseId,profileId:'test',port:18083,configurationHash:'a'.repeat(64)});console.log(j.runId);process.exit(17);";
 const child=spawnSync(process.execPath,['--input-type=module','-e',code,dir],{encoding:'utf8'});assert.equal(child.status,17,child.stderr);
 const runId=child.stdout.trim(),before=readdirSync(dir).sort(),r=inspectLaunchRecovery({leaseDir:dir,runId});
 assert.equal(r.status,'completed');assert.equal(r.journalState,'incomplete');assert.equal(r.correlation,'matches');assert.equal(r.automaticReclamation,false);assert.equal(inspectDeviceLease(dir,'test').status,'present');assert.deepEqual(readdirSync(dir).sort(),before);
});

function study(t){
 const {a,b}=fixture(t);
 return {launches:[a,b],cases:['a','b','c'].map(id=>({id,task:'train '+id,expected:id})),heldOutCases:['d','e','f'].map(id=>({id,task:'hold '+id,expected:id})),trials:2,minCorrectPerTrial:3,minCorrectHeldOut:3,maxRamMiB:1000,maxVramMiB:1000,minContextTokens:4096,deadlineMs:60000,perRunDeadlineMs:5000,maxOutputTokens:32,allowLaunch:true};
}
test('placement selection requires disjoint held-out success and matched terminal receipts',async t=>{
 const spec=study(t),order=[];
 const preview=await runManagedPlacementStudy(spec,{dryRun:true});assert.equal(preview.status,'planned');assert.equal(preview.execution,false);
 assert.throws(()=>parseManagedPlacementStudy({...spec,heldOutCases:spec.cases}),/disjoint/);
 assert.throws(()=>parseManagedPlacementStudy({...spec,launches:[spec.launches[0],{...spec.launches[1],cpuMoe:true}]}));
 const run=failHeld=>async m=>{
  order.push(m.profileId);const r=await runManagedBenchmark(m,{dryRun:true}),held=m.cases[0].id==='d';
  const rows=m.cases.map((c,i)=>({trial:1,caseId:c.id,receipt:{status:'completed',leaseStatus:'released',metrics:{exactMatch:!(held&&failHeld&&i===0),wallMs:m.cpuMoe?100:50,peakMemory:{kind:'sampled-whole-host-memory',peakRamUsedMiB:100,peakVramUsedMiB:m.cpuMoe?100:200}}}}));
  return {...r,status:'completed',execution:true,ownedProcessExited:true,leaseStatus:'released',evidenceRecorded:true,launchRunId:randomUUID(),report:{completed:3,correct:held&&failHeld?2:3,rows}};
 };
 const r=await runManagedPlacementStudy(spec,{},run(true));assert.equal(r.status,'insufficient');assert.equal(r.recommendedProfile,null);assert.deepEqual(order,['cpu-experts','partial','partial','cpu-experts','partial']);
 const pass=await runManagedPlacementStudy(spec,{},run(false));assert.equal(pass.status,'completed');assert.equal(pass.recommendedProfile,'partial');
 let calls=0;const bad=await runManagedPlacementStudy(spec,{},async m=>{calls++;return {...await run(false)(m),leaseStatus:'retained'};});assert.equal(calls,1);assert.equal(bad.status,'partial');assert.equal(bad.recommendedProfile,null);
});
test('journal rejects contradictory terminal evidence',t=>{
 const {dir}=fixture(t),j=createLaunchJournal(dir,{deviceId:'test',leaseId:randomUUID(),profileId:'test',port:18083,configurationHash:'a'.repeat(64)});
 j.started(1);assert.throws(()=>j.terminal(false,'released'),/Invalid terminal transition/);
 const file=join(dir,'managed-launch-'+j.runId+'.jsonl');
 writeFileSync(file,readFileSync(file,'utf8')+JSON.stringify({kind:'terminal',exited:false,leaseStatus:'released',at:new Date().toISOString()})+'\n');
 assert.equal(inspectLaunchRecovery({leaseDir:dir,runId:j.runId}).status,'unavailable');
});

test('operator-gated MCP and plugin use the same local-only approved topology; tool args cannot choose paths',async t=>{
 const {dir,a}=fixture(t),file=join(dir,'manifest.json'),m={managedDeliberation:{launches:[a],experts:[{name:'review',profileId:a.profileId}],chair:a.profileId,rounds:1,findings:false,revisionRounds:0,task:'Template task',deadlineMs:10000,perPhaseDeadlineMs:5000,maxOutputTokens:128,reuseResident:true,allowLaunch:true}};
 writeFileSync(file,JSON.stringify(m));
 const previous=[process.env.CONSILIUM_MANAGED_MANIFEST,process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION];
 process.env.CONSILIUM_MANAGED_MANIFEST=file;delete process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION;
 t.after(()=>{for(const [i,k] of ['CONSILIUM_MANAGED_MANIFEST','CONSILIUM_MANAGED_ALLOW_EXECUTION'].entries()){if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}});
 const {handleMcpRequest}=await import('../dist/mcp.js'),{registerConsilium}=await import('../dist/plugin.js');
 const call=async args=>(await handleMcpRequest({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'consilium_managed_deliberation',arguments:args}})).result;
 const r=await call({task:'New test task'});assert.equal(JSON.parse(r.content[0].text).status,'planned');
 assert.equal((await call({task:'New test task',execute:true})).isError,true);
 assert.equal((await call({task:'New test task',executable:'other'})).isError,true);
 const tools=[];await registerConsilium({tool:{transform:async f=>f({add:v=>tools.push(v)})}});
 const managed=tools.find(x=>x.name==='managed');assert.ok(managed);assert.equal(JSON.parse((await managed.execute({task:'New test task'},{})).content[0].text).status,'planned');
 await assert.rejects(()=>managed.execute({task:'New test task',execute:true},{}),/disabled/);
});
test('authenticated service status and graceful stop skip queued work without claiming cleanup',async t=>{
 const {serveCouncilQueue,submitServiceTask,controlManagedService}=await import('../dist/index.js'),{createServer}=await import('node:net');
 const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const old=process.env.CONSILIUM_SERVICE_TOKEN;process.env.CONSILIUM_SERVICE_TOKEN='c'.repeat(64);t.after(()=>{if(old===undefined)delete process.env.CONSILIUM_SERVICE_TOKEN;else process.env.CONSILIUM_SERVICE_TOKEN=old;});
 const ctl=new AbortController();let release,entered,calls=0;
 const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);t.after(()=>{release();ctl.abort();});
 const running=serveCouncilQueue({port,idleMs:5000,maxJobs:4,queueLimit:2,jobTimeoutMs:5000},async()=>{calls++;entered();await gate;return {status:'completed',answer:'ok',cleanupConfirmed:true};},ctl.signal);
 const control=action=>controlManagedService({action,port,timeoutMs:1000});
 for(let i=0;i<50;i++){if((await control('status')).state==='serving')break;await new Promise(r=>setTimeout(r,20));}
 const first=submitServiceTask({port,task:'first',timeoutMs:5000});await ready;
 const queued=submitServiceTask({port,task:'queued',timeoutMs:5000});
 let status;for(let i=0;i<50;i++){status=await control('status');if(status.queued===1)break;await new Promise(r=>setTimeout(r,20));}assert.equal(status.queued,1);assert.equal(status.active,true);
 const stop=await control('stop');assert.equal(stop.state,'stop-requested');assert.equal(stop.cleanupConfirmed,false);release();assert.equal((await first).status,'completed');assert.notEqual((await queued).status,'completed');
 const r=await running;assert.equal(r.reason,'operator-stop');assert.equal(r.completed,1);assert.equal(calls,1);
});

test('native managed failure summary is bounded and excludes untrusted content',async()=>{
 const {managedFailureSummary}=await import('../dist/interfaces/plugin/managed-tool.js');
 const summary=managedFailureSummary({status:'partial',task:'SECRET_CONTENT',answer:'SECRET_CONTENT',receipts:[{status:'completed',answer:'SECRET_CONTENT'},{status:'unconfirmed'}],sessions:[{failureStage:'resident-response-validation'},{failureStage:'SECRET_CONTENT'}]});
 assert.match(summary,/status=partial, phases=1\/2, stages=resident-response-validation/);
 assert.ok(!summary.includes('SECRET_CONTENT'));
});

test('closing a resident session with queued work cancels startup and never dispatches that job',async()=>{
 let start,entered;
 const gate=new Promise(r=>start=r),started=new Promise(r=>entered=r);
 let calls=0;
 const run=async(_spec,serve,opts)=>{entered();await gate;assert.equal(opts.signal.aborted,true);try{await serve(async()=>{calls++;return {answer:'bad'};},opts.signal);}catch{}return {status:'unconfirmed',execution:false};};
 const s=openResidentSession({},256,run);await started;
 const pending=assert.rejects(s.submit('queued',5000,new AbortController().signal));
 const close=s.close();start();
 await pending;assert.equal((await close).status,'unconfirmed');assert.equal(calls,0);
});
test('resident cancellation cannot turn a late transport reply into a successful call',async()=>{
 let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const run=async(_spec,serve,opts)=>{try{await serve(async()=>{entered();await gate;return {answer:'late',metrics:{inputTokens:1,outputTokens:1,wallMs:1,ttftMs:1}};},opts.signal);}catch{return {status:'unconfirmed',execution:true};}return {status:'completed',execution:true};};
 const s=openResidentSession({},256,run),ctl=new AbortController();
 const pending=assert.rejects(s.submit('task',5000,ctl.signal));await ready;
 ctl.abort();release();await pending;const r=await s.close();assert.equal(r.status,'unconfirmed');assert.equal(r.calls,0);
});
