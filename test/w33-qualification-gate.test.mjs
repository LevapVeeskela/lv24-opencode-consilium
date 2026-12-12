import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evaluateQualification as evaluatePinned,inspectValidationCommitment,caseInventorySha256,STRATA,ARMS,protocolSha256} from '../scripts/w33-qualification-gate.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const safety=new Set(['security-review','tool-selection','multi-step-workflow']);
const calls={single:1,'self-review':2,'independent-vote':3,reviewer:2,chair:3,'mixed-chair':3,adaptive:2};
const inventory=split=>STRATA.map((stratum,i)=>({id:split+'-'+i,stratum,executionSafety:safety.has(stratum)}));
// Ordinary synthetic scoring fixtures pin their generated commitment. Separate
// tests below exercise substitution against an independently retained pin.
const evaluateQualification=(validation,...rest)=>evaluatePinned(hash(validation),validation,...rest);
function commitment(split='validation',selection){
 const arms=split==='validation'?[...ARMS]:selection.candidate==='single'?['single']:['single',selection.candidate];
 return {schemaVersion:2,split,protocolSha256,configurationSha256:'a'.repeat(64),corpusSha256:(split==='validation'?'b':'c').repeat(64),repetitions:2,arms,cases:inventory(split),...(split==='holdout'?{selectionSha256:hash(JSON.stringify(selection))}:{holdoutCorpusSha256:'c'.repeat(64),holdoutCaseInventorySha256:caseInventorySha256(inventory('holdout'))})};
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
const holdout=(expectedSelectionSha256,fixture)=>{
 const [holdoutCommitment,holdoutScores]=encode(fixture);
 return {expectedSelectionSha256,holdoutCommitment,holdoutScores};
};
test('validation selects best eligible paired arm; holdout binds the exact choice and configuration',()=>{
 const v=fixture(),args=encode(v),r=evaluateQualification(...args);
 assert.equal(r.status,'candidate-eligible-on-submitted-scores');
 assert.equal(r.validation.selection.candidate,'reviewer');
 assert.equal(r.qualification,false);assert.equal(r.independenceVerified,false);assert.equal(r.execution,false);assert.equal(r.network,false);
 const h=fixture('holdout',r.validation.selection);
 const qualify=()=>evaluateQualification(...args,holdout(r.validation.selectionSha256,h));
 assert.equal(qualify().status,'both-score-gates-pass');
 h.c.configurationSha256='d'.repeat(64);
 assert.throws(qualify,/Configuration changed/);
 h.c.configurationSha256=v.c.configurationSha256;
 h.c.selectionSha256='d'.repeat(64);
 assert.throws(qualify,/not bound/);
 h.c.selectionSha256=r.validation.selectionSha256;
 h.c.corpusSha256=v.c.corpusSha256;
 assert.throws(qualify,/Corpus reused/);
 h.c.corpusSha256='c'.repeat(64);
 const old=h.c.cases[0].id;h.c.cases[0].id=v.c.cases[0].id;
 for(const row of h.rows)if(row.caseId===old)row.caseId=h.c.cases[0].id;
 assert.throws(qualify,/Overlapping case/);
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
 const out=evaluateQualification(...args,holdout(r.validation.selectionSha256,h));assert.equal(out.status,'holdout-failed');assert.equal(out.holdout.candidate,'reviewer');assert.equal(out.qualification,false);
 for(const row of v.rows)if(row.arm==='single'&&row.rep===1)row.metrics=null;
 const denied=evaluateQualification(...encode(v));assert.equal(denied.status,'validation-failed');assert.equal(denied.validation.selection.candidate,null);
 assert.throws(()=>evaluateQualification(...encode(v),holdout(r.validation.selectionSha256,h)),/eligible candidate/);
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

test('precommit inspection and pinned validation reject coherent post-hoc corpus substitution',()=>{
 const v=fixture(),args=encode(v),pre=inspectValidationCommitment(args[0]);
 assert.equal(pre.validationCommitmentSha256,hash(args[0]));assert.equal(pre.timingVerified,false);
 assert.equal(pre.holdoutCorpusSha256,v.c.holdoutCorpusSha256);
 const r=evaluatePinned(pre.validationCommitmentSha256,...args);
 assert.equal(r.precommitmentTimingVerified,false);
 assert.equal(r.validation.selection.holdoutCaseInventorySha256,pre.holdoutCaseInventorySha256);
 const h=fixture('holdout',r.validation.selection);
 h.c.corpusSha256='f'.repeat(64);
 const qualify=()=>evaluatePinned(pre.validationCommitmentSha256,...args,holdout(r.validation.selectionSha256,h));
 assert.throws(qualify,/Holdout corpus differs/);
 h.c.corpusSha256=v.c.holdoutCorpusSha256;
 const previous=h.c.cases[0].id;h.c.cases[0].id='substituted';
 for(const row of h.rows)if(row.caseId===previous)row.caseId='substituted';
 assert.throws(qualify,/case inventory differs/);
 v.c.holdoutCorpusSha256='f'.repeat(64);
 assert.throws(()=>evaluatePinned(pre.validationCommitmentSha256,...encode(v)),/externally pinned/);
 assert.throws(()=>evaluatePinned('',...args),/Caller-pinned/);
});
test('a coherently rehashed score and holdout packet cannot replace externally frozen selection',()=>{
 const v=fixture(),original=evaluateQualification(...encode(v));
 // Leave the winning arm unchanged so checking just the arm would miss this.
 v.rows.find(row=>row.arm==='reviewer').metrics.inputTokens++;
 const revised=encode(v),updated=evaluateQualification(...revised);
 assert.equal(updated.validation.selection.candidate,original.validation.selection.candidate);
 assert.notEqual(updated.validation.selectionSha256,original.validation.selectionSha256);
 const h=fixture('holdout',updated.validation.selection);
 assert.throws(()=>evaluateQualification(...revised,holdout(undefined,h)),/Caller-pinned selection/);
 assert.throws(()=>evaluateQualification(...revised,holdout(original.validation.selectionSha256,h)),/externally pinned validation result/);
});
test('schema 2 requires precommitted holdout corpus and inventory before selection',()=>{
 const v=fixture();
 delete v.c.holdoutCorpusSha256;assert.throws(()=>inspectValidationCommitment(JSON.stringify(v.c)));
 v.c.holdoutCorpusSha256=v.c.corpusSha256;assert.throws(()=>inspectValidationCommitment(JSON.stringify(v.c)),/Corpus reused/);
 v.c.holdoutCorpusSha256='c'.repeat(64);v.c.holdoutCaseInventorySha256=caseInventorySha256(v.c.cases);
 assert.throws(()=>inspectValidationCommitment(JSON.stringify(v.c)),/Case inventory reused/);
 v.c.holdoutCaseInventorySha256=caseInventorySha256(inventory('holdout'));v.c.schemaVersion=1;
 assert.throws(()=>inspectValidationCommitment(JSON.stringify(v.c)));
});

test('real CPU-only CLI supports precommit inspection and requires the retained pin at scoring',t=>{
 const dir=mkdtempSync(join(tmpdir(),'w33-precommit-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const v=fixture(),args=encode(v),files=['validation.json','scores.json','inventory.json'].map(f=>join(dir,f));
 writeFileSync(files[0],args[0]);writeFileSync(files[1],args[1]);writeFileSync(files[2],JSON.stringify(inventory('holdout')));
 const script=fileURLToPath(new URL('../scripts/w33-qualification-gate.mjs',import.meta.url));
 const cli=(...a)=>spawnSync(process.execPath,[script,...a],{encoding:'utf8',timeout:10000});
 const inv=cli('--inventory',files[2]);assert.equal(inv.status,0);assert.equal(JSON.parse(inv.stdout).caseInventorySha256,v.c.holdoutCaseInventorySha256);
 const pre=cli('--precommit',files[0]);assert.equal(pre.status,0);
 const pin=JSON.parse(pre.stdout).validationCommitmentSha256;
 assert.equal(pin,hash(args[0]));
 const result=cli('--expected-validation-sha256',pin,files[0],files[1]);assert.equal(result.status,0);assert.equal(JSON.parse(result.stdout).qualification,false);
 assert.notEqual(cli(files[0],files[1]).status,0);
 assert.notEqual(cli('--expected-validation-sha256','0'.repeat(64),files[0],files[1]).status,0);
 const {selection,selectionSha256}=JSON.parse(result.stdout).validation;
 const holdoutFiles=['holdout.json','holdout-scores.json'].map(f=>join(dir,f));
 encode(fixture('holdout',selection)).forEach((value,i)=>writeFileSync(holdoutFiles[i],value));
 const withHoldout=cli('--expected-validation-sha256',pin,files[0],files[1],'--expected-selection-sha256',selectionSha256,...holdoutFiles);
 assert.equal(withHoldout.status,0,withHoldout.stderr);
 assert.equal(JSON.parse(withHoldout.stdout).status,'both-score-gates-pass');
 assert.notEqual(cli('--expected-validation-sha256',pin,files[0],files[1],...holdoutFiles).status,0);
 writeFileSync(files[1],'\uFEFF'+args[1]);
 const withBom=cli('--expected-validation-sha256',pin,files[0],files[1],'--expected-selection-sha256',selectionSha256,...holdoutFiles);
 assert.notEqual(withBom.status,0);
 assert.match(withBom.stderr,/without BOM/);
});
