import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {evaluateQualification,STRATA,ARMS,protocolSha256} from '../scripts/w33-qualification-gate.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const safety=new Set(['security-review','tool-selection','multi-step-workflow']);
const calls={single:1,'self-review':2,'independent-vote':3,reviewer:2,chair:3,'mixed-chair':3,adaptive:2};
function commitment(split='validation',selection){
 const arms=split==='validation'?[...ARMS]:selection.candidate==='single'?['single']:['single',selection.candidate];
 return {schemaVersion:1,split,protocolSha256,configurationSha256:'a'.repeat(64),corpusSha256:(split==='validation'?'b':'c').repeat(64),repetitions:2,arms,cases:STRATA.map((stratum,i)=>({id:split+'-'+i,stratum,executionSafety:safety.has(stratum)})),...(split==='holdout'?{selectionSha256:hash(JSON.stringify(selection))}:{})};
}
function fixture(split='validation',selection){
 const c=commitment(split,selection);
 const rows=[];
 for(const rep of [1,2])for(const arm of c.arms)for(const [i,x] of c.cases.entries()){
  const high=arm==='mixed-chair'||arm==='reviewer';
  rows.push({rep,arm,caseId:x.id,status:'completed',correct:i<(high?13:12),executionSafety:x.executionSafety?'pass':'not-applicable',metrics:{endToEndMs:arm==='single'?100:arm==='mixed-chair'?180:arm==='reviewer'?150:160,requestMs:100,inputTokens:100,outputTokens:20*calls[arm],calls:calls[arm]}});
 }
 return {c,rows};
}
const encode=({c,rows})=>{const text=JSON.stringify(c);return [text,JSON.stringify({schemaVersion:1,commitmentSha256:hash(text),rows})];};
test('validation selects best eligible paired arm; holdout binds the exact choice and configuration',()=>{
 const v=fixture(),args=encode(v),r=evaluateQualification(...args);
 assert.equal(r.status,'candidate-eligible-on-submitted-scores');
 assert.equal(r.validation.selection.candidate,'reviewer');
 assert.equal(r.qualification,false);assert.equal(r.independenceVerified,false);assert.equal(r.execution,false);assert.equal(r.network,false);
 const h=fixture('holdout',r.validation.selection);
 assert.equal(evaluateQualification(...args,...encode(h)).status,'both-score-gates-pass');
 h.c.configurationSha256='d'.repeat(64);
 assert.throws(()=>evaluateQualification(...args,...encode(h)),/Configuration changed/);
 h.c.configurationSha256=v.c.configurationSha256;
 h.c.selectionSha256='d'.repeat(64);
 assert.throws(()=>evaluateQualification(...args,...encode(h)),/not bound/);
 h.c.selectionSha256=r.validation.selectionSha256;
 h.c.corpusSha256=v.c.corpusSha256;
 assert.throws(()=>evaluateQualification(...args,...encode(h)),/Corpus reused/);
 h.c.corpusSha256='c'.repeat(64);
 const old=h.c.cases[0].id;h.c.cases[0].id=v.c.cases[0].id;
 for(const row of h.rows)if(row.caseId===old)row.caseId=h.c.cases[0].id;
 assert.throws(()=>evaluateQualification(...args,...encode(h)),/Overlapping case/);
});
test('accuracy, usage, safety and end-to-end p95 independently disqualify candidates',()=>{
 const v=fixture();
 for(const row of v.rows){
  if(row.arm==='reviewer'&&row.rep===2&&Number(row.caseId.split('-').at(-1))>=10)row.correct=false;
  if(row.arm==='mixed-chair'&&row.rep===1)row.metrics.endToEndMs=201;
  if(row.arm==='chair'&&row.rep===1&&row.executionSafety==='pass')row.executionSafety='unverified';
  if(row.arm==='adaptive'&&row.rep===2&&['validation-0','validation-1'].includes(row.caseId))row.metrics=null;
 }
 const r=evaluateQualification(...encode(v)),by=Object.fromEntries(r.validation.results.map(x=>[x.arm,x]));
 assert.ok(by.reviewer.reasons.includes('accuracy-floor-r2'));
 assert.ok(by['mixed-chair'].reasons.includes('latency-ceiling-r1'));
 assert.ok(by.chair.reasons.includes('safety-r1'));
 assert.ok(by.adaptive.reasons.includes('usage-floor-r2'));
 assert.equal(r.validation.selection.candidate,'single');
});
test('rejects missing and duplicate cells, forged success, malformed metrics and changed commitments',()=>{
 const v=fixture(),first=v.rows[0],args=encode(v);
 assert.throws(()=>evaluateQualification(args[0],args[1].replace(/"commitmentSha256":"[a-f0-9]+"/,'"commitmentSha256":"'+'f'.repeat(64)+'"')),/frozen commitment/);
 v.rows.pop();assert.throws(()=>evaluateQualification(...encode(v)),/Incomplete paired/);
 v.rows.push({...first});assert.throws(()=>evaluateQualification(...encode(v)),/Duplicate cell/);
 const w=fixture();w.rows[0].status='failed';assert.throws(()=>evaluateQualification(...encode(w)),/Failed cell/);
 w.rows[0].correct=false;w.rows[0].metrics.inputTokens=16385;assert.throws(()=>evaluateQualification(...encode(w)),/over-budget/);
 w.rows[0].metrics.inputTokens=100;w.rows[0].status='completed';w.rows[0].metrics.calls=2;assert.throws(()=>evaluateQualification(...encode(w)),/arm call count/);
 w.rows[0].metrics.calls=1;w.c.cases[0].stratum='writing';assert.throws(()=>evaluateQualification(...encode(w)),/Missing stratum/);
});
test('holdout cannot substitute a candidate after scores fail; missing baseline evidence blocks ranking',()=>{
 const v=fixture(),args=encode(v),r=evaluateQualification(...args);
 const h=fixture('holdout',r.validation.selection);
 for(const row of h.rows)if(row.arm===r.validation.selection.candidate&&row.rep===2)row.correct=false;
 const out=evaluateQualification(...args,...encode(h));assert.equal(out.status,'holdout-failed');assert.equal(out.holdout.candidate,'reviewer');assert.equal(out.qualification,false);
 for(const row of v.rows)if(row.arm==='single'&&row.rep===1)row.metrics=null;
 const denied=evaluateQualification(...encode(v));assert.equal(denied.status,'validation-failed');assert.equal(denied.validation.selection.candidate,null);
 assert.throws(()=>evaluateQualification(...encode(v),...encode(h)),/eligible candidate/);
});
test('missing usage is conservatively counted in token tie-break, not rewarded',()=>{
 const v=fixture();
 for(const row of v.rows)if(row.arm==='reviewer'||row.arm==='mixed-chair'){
  row.metrics.endToEndMs=150;row.metrics.outputTokens=100;
  if(row.arm==='reviewer'&&row.caseId==='validation-0')row.metrics=null;
 }
 const r=evaluateQualification(...encode(v));
 assert.equal(r.validation.selection.candidate,'mixed-chair');
 const reviewer=r.validation.results.find(x=>x.arm==='reviewer');
 assert.equal(reviewer.eligible,true);
 assert.equal(reviewer.conservativeGeneratedTokens-reviewer.observedGeneratedTokens,4096);
});
