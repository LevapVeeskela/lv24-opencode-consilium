import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFeedback, createBudgetReservations, Consilium } from '../dist/index.js';
import { commandFeedback } from '../dist/interfaces/cli/commands/feedback.js';
import { parseArgs } from '../dist/interfaces/cli/args.js';
import { commandModels } from '../dist/interfaces/cli/commands/models.js';
import { runBenchmark, benchmarkDigest } from '../dist/application/eval.js';
import { createFakeOpenCode, createFakeConfig, cleanupDir } from './helpers/fake-opencode.mjs';

const model='ollama/model';
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const annotation=(claimId='claim1',reviewer='human1',verdict='confirmed')=>({claimId,reviewer,verdict,origin:'human'});
function artifact(id,overrides={}){
  return {version:1,id,task:'PRIVATE_TASK',success:true,text:'PRIVATE_TEXT',experts:[],metadata:{
    evidenceGraph:{schemaVersion:1,claims:[{id:'claim1',claim:'PRIVATE_CLAIM'},{id:'claim2',claim:'PRIVATE_OTHER'}],assertions:[
      {id:'a1',claimId:'claim1',sourceId:'s1'},{id:'a2',claimId:'claim1',sourceId:'s1'},{id:'a3',claimId:'claim2',sourceId:'s2'}],
      sources:[{id:'s1',role:'expert',agent:'build',requestedModel:model,observedModels:[model]},{id:'s2',role:'chair',agent:'general',requestedModel:model}],
      excluded:[],truncated:false},
    modelAttempts:[{sequence:1,phase:'expert',requestedModel:model,observedModels:[model],success:true,usage:{cost:.1}},{sequence:2,phase:'chair',requestedModel:model,observedModels:[model],success:true,usage:{cost:.2}}],...overrides}};
}
function input(a,annotations=[]){const artifactText=JSON.stringify(a);return {artifactText,sha256:sha(artifactText),annotations};}
const calibration={cohort:'review-test',limitMicros:1000000,phaseModels:{expert:[model],chair:[model]},protect:['chair'],minRuns:2,minAttempts:2,marginPercent:25};

