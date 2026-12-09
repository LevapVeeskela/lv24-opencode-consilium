import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runManagedCouncil,runManagedCouncilSeries,runEvidenceManagedSchedule} from '../dist/index.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w21-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'first',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const variants=[a,{...a,profileId:'second',contextTokens:8192}].map(l=>({id:l.profileId,launches:[l],experts:[{name:'review',profileId:l.profileId}],chair:l.profileId}));
 return {variants,tasks:[{id:'one',task:'Implement a JavaScript function.'},{id:'two',task:'Compute 7 * 9.'}],order:'fifo',deadlineMs:60000,perBatchDeadlineMs:10000,allowLaunch:true};
}
async function qualify(base,workload,winner){
 const series={variants:base.variants,cases:['a','b','c'].map(id=>({id,task:workload+' case '+id,expected:id})),repetitions:2,minCorrectPerTrial:3,deadlineMs:60000,perRunDeadlineMs:10000,allowLaunch:true};
 const evidence=await runManagedCouncilSeries(series,{},async m=>{
  const r=await runManagedCouncil(m,{dryRun:true}),good=m.launches[0].profileId===winner;
  const rows=m.cases.map(c=>({caseId:c.id,status:'completed',correct:good,wallMs:10,attempts:[{phase:'expert',success:true,cleanup:'remote-terminal'},{phase:'chair',success:true,cleanup:'remote-terminal'}]}));
  return {...r,status:'completed',execution:true,ownedProcessesExited:true,leaseStatus:'released',evidenceRecorded:true,report:{status:'completed',completed:3,correct:good?3:0,rows}};
 });
 const {variants,allowLaunch,...settings}=series;
 return {...settings,workload,evidence};
}
test('evidence routing selects different qualified configurations for distinct workloads',async t=>{
 const base=fixture(t),qualifications=[await qualify(base,'coding','first'),await qualify(base,'reasoning','second')];
 const r=await runEvidenceManagedSchedule({...base,qualifications},{dryRun:true});
 assert.equal(r.status,'planned');assert.equal(r.execution,false);assert.deepEqual(r.qualification.map(q=>q.selectedVariant),['first','second']);
 assert.deepEqual(r.receipt.decisions.map(d=>d.variantId),['first','second']);
 assert.ok(!JSON.stringify(r).includes('Implement a JavaScript function.'));
});
test('incomplete or absent workload evidence denies the entire schedule before launch',async t=>{
 const base=fixture(t),coding=await qualify(base,'coding','first'),reasoning=await qualify(base,'reasoning','second');
 const partial=structuredClone(reasoning);partial.evidence.runs[0]={trial:1,variantId:'first',status:'unconfirmed'};
 for(const qualifications of [[coding],[coding,partial]]){
  const r=await runEvidenceManagedSchedule({...base,qualifications});assert.equal(r.status,'insufficient');assert.equal(r.execution,false);assert.deepEqual(r.unroutedTasks,['two']);
 }
});

test('qualification rejects changed topology, duplicated workloads and reused evidence',async t=>{
 const base=fixture(t),coding=await qualify(base,'coding','first'),reasoning=await qualify(base,'reasoning','second');
 const altered=structuredClone(base);altered.variants[0].launches[0].contextTokens=16384;
 await assert.rejects(()=>runEvidenceManagedSchedule({...altered,qualifications:[coding,reasoning]},{dryRun:true}),/differs/);
 await assert.rejects(()=>runEvidenceManagedSchedule({...base,qualifications:[coding,coding]},{dryRun:true}),/Invalid workload/);
 await assert.rejects(()=>runEvidenceManagedSchedule({...base,qualifications:[coding,{...coding,workload:'reasoning'}]},{dryRun:true}),/Duplicate workload case set/);
 const reused=structuredClone(reasoning);reused.evidence.runs[0].runId=coding.evidence.runs[0].runId;
 await assert.rejects(()=>runEvidenceManagedSchedule({...base,qualifications:[coding,reused]},{dryRun:true}),/Reused workload receipt/);
});
