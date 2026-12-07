import test from 'node:test';
import assert from 'node:assert/strict';
import { Consilium, assessDeliberation, compareDeliberation, optionalPhaseBlock } from '../dist/index.js';
import { createFakeOpenCode, createFakeConfig, cleanupDir } from './helpers/fake-opencode.mjs';
import {parseArgs} from '../dist/interfaces/cli/args.js';

const block=(findings,rejected=[])=>'\x60\x60\x60json\n'+JSON.stringify({findings,rejected})+'\n\x60\x60\x60';
const quote='const title = document.displayName;';
const low={claim:'Naming could be clearer',category:'maintainability',severity:'low',file:'src/api.ts',evidence:quote};
const high={...low,severity:'high',claim:'Authorization guard is missing'};
const response=(agent,findings,rejected=[])=>({agent,success:true,text:block(findings,rejected)});
const pair=(findings)=>['build','plan'].map(agent=>response(agent,findings));
const options={findings:true,readOnly:true,adaptiveDeliberation:true,rounds:2,experts:[{name:'build',model:'ollama/expert'},{name:'plan',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'},skepticModel:'ollama/skeptic',judgeModel:'ollama/judge'};
const usage="console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));";

test('adaptive signals require explicit complete low severity literal support, not votes or silence',()=>{
  assert.deepEqual(assessDeliberation(pair([low]),quote).signals.reasons,[]);
  assert.ok(assessDeliberation(pair([low]),'unrelated').signals.reasons.includes('weak-or-single-role-evidence'));
  assert.ok(assessDeliberation(pair([]),quote).signals.reasons.includes('no-claims-is-not-proof'));
  assert.ok(assessDeliberation(pair([high]),quote).signals.highRiskClaims);
  assert.ok(assessDeliberation([response('build',[low]),response('plan',[low],[{claim:low.claim,reason:'disagree'}])],quote).signals.objections);
  assert.equal(assessDeliberation(pair([{...low,severity:undefined}]),quote).signals.incomplete,true);
  assert.equal(assessDeliberation(pair([low,null]),quote).signals.incomplete,true);
  assert.ok(assessDeliberation(pair([low]),quote,response('general',[])).signals.reasons.includes('chair-exact-coverage-gap'));
  assert.ok(assessDeliberation([response('build',[low]),response('build',[low])],quote).signals.incomplete);
});
test('adaptive progress distinguishes unchanged, improved and removed original claims',()=>{
  const initial=assessDeliberation(pair([{...low,evidence:undefined}]),quote);
  const improved=assessDeliberation(pair([low]),quote);
  assert.equal(compareDeliberation(initial,improved).progress,'improved');
  assert.equal(compareDeliberation(improved,improved).progress,'unchanged');
  const removed=compareDeliberation(improved,assessDeliberation(pair([]),quote));
  assert.equal(removed.progress,'regressed');
  assert.equal(removed.missingOriginalClaimIds.length,1);
});
test('adaptive optional phases deny unknown spend, exact budget and cancellation',()=>{
  const cost={limit:1,spent:.5,exceeded:false,byAgent:{}};
  assert.equal(optionalPhaseBlock(cost,[{usage:{cost:.5}}],false),undefined);
  assert.equal(optionalPhaseBlock(cost,[{}],false),'unknown-cost');
  assert.equal(optionalPhaseBlock({...cost,spent:1},[],false),'budget-exhausted');
  assert.equal(optionalPhaseBlock(cost,[],true),'cancelled-or-deadline');
});
test('low risk adaptive run skips debate and reviewers while fixed topology remains unchanged',async()=>{
  const ordinary=block([low]);
  const f=createFakeOpenCode('emit('+JSON.stringify(ordinary)+');'+usage);
  try{
    const r=await new Consilium(createFakeConfig(f.opencodePath,f.dir,options)).run(quote);
    assert.equal(r.success,true);
    assert.equal(r.metadata.deliberation.rounds,1);
    assert.equal(r.metadata.deliberation.debateReason,'low-risk-literal-support');
    assert.equal(r.metadata.deliberation.skeptic,'skipped');
    assert.equal(r.metadata.deliberation.judge,'skipped');
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','expert','chair']);
    const fixed=await new Consilium(createFakeConfig(f.opencodePath,f.dir,{...options,adaptiveDeliberation:false,skepticModel:undefined,judgeModel:undefined})).run(quote);
    assert.equal(fixed.metadata.deliberation,undefined);
    assert.equal(fixed.metadata.modelAttempts.length,5);
  }finally{cleanupDir(f.dir);}
});
test('high-risk unchanged debate triggers configured review, within round cap',async()=>{
  const ordinary=block([high]);
  const f=createFakeOpenCode('emit('+JSON.stringify(ordinary)+');'+usage);
  try{
    const r=await new Consilium(createFakeConfig(f.opencodePath,f.dir,options)).run(quote);
    assert.equal(r.metadata.deliberation.rounds,2);
    assert.equal(r.metadata.deliberation.progress,'unchanged');
    assert.equal(r.metadata.deliberation.skeptic,'requested');
    assert.equal(r.metadata.deliberation.judge,'requested');
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','expert','debate','debate','skeptic','chair','judge']);
    assert.equal(r.metadata.skeptic.status,'failed');
    assert.equal(r.metadata.judge.recommendation,'unresolved');
    assert.ok(Math.abs(r.metadata.cost.spent-.7)<1e-9);
  }finally{cleanupDir(f.dir);}
});
test('adaptive retains original claims and logs discarded debate graph',async()=>{
  const ordinary=block([high]);
  const empty=block([]);
  const f=createFakeOpenCode("emit(prompt.includes('Identify errors and omissions in the peer answers')?"+JSON.stringify(empty)+":"+JSON.stringify(ordinary)+");"+usage);
  try{
    const r=await new Consilium(createFakeConfig(f.opencodePath,f.dir,{...options,skepticModel:undefined,judgeModel:undefined})).run(quote);
    const d=r.metadata.deliberation;
    assert.equal(d.progress,'regressed');
    assert.equal(d.retainedInitial,true);
    assert.equal(d.initialGraph.claims.length,1);
    assert.equal(d.candidateGraph.claims.length,0);
    assert.equal(d.missingOriginalClaimIds.length,1);
    assert.equal(r.metadata.evidenceGraph.claims.length,1);
    assert.equal(r.usage.inputTokens,50);
  }finally{cleanupDir(f.dir);}
});
test('adaptive budget skips optional calls; one-round limit and safety preflight',async()=>{
  const f=createFakeOpenCode('emit('+JSON.stringify(block([high]))+');'+usage);
  try{
    const cfg=()=>createFakeConfig(f.opencodePath,f.dir,options);
    const r=await new Consilium(cfg()).run(quote,{maxCost:.2});
    assert.equal(r.metadata.deliberation.debateReason,'budget-exhausted');
    assert.equal(r.metadata.deliberation.skeptic,'skipped');
    assert.equal(r.metadata.deliberation.judge,'skipped');
    assert.ok(!r.metadata.modelAttempts.some(a=>['debate','skeptic','judge'].includes(a.phase)));
    const limited=await new Consilium(cfg()).run(quote,{rounds:1});
    assert.equal(limited.metadata.deliberation.maxRounds,1);
    assert.equal(limited.metadata.deliberation.debateReason,'round-limit');
    await assert.rejects(()=>new Consilium(cfg()).run(quote,{readOnly:false}),/adaptiveDeliberation requires/);
    assert.equal(parseArgs(['--adaptive-deliberation','task']).adaptiveDeliberation,true);
    assert.equal(parseArgs(['--no-adaptive-deliberation','task']).adaptiveDeliberation,false);
  }finally{cleanupDir(f.dir);}
});
test('judge is not skipped if chair omits a low-risk original claim',async()=>{
  const f=createFakeOpenCode("emit(agent==='general'?"+JSON.stringify(block([]))+":"+JSON.stringify(block([low]))+");"+usage);
  try{
    const r=await new Consilium(createFakeConfig(f.opencodePath,f.dir,options)).run(quote);
    assert.equal(r.metadata.deliberation.debate,'skipped');
    assert.equal(r.metadata.deliberation.skeptic,'skipped');
    assert.equal(r.metadata.deliberation.judge,'requested');
    assert.equal(r.metadata.modelAttempts.at(-1).phase,'judge');
  }finally{cleanupDir(f.dir);}
});
