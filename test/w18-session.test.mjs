import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseManagedCouncil,runManagedCouncil,parseExternalRegistry,dispatchExternalAgent,readApiBudget} from '../dist/index.js';
import {projectCouncilWorkerReport} from '../dist/infrastructure/managed-worker-report.js';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-w18-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const a={executable:join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile:join(dir,'model.gguf'),profileId:'local',port:18083,gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'test',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:1000,requestTimeoutMs:1000,allowLaunch:true};
 const base={launches:[a],experts:[{name:'review',profileId:'local'}],chair:'local',deadlineMs:5000,allowLaunch:true};
 const route={provider:'openrouter',model:'test/model',maxOutputTokens:32};
 const agent={id:'cloud',kind:'custom',transport:'api',api:route};
 const budget={ledgerDir:dir,budgetId:'test',maxMicrousd:100000,maxRequests:1,maxReservedTokens:10000,cards:[{provider:route.provider,model:route.model,inputTokenCeiling:1024,inputMicrousdPerMillion:1000000,outputMicrousdPerMillion:2000000,priceAsOf:'2026-12-01'}]};
 return {dir,base,agent,budget,cloud:{allowExport:true,agents:[agent],apiBudget:budget}};
}
test('session validates disjoint task mode and every task before any process starts',async t=>{
 const {base}=fixture(t),tasks=[{id:'one',task:'Explain arrays.'},{id:'two',task:'Explain maps.'}];
 const p=parseManagedCouncil({...base,tasks});assert.equal(p.mode,'session');assert.equal(p.cases.length,2);assert.ok(p.cases.every(c=>c.expected===null));
 const r=await runManagedCouncil({...base,tasks},{dryRun:true});assert.equal(r.status,'planned');assert.equal(r.scoring,'not-scored');assert.equal(r.execution,false);
 assert.throws(()=>parseManagedCouncil({...base,tasks,task:'conflict'}));assert.throws(()=>parseManagedCouncil({...base,tasks:[tasks[0],tasks[0]]}));assert.throws(()=>parseManagedCouncil({...base,tasks:[tasks[0]]}));
});
test('mixed council demands consent, explicit price cards and fixed cloud routes; missing credentials deny before launch',async t=>{
 const {dir,base,cloud,budget,agent}=fixture(t);const p={...base,chair:'cloud',task:'Synthetic task.',cloud};
 assert.equal((await runManagedCouncil(p,{dryRun:true})).cloudExport,true);
 assert.throws(()=>parseManagedCouncil({...p,cloud:{...cloud,allowExport:false}}));
 assert.throws(()=>parseManagedCouncil({...p,cloud:{...cloud,apiBudget:{...budget,cards:[{...budget.cards[0],model:'other'}]}}}));
 assert.throws(()=>parseManagedCouncil({...p,cloud:{...cloud,agents:[{...agent,api:{provider:'local-compatible',model:'owned-test',port:1234,maxOutputTokens:32}}]}}));
 const old=process.env.OPENROUTER_API_KEY;delete process.env.OPENROUTER_API_KEY;
 try{const r=await runManagedCouncil(p);assert.equal(r.status,'credential-missing');assert.equal(r.execution,false);assert.deepEqual(readdirSync(dir),[]);}finally{if(old!==undefined)process.env.OPENROUTER_API_KEY=old;}
});

test('cloud-only budget scopes reservations to fixed cloud origins, never to temporary local aliases',async t=>{
 const {agent,budget}=fixture(t),local={id:'local',kind:'custom',transport:'api',api:{provider:'local-compatible',model:'owned-a',port:1234,maxOutputTokens:32}},r={schemaVersion:1,allowExport:true,agents:[local,agent],apiBudget:budget,apiBudgetScope:'cloud'};
 assert.equal(parseExternalRegistry(r).apiBudgetScope,'cloud');
 assert.throws(()=>parseExternalRegistry({...r,apiBudgetScope:undefined}),/explicit price cards/);
 assert.throws(()=>parseExternalRegistry({...r,apiBudget:undefined}),/scope/);
 let calls=0;
 const transport=model=>async()=>{calls++;return {status:200,wallMs:1,value:{model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'four'}}],usage:{prompt_tokens:7,completion_tokens:2}}};};
 const invoke=(registry,id,model)=>dispatchExternalAgent(registry,{agentId:id,task:'synthetic',timeoutMs:1000},{provider:transport(model)});
 const a=await invoke(r,'local','owned-a');assert.equal(a.status,'completed');assert.equal(a.apiAdmission,undefined);
 const b=await invoke(r,'cloud',agent.api.model);assert.equal(b.status,'completed');assert.equal(b.apiAdmission.admitted,true);assert.equal(readApiBudget(budget).requests,1);
 const rotated={...r,agents:[{...local,api:{...local.api,model:'owned-b'}},agent]};
 assert.equal((await invoke(rotated,'local','owned-b')).status,'completed');
 const denied=await invoke(rotated,'cloud',agent.api.model);assert.equal(denied.apiAdmission.admitted,false);assert.equal(denied.cleanup,'not-started');assert.equal(calls,3);assert.equal(readApiBudget(budget).requests,1);
});
test('worker report projection rejects contradictory counts and unexpected raw content',()=>{
 const attempt=(phase,agent)=>({phase,agent,success:true,cleanup:'remote-terminal',inputTokens:10,outputTokens:2,ttftMs:1,wallMs:3});
 const expected={mode:'session',caseIds:['one','two'],expertNames:['review']};
 const complete={schemaVersion:1,status:'completed',completed:2,correct:null,rows:expected.caseIds.map(caseId=>({caseId,status:'completed',correct:null,wallMs:10,attempts:[attempt('expert','review'),attempt('chair','general')]})),answers:expected.caseIds.map(caseId=>({caseId,answer:'private response'}))};
 const r=projectCouncilWorkerReport(complete,expected);assert.equal(r.answers.length,2);assert.ok(!JSON.stringify(r.report).includes('private response'));
 const bad=structuredClone(complete);bad.rows[0].attempts[0].answer='raw';assert.throws(()=>projectCouncilWorkerReport(bad,expected));
 const partial={...complete,status:'partial',completed:1,rows:[complete.rows[0],{caseId:'two',status:'skipped',correct:null}],answers:[complete.answers[0],{caseId:'two',answer:null}]};
 assert.equal(projectCouncilWorkerReport(partial,expected).report.completed,1);assert.throws(()=>projectCouncilWorkerReport({...partial,completed:2},expected));
 assert.throws(()=>projectCouncilWorkerReport({...partial,answers:complete.answers},expected));
});

test('cloud budget preflight rejects a full session exceeding request allowance before launching',async t=>{
 const {dir,base,cloud}=fixture(t),old=process.env.OPENROUTER_API_KEY;
 process.env.OPENROUTER_API_KEY='synthetic-test-only';
 try{
  const r=await runManagedCouncil({...base,chair:'cloud',cloud,tasks:[{id:'one',task:'Explain arrays.'},{id:'two',task:'Explain maps.'}]});
  assert.equal(r.status,'budget-denied');assert.equal(r.execution,false);assert.equal(r.cloudAdmission.plannedRequests,2);assert.deepEqual(readdirSync(dir),[]);
 }finally{if(old===undefined)delete process.env.OPENROUTER_API_KEY;else process.env.OPENROUTER_API_KEY=old;}
});
