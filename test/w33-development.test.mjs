import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ARMS,OPTIMIZATION_ARMS,LIMITS,armSteps,aggregate,effectiveSteps,stageJobs,makeCells,route,summarize} from '../scripts/w33-development.mjs';
import {runManagedTextSession} from '../dist/infrastructure/managed-benchmark.js';
const corpusBytes=readFileSync(new URL('../eval/w33-development.json',import.meta.url));
const cases=JSON.parse(corpusBytes).cases;
test('frozen development corpus has the original exact SHA-256 on every checkout',()=>{
 assert.equal(createHash('sha256').update(corpusBytes).digest('hex'),'a19ba9556c80f2ecc22b67f3bf42b17bf7ea6c4be33bb8315ed965bd93f240a1');
});
test('all seven development arms have frozen balanced cell counts and rotated order',()=>{
 const rows=makeCells(cases);
 assert.equal(rows.length,196);assert.equal(new Set(rows.map(r=>[r.rep,r.id,r.arm].join(':'))).size,196);
 assert.equal(summarize(rows).length,14);
 assert.ok(summarize(rows).every(r=>r.n===14&&r.pending===14&&r.correct===0));
 for(const rep of [1,2])for(const [i,c] of cases.entries()){
  const arms=rows.filter(r=>r.rep===rep&&r.id===c.id).map(r=>r.arm);
  assert.deepEqual(arms,ARMS.map((_,j)=>ARMS[(i+rep-1+j)%7]));
 }
 assert.throws(()=>makeCells(cases.slice(1)));assert.throws(()=>makeCells(cases,1));
});
test('arm topology, independent vote and adaptive routing never consume reference labels',()=>{
 for(const c of cases){
  for(const arm of ARMS){
   const steps=armSteps(arm,{...c,expected:'REFERENCE_SECRET'});
   assert.ok(steps.length<=LIMITS.calls&&steps.length*LIMITS.perCallOutput<=LIMITS.generated);
   for(const s of steps)assert.doesNotMatch(s.prompt(['answer-a','answer-b','answer-c']),/REFERENCE_SECRET/);
  }
  assert.deepEqual(armSteps('mixed-chair',c).map(s=>s.family),['primary','secondary','primary']);
  assert.equal(armSteps('adaptive',c).length,route(c.id)==='single'?1:2);
 }
 assert.equal(aggregate('independent-vote',['a','b','b']),'b');
 assert.equal(aggregate('independent-vote',['a','b','c']),'a');
 assert.equal(aggregate('chair',['a','b','c']),'c');
});
test('failures and missing usage stay in planned denominator',()=>{
 const rows=makeCells(cases),r=rows.find(r=>r.arm==='single');
 r.status='failed';r.attempts=[{role:'solve',elapsedMs:1}];
 const next=rows.find(x=>x!==r&&x.rep===r.rep&&x.arm===r.arm);next.status='completed';next.correct=true;
 next.attempts=[{metrics:{inputTokens:10,outputTokens:2,wallMs:4,ttftMs:1}}];
 const s=summarize(rows).find(x=>x.rep===r.rep&&x.arm==='single');
 assert.equal(s.n,14);assert.equal(s.correct,1);assert.equal(s.failed,1);assert.equal(s.pending,12);assert.equal(s.missingUsage,1);assert.equal(s.validUsage,1);assert.equal(s.p95RequestSumMs,4);
});
test('extended resident call bound is opt-in and rejects invalid values before dispatch',async()=>{
 for(const maxCalls of [0,129,1.5,NaN])await assert.rejects(runManagedTextSession(null,()=>{throw Error('must not dispatch');},{maxOutputTokens:384,maxCalls}),/resident session limits/);
});

test('mixed optimization has five paired arms, secondary-only baseline and conditional chair',()=>{
 const rows=makeCells(cases,2,OPTIMIZATION_ARMS);assert.equal(rows.length,140);
 const batch=rows.filter(r=>r.rep===1);
 assert.equal(stageJobs(batch,'primary').length,56);
 const q=batch.find(r=>r.arm==='secondary-single');assert.equal(q.steps[0].family,'secondary');
 assert.equal(stageJobs(batch,'secondary').length,14);
 const agreed=batch.find(r=>r.arm==='mixed-agreement');
 assert.equal(effectiveSteps(agreed).length,3);
 agreed.answers=[' answer ','answer'];agreed.attempts=[{},{}];
 assert.equal(effectiveSteps(agreed).length,2);
 assert.equal(stageJobs([agreed],'primary').length,0);
 assert.equal(aggregate(agreed.arm,agreed.answers),'answer');
 agreed.answers=['x','y'];assert.equal(effectiveSteps(agreed).length,3);
 assert.equal(stageJobs([agreed],'primary')[0].steps[0].role,'chair');
 agreed.answers=[' ',''];assert.equal(effectiveSteps(agreed).length,3);
 assert.equal(summarize(rows,OPTIMIZATION_ARMS).length,10);
 assert.throws(()=>makeCells(cases,2,['single']));
});
