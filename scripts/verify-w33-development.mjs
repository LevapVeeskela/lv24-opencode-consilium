/** Read-only evidence verification for the complete development-only run. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {inspectLaunchRecovery} from '../dist/infrastructure/managed-launch-journal.js';
import {ARMS,OPTIMIZATION_ARMS,LIMITS,armSteps,aggregate,effectiveSteps,makeCells,summarize} from './w33-development.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const digest=v=>hash(JSON.stringify(v));
const key=v=>[v.rep,v.id,v.arm].join(':');
const nonnegative=x=>Number.isSafeInteger(x)&&x>=0;
export function verifyDevelopment(dir,{allowFailed=false}={}){
 assert.ok(isAbsolute(dir),'Absolute evidence directory required');
 const files=Object.fromEntries(['protocol.json','result.json','events.jsonl'].map(n=>[n,readBoundedRegularFile(join(dir,n),1024*1024).text]));
 const p=JSON.parse(files['protocol.json']),r=JSON.parse(files['result.json']);
 const raw=readFileSync(new URL('../eval/w33-development.json',import.meta.url)),corpus=JSON.parse(raw);
 assert.equal(p.corpusSha256,hash(raw));assert.equal(p.qualification,false);assert.equal(r.qualification,false);assert.equal(r.status,'completed');
 const arms=p.mode==='development-mixed-optimization-v1'?OPTIMIZATION_ARMS:ARMS;
 assert.ok(p.mode===undefined||p.mode==='development-seven-arms-batched'||p.mode==='development-mixed-optimization-v1','Unknown study');
 if(arms===OPTIMIZATION_ARMS)assert.equal(p.router,'exact-two-answer-agreement');
 assert.deepEqual(p.arms,arms);assert.deepEqual(p.limits,LIMITS);assert.equal(p.repetitions,2);assert.equal(p.scoring,'case-sensitive-trimmed-exact');
 assert.equal(p.promptHash,digest(corpus.cases.flatMap(c=>arms.map(a=>armSteps(a,c).map(s=>[s.role,s.family,s.prompt(['FIRST','SECOND','THIRD'])])))));
 const cells=makeCells(corpus.cases,2,arms),byKey=new Map(cells.map(c=>[key(c),c]));
 assert.equal(p.plannedCells,cells.length);assert.equal(r.rows.length,cells.length);assert.equal(new Set(r.rows.map(key)).size,cells.length);
 assert.ok(files['events.jsonl'].endsWith('\n'),'Incomplete event log');
 const events=files['events.jsonl'].trimEnd().split('\n').map(s=>JSON.parse(s));
 const sessions=[];let outstanding,replyCount=0,cellCount=0,failedCount=0,sessionFamily,sessionCalls=0,sessionFailures=0;
 for(const e of events){
  if(e.event==='session'){assert.equal(outstanding,undefined);assert.equal(e.family,sessionFamily);assert.ok(sessionCalls>0&&sessionCalls<=LIMITS.sessionCalls);assert.equal(e.status,sessionFailures?'unconfirmed':'completed');assert.ok(sessionFailures<=1);const {event,...s}=e;sessions.push(s);sessionFamily=undefined;sessionCalls=0;sessionFailures=0;continue;}
  const c=byKey.get(key(e));assert.ok(c&&c.status==='pending','Unknown or terminal cell');
  if(e.event==='intent'){
   assert.equal(outstanding,undefined,'Concurrent or orphaned phase');
   assert.equal(sessionFailures,0,'Dispatch after failed request before cleanup');
   const next=effectiveSteps(c)[c.attempts.length];assert.ok(next);assert.equal(e.role,next.role);assert.equal(e.family,next.family);
   outstanding={c,role:e.role,family:e.family,promptHash:digest(next.prompt(c.answers))};
  }else if(e.event==='reply'){
   assert.ok(outstanding&&outstanding.c===c);assert.equal(e.role,outstanding.role);assert.equal(e.family,outstanding.family);assert.equal(e.promptHash,outstanding.promptHash);
   sessionFamily??=e.family;assert.equal(e.family,sessionFamily);sessionCalls++;
   const m=e.metrics;assert.ok(m&&nonnegative(m.inputTokens)&&nonnegative(m.outputTokens)&&m.outputTokens<=LIMITS.perCallOutput&&nonnegative(m.wallMs)&&nonnegative(m.ttftMs)&&m.ttftMs<=m.wallMs&&nonnegative(e.elapsedMs));
   assert.ok(typeof e.answer==='string'&&e.answer.trim());
   c.attempts.push({role:e.role,family:e.family,promptHash:e.promptHash,elapsedMs:e.elapsedMs,metrics:m});c.answers.push(e.answer);outstanding=undefined;replyCount++;
  }else if(e.event==='failure'){
   assert.equal(allowFailed,true,'Failed request requires explicit negative-evidence mode');
   assert.ok(outstanding&&outstanding.c===c);assert.equal(e.role,outstanding.role);assert.equal(e.family,outstanding.family);assert.equal(e.promptHash,outstanding.promptHash);
   sessionFamily??=e.family;assert.equal(e.family,sessionFamily);sessionCalls++;sessionFailures++;assert.ok(nonnegative(e.elapsedMs));
   // Do not infer success, token usage or an answer from a failed response.
   c.attempts.push({role:e.role,family:e.family,promptHash:e.promptHash,elapsedMs:e.elapsedMs,...(e.metrics===undefined?{}:{metrics:e.metrics})});
   c.status='failed';c.reason='request-or-budget-unconfirmed';outstanding=undefined;failedCount++;
  }else if(e.event==='cell'){
   assert.equal(outstanding,undefined);assert.equal(c.attempts.length,effectiveSteps(c).length);
   c.answer=aggregate(c.arm,c.answers);c.correct=c.answer.trim()===c.expected;c.status='completed';assert.equal(e.correct,c.correct);cellCount++;
   assert.ok(c.attempts.length<=LIMITS.calls&&c.attempts.reduce((n,a)=>n+a.metrics.inputTokens,0)<=LIMITS.input&&c.attempts.reduce((n,a)=>n+a.metrics.outputTokens,0)<=LIMITS.generated&&c.attempts.reduce((n,a)=>n+a.elapsedMs,0)<=LIMITS.requestMs);
  }else throw Error('Unexpected event in complete run');
 }
 assert.equal(outstanding,undefined);assert.equal(sessionCalls,0);assert.equal(cellCount+failedCount,cells.length);assert.equal(replyCount+failedCount,r.summary.reduce((n,s)=>n+s.calls,0));
 for(const c of cells){
  const row=r.rows.find(x=>key(x)===key(c));assert.ok(row);assert.equal(row.status,c.status);assert.equal(row.reason,c.reason);assert.equal(row.expected,c.expected);assert.equal(row.answer,c.answer);assert.equal(row.correct,c.correct);assert.deepEqual(row.attempts,c.attempts);
 }
 assert.deepEqual(summarize(cells,arms),r.summary);assert.deepEqual(sessions,r.sessions);
 assert.equal(new Set(sessions.map(s=>s.runId)).size,sessions.length);
 for(const s of sessions){
  assert.ok(s.status==='completed'||allowFailed&&s.status==='unconfirmed'&&['resident-inference','resident-response-validation'].includes(s.failureStage));assert.equal(s.clean,true);assert.equal(s.leaseStatus,'released');
  const profile=p.profiles[s.family];assert.ok(profile);
  const rec=inspectLaunchRecovery({leaseDir:profile.leaseDir,runId:s.runId});
  assert.equal(rec.status,'completed');assert.equal(rec.journalState,'terminal');assert.equal(rec.deviceId,profile.deviceId);assert.equal(rec.profileId,profile.profileId);assert.equal(rec.port,profile.port);assert.deepEqual(rec.terminal,{exited:true,leaseStatus:'released'});
  const intent=JSON.parse(readBoundedRegularFile(join(profile.leaseDir,'managed-launch-'+s.runId+'.jsonl'),8192).text.split('\n')[0]);assert.equal(intent.configurationHash,s.configurationHash);
 }
 return {status:failedCount?'verified-with-failures':'verified',qualification:false,cells:cellCount+failedCount,completed:cellCount,failed:failedCount,calls:replyCount+failedCount,validReplies:replyCount,sessions:sessions.length,evidenceSha256:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,hash(v)])),limitations:['recomputed-development-scores-not-independent-holdout','journal-correlation-not-attestation','no-model-launch-or-mutation']};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [dir,...flags]=process.argv.slice(2);
 if(flags.length&&(flags.length!==1||flags[0]!=='--allow-failed'))throw Error('Usage: verify-w33-development.mjs <absolute-directory> [--allow-failed]');
 console.log(JSON.stringify(verifyDevelopment(dir,{allowFailed:flags.length===1})));
}
