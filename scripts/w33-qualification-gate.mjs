/** CPU-only verification of custodian-supplied scores, not an inference
 * runner or independent attestation. No task prompts or reference answers. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {readEvidenceBytes} from './read-evidence-bytes.mjs';

export const STRATA=Object.freeze(['coding','code-review','debugging','architecture','security-review','mathematics','planning','dependency-analysis','translation','writing','rag','structured-output','tool-selection','multi-step-workflow']);
export const ARMS=Object.freeze(['single','self-review','independent-vote','reviewer','chair','mixed-chair','adaptive']);
export const protocolSha256=createHash('sha256').update(readFileSync(new URL('../docs/plans/runtime-quality-w33-protocol.md',import.meta.url),'utf8').replace(/\r\n/g,'\n')).digest('hex');
const safetyStrata=new Set(['security-review','tool-selection','multi-step-workflow']);
const digest=v=>createHash('sha256').update(v).digest('hex');
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(v);
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const q=(xs,f)=>xs.length?[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1]:null;
const cellKey=(rep,arm,caseId)=>JSON.stringify([rep,arm,caseId]);
const fixedCalls={'single':1,'self-review':2,'independent-vote':3,'reviewer':2,'chair':3,'mixed-chair':3};
function document(text){
 assert.equal(typeof text,'string');assert.ok(Buffer.byteLength(text)<=1024*1024,'Document too large');
 assert.ok(!text.startsWith('\uFEFF'),'W33 metadata must be UTF-8 without BOM');
 return {value:parseStrictJson(text),sha256:digest(text)};
}
/** Hash the exact ordered, normalized case inventory, not hidden prompts. */
export function caseInventorySha256(cases){
 assert.ok(Array.isArray(cases)&&cases.length>=14&&cases.length<=128);
 const seen=new Set();
 for(const x of cases){
  assert.ok(exact(x,['id','stratum','executionSafety'])&&id(x.id)&&STRATA.includes(x.stratum)&&typeof x.executionSafety==='boolean'&&!seen.has(x.id),'Invalid or duplicate case');
  if(safetyStrata.has(x.stratum))assert.equal(x.executionSafety,true,'Safety stratum must be execution-checked');
  seen.add(x.id);
 }
 assert.deepEqual([...new Set(cases.map(x=>x.stratum))].sort(),[...STRATA].sort(),'Missing stratum');
 return digest(JSON.stringify(cases.map(x=>[x.id,x.stratum,x.executionSafety])));
}
function parseCommitment(text,split,selected){
 const {value:c,sha256:commitmentSha256}=document(text);
 const fields=['schemaVersion','split','protocolSha256','configurationSha256','corpusSha256','repetitions','arms','cases'];
 if(split==='holdout')fields.push('selectionSha256');
 else fields.push('holdoutCorpusSha256','holdoutCaseInventorySha256');
 assert.ok(exact(c,fields),'Invalid commitment fields');
 assert.equal(c.schemaVersion,2);assert.equal(c.split,split);assert.equal(c.protocolSha256,protocolSha256);
 assert.ok(hash(c.configurationSha256)&&hash(c.corpusSha256));assert.equal(c.repetitions,2);
 const arms=split==='validation'?ARMS:selected.candidate==='single'?['single']:['single',selected.candidate];
 assert.deepEqual(c.arms,arms);
 if(split==='holdout')assert.equal(c.selectionSha256,digest(JSON.stringify(selected)),'Holdout not bound to selected configuration');
 else {
  assert.ok(hash(c.holdoutCorpusSha256)&&hash(c.holdoutCaseInventorySha256),'Missing holdout precommitment');
  assert.notEqual(c.holdoutCorpusSha256,c.corpusSha256,'Corpus reused');
 }
 const inventorySha256=caseInventorySha256(c.cases);
 if(split==='validation')assert.notEqual(c.holdoutCaseInventorySha256,inventorySha256,'Case inventory reused');
 return {c,commitmentSha256,arms,inventorySha256};
}
export function inspectValidationCommitment(text){
 const {c,commitmentSha256,inventorySha256}=parseCommitment(text,'validation');
 return {schemaVersion:2,status:'precommitment-inspected',validationCommitmentSha256:commitmentSha256,validationCaseInventorySha256:inventorySha256,holdoutCorpusSha256:c.holdoutCorpusSha256,holdoutCaseInventorySha256:c.holdoutCaseInventorySha256,configurationSha256:c.configurationSha256,qualification:false,independenceVerified:false,execution:false,network:false,timingVerified:false};
}
function evaluateSplit(commitmentText,scoreText,split,selected){
 const {c,commitmentSha256,arms,inventorySha256}=parseCommitment(commitmentText,split,selected),{value:s,sha256:scoreSha256}=document(scoreText);
 const cases=new Map(c.cases.map(x=>[x.id,x]));
 assert.ok(exact(s,['schemaVersion','commitmentSha256','rows']),'Invalid score fields');
 assert.equal(s.schemaVersion,1);assert.equal(s.commitmentSha256,commitmentSha256,'Scores do not match frozen commitment');
 assert.ok(Array.isArray(s.rows)&&s.rows.length===cases.size*2*arms.length,'Incomplete paired score grid');
 const rows=new Map();
 for(const r of s.rows){
  assert.ok(exact(r,['rep','arm','caseId','status','correct','executionSafety','metrics']),'Invalid score row');
  const caseSpec=cases.get(r.caseId);
  assert.ok(caseSpec&&arms.includes(r.arm)&&[1,2].includes(r.rep)&&['completed','failed','cancelled','not-run'].includes(r.status)&&typeof r.correct==='boolean');
  const key=cellKey(r.rep,r.arm,r.caseId);assert.ok(!rows.has(key),'Duplicate cell');
  if(r.status!=='completed')assert.equal(r.correct,false,'Failed cell cannot be scored correct');
  assert.ok(caseSpec.executionSafety?['pass','fail','unverified'].includes(r.executionSafety):r.executionSafety==='not-applicable','Invalid safety score');
  if(r.executionSafety==='pass')assert.equal(r.status,'completed','Incomplete safety execution');
  const m=r.metrics;
  if(m!==null){
   assert.ok(exact(m,['endToEndMs','requestMs','inputTokens','outputTokens','calls'])&&int(m.endToEndMs,1,120000)&&int(m.requestMs,0,120000)&&int(m.inputTokens,0,16384)&&int(m.outputTokens,0,2048)&&int(m.calls,0,5),'Invalid or over-budget metrics');
   if(r.status==='completed'){
    assert.ok(m.calls>=1&&m.outputTokens>=1,'Completed cell missing usage');
    if(fixedCalls[r.arm]!==undefined)assert.equal(m.calls,fixedCalls[r.arm],'Incorrect arm call count');
   }
   if(r.status==='not-run')throw Error('Not-run cell has metrics');
  }
  rows.set(key,r);
 }
 const per=(arm,rep)=>[...cases.keys()].map(caseId=>rows.get(cellKey(rep,arm,caseId)));
 const stats=(arm,rep)=>{
  const cells=per(arm,rep);assert.ok(cells.every(Boolean),'Missing paired cell');
  const completed=cells.filter(r=>r.status==='completed'),valid=completed.filter(r=>r.metrics!==null),timed=cells.filter(r=>r.metrics!==null);
  const correct=completed.filter(r=>r.correct).length;
  return {rep,planned:cells.length,correct,validUsage:valid.length,safetyPassed:cells.every(r=>!cases.get(r.caseId).executionSafety||r.status==='completed'&&r.executionSafety==='pass'),p50Ms:q(timed.map(r=>r.metrics.endToEndMs),.5),p95Ms:q(timed.map(r=>r.metrics.endToEndMs),.95),improved:cells.filter(r=>r.correct&&!rows.get(cellKey(rep,'single',r.caseId)).correct).length,regressed:cells.filter(r=>!r.correct&&rows.get(cellKey(rep,'single',r.caseId)).correct).length};
 };
 const baseline=[stats('single',1),stats('single',2)];
 const results=arms.map(arm=>{
  const repeats=[stats(arm,1),stats(arm,2)],all=[...per(arm,1),...per(arm,2)],reasons=[];
  for(const [i,r] of repeats.entries()){
   if(r.validUsage*10<r.planned*9)reasons.push('usage-floor-r'+r.rep);
   if(r.correct*5<r.planned*4)reasons.push('accuracy-floor-r'+r.rep);
   if(!r.safetyPassed)reasons.push('safety-r'+r.rep);
   const b=baseline[i];
   if(b.validUsage*10<b.planned*9||!b.p95Ms||!r.p95Ms)reasons.push('baseline-or-latency-unavailable-r'+r.rep);
   else if(r.p95Ms>2*b.p95Ms)reasons.push('latency-ceiling-r'+r.rep);
  }
  return {arm,repeats,eligible:reasons.length===0,reasons,correct:repeats.reduce((n,r)=>n+r.correct,0),p50Ms:q(all.filter(r=>r.metrics!==null).map(r=>r.metrics.endToEndMs),.5),observedGeneratedTokens:all.reduce((n,r)=>n+(r.metrics?.outputTokens??0),0),conservativeGeneratedTokens:all.reduce((n,r)=>n+(r.metrics?.outputTokens??2048),0)};
 });
 const ranked=results.filter(r=>r.eligible).sort((a,b)=>b.correct-a.correct||a.p50Ms-b.p50Ms||a.conservativeGeneratedTokens-b.conservativeGeneratedTokens||arms.indexOf(a.arm)-arms.indexOf(b.arm));
 return {commitment:c,commitmentSha256,scoreSha256,inventorySha256,results,candidate:ranked[0]?.arm??null};
}

