import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidenceGraph, Consilium } from '../dist/index.js';
import { createFakeOpenCode, createFakeConfig, cleanupDir } from './helpers/fake-opencode.mjs';

const block=payload=>'\x60\x60\x60json\n'+JSON.stringify(payload)+'\n\x60\x60\x60';
const result=(agent,findings,rejected=[],extra={})=>({agent,success:true,text:block({findings,rejected}),...extra});
const claim={claim:'Authorization guard is missing',category:'security',file:'src/api.ts',line:10,severity:'high'};
const quote='const owner = request.body.ownerId;';

test('graph keeps distinct assertions, provenance and objections',()=>{
  const a=result('build',[{...claim,evidence:quote},{...claim,evidence:'unverified duplicate'}],[],{model:'ollama/requested',observedModels:['ollama/actual']});
  const b=result('plan',[{...claim,line:12,evidence:'Different observation'}]);
  const chair=result('general',[claim],[{claim:claim.claim,reason:'Guard exists in middleware'}]);
  const g=buildEvidenceGraph([a,b],chair,quote);
  assert.equal(g.claims.length,1);
  assert.equal(g.assertions.length,4);
  assert.equal(g.sources.length,3);
  assert.equal(g.claims[0].expertRoles,2);
  assert.equal(g.claims[0].chairReported,true);
  assert.equal(g.claims[0].status,'contested');
  assert.deepEqual(g.assertions.map(a=>a.evidenceStatus),['literal-task-match','reported','reported','absent']);
  assert.deepEqual(g.sources[0].observedModels,['ollama/actual']);
  assert.equal(g.sources[0].requestedModel,'ollama/requested');
  assert.equal(g.objections[0].link,'exact');
  assert.deepEqual(g.claims[0].objectionIds,[g.objections[0].id]);
  assert.deepEqual(g,buildEvidenceGraph([a,b],chair,quote));
});

test('graph does not merge negations or ambiguous rejections across files',()=>{
  const a=result('build',[claim,{...claim,file:'src/other.ts'},{...claim,claim:'Authorization guard is not missing'}]);
  const chair=result('general',[],[{claim:claim.claim,reason:'Ambiguous location'},{claim:'Some other issue'}]);
  const g=buildEvidenceGraph([a],chair);
  assert.equal(g.claims.length,3);
  assert.deepEqual(g.objections.map(o=>o.link),['ambiguous','unresolved']);
  assert.equal(g.objections[0].candidateClaimIds.length,2);
  assert.ok(g.claims.every(c=>c.status==='reported'));
});

test('graph excludes failed responses and invalid JSON, never verifies a short substring',()=>{
  const g=buildEvidenceGraph([result('failed',[claim],[],{success:false}),{agent:'broken',success:true,text:'invalid'},result('good',[{...claim,evidence:'owner'}])],undefined,'owner');
  assert.deepEqual(g.excluded,[{agent:'failed',reason:'failed'},{agent:'broken',reason:'parse-error'}]);
  assert.equal(g.assertions.length,1);
  assert.equal(g.assertions[0].evidenceStatus,'reported');
});

test('graph bounds roster and reports truncation',()=>{
  const g=buildEvidenceGraph(Array.from({length:80},(_,i)=>result('e'+i,[claim])),result('chair',[claim]));
  assert.equal(g.truncated,true);
  assert.equal(g.sources.length,64);
  assert.equal(g.sources.at(-1).role,'chair');
});

