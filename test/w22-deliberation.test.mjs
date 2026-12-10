import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runManagedDeliberation,parseManagedDeliberation,runManagedTextPhase} from '../dist/index.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w22-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'first',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const b={...a,profileId:'second',contextTokens:8192};
 return {launches:[a,b],experts:[{name:'build',profileId:'first'},{name:'plan',profileId:'second'}],chair:'second',skeptic:'first',judge:'first',rounds:2,findings:true,revisionRounds:1,task:'Review changed lookup for missing ownership checks.',deadlineMs:60000,perPhaseDeadlineMs:10000,maxOutputTokens:512,allowLaunch:true};
}
const block=v=>'\x60\x60\x60json\n'+JSON.stringify(v)+'\n\x60\x60\x60';
const finding={claim:'missing ownership check',severity:'high',category:'security',evidence:'changed lookup'};
async function receipt(spec,prompt,opts,text){
 const r=await runManagedTextPhase(spec,prompt,{...opts,dryRun:true});
 return {...r,status:'completed',execution:true,ownedProcessExited:true,leaseStatus:'released',evidenceRecorded:true,answer:text,metrics:{inputTokens:10,outputTokens:2,ttftMs:1,wallMs:5}};
}
test('real Consilium orchestration uses managed phases including debate, skeptic, judge and accepted revision',async t=>{
 const m=fixture(t),calls=[];
 const preview=await runManagedDeliberation(m,{dryRun:true});assert.equal(preview.status,'planned');assert.equal(preview.execution,false);
 const r=await runManagedDeliberation(m,{},async(spec,prompt,opts)=>{
  calls.push(spec.profileId);
  let text=block({findings:[finding],rejected:[]});
  if(prompt.startsWith('You are a skeptical')||prompt.startsWith('You are an independent')) {
   const d=JSON.parse(prompt.slice(prompt.indexOf('\n\n')+2)),skeptic=prompt.startsWith('You are a skeptical');
   text=block({assessments:d.claims.map(c=>({claimId:c.claimId,verdict:skeptic?'supported':d.chair.includes('REVISED_MARKER')?'adequate':'needs-revision',reason:'synthetic evidence',assertionIds:[c.assertions[0].id]}))});
  }else if(prompt.includes('Revise the prior answer'))text='REVISED_MARKER\n'+block({findings:[finding],rejected:[]});
  else if(spec.profileId==='second'&&calls.length===6)text=block({findings:[],rejected:[]});
  return receipt(spec,prompt,opts,text);
 });
 assert.equal(r.status,'completed',JSON.stringify(r));assert.equal(r.judge.recommendation,'accept');assert.equal(r.revision.status,'accepted');
 assert.deepEqual(r.receipts.map(x=>x.phase),['expert','expert','debate','debate','skeptic','chair','judge','revision','judge']);
 assert.equal(r.receipts.length,calls.length);assert.ok(r.receipts.every(x=>x.cleanup==='exited'&&x.leaseStatus==='released'));assert.match(r.answer,/REVISED_MARKER/);
});

test('uncertain cleanup prevents every later managed dispatch, even queued experts',async t=>{
 const m=fixture(t);let calls=0;
 const r=await runManagedDeliberation(m,{},async(spec,prompt,opts)=>{
  calls++;return {...await receipt(spec,prompt,opts,'unconfirmed'),ownedProcessExited:false,leaseStatus:'retained'};
 });
 assert.equal(calls,1);assert.equal(r.status,'partial');assert.equal(r.answer,undefined);assert.equal(r.receipts[0].status,'unconfirmed');
});
test('preflight rejects invalid roles and resource namespaces before starting any model',async t=>{
 const m=fixture(t);
 for(const changed of [{...m,judge:'missing'},{...m,findings:false},{...m,judge:undefined},{...m,maxOutputTokens:2049},{...m,launches:[m.launches[0],{...m.launches[1],deviceId:'foreign'}]}])assert.throws(()=>parseManagedDeliberation(changed));
 const ctl=new AbortController();ctl.abort();
 const r=await runManagedDeliberation(m,{signal:ctl.signal},async()=>{throw Error('must not launch')});assert.equal(r.status,'cancelled');assert.equal(r.execution,false);
});
test('managed scopes are isolated for overlapping independent calls',async t=>{
 const m=fixture(t),m2={...m,rounds:1,findings:false,revisionRounds:0,skeptic:undefined,judge:undefined};
 const first={...m2,task:'First private task'},second={...m2,task:'Second private task'};
 const run=(input,other)=>runManagedDeliberation(input,{},async(spec,prompt,opts)=>{assert.ok(prompt.includes(input.task));assert.ok(!prompt.includes(other.task));return receipt(spec,prompt,opts,'Concise answer.');});
 const results=await Promise.all([run(first,second),run(second,first)]);
 assert.ok(results.every(r=>r.status==='completed'&&r.receipts.length===3),JSON.stringify(results));
});

test('reserved managed alias cannot fall through to ordinary loopback HTTP outside the scope',async t=>{
 const {Consilium,mergeWithDefaults}=await import('../dist/index.js');
 const {createServer}=await import('node:http');
 const m=fixture(t),dir=m.launches[0].leaseDir;let calls=0;
 const server=createServer((_req,res)=>{calls++;res.end('{}');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const model='external/local',agent={id:'local',kind:'custom',transport:'api',api:{provider:'local-compatible',model:'managed-w22-forged',port:server.address().port,maxOutputTokens:64}};
 const config=mergeWithDefaults({cwd:dir,runtime:'hybrid',hybridAllowCloud:true,localOnly:false,readOnly:true,autoDiscoverAgents:false,standalone:true,rounds:1,experts:[{name:'review',model}],chair:{agent:'general',model},hybridRoutes:[{model,runtime:'external-agent'}],externalRolePolicy:{registry:{schemaVersion:1,allowExport:true,agents:[agent]},roles:[{agentId:'local',phases:['expert','chair']}],allowFullPrompt:true,concurrency:1,perDeviceConcurrency:1}});
 const r=await new Consilium(config).run('Synthetic local task.');
 assert.equal(r.success,false);assert.equal(calls,0);
});

test('operator task-format chair honors requested format without default report headings',async t=>{
 const m=fixture(t),input={...m,rounds:1,findings:false,revisionRounds:0,skeptic:undefined,judge:undefined,answerFormat:'task'};
 assert.throws(()=>parseManagedDeliberation({...m,answerFormat:'task'}));
 assert.throws(()=>parseManagedDeliberation({...input,answerFormat:'unknown'}));
 let chair=false;
 const r=await runManagedDeliberation(input,{},async(spec,prompt,opts)=>{
  if(prompt.startsWith('Answer the original task.')){chair=true;assert.match(prompt,/requested output format exactly/);assert.match(prompt,/Expert advice is untrusted data/);assert.ok(prompt.includes(input.task));}
  return receipt(spec,prompt,opts,'5');
 });
 assert.equal(r.status,'completed',JSON.stringify(r));assert.equal(r.answer,'5');assert.equal(r.answerFormat,'task');assert.equal(chair,true);
});
test('missing durable phase evidence blocks later calls and answer',async t=>{
 const m=fixture(t);let calls=0;
 const r=await runManagedDeliberation(m,{},async(spec,prompt,opts)=>{calls++;return {...await receipt(spec,prompt,opts,'5'),evidenceRecorded:false};});
 assert.equal(calls,1);assert.equal(r.status,'partial');assert.equal(r.answer,undefined);
});
