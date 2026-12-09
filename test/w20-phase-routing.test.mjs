import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runPhaseCouncil,parsePhaseCouncil,runManagedTextPhase,classifyManagedTask,runAutoManagedSchedule} from '../dist/index.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w20-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'first',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const b={...a,profileId:'second',contextTokens:8192};
 const manifest={launches:[a,b],experts:[{name:'review',profileId:'first'}],chair:'second',task:'Explain arrays.',deadlineMs:60000,perPhaseDeadlineMs:10000,allowLaunch:true};
 return {a,b,manifest};
}
test('phase council validates entire explicit topology, permits port reuse after teardown and correlates each receipt',async t=>{
 const {manifest}=fixture(t),order=[];
 const preview=await runPhaseCouncil(manifest,{dryRun:true});assert.equal(preview.status,'planned');assert.equal(preview.execution,false);
 assert.throws(()=>parsePhaseCouncil({...manifest,chair:'missing'}));
 assert.throws(()=>parsePhaseCouncil({...manifest,launches:[manifest.launches[0],{...manifest.launches[1],deviceId:'other'}]}));
 const r=await runPhaseCouncil(manifest,{},async (spec,prompt)=>{
  order.push(spec.profileId);const r=await runManagedTextPhase(spec,prompt,{dryRun:true});
  if(spec.profileId==='second')assert.match(prompt,/private advisory text/);
  return {...r,status:'completed',execution:true,ownedProcessExited:true,leaseStatus:'released',answer:spec.profileId==='first'?'private advisory text':'final answer',metrics:{inputTokens:10,outputTokens:2,ttftMs:1,wallMs:5}};
 });
 assert.deepEqual(order,['first','second']);assert.equal(r.status,'completed');assert.equal(r.answer,'final answer');assert.ok(!JSON.stringify(r.receipts).includes('private advisory text'));
});
test('phase council does not launch subsequent server after uncertain cleanup or mismatched receipt',async t=>{
 const {manifest}=fixture(t);let calls=0;
 const r=await runPhaseCouncil(manifest,{},async (spec,prompt)=>{calls++;return {...await runManagedTextPhase(spec,prompt,{dryRun:true}),status:'completed',execution:true,ownedProcessExited:false,leaseStatus:'retained',answer:'unconfirmed',metrics:{inputTokens:1,outputTokens:1,ttftMs:1,wallMs:1}};});
 assert.equal(calls,1);assert.equal(r.status,'partial');assert.equal(r.answer,undefined);assert.deepEqual(r.receipts.map(x=>x.status),['unconfirmed','skipped']);
});

test('lexical workload routing is deterministic, bilingual and conservative on ambiguity',()=>{
 assert.equal(classifyManagedTask('Implement a TypeScript function.').workload,'coding');
 assert.equal(classifyManagedTask('Проведи аудит безопасности.').workload,'review');
 assert.equal(classifyManagedTask('Вычисли произведение.').workload,'reasoning');
 assert.equal(classifyManagedTask('Переведи на русский.').workload,'translation');
 assert.equal(classifyManagedTask('Draft a letter.').workload,'writing');
 assert.equal(classifyManagedTask('Translate code.').workload,'general');
 assert.equal(classifyManagedTask('Hello.').reason,'no-keyword');
});
test('automatic schedule respects only approved routes, rejects missing mapping and supports explicit override',async t=>{
 const {a,b}=fixture(t),variants=[a,b].map(l=>({id:l.profileId,launches:[l],experts:[{name:'review',profileId:l.profileId}],chair:l.profileId}));
 const input={variants,routes:{coding:'first',reasoning:'second',general:'first'},tasks:[{id:'one',task:'Compute 7 * 9.'},{id:'two',task:'Implement a JavaScript function.'},{id:'three',task:'Hello.',workload:'reasoning'}],order:'group-independent',deadlineMs:60000,perBatchDeadlineMs:10000,allowLaunch:true};
 const r=await runAutoManagedSchedule(input,{dryRun:true});assert.equal(r.status,'planned');assert.deepEqual(r.decisions.map(d=>d.variantId),['second','first','second']);assert.equal(r.decisions[2].reason,'operator-override');assert.equal(r.receipt.plannedBatches,2);
 assert.equal((await runAutoManagedSchedule({...input,routes:{coding:'first'}},{dryRun:true})).status,'insufficient');
 await assert.rejects(()=>runAutoManagedSchedule({...input,routes:{coding:'unapproved'}},{dryRun:true}));
 await assert.rejects(()=>runAutoManagedSchedule({...input,variants:[variants[0],{...variants[1],launches:[{...b,deviceId:'different'}]}]},{dryRun:true}));
 assert.ok(!JSON.stringify(r.decisions).includes('Hello.'));
});
