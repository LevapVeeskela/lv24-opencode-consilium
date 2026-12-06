import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildModelIntelligence } from '../dist/index.js';
import { runBenchmark, benchmarkDigest } from '../dist/application/eval.js';
import { commandModels } from '../dist/interfaces/cli/commands/models.js';
import { parseArgs } from '../dist/interfaces/cli/args.js';

const fixture={name:'case',task:'review',expected:{mustFind:[{claimIncludes:'missing guard'}],mustNotFind:[]}};
const finding={fingerprint:'f_a',severity:'high',category:'security',claim:'missing guard',sources:[],contested:false,rejectedBy:[]};
async function study(model='ollama/model',adversarial=false,identity='match',injected=false){
  const report=await runBenchmark([fixture],{model,repeats:1,seed:0,deadlineMs:5000,...(adversarial?{adversarial:true}:{})},async(_fixture,arm)=>{
    const phase=arm==='single-agent'?'expert':'chair';
    return {findings:arm==='single-agent'?[finding]:[],latencyMs:20,attempts:[{sequence:1,phase,agent:'build',retry:0,requestedModel:model,observedModels:identity==='match'?[model]:identity==='unknown'?undefined:identity==='base'?[model.split('#')[0]]:['other/model'],success:true,durationMs:20,usage:{cost:0.1,inputTokens:10,outputTokens:5}}]};
  });
  const runtime={injected,engineHash:'a'.repeat(64),opencode:'test'};
  return JSON.parse(JSON.stringify({...report,runtime,runtimeHash:benchmarkDigest(runtime)}));
}
test('registry keeps exact model and topology studies separate, deduplicates reordered reports',async()=>{
  const a=await study(), b=await study('ollama/model',true), c=await study('ollama/model#high',false,'base');
  const copy=structuredClone(a);copy.rows.reverse();
  const registry=buildModelIntelligence([b,c,a,copy]);
  assert.equal(registry.uniqueReports,3);
  assert.equal(registry.duplicateReports,1);
  assert.equal(registry.profiles.length,2);
  assert.equal(registry.profiles[0].requestedModel,'ollama/model');
  assert.equal(registry.profiles[0].studies.length,2);
  assert.deepEqual(registry.profiles[0].studies.map(s=>s.evidence.length).sort(),[3,5]);
  for(const s of registry.profiles[0].studies){
    const single=s.evidence[0];
    assert.equal(single.arm,'single-agent');
    assert.equal(single.recall,1);
    assert.equal(single.precision,1);
    assert.equal(single.matchingIdentityAttempts,1);
    assert.equal(single.knownTokens,15);
    assert.equal(single.phases[0].attempts,1);
    assert.equal(s.runtimeTrust,'runtime-reported');
    assert.equal(s.evidence[1].recall,0);
    assert.equal(s.evidence[1].precision,null);
  }
  assert.equal(registry.profiles[1].studies[0].evidence[0].unknownIdentityAttempts,1);
  assert.deepEqual(registry,buildModelIntelligence([a,copy,c,b]));
});

test('registry distinguishes injected, mismatched and unavailable identity telemetry',async()=>{
  const a=await study('ollama/a',false,'mismatch',true);
  const b=await study('ollama/b',false,'unknown');
  const c=await study('ollama/c');
  delete c.runtime;delete c.runtimeHash;
  const r=buildModelIntelligence([a,b,c]);
  assert.equal(r.profiles[0].studies[0].runtimeTrust,'injected');
  assert.equal(r.profiles[0].studies[0].evidence[0].mismatchingIdentityAttempts,1);
  assert.equal(r.profiles[1].studies[0].evidence[0].unknownIdentityAttempts,1);
  assert.equal(r.profiles[2].studies[0].runtimeTrust,'unknown');
});

test('registry rejects incomplete grids and tampered settings; summary fields are not trusted',async()=>{
  const original=await study();
  for(const mutate of [x=>x.rows.pop(),x=>x.rows.push(x.rows[0]),x=>x.rows[0].caught=100,x=>x.plan.model='other/model',x=>x.runtime.injected=true,x=>x.rows[0].attempts[0].phase='invalid',x=>x.rows[0].knownCost=0,x=>x.rows[0].knownTokens=0,x=>x.rows[0].tokensComplete=false]){
    const bad=structuredClone(original);mutate(bad);
    assert.throws(()=>buildModelIntelligence([bad]),/Invalid model intelligence input/);
  }
  const bad=structuredClone(original);bad.summaries[0].recall=0;
  assert.equal(buildModelIntelligence([bad]).profiles[0].studies[0].evidence[0].recall,1);
});

test('registry retains skipped cells and does not treat unknown cost or no expected findings as zero quality',async()=>{
  const plan={model:'ollama/model',repeats:1,seed:0,deadlineMs:5000,maxCost:0};
  const r=await runBenchmark([{...fixture,expected:{mustFind:[],mustNotFind:[]}}],plan,async()=>{throw Error('must not dispatch')});
  const profile=buildModelIntelligence([JSON.parse(JSON.stringify(r))]).profiles[0].studies[0];
  assert.equal(profile.complete,false);
  assert.ok(profile.evidence.every(e=>e.skipped===1&&e.recall===null&&e.precision===null&&!e.costComplete&&!e.tokensComplete));
});

test('models intelligence CLI is offline, accepts explicit inputs and keeps reliability distinct',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'model-intelligence-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'local.json'),JSON.stringify(await study('ollama/local')));
  writeFileSync(join(dir,'cloud.json'),JSON.stringify(await study('openai/cloud')));
  const logs=[];t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const options=parseArgs(['models','--intelligence','local.json','--intelligence','cloud.json','--local','--reliability','--json']);
  const deps={cwd:dir,fetchModels:async()=>{throw Error('network fetch forbidden');},loadReliabilityStore:()=>({version:1,models:{'ollama/local':{attempts:2,successes:1,rateLimited:0,timeouts:1,unavailable:0,empty:0,otherErrors:0,totalLatencyMs:100,lastUsedAt:'2026-01-01T00:00:00Z'}}})};
  assert.equal(await commandModels(options,deps),0);
  const payload=JSON.parse(logs.join('\n'));
  assert.equal(payload.profiles.length,1);
  assert.equal(payload.profiles[0].requestedModel,'ollama/local');
  assert.equal(payload.operationalReliability[0].attempts,2);
  assert.throws(()=>parseArgs(['--intelligence','local.json','task']));
  await assert.rejects(()=>commandModels({...options,verify:true},deps),/provider\/catalog operations/);
});