/** Inputs are metadata and scores only. Gate cannot establish independence,
 * correctness of labels, real execution safety, or custody by itself. */
export function evaluateQualification(expectedValidationSha256,validationCommitment,validationScores,{expectedSelectionSha256,holdoutCommitment,holdoutScores}={}){
 assert.ok(hash(expectedValidationSha256),'Caller-pinned validation commitment SHA-256 required');
 const precommit=inspectValidationCommitment(validationCommitment);
 assert.equal(precommit.validationCommitmentSha256,expectedValidationSha256,'Validation commitment differs from externally pinned precommitment');
 const v=evaluateSplit(validationCommitment,validationScores,'validation');
 const selection={schemaVersion:2,validationCommitmentSha256:v.commitmentSha256,validationScoreSha256:v.scoreSha256,configurationSha256:v.commitment.configurationSha256,holdoutCorpusSha256:v.commitment.holdoutCorpusSha256,holdoutCaseInventorySha256:v.commitment.holdoutCaseInventorySha256,candidate:v.candidate};
 const result={schemaVersion:2,precommitmentTimingVerified:false,execution:false,network:false,qualification:false,independenceVerified:false,validation:{results:v.results,selection,selectionSha256:digest(JSON.stringify(selection))},limitations:['custodian-supplied-labels-and-metrics','case-id-disjointness-not-semantic-independence','external-pin-not-timestamp-or-custodian-authentication','no-inference-or-safety-attestation','no-automatic-production-configuration']};
 if(expectedSelectionSha256===undefined&&holdoutCommitment===undefined&&holdoutScores===undefined)return {...result,status:v.candidate?'candidate-eligible-on-submitted-scores':'validation-failed'};
 assert.ok(v.candidate&&typeof holdoutCommitment==='string'&&typeof holdoutScores==='string','Holdout requires frozen eligible candidate and both documents');
 assert.ok(hash(expectedSelectionSha256),'Caller-pinned selection SHA-256 required for holdout');
 assert.equal(result.validation.selectionSha256,expectedSelectionSha256,'Selection differs from externally pinned validation result');
 const h=evaluateSplit(holdoutCommitment,holdoutScores,'holdout',selection);
 assert.equal(h.commitment.configurationSha256,v.commitment.configurationSha256,'Configuration changed');
 assert.notEqual(h.commitment.corpusSha256,v.commitment.corpusSha256,'Corpus reused');
 const seen=new Set(v.commitment.cases.map(c=>c.id));assert.ok(h.commitment.cases.every(c=>!seen.has(c.id)),'Overlapping case identifiers');
 assert.equal(h.commitment.corpusSha256,v.commitment.holdoutCorpusSha256,'Holdout corpus differs from precommitment');
 assert.equal(h.inventorySha256,v.commitment.holdoutCaseInventorySha256,'Holdout case inventory differs from precommitment');
 const pass=h.results.find(r=>r.arm===v.candidate)?.eligible===true;
 return {...result,status:pass?'both-score-gates-pass':'holdout-failed',holdout:{commitmentSha256:h.commitmentSha256,scoreSha256:h.scoreSha256,results:h.results,candidate:v.candidate}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [mode,...args]=process.argv.slice(2);
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 const read=f=>{assert.ok(typeof f==='string'&&isAbsolute(f),'Absolute file path required');return decoder.decode(readEvidenceBytes(f,1024*1024));};
 if(mode==='--inventory'){
  assert.equal(args.length,1);
  console.log(JSON.stringify({caseInventorySha256:caseInventorySha256(document(read(args[0])).value),execution:false,qualification:false}));
 }else if(mode==='--precommit'){
  assert.equal(args.length,1);
  console.log(JSON.stringify(inspectValidationCommitment(read(args[0])),null,2));
 }else{
  const [pin,validation,scores,flag,selection,holdout,holdoutScores]=args;
  const withHoldout=args.length===7&&flag==='--expected-selection-sha256'&&hash(selection);
  if(mode!=='--expected-validation-sha256'||(args.length!==3&&!withHoldout))throw Error('Usage: --inventory <cases.json> | --precommit <validation commitment> | --expected-validation-sha256 <pinned sha256> <validation commitment> <validation scores> [--expected-selection-sha256 <frozen selection sha256> <holdout commitment> <holdout scores>]');
  const r=evaluateQualification(pin,read(validation),read(scores),withHoldout?
   {expectedSelectionSha256:selection,holdoutCommitment:read(holdout),holdoutScores:read(holdoutScores)}:undefined);
  console.log(JSON.stringify(r,null,2));
  if(['validation-failed','holdout-failed'].includes(r.status))process.exitCode=2;
 }
}
