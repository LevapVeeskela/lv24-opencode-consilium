import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {verifySyntheticSoak} from '../scripts/verify-synthetic-soak.mjs';
function fixture(){
 const memory={rss:100,heapTotal:50,heapUsed:20,external:10,arrayBuffers:5};
 return {schemaVersion:1,jobsPerGeneration:16,clients:4,jobDelayMs:50,deadlineMs:90000,expectedFailures:16,execution:'synthetic-callbacks-only',modelInference:false,gpuSampling:false,externalNetwork:false,status:'completed',wallMs:31292,attempted:512,completed:496,observedExpectedFailures:16,p50Ms:100,p95Ms:100,memoryBefore:memory,memoryAfter:memory,generations:Array.from({length:32},(_,g)=>({generation:g+1,status:g%4===0?'partial':'completed',calls:16,completed:g%4===0?14:16,expectedFailures:g%4===0?2:0,peak:1,duplicateRejected:true,unauthorizedRejected:true,portClosed:true,rows:Array.from({length:16},(_,i)=>({requestId:randomUUID(),status:g%4===0&&[5,10].includes(i)?'unconfirmed':'completed',wallMs:100,expectedFailure:g%4===0&&[5,10].includes(i)}))}))};
}
test('CPU endurance evidence verifier reconstructs all cells and never grants qualification',()=>{
 const r=verifySyntheticSoak(JSON.stringify(fixture()));
 assert.equal(r.status,'verified-recorded-evidence');assert.equal(r.attempted,512);assert.equal(r.completed,496);assert.equal(r.expectedFailures,16);assert.equal(r.execution,false);assert.equal(r.qualification,false);
});
test('CPU endurance verifier refuses missing generations, duplicate IDs, wrong fault positions, inflated results and missing cleanup',()=>{
 for(const change of [
  r=>r.generations.pop(),r=>r.generations[1].rows[0].requestId=r.generations[0].rows[0].requestId,
  r=>r.generations[0].rows[5].expectedFailure=false,r=>r.completed=512,r=>r.generations[3].portClosed=false,
  r=>r.p95Ms=1,r=>r.modelInference=true,r=>r.generations[1].unexpected='extra'
 ]){const r=fixture();change(r);assert.throws(()=>verifySyntheticSoak(JSON.stringify(r)));}
 const duplicate=JSON.stringify(fixture()).replace('"completed":496','"completed":512,"completed":496');
 assert.throws(()=>verifySyntheticSoak(duplicate),/Duplicate JSON object key/);
});