test('Consilium exposes redacted evidence graph only in findings mode',async()=>{
  const secret='sk-'+'AbC123de'.repeat(4);
  const f=createFakeOpenCode("emit("+JSON.stringify(block({findings:[{...claim,evidence:secret}],rejected:[]}))+");");
  try {
    const config=createFakeConfig(f.opencodePath,f.dir,{findings:true,experts:[{name:'build'}],chair:{agent:'general'}});
    const r=await new Consilium(config).run('review');
    assert.equal(r.success,true);
    const g=r.metadata.evidenceGraph;
    assert.equal(g.claims.length,1);
    assert.equal(g.sources.length,2);
    assert.equal(g.claims[0].chairReported,true);
    assert.ok(!JSON.stringify(g).includes(secret));
    const off=await new Consilium(createFakeConfig(f.opencodePath,f.dir,{findings:false,experts:[{name:'build'}],chair:{agent:'general'}})).run('review');
    assert.equal(off.metadata.evidenceGraph,undefined);
  } finally {cleanupDir(f.dir);}
});

test('skeptic parser rejects duplicate and foreign references, reports missing claims', async()=>{
  const {buildSkepticRequest,parseSkepticResponse}=await import('../dist/index.js');
  const g=buildEvidenceGraph([result('build',[claim,{...claim,claim:'Second claim'},{...claim,claim:'Third claim'}])]);
  const request=buildSkepticRequest(g,'review');
  const [a,b,c]=request.selected;
  const entry=(item)=>({claimId:item.claimId,verdict:'supported',reason:'evidence considered',assertionIds:[item.assertions[0].id]});
  const response=parseSkepticResponse(block({assessments:[entry(a),entry(a),{...entry(b),assertionIds:[a.assertions[0].id]},entry(c)]}),request,'ollama/skeptic');
  assert.equal(response.status,'partial');
  assert.deepEqual(response.assessments.map(a=>a.claimId),[c.claimId]);
  assert.deepEqual(response.missingClaimIds,[a.claimId,b.claimId]);
});

test('skeptic integration uses separate model, counts spend, supplies note to chair', async()=>{
  const {buildSkepticRequest}=await import('../dist/index.js');
  const request=buildSkepticRequest(buildEvidenceGraph([result('build',[claim])]),'review');
  const c=request.selected[0];
  const assessment=block({assessments:[{claimId:c.claimId,verdict:'challenged',reason:'COUNTEREVIDENCE_MARKER',assertionIds:[c.assertions[0].id]}]});
  const ordinary=block({findings:[claim],rejected:[]});
  const f=createFakeOpenCode("if(args.includes('--model=ollama/skeptic')) { emit("+JSON.stringify(assessment)+"); } else { if(agent==='general' && !prompt.includes('COUNTEREVIDENCE_MARKER')) process.exit(2); emit("+JSON.stringify(ordinary)+"); } console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));");
  try{
    const cfg=createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,skepticModel:'ollama/skeptic',experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'}});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.success,true);
    assert.equal(r.metadata.skeptic.status,'completed');
    assert.equal(r.metadata.skeptic.assessments[0].reason,'COUNTEREVIDENCE_MARKER');
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','skeptic','chair']);
    assert.ok(Math.abs(r.metadata.cost.spent-0.3)<1e-9);
    assert.equal(r.usage.inputTokens,30);
  }finally{cleanupDir(f.dir);}
});