test('feedback aggregates one verdict per claim, deduplicates inputs and exact model-role attribution',()=>{
  const a=artifact('run1');
  const r=buildFeedback([input(a,[annotation()]),input(a,[annotation(),annotation('claim1','human2'),annotation('claim2','human1','rejected')])]);
  assert.equal(r.uniqueRuns,1);assert.equal(r.duplicateInputs,1);
  assert.deepEqual(r.totals,{confirmed:1,rejected:1,uncertain:0,conflicted:0,unreviewed:0});
  assert.equal(r.byModelRole.length,1);assert.equal(r.byModelRole[0].counts.confirmed,1);
  assert.equal(r.unattributedLabels,1);
  assert.ok(!JSON.stringify(r).includes('PRIVATE_'));
});
test('feedback preserves conflicting humans and never uses model judge as a label',()=>{
  const a=artifact('run1');a.metadata.judge={recommendation:'accept'};
  const r=buildFeedback([input(a,[annotation(),annotation('claim1','human2','rejected')])]);
  assert.equal(r.totals.conflicted,1);assert.equal(r.totals.unreviewed,1);assert.equal(r.totals.confirmed,0);
  assert.equal(r.byModelRole[0].counts.conflicted,1);
  assert.throws(()=>buildFeedback([input(a,[{...annotation(),origin:'model'}])]),/human annotation/);
  assert.throws(()=>buildFeedback([input(a,[annotation(),annotation('claim1','human1','rejected')])]),/conflicting annotation/);
});
test('feedback rejects artifact tampering, duplicate run IDs with different hashes and unknown claims',()=>{
  const a=input(artifact('run1'));
  assert.throws(()=>buildFeedback([{...a,artifactText:a.artifactText+' '}]),/SHA-256/);
  assert.throws(()=>buildFeedback([a,input({...artifact('run1'),task:'changed'})]),/conflicting artifact/);
  assert.throws(()=>buildFeedback([input(artifact('run1'),[annotation('unknown')])]),/unknown claim/);
  const x=artifact('run1');x.metadata.modelAttempts.push(x.metadata.modelAttempts[0]);
  assert.throws(()=>buildFeedback([input(x)]),/sequence/);
  const y=artifact('run1');y.metadata.evidenceGraph.assertions[0].sourceId='missing';
  assert.throws(()=>buildFeedback([input(y)]),/assertion link/);
});
test('calibration uses conservative maximum with margin, includes failed known-cost attempts and generates valid policy',()=>{
  const a=artifact('run1'),b=artifact('run2');
  b.metadata.modelAttempts[0].usage.cost=.3;b.metadata.modelAttempts[0].success=false;
  const r=buildFeedback([input(a),input(b)],calibration);
  assert.deepEqual(r.calibration.reasons,[]);
  assert.deepEqual(r.calibration.policy,{limitMicros:1000000,estimates:{expert:375000,chair:250000},protect:['chair'],phaseModels:{expert:[model],chair:[model]}});
  assert.equal(r.costEvidence.find(x=>x.phase==='expert').failed,1);
  const ledger=createBudgetReservations(r.calibration.policy);
  assert.equal(ledger.report().protectedMicros,250000);
  assert.deepEqual(ledger.admit('expert','ollama/other'),{admitted:false,reason:'model-not-calibrated'});
  assert.equal(ledger.admit('expert',model).admitted,true);
});
test('calibration abstains on sparse, mismatched, missing telemetry, unknown ledger or impossible protections',()=>{
  const a=artifact('run1'),b=artifact('run2');
  assert.equal(buildFeedback([input(a),input(a)],calibration).calibration.policy,undefined);
  const mismatch=structuredClone(b);mismatch.metadata.modelAttempts[0].observedModels=['ollama/other'];
  assert.equal(buildFeedback([input(a),input(mismatch)],calibration).calibration.policy,undefined);
  const unknown=structuredClone(b);delete unknown.metadata.modelAttempts[1].usage.cost;
  assert.equal(buildFeedback([input(a),input(unknown)],calibration).calibration.policy,undefined);
  const missing=structuredClone(b);delete missing.metadata.modelAttempts;
  assert.ok(buildFeedback([input(a),input(missing)],calibration).calibration.reasons.includes('missing-attempt-ledgers'));
  assert.equal(buildFeedback([input(a),input(b)],{...calibration,limitMicros:1000}).calibration.policy,undefined);
});
test('feedback CLI explicit local manifest; path containment, hash checks and no output mutation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'feedback-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=input(artifact('run1'),[annotation()]);
  writeFileSync(join(dir,'run.json'),a.artifactText);
  const path=join(dir,'feedback.json');
  const manifest={schemaVersion:1,runs:[{artifact:'run.json',sha256:a.sha256,annotations:a.annotations}]};
  writeFileSync(path,JSON.stringify(manifest));
  const logs=[];t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const args=parseArgs(['feedback','--feedback-file',path,'--json']);
  assert.equal(commandFeedback(args,dir),0);
  assert.equal(JSON.parse(logs.join('\n')).totals.confirmed,1);
  assert.throws(()=>parseArgs(['--feedback-file',path,'task']));
  manifest.runs[0].artifact='../outside.json';writeFileSync(path,JSON.stringify(manifest));
  assert.throws(()=>commandFeedback(args,dir),/outside|contain|вне/i);
});

