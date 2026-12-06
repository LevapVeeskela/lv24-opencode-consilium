import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildModelIntelligence,recommendModel,parseRoutingPolicy} from '../dist/index.js';
import {runBenchmark,benchmarkDigest} from '../dist/application/eval.js';
import {commandModels} from '../dist/interfaces/cli/commands/models.js';
import {parseArgs} from '../dist/interfaces/cli/args.js';

const fixtures=Array.from({length:4},(_,i)=>({name:'case'+i,task:'review '+i,expected:{mustFind:[{claimIncludes:'missing guard'}],mustNotFind:[]}}));
const finding={fingerprint:'f_a',severity:'high',category:'security',claim:'missing guard',sources:[],contested:false,rejectedBy:[]};
async function study(model,{cost=0.1,latency=20,identity='match',injected=false,seed=0,partial=false,fail=false,lowQuality=false,repeats=1,corpus=fixtures}={}){
  const report=await runBenchmark(corpus,{model,repeats,seed,deadlineMs:5000},async(fixture,arm)=>{
    const findings=lowQuality&&fixture.name==='case0'?[]:[finding];
    const usage={cost,inputTokens:10,outputTokens:5};
    if(partial)delete usage.cost;
    return {findings,latencyMs:latency,error:fail?'failed':undefined,attempts:[{sequence:1,phase:arm==='single-agent'?'expert':'chair',agent:'build',retry:0,requestedModel:model,observedModels:identity==='match'?[model]:identity==='unknown'?undefined:['other/model'],success:!fail,durationMs:latency,usage}]};
  });
  const runtime={injected,engineHash:'a'.repeat(64),opencode:'test'};
  return JSON.parse(JSON.stringify({...report,runtime,runtimeHash:benchmarkDigest(runtime)}));
}
const policy=(a,overrides={})=>({corpusHash:a.corpusHash,arm:'single-agent',allowedModels:['ollama/a','ollama/b'],objective:'quality',...overrides});
test('router compares only one cohort and selects by explicit resource objective',async()=>{
  const a=await study('ollama/a',{cost:.3,latency:10}), b=await study('ollama/b',{cost:.1,latency:50,lowQuality:true});
  const registry=buildModelIntelligence([a,b]);
  assert.equal(registry.profiles[0].studies[0].comparisonHash,registry.profiles[1].studies[0].comparisonHash);
  assert.equal(recommendModel(registry,policy(a)).selectedModel,'ollama/a');
  const cheap=recommendModel(registry,policy(a,{objective:'cost',minRecall:.7,minPrecision:1}));
  assert.equal(cheap.selectedModel,'ollama/b');
  assert.equal(cheap.candidates[1].metrics.recall,.75);
  assert.equal(cheap.candidates[1].metrics.maxKnownCost,.1);
  assert.equal(recommendModel(registry,policy(a,{objective:'latency',minRecall:.7,minPrecision:1})).selectedModel,'ollama/a');
  assert.equal(recommendModel(registry,policy(a,{objective:'cost',minRecall:1,minPrecision:1})).selectedModel,'ollama/a');
  assert.equal(recommendModel(registry,policy(a,{maxCostPerCell:.01})).status,'no-eligible-model');
  assert.deepEqual(recommendModel(registry,policy(a,{maxLatencyMs:1})).candidates[0].reasons,['observed-latency-over-limit']);
});
test('router refuses cross-cohort comparisons and requires explicit cohort selection',async()=>{
  const a=await study('ollama/a'),b=await study('ollama/b',{seed:1});
  const registry=buildModelIntelligence([a,b]);
  const decision=recommendModel(registry,policy(a));
  assert.equal(decision.status,'ambiguous-evidence');
  assert.equal(decision.comparisonHashes.length,2);
  assert.equal(decision.selectedModel,undefined);
  const selected=recommendModel(registry,policy(a,{comparisonHash:registry.profiles[0].studies[0].comparisonHash}));
  assert.equal(selected.selectedModel,'ollama/a');
  assert.deepEqual(selected.candidates[1].reasons,['different-experiment-cohort']);
});
test('router denies mismatch, missing evidence, injected runs, incomplete arms and unknown spend',async()=>{
  const a=await study('ollama/a',{identity:'mismatch'}),b=await study('ollama/b',{identity:'unknown',partial:true}),c=await study('ollama/c',{injected:true}),d=await study('ollama/d',{fail:true});
  const registry=buildModelIntelligence([a,b,c,d]);
  const p=policy(a,{allowedModels:['ollama/a','ollama/b','ollama/c','ollama/d','ollama/missing']});
  const r=recommendModel(registry,p);
  assert.equal(r.status,'no-eligible-model');
  assert.ok(r.candidates[0].reasons.includes('model-identity-mismatch'));
  assert.ok(r.candidates[1].reasons.includes('unknown-model-identity'));
  assert.deepEqual(r.candidates[2].reasons,['no-runtime-reported-evidence']);
  assert.ok(r.candidates[3].reasons.includes('incomplete-arm'));
  assert.deepEqual(r.candidates[4].reasons,['no-matching-corpus-and-arm']);
  assert.equal(recommendModel(registry,{...p,allowUnknownIdentity:true}).selectedModel,'ollama/b');
  assert.ok(recommendModel(registry,{...p,allowUnknownIdentity:true,maxCostPerCell:1}).candidates[1].reasons.includes('incomplete-cost-telemetry'));
});
test('router does not pool repeated observations as distinct fixtures or cherry-pick studies',async()=>{
  const a=await study('ollama/a',{corpus:fixtures.slice(0,1),repeats:4});
  const r=recommendModel(buildModelIntelligence([a]),policy(a,{allowedModels:['ollama/a']}));
  assert.deepEqual(r.candidates[0].reasons,['insufficient-distinct-fixtures']);
  const b=await study('ollama/a',{cost:.1}),c=await study('ollama/a',{cost:.5});
  const decision=recommendModel(buildModelIntelligence([b,c]),policy(b,{allowedModels:['ollama/a'],maxCostPerCell:.2}));
  assert.equal(decision.status,'no-eligible-model');
  assert.equal(decision.candidates[0].evidenceIds.length,2);
  assert.ok(decision.candidates[0].reasons.includes('observed-cost-over-limit'));
});
test('router validates policy and local-only fails closed without predicate',async()=>{
  const a=await study('ollama/a'),b=await study('openai/cloud');
  const registry=buildModelIntelligence([a,b]);
  const p=policy(a,{allowedModels:['ollama/a','openai/cloud'],localOnly:true});
  assert.equal(recommendModel(registry,p).status,'no-eligible-model');
  assert.equal(recommendModel(registry,p,m=>m.startsWith('ollama/')).selectedModel,'ollama/a');
  assert.throws(()=>parseRoutingPolicy({...p,objective:'cost'}),/require minRecall/);
  assert.throws(()=>parseRoutingPolicy({...p,minRecall:2}),/minRecall/);
  assert.throws(()=>parseRoutingPolicy({...p,allowUnknownIdentity:'yes'}),/allowUnknownIdentity/);
  assert.throws(()=>parseRoutingPolicy({...p,extra:true}),/unknown field/);
});
test('CLI policy remains offline and local-only cannot be downgraded by policy',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'model-router-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=await study('ollama/a'),b=await study('openai/cloud',{cost:0});
  writeFileSync(join(dir,'a.json'),JSON.stringify(a));writeFileSync(join(dir,'b.json'),JSON.stringify(b));
  const p=policy(a,{allowedModels:['ollama/a','openai/cloud'],objective:'cost',minRecall:1,minPrecision:1,localOnly:false});
  writeFileSync(join(dir,'policy.json'),JSON.stringify(p));
  const logs=[];t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const args=parseArgs(['models','--intelligence','a.json','--intelligence','b.json','--route-policy','policy.json','--local-only','--json']);
  assert.equal(await commandModels(args,{cwd:dir,fetchModels:async()=>{throw Error('must not fetch');}}),0);
  const result=JSON.parse(logs.join('\n'));
  assert.equal(result.selectedModel,'ollama/a');
  assert.equal(result.policy.localOnly,true);
  assert.deepEqual(result.candidates[1].reasons,['local-only-provider-policy']);
  assert.throws(()=>parseArgs(['models','--route-policy','policy.json']));
});

test('router requires attempt telemetry for each completed cell even with unknown identity opt-in',async()=>{
  const a=await study('ollama/a');
  const cell=a.rows.find(r=>r.arm==='single-agent');
  cell.attempts=[];cell.knownCost=0;cell.knownTokens=0;cell.costComplete=false;cell.tokensComplete=false;
  const r=recommendModel(buildModelIntelligence([a]),policy(a,{allowedModels:['ollama/a'],allowUnknownIdentity:true}));
  assert.equal(r.status,'no-eligible-model');
  assert.ok(r.candidates[0].reasons.includes('missing-attempt-telemetry'));
  const b=await study('ollama/a');
  delete b.rows.find(r=>r.arm==='single-agent').attempts[0].requestedModel;
  assert.ok(recommendModel(buildModelIntelligence([b]),policy(b,{allowedModels:['ollama/a'],allowUnknownIdentity:true})).candidates[0].reasons.includes('missing-attempt-telemetry'));
});
