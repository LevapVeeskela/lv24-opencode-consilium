import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildModelIntelligence,selectExpertRoster,parseExpertSelectionPolicy} from '../dist/index.js';
import {runBenchmark,benchmarkDigest} from '../dist/application/eval.js';
import {commandModels} from '../dist/interfaces/cli/commands/models.js';
import {parseArgs} from '../dist/interfaces/cli/args.js';

const fixtures=Array.from({length:4},(_,i)=>({name:'case'+i,task:'review '+i,expected:{mustFind:[{claimIncludes:'missing guard'}],mustNotFind:[]}}));
const finding={fingerprint:'f_a',severity:'high',category:'security',claim:'missing guard',sources:[],contested:false,rejectedBy:[]};
async function study(model,{cost=.1,miss=0,corpus=fixtures,seed=0,partial=false}={}){
  const report=await runBenchmark(corpus,{model,repeats:1,seed,deadlineMs:5000},async(fixture,arm)=>{
    const usage={cost,inputTokens:10,outputTokens:5};
    if(partial)delete usage.cost;
    return {findings:Number(fixture.name.slice(-1))<miss?[]:[finding],latencyMs:20,attempts:[{sequence:1,phase:arm==='single-agent'?'expert':'chair',agent:'build',retry:0,requestedModel:model,observedModels:[model],success:true,durationMs:20,usage}]};
  });
  const runtime={injected:false,engineHash:'a'.repeat(64),opencode:'test'};
  return JSON.parse(JSON.stringify({...report,runtime,runtimeHash:benchmarkDigest(runtime)}));
}
const route=(a,allowedModels=['ollama/a','ollama/b'])=>({corpusHash:a.corpusHash,arm:'single-agent',allowedModels,objective:'quality',minRecall:.5,minPrecision:1});
const role=(name,kind,routing,required=true)=>({role:name,kind,routing,required});
const policy=(a,overrides={})=>({roles:[role('arch','expert',route(a)),role('sec','expert',route(a),false),role('ux','expert',route(a),false),role('general','chair',route(a))],maxExperts:2,minDistinctModels:2,...overrides});
test('joint selection reserves chair and required roles, adds relevant optional expert and satisfies diversity',async()=>{
  const a=await study('ollama/a'),b=await study('ollama/b',{miss:1,cost:.05});
  const registry=buildModelIntelligence([a,b]);
  const p=policy(a,{minDistinctFamilies:2,families:{'ollama/a':'alpha','ollama/b':'beta'}});
  const original=JSON.stringify(p);
  const r=selectExpertRoster(registry,p,'Review authorization and SQL injection.');
  assert.equal(r.status,'recommended');
  assert.deepEqual(r.assignments.map(x=>x.role),['arch','sec','general']);
  assert.deepEqual(r.omittedRoles,['ux']);
  assert.equal(r.distinctModels,2);
  assert.equal(r.distinctFamilies,2);
  assert.equal(r.assignments.filter(x=>x.model==='ollama/b').length,1);
  assert.equal(JSON.stringify(p),original);
  assert.deepEqual(r,selectExpertRoster(registry,p,'Review authorization and SQL injection.'));
  assert.equal(selectExpertRoster(registry,p,'hello').assignments.length,2);
});
test('joint search avoids greedy assignment and optional roles under aggregate budget',async()=>{
  const a=await study('ollama/a',{cost:.3}),b=await study('ollama/b',{cost:.1,miss:1});
  const registry=buildModelIntelligence([a,b]);
  const p=policy(a,{maxEstimatedCost:.41,roles:[role('arch','expert',route(a)),role('sec','expert',route(a),false),role('general','chair',route(a,['ollama/a']))]});
  const r=selectExpertRoster(registry,p,'auth security injection');
  assert.equal(r.status,'recommended');
  assert.deepEqual(r.assignments.map(x=>[x.role,x.model]),[['arch','ollama/b'],['general','ollama/a']]);
  assert.ok(Math.abs(r.estimatedCost-.4)<1e-10);
  assert.equal(selectExpertRoster(registry,{...p,maxEstimatedCost:.39},'auth').status,'no-feasible-roster');
  assert.equal(selectExpertRoster(registry,{...p,maxEstimatedTokens:29},'auth').status,'no-feasible-roster');
});
test('required roles cannot be silently removed; ambiguous cohort and missing evidence fail closed',async()=>{
  const a=await study('ollama/a'),b=await study('ollama/b',{seed:1});
  const r=selectExpertRoster(buildModelIntelligence([a,b]),policy(a),'auth');
  assert.equal(r.status,'no-feasible-roster');
  assert.deepEqual(r.assignments,[]);
  assert.equal(r.assessments[0].routing.status,'ambiguous-evidence');
  const p=policy(a,{roles:[role('arch','expert',route(a,['ollama/missing'])),role('general','chair',route(a,['ollama/a']))]});
  assert.equal(selectExpertRoster(buildModelIntelligence([a]),p,'auth').status,'no-feasible-roster');
});
test('role-specific corpus evidence selects distinct model specializations',async()=>{
  const other=fixtures.map(f=>({...f,task:f.task+' security'}));
  const a=await study('ollama/a'),b=await study('ollama/b',{miss:1}),c=await study('ollama/a',{corpus:other,miss:1}),d=await study('ollama/b',{corpus:other});
  const p=policy(a,{roles:[role('arch','expert',route(a)),role('sec','expert',route(c)),role('general','chair',route(a))]});
  const r=selectExpertRoster(buildModelIntelligence([a,b,c,d]),p,'auth');
  assert.equal(r.status,'recommended');
  assert.deepEqual(r.assignments.map(x=>x.model),['ollama/a','ollama/b','ollama/a']);
});
test('local policy is sticky; variants do not establish base model diversity; missing cost is not zero',async()=>{
  const a=await study('ollama/a'),b=await study('openai/cloud'),v=await study('ollama/a#high'),u=await study('ollama/unknown',{partial:true});
  const registry=buildModelIntelligence([a,b,v,u]);
  const p=policy(a,{roles:[role('arch','expert',route(a,['ollama/a'])),role('general','chair',route(a,['openai/cloud']))],localOnly:true,maxExperts:1});
  assert.equal(selectExpertRoster(registry,p,'',m=>m.startsWith('ollama/')).status,'no-feasible-roster');
  assert.equal(selectExpertRoster(registry,{...p,localOnly:false,roles:[p.roles[0],role('general','chair',route(a,['ollama/a#high']))]},'').status,'no-feasible-roster');
  assert.equal(selectExpertRoster(registry,{...p,localOnly:false,maxEstimatedCost:1,roles:[p.roles[0],role('general','chair',route(a,['ollama/unknown']))]},'').status,'no-feasible-roster');
  assert.throws(()=>parseExpertSelectionPolicy({...p,minDistinctFamilies:2}),/explicit family/);
  assert.throws(()=>parseExpertSelectionPolicy({...p,roles:[p.roles[0],{...p.roles[1],required:false}]}),/chair must be required/);
  assert.throws(()=>parseExpertSelectionPolicy({...p,roles:[{...p.roles[0],routing:{...p.roles[0].routing,arm:'council'}},p.roles[1]]}),/single-agent/);
});
test('offline CLI expert policy, no network and no local-only downgrade',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'expert-roster-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=await study('ollama/a'),b=await study('openai/cloud');
  writeFileSync(join(dir,'a.json'),JSON.stringify(a));writeFileSync(join(dir,'b.json'),JSON.stringify(b));
  const p=policy(a,{roles:[role('arch','expert',route(a,['ollama/a','openai/cloud'])),role('general','chair',route(a,['ollama/a','openai/cloud']))],localOnly:false,minDistinctModels:1});
  writeFileSync(join(dir,'policy.json'),JSON.stringify(p));writeFileSync(join(dir,'task.txt'),'review');
  const logs=[];t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const args=parseArgs(['models','--intelligence','a.json','--intelligence','b.json','--expert-policy','policy.json','--task-file','task.txt','--local-only','--json']);
  assert.equal(await commandModels(args,{cwd:dir,fetchModels:async()=>{throw Error('must not fetch');}}),0);
  const r=JSON.parse(logs.join('\n'));
  assert.ok(r.assignments.every(x=>x.model==='ollama/a'));
  assert.ok(r.assessments.every(x=>x.routing.candidates.find(c=>c.model==='openai/cloud').reasons.includes('local-only-provider-policy')));
  assert.throws(()=>parseArgs(['models','--expert-policy','policy.json']));
  assert.throws(()=>parseArgs(['models','--intelligence','a.json','--expert-policy','policy.json','--route-policy','p.json']));
});
