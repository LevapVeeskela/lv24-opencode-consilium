import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,copyFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {parseManagedBenchmark,runManagedBenchmark,runQualifiedManagedBenchmark,providerRequest} from '../dist/index.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-managed-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const executable=join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile=join(dir,'model.gguf');
 writeFileSync(executable,'not executable');
 const h=Buffer.alloc(24);h.write('GGUF');h.writeUInt32LE(3,4);h.writeBigUInt64LE(1n,8);h.writeBigUInt64LE(1n,16);writeFileSync(modelFile,h);
 return {executable,modelFile,profileId:'p',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},cases:['a','b','c'].map(id=>({id,task:id,expected:id})),repetitions:1,startupMs:1000,deadlineMs:5000,requestTimeoutMs:1000,maxOutputTokens:8,allowLaunch:true};
}
test('managed launch dry-run, strict paths, envelopes and cancellation',async t=>{
 const p=fixture(t);
 const preview=await runManagedBenchmark(p,{dryRun:true});assert.equal(preview.execution,false);assert.match(preview.caseHash,/^[a-f0-9]{64}$/);assert.match(preview.configurationHash,/^[a-f0-9]{64}$/);assert.notEqual((await runManagedBenchmark({...p,contextTokens:8192},{dryRun:true})).configurationHash,preview.configurationHash);
 assert.throws(()=>parseManagedBenchmark({...p,allowLaunch:false}));
 assert.throws(()=>parseManagedBenchmark({...p,executable:join(p.leaseDir,'other.exe')}));
 assert.throws(()=>parseManagedBenchmark({...p,gpuLayers:99}));
 assert.throws(()=>parseManagedBenchmark({...p,contextTokens:65536}));
 assert.throws(()=>parseManagedBenchmark({...p,args:['--host','0.0.0.0']}));
 assert.throws(()=>parseManagedBenchmark({...p,cases:[{...p.cases[0],id:'bad:id'},...p.cases.slice(1)]}));
 const abort=new AbortController();abort.abort();
 assert.equal((await runManagedBenchmark(p,{signal:abort.signal})).status,'cancelled');
 const r=await runManagedBenchmark({...p,need:{ramMiB:1048576,vramMiB:0}});assert.equal(r.status,'resource-denied');assert.equal(r.execution,false);assert.equal(r.leaseStatus,'released');
});
test('managed launch will not attach to or stop an occupied loopback port',async t=>{
 const p=fixture(t),server=createServer();
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 const r=await runManagedBenchmark({...p,port:server.address().port});assert.equal(r.status,'port-busy');assert.equal(r.execution,false);assert.equal(r.leaseStatus,'released');assert.equal(server.listening,true);
});
test('qualification requires exact declared launch profile; local key cannot be exported',async t=>{
 const p=fixture(t),profile={id:'p',model:'model',runtime:'test-runtime',gpuLayers:0,contextTokens:4096,kv:'f16'};
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const rows=p.cases.map(c=>({profileId:'p',caseId:c.id,profileHash:hash(profile),caseHash:hash(p.cases),completed:true,correct:true,wallMs:10,ttftMs:5,peakRamMiB:100,peakVramMiB:0}));
 const comparison={cases:p.cases,profiles:[profile],trials:[{id:'t1',measurements:rows},{id:'t2',measurements:rows}],minCorrect:3,maxRamMiB:200,maxVramMiB:0,minContextTokens:4096};
 const r=await runQualifiedManagedBenchmark({comparison,launches:[p]},{dryRun:true});assert.equal(r.selectedProfile,'p');assert.equal(r.execution,false);
 await assert.rejects(()=>runQualifiedManagedBenchmark({comparison,launches:[{...p,contextTokens:8192}]},{dryRun:true}),/differs/);
 await assert.rejects(()=>providerRequest({provider:'openai',path:'/v1/models'},1000,undefined,'a'.repeat(64)),/invalid-owned-local-key/);
});

test('real synthetic child startup crash is fail-closed and records exit and lease cleanup',async t=>{
 const p=fixture(t),probe=createServer();
 await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
 p.port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 // A real OS process, not a model: node rejects the llama-specific command line.
 copyFileSync(process.execPath,p.executable);
 if(process.platform!=='win32')chmodSync(p.executable,0o700);
 const r=await runManagedBenchmark({...p,startupMs:process.platform==='win32'?90000:30000,deadlineMs:process.platform==='win32'?110000:40000});
 assert.equal(r.execution,true);
 assert.equal(r.status,'unconfirmed');
 assert.equal(r.childExit?.unexpected,true,JSON.stringify(r));
 assert.notEqual(r.childExit?.code,0);
 assert.equal(r.ownedProcessExited,true,JSON.stringify(r));
 assert.equal(r.portClosed,true);
 assert.equal(r.leaseStatus,'released');
 assert.equal(r.evidenceRecorded,true);
});
