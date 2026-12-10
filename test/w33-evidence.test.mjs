import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {ARMS,LIMITS,armSteps,makeCells,summarize,aggregate} from '../scripts/w33-development.mjs';
import {verifyDevelopment} from '../scripts/verify-w33-development.mjs';
import {tryDeviceLease} from '../dist/infrastructure/device-lease.js';
import {createLaunchJournal} from '../dist/infrastructure/managed-launch-journal.js';
const hash=v=>createHash('sha256').update(v).digest('hex'),digest=v=>hash(JSON.stringify(v));
function fixture(t,withFailure=false){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w33-verify-fixture-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const raw=readFileSync(new URL('../eval/w33-development.json',import.meta.url)),corpus=JSON.parse(raw);
 const profiles={primary:{leaseDir:dir,deviceId:'fixture',profileId:'primary',port:18083},secondary:{leaseDir:dir,deviceId:'fixture',profileId:'secondary',port:18084}};
 const protocol={schemaVersion:1,qualification:false,corpusSha256:hash(raw),arms:ARMS,limits:LIMITS,repetitions:2,scoring:'case-sensitive-trimmed-exact',profiles,plannedCells:196,promptHash:digest(corpus.cases.flatMap(c=>ARMS.map(a=>armSteps(a,c).map(s=>[s.role,s.family,s.prompt(['FIRST','SECOND','THIRD'])]))))};
 const cells=makeCells(corpus.cases),events=[],sessions=[];
 // Synthetic fixture only: these journals demonstrate consistency checks,
 // not evidence of model inference or attestation of an OS process.
 const stage=(family,jobs)=>{
  let count=0,start=0,failed=false;
  const close=cursor=>{
   const profile=profiles[family],lease=tryDeviceLease(dir,profile.deviceId),configurationHash='a'.repeat(64);
   const journal=createLaunchJournal(dir,{deviceId:profile.deviceId,leaseId:lease.leaseId,profileId:profile.profileId,port:profile.port,configurationHash});
   journal.started(null);assert.equal(lease.release(),true);journal.terminal(true,'released');
   const s={family,start,cursor,status:failed?'unconfirmed':'completed',...(failed?{failureStage:'resident-inference'}:{}),clean:true,leaseStatus:'released',runId:journal.runId,configurationHash};
   sessions.push(s);events.push({event:'session',...s});count=0;start=cursor;failed=false;
  };
  for(const [i,{row,steps}] of jobs.entries()){
   if(count+steps.length>LIMITS.sessionCalls)close(i);
   const ids={rep:row.rep,id:row.id,arm:row.arm};
   for(const step of steps){
    events.push({event:'intent',...ids,role:step.role,family});
    const a={role:step.role,family,promptHash:digest(step.prompt(row.answers)),elapsedMs:5,metrics:{inputTokens:10,outputTokens:2,wallMs:4,ttftMs:1}};
    if(withFailure&&row.rep===1&&row.id===corpus.cases[0].id&&row.arm==='single'){
     delete a.metrics;row.attempts.push(a);count++;failed=true;
     row.status='failed';row.reason='request-or-budget-unconfirmed';
     events.push({event:'failure',...ids,...a});break;
    }
    row.attempts.push(a);row.answers.push(row.expected);count++;
    events.push({event:'reply',...ids,...a,answer:row.expected});
   }
   if(row.status==='pending'&&row.answers.length===row.steps.length){row.answer=aggregate(row.arm,row.answers);row.correct=true;row.status='completed';events.push({event:'cell',...ids,correct:true});}
   if(failed)close(i+1);
  }
  if(count)close(jobs.length);
 };
 for(const rep of [1,2]){
  const batch=cells.filter(r=>r.rep===rep),mixed=batch.filter(r=>r.arm==='mixed-chair');
  stage('primary',batch.map(row=>({row,steps:row.arm==='mixed-chair'?row.steps.slice(0,1):row.steps})));
  stage('secondary',mixed.map(row=>({row,steps:row.steps.slice(1,2)})));
  stage('primary',mixed.map(row=>({row,steps:row.steps.slice(2)})));
 }
 const result={qualification:false,status:'completed',rows:cells.map(({steps,answers,...r})=>r),sessions,summary:summarize(cells)};
 const save=(name,value)=>writeFileSync(join(dir,name),JSON.stringify(value)+'\n');
 const saveEvents=()=>writeFileSync(join(dir,'events.jsonl'),events.map(e=>JSON.stringify(e)).join('\n')+'\n');
 save('protocol.json',protocol);save('result.json',result);saveEvents();
 return {dir,result,events,sessions,save,saveEvents};
}
test('read-only evidence verifier detects tampered score, wrong request family and lost terminal journal',t=>{
 const {dir,result,events,sessions,save,saveEvents}=fixture(t);
 const verified=verifyDevelopment(dir);assert.equal(verified.cells,196);assert.equal(verified.calls,436);assert.equal(verified.qualification,false);
 result.rows[0].correct=false;save('result.json',result);assert.throws(()=>verifyDevelopment(dir));result.rows[0].correct=true;save('result.json',result);
 const e=events.find(e=>e.event==='reply');e.family='secondary';saveEvents();assert.throws(()=>verifyDevelopment(dir));e.family='primary';saveEvents();
 rmSync(join(dir,'managed-launch-'+sessions[0].runId+'.jsonl'));assert.throws(()=>verifyDevelopment(dir));
});

test('failed-cell verification is explicit and preserves the denominator and failed usage',t=>{
 const {dir,result,events,save,saveEvents}=fixture(t,true);
 assert.throws(()=>verifyDevelopment(dir),/explicit negative-evidence mode/);
 const r=verifyDevelopment(dir,{allowFailed:true});assert.equal(r.status,'verified-with-failures');
 assert.equal(r.cells,196);assert.equal(r.completed,195);assert.equal(r.failed,1);assert.equal(r.calls,436);assert.equal(r.validReplies,435);
 const row=result.rows.find(r=>r.status==='failed');row.status='completed';row.correct=true;save('result.json',result);
 assert.throws(()=>verifyDevelopment(dir,{allowFailed:true}));
 row.status='failed';delete row.correct;save('result.json',result);
 const i=events.findIndex(e=>e.event==='failure'),j=events.findIndex((e,k)=>k>i&&e.event==='intent');
 const moved=events.splice(j,1)[0];events.splice(i+1,0,moved);saveEvents();
 assert.throws(()=>verifyDevelopment(dir,{allowFailed:true}),/Dispatch after failed request/);
});