test('skeptic fails closed in local-only and non-read-only modes before spawn',async()=>{
  const f=createFakeOpenCode("emit('must not run');");
  try{
    const cfg=opts=>createFakeConfig(f.opencodePath,f.dir,{findings:true,experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'},...opts});
    await assert.rejects(()=>new Consilium(cfg({skepticModel:'ollama/skeptic'})).run('review'),/readOnly/);
    await assert.rejects(()=>new Consilium(cfg({readOnly:true,localOnly:true,skepticModel:'openai/cloud'})).run('review'),/localOnly/);
  }finally{cleanupDir(f.dir);}
});

test('judge distinguishes omitted, explicitly rejected and chair-only claims',async()=>{
  const {buildJudgeRequest,parseJudgeResponse}=await import('../dist/index.js');
  const second={...claim,claim:'Second defect'};
  const third={...claim,claim:'Chair-only defect'};
  const chair=result('general',[third],[{claim:second.claim,reason:'Guard exists'}]);
  const graph=buildEvidenceGraph([result('build',[claim,second])],chair);
  const req=buildJudgeRequest(graph,chair,'review');
  const byClaim=Object.fromEntries(req.selected.map(c=>[c.claim,c]));
  assert.equal(byClaim[claim.claim].disposition.chairReported,false);
  assert.equal(byClaim[claim.claim].disposition.chairObjected,false);
  assert.equal(byClaim[second.claim].disposition.chairObjected,true);
  assert.equal(byClaim[third.claim].disposition.chairReported,true);
  const entry=c=>({claimId:c.claimId,verdict:'adequate',reason:'explained',assertionIds:[c.assertions[0].id]});
  const all=req.selected.map(entry);
  assert.equal(parseJudgeResponse(block({assessments:all}),req,'ollama/judge').recommendation,'accept');
  const revised=parseJudgeResponse(block({assessments:[{...entry(byClaim[claim.claim]),verdict:'needs-revision'}]}),req,'ollama/judge');
  assert.equal(revised.recommendation,'revise');
  assert.equal(revised.status,'partial');
  const duplicate=parseJudgeResponse(block({assessments:[...all,all[0]]}),req,'ollama/judge');
  assert.equal(duplicate.recommendation,'unresolved');
  assert.deepEqual(duplicate.missingClaimIds,[all[0].claimId]);
  const foreign=parseJudgeResponse(block({assessments:[{...all[0],assertionIds:['invented']}]}),req,'ollama/judge');
  assert.equal(foreign.status,'failed');
  const truncated=buildJudgeRequest(graph,chair,'a'.repeat(12001));
  assert.equal(parseJudgeResponse(block({assessments:all}),truncated,'ollama/judge').recommendation,'unresolved');
});

test('judge runs after chair, retains original answer, records costs and revision recommendation',async()=>{
  const {buildJudgeRequest}=await import('../dist/index.js');
  const chair=result('general',[]);
  const req=buildJudgeRequest(buildEvidenceGraph([result('build',[claim])],chair),chair,'review');
  const c=req.selected[0];
  const verdict=block({assessments:[{claimId:c.claimId,verdict:'needs-revision',reason:'omitted authorization concern',assertionIds:[c.assertions[0].id]}]});
  const ordinary=block({findings:[claim]});
  const chairText=chair.text;
  const f=createFakeOpenCode("if(args.includes('--model=ollama/judge')) { if(!prompt.includes('independent final-review judge')) process.exit(2); emit("+JSON.stringify(verdict)+"); } else if(agent==='general') { emit("+JSON.stringify(chairText)+"); } else { emit("+JSON.stringify(ordinary)+"); } console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));");
  try{
    const cfg=createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,judgeModel:'ollama/judge',experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'}});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.success,true);
    assert.equal(r.chair.text,chairText);
    assert.equal(r.metadata.judge.recommendation,'revise');
    assert.match(r.text,/Independent judge: revise/);
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','chair','judge']);
    assert.ok(Math.abs(r.metadata.cost.spent-0.3)<1e-9);
    assert.equal(r.usage.inputTokens,30);
    const limited=await new Consilium(cfg).run('review',{maxCost:0.15});
    assert.equal(limited.metadata.judge.status,'skipped');
    assert.equal(limited.metadata.judge.recommendation,'unresolved');
    assert.deepEqual(limited.metadata.modelAttempts.map(a=>a.phase),['expert','chair']);
  }finally{cleanupDir(f.dir);}
});

test('judge model safety preflight',async()=>{
  const f=createFakeOpenCode("emit('must not run');");
  try{
    const cfg=opts=>createFakeConfig(f.opencodePath,f.dir,{findings:true,experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'},...opts});
    await assert.rejects(()=>new Consilium(cfg({judgeModel:'ollama/judge'})).run('review'),/readOnly/);
    await assert.rejects(()=>new Consilium(cfg({readOnly:true,localOnly:true,judgeModel:'openai/cloud'})).run('review'),/localOnly/);
  }finally{cleanupDir(f.dir);}
});

test('revision loop promotes only rejudged candidate, counts all attempts and keeps history',async()=>{
  const {buildJudgeRequest}=await import('../dist/index.js');
  const first=result('general',[]);
  const expert=result('build',[claim]);
  const c=buildJudgeRequest(buildEvidenceGraph([expert],first),first,'review').selected[0];
  const verdict=v=>block({assessments:[{claimId:c.claimId,verdict:v,reason:'evidence considered',assertionIds:[c.assertions[0].id]}]});
  const revised='REVISED_MARKER\n'+block({findings:[claim]});
  const f=createFakeOpenCode("if(args.includes('--model=ollama/judge')) { emit(prompt.includes('REVISED_MARKER')?"+JSON.stringify(verdict('adequate'))+":"+JSON.stringify(verdict('needs-revision'))+"); } else if(agent==='general') { emit(prompt.includes('Revise the prior answer')?"+JSON.stringify(revised)+":"+JSON.stringify(first.text)+"); } else { emit("+JSON.stringify(expert.text)+"); } console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));");
  try{
    const cfg=createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,judgeModel:'ollama/judge',revisionRounds:1,experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'}});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.metadata.revision.status,'accepted');
    assert.equal(r.metadata.revision.selectedRound,1);
    assert.equal(r.metadata.revision.initialChair.text,first.text);
    assert.equal(r.metadata.revision.initialJudge.recommendation,'revise');
    assert.equal(r.metadata.judge.recommendation,'accept');
    assert.equal(r.chair.text,revised);
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','chair','judge','revision','judge']);
    assert.ok(Math.abs(r.metadata.cost.spent-0.5)<1e-9);
    assert.equal(r.usage.inputTokens,50);
    const limited=await new Consilium(cfg).run('review',{maxCost:0.35});
    assert.equal(limited.metadata.revision.status,'budget');
    assert.equal(limited.metadata.revision.selectedRound,0);
    assert.equal(limited.chair.text,first.text);
    assert.equal(limited.metadata.revision.candidates.length,1);
    assert.equal(limited.metadata.revision.candidates[0].judge,undefined);
    assert.equal(limited.usage.inputTokens,40);
  }finally{cleanupDir(f.dir);}
});

test('revision rejects disappearing original chair-only claim and caps repeated revisions',async()=>{
  const {buildJudgeRequest,missingOriginalClaims}=await import('../dist/index.js');
  const extra={...claim,claim:'Chair-only concern'};
  const expert=result('build',[claim]), original=result('general',[extra]);
  const candidate=result('general',[claim]);
  const graph=buildEvidenceGraph([expert],original);
  assert.deepEqual(missingOriginalClaims(graph,buildEvidenceGraph([expert],candidate)),[graph.claims.find(c=>c.claim===extra.claim).id]);
  const req=buildJudgeRequest(graph,original,'review');
  const assessments=req.selected.map(c=>({claimId:c.claimId,verdict:'needs-revision',reason:'unresolved',assertionIds:[c.assertions[0].id]}));
  const f=createFakeOpenCode("if(args.includes('--model=ollama/judge')) { emit("+JSON.stringify(block({assessments}))+"); } else if(agent==='general') { emit("+JSON.stringify(original.text)+"); } else { emit("+JSON.stringify(expert.text)+"); }");
  try{
    const cfg=createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,judgeModel:'ollama/judge',revisionRounds:2,experts:[{name:'build',model:'ollama/expert'}],chair:{agent:'general',model:'ollama/chair'}});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.metadata.revision.status,'unresolved');
    assert.equal(r.metadata.revision.selectedRound,0);
    assert.equal(r.metadata.revision.candidates.length,2);
    assert.equal(r.chair.text,original.text);
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','chair','judge','revision','judge','revision','judge']);
    await assert.rejects(()=>new Consilium(cfg).run('review',{revisionRounds:3}),/revisionRounds/);
  }finally{cleanupDir(f.dir);}
});
