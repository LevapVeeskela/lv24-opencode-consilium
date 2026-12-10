import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,readdirSync,renameSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {tryDeviceLease,inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {createLaunchJournal,inspectLaunchRecovery} from '../dist/infrastructure/managed-launch-journal.js';
function temp(t){const dir=mkdtempSync(join(tmpdir(),'consilium-w28-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return dir;}
test('bounded regular reads reject oversize, invalid UTF-8 and replacement even with identical bytes',t=>{
 const dir=temp(t),file=join(dir,'file');
 writeFileSync(file,'hello');
 const r=readBoundedRegularFile(file,5);assert.equal(r.text,'hello');
 assert.throws(()=>readBoundedRegularFile(file,4));
 renameSync(file,join(dir,'original'));writeFileSync(file,'hello');
 assert.throws(()=>readBoundedRegularFile(file,5,r.identity));
 writeFileSync(file,Buffer.from([0xff]));assert.throws(()=>readBoundedRegularFile(file,5));
 assert.throws(()=>readBoundedRegularFile(dir,5));
});
test('bounded read never accepts a symlink target',t=>{
 const dir=temp(t),file=join(dir,'file'),alias=join(dir,'alias');writeFileSync(file,'hello');
 try{symlinkSync(file,alias,'file');}catch(e){if(['EPERM','EACCES','UNKNOWN'].includes(e.code)){t.skip('symlink permission unavailable');return;}throw e;}
 assert.throws(()=>readBoundedRegularFile(alias,5));
});
test('lease refuses to remove byte-identical replacement file',t=>{
 const dir=temp(t),lease=tryDeviceLease(dir,'device'),name=readdirSync(dir)[0],file=join(dir,name);
 const bytes=readFileSync(file);renameSync(file,join(dir,'old'));writeFileSync(file,bytes);
 assert.equal(lease.release(),false);assert.deepEqual(readFileSync(file),bytes);
 assert.equal(inspectDeviceLease(dir,'device').status,'present');
});
test('journal refuses append to replacement, and invalid UTF-8 is unavailable',t=>{
 const dir=temp(t),j=createLaunchJournal(dir,{deviceId:'device',leaseId:randomUUID(),profileId:'profile',port:18083,configurationHash:'a'.repeat(64)});
 const file=join(dir,'managed-launch-'+j.runId+'.jsonl'),bytes=readFileSync(file);
 renameSync(file,join(dir,'old'));writeFileSync(file,bytes);
 assert.throws(()=>j.started(42));assert.deepEqual(readFileSync(file),bytes);
 writeFileSync(file,Buffer.concat([bytes,Buffer.from([0xff,10])]));
 assert.equal(inspectLaunchRecovery({leaseDir:dir,runId:j.runId}).status,'unavailable');
});
test('native managed execution single-flight denies concurrent execution but allows preview',async t=>{
 const dir=temp(t),executable=join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile=join(dir,'model.gguf');
 writeFileSync(executable,'synthetic runtime');const header=Buffer.alloc(24);header.write('GGUF');header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);writeFileSync(modelFile,header);
 const a={executable,modelFile,profileId:'local',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1048576,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const manifest=join(dir,'manifest.json');writeFileSync(manifest,JSON.stringify({managedDeliberation:{launches:[a],experts:[{name:'review',profileId:'local'}],chair:'local',rounds:1,findings:false,revisionRounds:0,task:'Template',deadlineMs:10000,perPhaseDeadlineMs:5000,maxOutputTokens:128,reuseResident:true,allowLaunch:true}}));
 const keys=['CONSILIUM_MANAGED_MANIFEST','CONSILIUM_MANAGED_ALLOW_EXECUTION'],previous=keys.map(k=>process.env[k]);t.after(()=>keys.forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}));
 process.env[keys[0]]=manifest;process.env[keys[1]]='1';
 const {runManagedTool,managedToolStatus}=await import('../dist/interfaces/plugin/managed-tool.js');
 const status=managedToolStatus({});
 assert.equal(status.status,'completed');assert.equal(status.execution,false);assert.equal(status.network,false);assert.equal(status.leaseState,'missing');assert.equal(status.executionEnabled,true);
 assert.ok(!JSON.stringify(status).includes(dir));assert.ok(!JSON.stringify(status).includes('Template'));
 assert.throws(()=>managedToolStatus({deviceId:'foreign'}));
 const lease=tryDeviceLease(dir,'test');assert.equal(managedToolStatus({}).leaseState,'present');assert.equal(lease.release(),true);
 const {executeTool}=await import('../dist/interfaces/mcp/handlers/dispatch.js');
 const mcp=await executeTool('consilium_managed_status',{},undefined);
 assert.deepEqual(JSON.parse(mcp.content[0].text),status);
 const {registerConsilium}=await import('../dist/interfaces/plugin/plugin.js');
 const tools=[];await registerConsilium({tool:{transform:async f=>f({add:t=>tools.push(t)})}});
 const native=tools.find(t=>t.name==='managed_status');assert.ok(native);
 assert.deepEqual(JSON.parse((await native.execute({},{})).content[0].text),status);

 const first=runManagedTool({task:'first',execute:true});
 assert.equal(managedToolStatus({}).hostExecutionActive,true);
 const second=await runManagedTool({task:'second',execute:true});assert.deepEqual(second,{status:'busy',execution:false});
 assert.equal((await runManagedTool({task:'preview'})).status,'planned');
 const result=await first;assert.equal(result.execution,false);assert.notEqual(result.status,'completed');
 assert.notEqual((await runManagedTool({task:'third',execute:true})).status,'busy');
 assert.equal(managedToolStatus({}).hostExecutionActive,false);
 process.env.CONSILIUM_MANAGED_MANIFEST=join(dir,'missing');assert.equal(managedToolStatus({}).status,'unavailable');
});

test('persistent cloud budget refuses a symlink ledger without altering target',async t=>{
 const dir=temp(t),file=join(dir,'target'),alias=join(dir,'api-budget-test.jsonl');
 writeFileSync(file,'untouched');
 try{symlinkSync(file,alias,'file');}catch(e){if(['EPERM','EACCES','UNKNOWN'].includes(e.code)){t.skip('symlink permission unavailable');return;}throw e;}
 const {reserveApiRequest,readApiBudget}=await import('../dist/index.js');
 const route={provider:'openrouter',model:'test/model',maxOutputTokens:32};
 const budget={ledgerDir:dir,budgetId:'test',maxMicrousd:100000,maxRequests:4,maxReservedTokens:10000,cards:[{provider:'openrouter',model:'test/model',inputTokenCeiling:1024,inputMicrousdPerMillion:1000000,outputMicrousdPerMillion:2000000,priceAsOf:'2026-12-01'}]};
 assert.throws(()=>reserveApiRequest(budget,route,randomUUID(),100));
 assert.throws(()=>readApiBudget(budget));
 assert.equal(readFileSync(file,'utf8'),'untouched');
 assert.ok(!readdirSync(dir).some(f=>f.endsWith('.lease')));
});

test('launch journal refuses in-place valid prefix modification and illegal transitions',t=>{
 const dir=temp(t),j=createLaunchJournal(dir,{deviceId:'device',leaseId:randomUUID(),profileId:'profile',port:18083,configurationHash:'a'.repeat(64),ownershipMode:'windows-job'});
 const file=join(dir,'managed-launch-'+j.runId+'.jsonl');
 const intent=readFileSync(file,'utf8');
 writeFileSync(file,intent.replace('"port":18083','"port":18084'));
 assert.throws(()=>j.started(42),/prefix changed/);
 assert.equal(JSON.parse(readFileSync(file,'utf8')).port,18084);
 writeFileSync(file,intent);j.started(42);
 assert.throws(()=>j.started(43),/spawn transition/);
 assert.throws(()=>j.terminal(false,'released'),/terminal transition/);
 j.terminal(true,'released');assert.throws(()=>j.terminal(true,'released'),/terminal transition/);
 assert.equal(inspectLaunchRecovery({leaseDir:dir,runId:j.runId}).journalState,'terminal');
 writeFileSync(file,readFileSync(file,'utf8').replace('"windows-job"','"unknown"'));
 assert.equal(inspectLaunchRecovery({leaseDir:dir,runId:j.runId}).status,'unavailable');
});
test('lease snapshot rejects malformed UUID rather than publishing an ownership identity',t=>{
 const dir=temp(t),lease=tryDeviceLease(dir,'device'),file=join(dir,readdirSync(dir)[0]);
 const record=JSON.parse(readFileSync(file,'utf8'));record.leaseId='-'.repeat(36);
 writeFileSync(file,JSON.stringify(record)+'\n');
 assert.equal(inspectDeviceLease(dir,'device').status,'invalid');assert.equal(lease.release(),false);
});

test('duplicate keys in persisted lease and journal evidence are rejected',t=>{
 const dir=temp(t),lease=tryDeviceLease(dir,'device'),file=join(dir,readdirSync(dir)[0]);
 writeFileSync(file,readFileSync(file,'utf8').replace('"deviceId":"device"','"deviceId":"other","deviceId":"device"'));
 assert.equal(inspectDeviceLease(dir,'device').status,'invalid');assert.equal(lease.release(),false);
 const j=createLaunchJournal(dir,{deviceId:'device',leaseId:lease.leaseId,profileId:'profile',port:18083,configurationHash:'a'.repeat(64)});
 j.started(1);j.terminal(true,'released');
 const path=join(dir,'managed-launch-'+j.runId+'.jsonl');
 writeFileSync(path,readFileSync(path,'utf8').replace('"exited":true','"exited":false,"exited":true'));
 assert.equal(inspectLaunchRecovery({leaseDir:dir,runId:j.runId}).status,'unavailable');
});
test('atomic writes use owned temporary files and never clobber predictable pre-existing files',async t=>{
 const dir=temp(t),file=join(dir,'report.json'),{writeFileAtomic}=await import('../dist/shared/fs.js');
 const now=Date.now,stamp=123456;const old=join(dir,'.report.json.'+process.pid+'.'+stamp+'.tmp');
 writeFileSync(old,'untouched');Date.now=()=>stamp;
 try{writeFileAtomic(file,'first');writeFileAtomic(file,'second');}finally{Date.now=now;}
 assert.equal(readFileSync(file,'utf8'),'second');assert.equal(readFileSync(old,'utf8'),'untouched');
 assert.deepEqual(readdirSync(dir).sort(),[old.split(/[\\/]/).at(-1),'report.json'].sort());
});
test('path canonicalization does not treat an unresolved existing symlink as a new directory',async t=>{
 const dir=temp(t),link=join(dir,'dangling');
 try{symlinkSync(join(dir,'not-created'),link,process.platform==='win32'?'junction':'dir');}catch(e){if(['EPERM','EACCES','UNKNOWN','ENOENT'].includes(e.code)){t.skip('dangling link unsupported');return;}throw e;}
 const {isInside,resolveInside}=await import('../dist/shared/paths.js');
 assert.equal(isInside(dir,join(link,'file')),false);
 assert.throws(()=>resolveInside(dir,join(link,'file')));
});
