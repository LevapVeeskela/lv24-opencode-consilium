import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {parseManagedCouncil,runManagedCouncil} from '../dist/index.js';
import {tryDeviceLease} from '../dist/infrastructure/device-lease.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w16-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const exe=join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),model=join(dir,'model.gguf');
 writeFileSync(exe,'not executable');const h=Buffer.alloc(24);h.write('GGUF');h.writeUInt32LE(3,4);h.writeBigUInt64LE(1n,8);h.writeBigUInt64LE(1n,16);writeFileSync(model,h);
 const a={executable:exe,modelFile:model,profileId:'first',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 return {launches:[a,{...a,profileId:'second',port:18084}],experts:[{name:'build',profileId:'first'},{name:'plan',profileId:'second'}],chair:'second',cases:[{id:'math',task:'Return 7.',expected:'7'}],deadlineMs:5000,allowLaunch:true};
}
test('managed council validates entire topology and aggregate resident allocations before launch',async t=>{
 const p=fixture(t);
 assert.deepEqual(parseManagedCouncil(p).need,{ramMiB:2,vramMiB:0});
 const dry=await runManagedCouncil(p,{dryRun:true});assert.equal(dry.status,'planned');assert.equal(dry.execution,false);
 assert.throws(()=>parseManagedCouncil({...p,chair:'missing'}));
 assert.throws(()=>parseManagedCouncil({...p,launches:[p.launches[0],{...p.launches[1],port:p.launches[0].port}]}));
 assert.throws(()=>parseManagedCouncil({...p,launches:[p.launches[0],{...p.launches[1],deviceId:'other'}]}));
 assert.throws(()=>parseManagedCouncil({...p,launches:[p.launches[0],{...p.launches[1],reserve:{ramMiB:1,vramMiB:0}}]}));
 const denied=await runManagedCouncil({...p,launches:p.launches.map(x=>({...x,need:{ramMiB:1048576,vramMiB:0}}))});
 assert.equal(denied.status,'resource-denied');assert.equal(denied.execution,false);assert.equal(denied.leaseStatus,'released');
});
test('managed council respects existing lease and occupied port without touching foreign server',async t=>{
 const p=fixture(t),lease=tryDeviceLease(p.launches[0].leaseDir,'test');assert.ok(lease);
 try{assert.equal((await runManagedCouncil(p)).status,'busy');}finally{lease.release();}
 const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>s.close());
 const r=await runManagedCouncil({...p,launches:[{...p.launches[0],port:s.address().port},p.launches[1]]});
 assert.equal(r.status,'port-busy');assert.equal(r.execution,false);assert.equal(s.listening,true);assert.equal(r.leaseStatus,'released');
});

test('qualified managed council applies the resident planner without launching unqualified alternatives',async t=>{
 const {runQualifiedManagedCouncil}=await import('../dist/index.js'),{createHash}=await import('node:crypto');
 const p=fixture(t),hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
 const candidates=p.launches.map((l,i)=>({...l,modelFile:join(l.leaseDir,'model'+i+'.gguf')}));
 const cases=['a','b','c'].map(id=>({id,task:id,expected:id}));
 const profiles=candidates.map((l,i)=>({id:l.profileId,model:'model'+i,runtime:'test',gpuLayers:0,contextTokens:4096,kv:'f16'}));
 const comparison={cases,profiles,trials:['first','second'].map(id=>({id,measurements:profiles.flatMap(p=>cases.map(c=>({profileId:p.id,caseId:c.id,caseHash:hash(cases),profileHash:hash(p),completed:true,correct:true,wallMs:10,ttftMs:5,peakRamMiB:100,peakVramMiB:0})))})),minCorrect:3,maxRamMiB:200,maxVramMiB:0,minContextTokens:4096};
 const input={comparison,candidates,roles:[{id:'review',profileIds:['first'],minContextTokens:4096},{id:'chair',profileIds:['second'],minContextTokens:4096}],free:{ramMiB:100,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},budget:{ramMiB:100,vramMiB:0},task:'Explain arrays.',deadlineMs:10000,allowLaunch:true};
 const r=await runQualifiedManagedCouncil(input,{dryRun:true});assert.equal(r.status,'planned');assert.equal(r.execution,false);assert.deepEqual(r.selected,[{role:'review',profileId:'first'},{role:'chair',profileId:'second'}]);assert.equal(r.receipt.qualified,true);
 assert.equal((await runQualifiedManagedCouncil({...input,budget:{ramMiB:1,vramMiB:0}},{dryRun:true})).status,'insufficient');
 await assert.rejects(()=>runQualifiedManagedCouncil({...input,candidates:[{...candidates[0],contextTokens:8192},candidates[1]]},{dryRun:true}),/differs/);
 assert.throws(()=>parseManagedCouncil({...p,task:'both'}));
 const {cases:unused,...task}=p;assert.equal(parseManagedCouncil({...task,task:'Explain arrays.'}).mode,'task');
});
test('history distinguishes incomplete, legacy and terminal receipts without raw answer disclosure',async t=>{
 const {inspectManagedCouncilHistory}=await import('../dist/index.js'),{randomUUID}=await import('node:crypto');
 const p=fixture(t),dir=p.launches[0].leaseDir;
 function journal(scoring,terminal){
   const runId=randomUUID(),j={schemaVersion:1,runId,caseHash:'a'.repeat(64),configurationHash:'b'.repeat(64),profiles:['first'],deviceId:'test',ports:[18083],coordinatorPid:process.pid,createdAt:new Date().toISOString()};
   const f=join(dir,'managed-council-'+runId+'.json');writeFileSync(f,JSON.stringify(j));
   if(terminal)writeFileSync(f+'.result',JSON.stringify({...j,scoring,status:'completed',ownedProcessesExited:true,leaseStatus:'released',report:{completed:1,correct:1},answer:'private response'}));
   return runId;
 }
 const unfinished=journal(undefined,false),legacy=journal(undefined,true),valid=journal('chair-exact-match-v1',true);
 const r=inspectManagedCouncilHistory({leaseDir:dir,limit:10});
 assert.equal(r.rows.find(x=>x.runId===unfinished).recovery,'manual-verification-required');
 assert.equal(r.rows.find(x=>x.runId===legacy).terminal.correct,undefined);
 assert.equal(r.rows.find(x=>x.runId===valid).terminal.correct,1);
 assert.ok(!JSON.stringify(r).includes('private response'));
});
