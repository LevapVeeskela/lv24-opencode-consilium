import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {runManagedCouncil,runManagedCouncilSeries,compareManagedCouncilSeries,diagnoseManagedRecovery} from '../dist/index.js';
import {tryDeviceLease,inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w17-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'first',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const variants=[{id:'one',launches:[a],experts:[{name:'review',profileId:'first'}],chair:'first'},{id:'two',launches:[{...a,contextTokens:8192}],experts:[{name:'review',profileId:'first'}],chair:'first'}];
 return {dir,manifest:{variants,cases:['a','b','c'].map(id=>({id,task:'Return '+id+'.',expected:id})),repetitions:2,minCorrectPerTrial:3,deadlineMs:60000,perRunDeadlineMs:10000,allowLaunch:true}};
}
async function receipt(v){
 const r=await runManagedCouncil(v,{dryRun:true});
 const rows=v.cases.map(c=>({caseId:c.id,status:'completed',correct:true,wallMs:v.launches[0].contextTokens===4096?10:20,attempts:[{phase:'expert',success:true,cleanup:'remote-terminal'},{phase:'chair',success:true,cleanup:'remote-terminal'}]}));
 return {...r,status:'completed',execution:true,ownedProcessesExited:true,leaseStatus:'released',evidenceRecorded:true,report:{status:'completed',completed:rows.length,correct:rows.length,rows}};
}
test('rotated series runs complete matched trials, checks configuration and scores only qualified complete evidence',async t=>{
 const {manifest}=fixture(t);const order=[];
 const dry=await runManagedCouncilSeries(manifest,{dryRun:true},async()=>{throw Error('must not dispatch')});
 assert.deepEqual(dry.order.map(r=>r.variantId),['one','two','two','one']);
 const r=await runManagedCouncilSeries(manifest,{},async v=>{order.push(v.launches[0].contextTokens);return receipt(v);});
 assert.deepEqual(order,[4096,8192,8192,4096]);assert.equal(r.status,'completed');assert.equal(r.recommendedVariant,'one');assert.equal(r.results[0].correct,6);
 const wrong=structuredClone(r);wrong.runs[0].configurationHash='a'.repeat(64);assert.throws(()=>compareManagedCouncilSeries(wrong),/Invalid completed/);
 const repeated=structuredClone(r);repeated.runs[1].runId=repeated.runs[0].runId;assert.throws(()=>compareManagedCouncilSeries(repeated),/Invalid completed/);
 const contradiction=structuredClone(r);contradiction.runs[0].rows[0].correct=false;assert.equal(compareManagedCouncilSeries(contradiction).recommendedVariant,'two');
});
test('series halts after unconfirmed receipt and skips all subsequent configurations',async t=>{
 const {manifest}=fixture(t);let calls=0;
 const r=await runManagedCouncilSeries(manifest,{},async v=>{calls++;return {...await receipt(v),leaseStatus:'retained'};});
 assert.equal(calls,1);assert.equal(r.status,'partial');assert.equal(r.recommendedVariant,null);assert.deepEqual(r.runs.map(r=>r.status),['unconfirmed','skipped','skipped','skipped']);
});

test('recovery correlates a journal with its current lease and observes a foreign occupied port without changing either',async t=>{
 const {dir}=fixture(t),runId=randomUUID(),lease=tryDeviceLease(dir,'test');assert.ok(lease);
 t.after(()=>lease.release());const s=createServer(c=>c.end());await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>s.close());
 const j={schemaVersion:1,runId,caseHash:'a'.repeat(64),configurationHash:'b'.repeat(64),profiles:['first'],deviceId:'test',leaseId:lease.leaseId,ports:[s.address().port],coordinatorPid:process.pid,createdAt:new Date().toISOString()};
 writeFileSync(join(dir,'managed-council-'+runId+'.json'),JSON.stringify(j));
 assert.equal(inspectDeviceLease(dir,'test').leaseId,lease.leaseId);
 const r=await diagnoseManagedRecovery({leaseDir:dir,runId});assert.equal(r.correlation,'matches');assert.equal(r.ports[0].status,'accepting');assert.equal(r.automaticReclamation,false);assert.equal(r.recoveryDecision,'manual-verification-required');assert.equal(s.listening,true);assert.equal(tryDeviceLease(dir,'test'),undefined);
 assert.ok(lease.release());const second=tryDeviceLease(dir,'test');assert.ok(second);try{const next=await diagnoseManagedRecovery({leaseDir:dir,runId});assert.equal(next.correlation,'different-owner');}finally{second.release();}
 assert.equal((await diagnoseManagedRecovery({leaseDir:dir,runId})).correlation,'missing');
 assert.equal((await diagnoseManagedRecovery({leaseDir:dir,runId:randomUUID()})).status,'unavailable');
});

test('historical council selection revalidates the complete evidence and approved topology before applying it',async t=>{
 const {runSelectedManagedCouncil}=await import('../dist/index.js'),{manifest}=fixture(t);
 const evidence=await runManagedCouncilSeries(manifest,{},receipt);
 const input={series:manifest,evidence,task:'Explain arrays briefly.'};
 const r=await runSelectedManagedCouncil(input,{dryRun:true});assert.equal(r.status,'planned');assert.equal(r.selectedVariant,'one');assert.equal(r.receipt.mode,'task');assert.equal(r.execution,false);
 const changed=structuredClone(input);changed.series.variants[0].launches[0].contextTokens=16384;
 await assert.rejects(()=>runSelectedManagedCouncil(changed,{dryRun:true}),/differs/);
 const partial=structuredClone(input);partial.evidence.runs[0]={trial:1,variantId:'one',status:'unconfirmed'};
 assert.equal((await runSelectedManagedCouncil(partial,{dryRun:true})).status,'insufficient');
});
