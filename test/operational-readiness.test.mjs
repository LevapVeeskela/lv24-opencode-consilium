import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startMemorySampler,sampleMemoryUse,inspectIntegrationReadiness,parseReadiness,executeLocalProviderOperation,parseLocalProviderOperation,parseModelOperation} from '../dist/index.js';
test('memory sampler reports observed maxima, unavailable GPU and failures without false attribution',async()=>{
  let n=0,active=0,peakActive=0;
  let done;const reached=new Promise(resolve=>done=resolve);
  const sampler=startMemorySampler(0,100,async()=>{
    peakActive=Math.max(peakActive,++active);
    const i=++n;
    try{
      if(i===2)throw Error('sample unavailable');
      if(i===3){done();return {ramUsedMiB:150,vramUsedMiB:80};}
      return {ramUsedMiB:100,vramUsedMiB:null};
    }finally{active--;}
  });
  await Promise.race([reached,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('sample timeout')),4000);t.unref();})]);
  const result=await sampler.stop();
  assert.equal(peakActive,1);assert.equal(result.samples,2);assert.equal(result.failedSamples,1);
  assert.equal(result.peakRamUsedMiB,150);assert.equal(result.peakRamIncreaseMiB,50);assert.equal(result.peakVramUsedMiB,80);
  assert.equal(result.peakVramIncreaseMiB,null);assert.equal(result.gpuSamples,1);assert.equal(result.continuousPeak,false);assert.equal(result.modelAttribution,false);
  assert.throws(()=>startMemorySampler(0,10));
  const live=await sampleMemoryUse(0);assert.ok(live.ramUsedMiB>0);assert.ok(live.vramUsedMiB===null||live.vramUsedMiB>=0);
});
test('readiness never exports tasks or credential values; cloud catalog requires explicit permission',async t=>{
  const previous=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fake-key-not-to-disclose';
  t.after(()=>{if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous;});
  let calls=0;
  const route={provider:'openai',model:'test-model',maxOutputTokens:8};
  const manifest={routes:[route],allowCatalogNetwork:false,timeoutMs:10000};
  const transport=async spec=>{calls++;assert.equal(spec.path,'/v1/models');assert.equal(spec.body,undefined);return {status:200,wallMs:1,value:{data:[{id:'test-model'}]}};};
  assert.equal((await inspectIntegrationReadiness(manifest,{dryRun:true},transport)).network,false);
  const report=await inspectIntegrationReadiness(manifest,{},transport);
  assert.equal(calls,0);assert.equal(report.inferenceExecuted,false);assert.equal(report.routeChecks[0].status,'cloud-catalog-not-authorized');
  assert.equal(report.credentials.find(c=>c.provider==='openai').credentialState,'configured');
  assert.ok(!JSON.stringify(report).includes('fake-key-not-to-disclose'));
  const actual=await inspectIntegrationReadiness({...manifest,allowCatalogNetwork:true},{},transport);
  assert.equal(calls,1);assert.equal(actual.routeChecks[0].modelAdvertised,true);assert.equal(actual.routeChecks[0].inference,'unverified');
  assert.throws(()=>parseReadiness({...manifest,routes:[route,route]}),/Duplicate/);
});
test('explicit local benchmark samples memory and retains telemetry on uncertain inference',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'consilium-peak-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const op={provider:'local-compatible',model:'test-model',maxOutputTokens:8,port:1234,action:'benchmark',allowMutation:true,timeoutMs:10000,leaseDir:dir,deviceId:'test',gpuIndex:0,need:{vramMiB:0,ramMiB:1},reserve:{vramMiB:0,ramMiB:0},sampleIntervalMs:100};
  assert.throws(()=>parseLocalProviderOperation({...op,sampleIntervalMs:10}),/Memory sampling/);
  const r=await executeLocalProviderOperation(op,{},async()=>{await new Promise(resolve=>setTimeout(resolve,300));return {status:200,wallMs:300,value:{model:'test-model',choices:[{finish_reason:'stop',message:{role:'assistant',content:'four'}}],usage:{prompt_tokens:7,completion_tokens:2}}};});
  assert.equal(r.status,'completed');assert.equal(r.leaseStatus,'released');assert.ok(r.metrics.peakMemory.samples>=1);assert.equal(r.metrics.peakMemory.modelAttribution,false);
  const failed=await executeLocalProviderOperation(op,{},async()=>{throw Error('lost');});
  assert.equal(failed.status,'unconfirmed');assert.equal(failed.leaseStatus,'retained');assert.ok(failed.memoryObservation.samples>=1);
  assert.throws(()=>parseModelOperation({action:['benchmark'],model:'ollama/test:latest'}));
});

