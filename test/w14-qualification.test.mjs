import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rankRepeatedLocalProfiles,planResidentProfiles} from '../dist/index.js';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function fixture(){
  const cases=['a','b','c'].map(id=>({id,task:'Task '+id,expected:id}));
  const profiles=[{id:'fast',model:'m1',runtime:'test',gpuLayers:99,contextTokens:1024,kv:'f16'},{id:'long',model:'m1',runtime:'test',gpuLayers:99,contextTokens:4096,kv:'q8_0'},{id:'other',model:'m2',runtime:'test',gpuLayers:16,contextTokens:4096,kv:'f16'}];
  const trials=['first','second'].map(id=>({id,measurements:profiles.flatMap((p,i)=>cases.map(c=>({profileId:p.id,caseId:c.id,profileHash:hash(p),caseHash:hash(cases),completed:true,correct:true,wallMs:10+i*10,ttftMs:5,peakRamMiB:1000,peakVramMiB:500})))}));
  return {cases,profiles,trials,minCorrect:3,maxVramMiB:1000,maxRamMiB:2000,minContextTokens:128};
}
test('repeated profile comparison requires all trials, context and matched hashes',()=>{
  const f=fixture(),r=rankRepeatedLocalProfiles(f);
  assert.equal(r.recommendedProfile,'fast');assert.equal(r.uniqueCases,3);assert.equal(r.trialCount,2);assert.equal(r.results[0].correct,6);
  assert.equal(rankRepeatedLocalProfiles({...f,minContextTokens:4096}).recommendedProfile,'long');
  const failed=structuredClone(f);failed.trials[1].measurements[0].correct=false;
  assert.equal(rankRepeatedLocalProfiles(failed).recommendedProfile,'long');
  const wrong=structuredClone(f);wrong.trials[1].measurements[0].profileHash='bad';
  assert.throws(()=>rankRepeatedLocalProfiles(wrong),/Invalid observation/);
  assert.throws(()=>rankRepeatedLocalProfiles({...f,trials:[f.trials[0],f.trials[0]]}),/Invalid trial/);
});
test('resident placement avoids duplicate models, reserves headroom and rejects impossible simultaneous residency',()=>{
  const comparison=fixture();
  const manifest={comparison,roles:[{id:'expert',profileIds:['fast','other'],minContextTokens:128},{id:'chair',profileIds:['long'],minContextTokens:4096}],allocations:[{profileId:'fast',need:{ramMiB:100,vramMiB:100}},{profileId:'long',need:{ramMiB:200,vramMiB:200}},{profileId:'other',need:{ramMiB:200,vramMiB:300}}],free:{ramMiB:1000,vramMiB:700},reserve:{ramMiB:100,vramMiB:100},budget:{ramMiB:900,vramMiB:600}};
  const r=planResidentProfiles(manifest);assert.equal(r.status,'planned');assert.deepEqual(r.assignments.map(x=>x.profile.id),['other','long']);assert.deepEqual(r.requested,{ramMiB:400,vramMiB:500});assert.equal(r.execution,false);
  assert.equal(planResidentProfiles({...manifest,free:{ramMiB:1000,vramMiB:599}}).status,'insufficient');
  assert.throws(()=>planResidentProfiles({...manifest,roles:[{...manifest.roles[0],profileIds:['unknown']}]}),/Invalid resident role/);
});

test('benchmark series separates warmup and repeats, aborts remaining cases after uncertain cleanup',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs'),{join}=await import('node:path'),{tmpdir}=await import('node:os'),{benchmarkLocalSeries}=await import('../dist/index.js');
  const dir=mkdtempSync(join(tmpdir(),'consilium-series-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const operation={provider:'local-compatible',model:'test',port:1234,maxOutputTokens:8,action:'benchmark',allowMutation:true,timeoutMs:3000,leaseDir:dir,deviceId:'test',gpuIndex:0,need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0}};
  const manifest={operation,cases:['a','b','c'].map(id=>({id,task:id,expected:id})),warmup:{task:'warm',expected:'warm'},repetitions:2,deadlineMs:30000};
  let calls=0;
  const transport=async spec=>{calls++;return {status:200,wallMs:2,value:{model:'test',choices:[{finish_reason:'stop',message:{role:'assistant',content:spec.body.messages[0].content}}],usage:{prompt_tokens:2,completion_tokens:1}}};};
  assert.equal((await benchmarkLocalSeries(manifest,{dryRun:true},transport)).planned,6);assert.equal(calls,0);
  const ok=await benchmarkLocalSeries(manifest,{},transport);assert.equal(ok.status,'completed');assert.equal(ok.correct,6);assert.equal(calls,7);assert.equal(ok.warmup.status,'completed');
  calls=0;
  const partial=await benchmarkLocalSeries(manifest,{},async spec=>{if(calls===2){calls++;throw Error('uncertain');}return transport(spec);});
  assert.equal(partial.status,'partial');assert.equal(calls,3);assert.equal(partial.completed,1);assert.equal(partial.rows[1].receipt.leaseStatus,'retained');assert.ok(partial.rows.slice(2).every(r=>r.receipt.status==='skipped'));
  await assert.rejects(()=>benchmarkLocalSeries({...manifest,cases:[manifest.cases[0],manifest.cases[0],manifest.cases[1]]},{dryRun:true}),/Invalid series case/);
});