test('human feedback veto requires repeated decisive labels, never counts uncertain or conflicting claims',()=>{
  const scope={corpusHash:'b'.repeat(64),arm:'single-agent',role:'expert',agent:'build',minReviewedRuns:2,minReviewedClaims:2,minRejectedRuns:2,maxRejectedFraction:.5};
  const a=input(artifact('run1'),[annotation('claim1','human1','rejected')]),b=input(artifact('run2'),[annotation('claim1','human1','rejected')]);
  const r=buildFeedback([a,b],undefined,scope);
  assert.deepEqual(r.routingReview.excludedModels,[model]);
  assert.equal(r.routingReview.candidates[0].rejectedRuns,2);
  assert.equal(r.feedbackHash,buildFeedback([b,a,a],undefined,scope).feedbackHash);
  assert.deepEqual(buildFeedback([a,a],undefined,scope).routingReview.excludedModels,[]);
  const c=input(artifact('run2'),[annotation('claim1','human1','uncertain')]);
  assert.deepEqual(buildFeedback([a,c],undefined,scope).routingReview.excludedModels,[]);
  assert.deepEqual(buildFeedback([a,b],undefined,{...scope,agent:'plan'}).routingReview.excludedModels,[]);
});
test('offline router consumes scoped feedback explicitly; veto cannot promote unqualified models',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feedback-route-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const fixtures=Array.from({length:4},(_,i)=>({name:'case'+i,task:'review '+i,expected:{mustFind:[{claimIncludes:'missing guard'}],mustNotFind:[]}}));
  const finding={fingerprint:'f_a',severity:'high',category:'security',claim:'missing guard',sources:[],contested:false,rejectedBy:[]};
  const bench=async model=>{
    const report=await runBenchmark(fixtures,{model,repeats:1,seed:0,deadlineMs:5000},async(_f,arm)=>({findings:[finding],latencyMs:20,attempts:[{sequence:1,phase:arm==='single-agent'?'expert':'chair',agent:'build',retry:0,requestedModel:model,observedModels:[model],success:true,durationMs:20,usage:{cost:.1,inputTokens:10,outputTokens:5}}]}));
    const runtime={injected:false,engineHash:'a'.repeat(64),opencode:'test'};
    return {...report,runtime,runtimeHash:benchmarkDigest(runtime)};
  };
  const a=await bench(model),b=await bench('ollama/zbackup');
  writeFileSync(join(dir,'a.json'),JSON.stringify(a));writeFileSync(join(dir,'b.json'),JSON.stringify(b));
  const policy={corpusHash:a.corpusHash,arm:'single-agent',allowedModels:[model,'ollama/zbackup'],objective:'quality'};
  writeFileSync(join(dir,'policy.json'),JSON.stringify(policy));
  const manifest={schemaVersion:1,runs:['run1','run2'].map(id=>{
    const x=input(artifact(id),[annotation('claim1','human1','rejected')]);writeFileSync(join(dir,id+'.json'),x.artifactText);
    return {artifact:id+'.json',sha256:x.sha256,annotations:x.annotations};
  }),routingReview:{corpusHash:a.corpusHash,arm:'single-agent',role:'expert',agent:'build',minReviewedRuns:2,minReviewedClaims:2,minRejectedRuns:2,maxRejectedFraction:.5}};
  writeFileSync(join(dir,'feedback.json'),JSON.stringify(manifest));
  const logs=[];t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const args=parseArgs(['models','--intelligence','a.json','--intelligence','b.json','--route-policy','policy.json','--feedback-file','feedback.json','--local-only','--json']);
  const deps={cwd:dir,fetchModels:async()=>{throw Error('must not fetch');}};
  assert.equal(await commandModels(args,deps),0);
  const r=JSON.parse(logs.join('\n'));
  assert.equal(r.selectedModel,'ollama/zbackup');
  assert.deepEqual(r.candidates.find(c=>c.model===model).reasons,['human-feedback-review-exclusion']);
  assert.match(r.feedbackHash,/^[a-f0-9]{64}$/);
  logs.length=0;
  assert.equal(await commandModels({...args,feedbackFile:undefined},deps),0);
  assert.equal(JSON.parse(logs.join('\n')).selectedModel,model);
  manifest.routingReview.arm='council';writeFileSync(join(dir,'feedback.json'),JSON.stringify(manifest));
  await assert.rejects(()=>commandModels(args,deps),/match routing corpus and arm/);
});
test('feedback imports an actual saved fake-run artifact, not only constructed fixtures',async()=>{
  const block='\x60\x60\x60json\n'+JSON.stringify({findings:[{claim:'Missing guard',severity:'high',category:'security',evidence:'guard absent'}],rejected:[]})+'\n\x60\x60\x60';
  const f=createFakeOpenCode("const model=args.find(a=>a.startsWith('--model='))?.slice(8).split('/'); if(model)console.log(JSON.stringify({type:'message.updated',properties:{info:{role:'assistant',providerID:model[0],modelID:model[1]}}})); emit("+JSON.stringify(block)+"); console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));");
  try{
    const r=await new Consilium(createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,artifacts:true,experts:[{name:'build',model}],chair:{agent:'general',model}})).run('review');
    assert.equal(r.success,true);
    const claimId=r.metadata.evidenceGraph.claims[0].id;
    const artifactText=readFileSync(join(r.metadata.artifacts.dir,'run.json'),'utf8');
    const report=buildFeedback([{artifactText,sha256:sha(artifactText),annotations:[annotation(claimId)]}]);
    assert.equal(report.totals.confirmed,1);
    assert.equal(report.costEvidence.length,2);
    assert.equal(report.byModelRole.length,2);
  }finally{cleanupDir(f.dir);}
});
