/** Offline reconstruction of the fixed CPU-only queue endurance drill.
 * It checks the recorded shape and arithmetic, not live OS attestation. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseStrictJson} from '../dist/shared/strict-json.js';

const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const q=(xs,f)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1];
export function verifySyntheticSoak(text){
 assert.equal(typeof text,'string');assert.ok(Buffer.byteLength(text)<=1024*1024);
 const r=parseStrictJson(text);
 assert.ok(exact(r,['schemaVersion','generations','jobsPerGeneration','clients','jobDelayMs','deadlineMs','expectedFailures','execution','modelInference','gpuSampling','externalNetwork','status','wallMs','attempted','completed','observedExpectedFailures','p50Ms','p95Ms','memoryBefore','memoryAfter']),'Unexpected evidence fields');
 assert.equal(r.schemaVersion,1);assert.equal(r.status,'completed');
 assert.equal(r.execution,'synthetic-callbacks-only');
 for(const k of ['modelInference','gpuSampling','externalNetwork'])assert.equal(r[k],false);
 for(const [k,v] of Object.entries({jobsPerGeneration:16,clients:4,jobDelayMs:50,deadlineMs:90000,expectedFailures:16}))assert.equal(r[k],v);
 assert.ok(integer(r.wallMs,1,90000));assert.ok(Array.isArray(r.generations));assert.equal(r.generations.length,32);
 for(const m of [r.memoryBefore,r.memoryAfter]){
  assert.ok(exact(m,['rss','heapTotal','heapUsed','external','arrayBuffers']));
  for(const n of Object.values(m))assert.ok(integer(n,0,Number.MAX_SAFE_INTEGER));
  assert.ok(m.heapUsed<=m.heapTotal);
 }
 const seen=new Set(),times=[];let completed=0,failures=0;
 for(const [g,v] of r.generations.entries()){
  assert.ok(exact(v,['generation','status','calls','completed','expectedFailures','peak','duplicateRejected','unauthorizedRejected','portClosed','rows']));
  const faultGeneration=g%4===0;
  assert.equal(v.generation,g+1);assert.equal(v.status,faultGeneration?'partial':'completed');
  assert.equal(v.calls,16);assert.equal(v.peak,1);assert.equal(v.completed,faultGeneration?14:16);
  assert.equal(v.expectedFailures,faultGeneration?2:0);
  for(const k of ['duplicateRejected','unauthorizedRejected','portClosed'])assert.equal(v[k],true);
  assert.ok(Array.isArray(v.rows));assert.equal(v.rows.length,16);
  for(const [j,row] of v.rows.entries()){
   assert.ok(exact(row,['requestId','status','wallMs','expectedFailure']));
   const fail=faultGeneration&&[5,10].includes(j);
   assert.ok(uuid(row.requestId)&&!seen.has(row.requestId),'Duplicate or invalid request ID');seen.add(row.requestId);
   assert.equal(row.expectedFailure,fail);assert.equal(row.status,fail?'unconfirmed':'completed');
   assert.ok(integer(row.wallMs,0,5000),'Invalid client timing');times.push(row.wallMs);
   if(fail)failures++;else completed++;
  }
 }
 assert.equal(seen.size,512);assert.equal(r.attempted,seen.size);assert.equal(r.completed,completed);assert.equal(r.observedExpectedFailures,failures);
 assert.equal(r.p50Ms,q(times,.5));assert.equal(r.p95Ms,q(times,.95));
 return {schemaVersion:1,status:'verified-recorded-evidence',execution:false,qualification:false,sourceSha256:createHash('sha256').update(text).digest('hex'),generations:32,attempted:seen.size,completed,expectedFailures:failures,p50Ms:r.p50Ms,p95Ms:r.p95Ms,limitations:['recorded-flags-not-live-os-attestation','synthetic-callbacks-not-inference','not-a-memory-leak-or-capacity-certification']};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [file,...rest]=process.argv.slice(2);
 if(!file||!isAbsolute(file)||rest.length)throw Error('Usage: verify-synthetic-soak.mjs <absolute-result.json>');
 console.log(JSON.stringify(verifySyntheticSoak(readBoundedRegularFile(file,1024*1024).text)));
}