test('benchmark comparison matches cases and exact route fingerprints, rejects duplicate or malformed evidence',async()=>{
  const {compareExternalBenchmarks,parseExternalRegistry,externalRouteKey}=await import('../dist/index.js');
  const {createHash,randomUUID}=await import('node:crypto');
  const registry={schemaVersion:1,allowExport:false,agents:[{id:'a',kind:'custom',transport:'api',api:{provider:'openai',model:'test-a',maxOutputTokens:8}},{id:'b',kind:'custom',transport:'api',api:{provider:'anthropic',model:'test-b',maxOutputTokens:8}}]};
  const manifest={schemaVersion:1,cases:[{id:'c1',task:'synthetic 1',expected:'one'},{id:'c2',task:'synthetic 2',expected:'two'}],caseTimeoutMs:1000};
  const {parseExternalBenchmarkManifest}=await import('../dist/index.js');
  const manifestHash=createHash('sha256').update(JSON.stringify(parseExternalBenchmarkManifest(manifest))).digest('hex');
  const agents=parseExternalRegistry(registry).agents;
  const report=correct=>({schemaVersion:1,manifestHash,scoring:'exact-match-including-failures',results:agents.flatMap(a=>manifest.cases.map(c=>({caseId:c.id,agentId:a.id,routeKey:externalRouteKey(a),status:'completed',correct:correct.includes(a.id+c.id),requestId:randomUUID(),cleanup:'remote-terminal'})))});
  const first=report(['ac1','ac2','bc2']),second=report(['ac1','bc2']);
  const input={registry,manifest,agentIds:['a','b'],reports:[first,second]};
  const result=compareExternalBenchmarks(input);assert.equal(result.uniqueCases,2);assert.equal(result.attempts,8);assert.equal(result.scores[0].exactMatchRate,.75);assert.equal(result.scores[1].exactMatchRate,.5);
  assert.deepEqual(result.pairs[0].matchedTrials,{aOnly:2,bOnly:1,bothCorrect:1,neitherCorrect:0});assert.equal(result.pairs[0].caseWins,1);assert.equal(result.pairs[0].caseLosses,1);assert.equal(result.statisticalInference,'none-repeated-cases-not-independent');
  assert.throws(()=>compareExternalBenchmarks({...input,reports:[first,first]}),/Duplicate/);
  const bad=structuredClone(second);bad.results[0].routeKey='bad';assert.throws(()=>compareExternalBenchmarks({...input,reports:[first,bad]}),/Invalid comparison cell/);
  const skipped=structuredClone(second);skipped.results[0].status='skipped';assert.throws(()=>compareExternalBenchmarks({...input,reports:[first,skipped]}),/Invalid comparison cell/);
});

test('local benchmark custom cases preserve strict and tolerant scoring separately',async t=>{
  const {scoreLocalBenchmark,parseLocalBenchmarkCase,executeLocalProviderOperation}=await import('../dist/index.js');
  assert.deepEqual(scoreLocalBenchmark('Four.','four'),{exactMatch:false,formatTolerantMatch:true});
  assert.deepEqual(scoreLocalBenchmark('five','four'),{exactMatch:false,formatTolerantMatch:false});
  assert.throws(()=>parseLocalBenchmarkCase({task:'test',expected:'ok',extra:true}));
  const dir=mkdtempSync(join(tmpdir(),'consilium-case-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const op={provider:'local-compatible',model:'test',port:1234,maxOutputTokens:8,action:'benchmark',allowMutation:true,timeoutMs:10000,leaseDir:dir,deviceId:'test',gpuIndex:0,need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},benchmarkCase:{task:'What is 17 + 25? Reply with the number.',expected:'42'}};
  const r=await executeLocalProviderOperation(op,{},async spec=>{assert.equal(spec.body.messages[0].content,op.benchmarkCase.task);return {status:200,wallMs:2,value:{model:'test',choices:[{finish_reason:'stop',message:{role:'assistant',content:'42.'}}],usage:{prompt_tokens:10,completion_tokens:2}}};});
  assert.equal(r.status,'completed');assert.equal(r.metrics.exactMatch,false);assert.equal(r.metrics.formatTolerantMatch,true);
  assert.ok(!JSON.stringify(r).includes(op.benchmarkCase.task));
  assert.throws(()=>parseLocalProviderOperation({...op,action:'load'}));
});
