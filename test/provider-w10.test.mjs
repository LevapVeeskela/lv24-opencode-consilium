import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,readFileSync,appendFileSync,readdirSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {blockApiBudget} from '../dist/infrastructure/api-budget-ledger.js';
import {reserveApiRequest,readApiBudget,parseExternalRegistry,dispatchExternalAgent,createProviderStream,buildProviderInference,readProviderQuota,parseProviderInference,buildUniversalCouncil,replicateModel,planReplicaDeployment} from '../dist/index.js';
import {mergeWithDefaults} from '../dist/config.js';
import {assertTextRuntimeConfig} from '../dist/infrastructure/runtime.js';
function temp(t){const d=mkdtempSync(join(tmpdir(),'consilium-w10-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
const route={provider:'openrouter',model:'test/model',maxOutputTokens:32};
const card={provider:route.provider,model:route.model,inputTokenCeiling:1024,inputMicrousdPerMillion:1000000,outputMicrousdPerMillion:2000000,priceAsOf:'2026-12-01'};
const budget=dir=>({ledgerDir:dir,budgetId:'test',maxMicrousd:100000,maxRequests:4,maxReservedTokens:10000,cards:[card],providerRequests:[{provider:route.provider,maxRequests:2}]});
const registry=p=>({schemaVersion:1,allowExport:true,agents:[{id:'cloud',kind:'custom',transport:'api',api:route}],apiBudget:p});
const answer=(model=route.model,usage={prompt_tokens:7,completion_tokens:2,cost:.000008})=>({model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'four'}}],usage});
test('persistent budget reserves integer costs and token envelope, denies duplicate, provider exhaustion, and policy mutation',t=>{
  const dir=temp(t),p=budget(dir),id=randomUUID();
  assert.equal(reserveApiRequest(p,route,id,100).reservedMicrousd,1088);
  assert.equal(reserveApiRequest(p,route,id,100).reason,'duplicate-request');
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).admitted,true);
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).reason,'budget-or-quota-exhausted');
  const r=readApiBudget(p);assert.equal(r.requests,2);assert.equal(r.reservedMicrousd,'2176');assert.equal(r.accounting.missingReceipts,2);
  assert.throws(()=>readApiBudget({...p,maxRequests:5}),/policy or ledger mismatch/);
  assert.equal(reserveApiRequest(p,route,randomUUID(),2000).reason,'missing-card-or-input-envelope');
  assert.throws(()=>parseExternalRegistry({...registry(p),agents:[...registry(p).agents,{id:'native',kind:'custom',transport:'stdio',executable:process.execPath,args:[]}]}),/API-only/);
  appendFileSync(join(dir,'api-budget-test.jsonl'),'incomplete');
  assert.throws(()=>reserveApiRequest(p,route,randomUUID(),100),/Incomplete ledger/);
});
test('budget shares durable reservation across coordinator processes',async t=>{
  const dir=temp(t),p={...budget(dir),maxRequests:1},url=new URL('../dist/index.js',import.meta.url).href;
  const code='import {reserveApiRequest} from '+JSON.stringify(url)+';import {randomUUID} from "node:crypto";console.log(JSON.stringify(reserveApiRequest('+JSON.stringify(p)+','+JSON.stringify(route)+',randomUUID(),100)))';
  const launch=()=>new Promise((resolve,reject)=>{const c=spawn(process.execPath,['--input-type=module','-e',code]);let s='';c.stdout.on('data',d=>s+=d);c.once('error',reject);c.once('close',code=>code===0?resolve(JSON.parse(s)):reject(Error('child failed')));});
  const results=await Promise.all([launch(),launch()]);assert.equal(results.filter(x=>x.admitted).length,1);assert.equal(readApiBudget(p).requests,1);
});
test('budgeted API dispatch reports actual OpenRouter receipt, retains full reserve on failure and blocks usage overrun',async t=>{
  const p={...budget(temp(t)),providerRequests:[{provider:route.provider,maxRequests:4}]},r=registry(p);let calls=0;
  const invoke=async value=>dispatchExternalAgent(r,{agentId:'cloud',task:'synthetic',timeoutMs:1000},{provider:async()=>{calls++;return {status:200,value,wallMs:100};}});
  const ok=await invoke(answer());assert.equal(ok.status,'completed');assert.equal(ok.apiAdmission.admitted,true);assert.equal(ok.providerUsage.reportedProviderUsd,.000008);assert.equal(ok.providerUsage.accountingRecorded,true);
  const bad=await invoke(answer(route.model,{prompt_tokens:7,completion_tokens:33,cost:.001}));assert.equal(bad.status,'failed');assert.equal(bad.cleanup,'unconfirmed');assert.equal(readApiBudget(p).blocked,true);
  const denied=await invoke(answer());assert.equal(denied.apiAdmission.reason,'budget-blocked');assert.equal(calls,2);
  const ledger=readApiBudget(p);assert.equal(ledger.requests,2);assert.equal(ledger.accounting.costSamples,2);assert.ok(Math.abs(ledger.accounting.reportedProviderUsdSubtotal-.001008)<1e-10);
  assert.ok(!readFileSync(join(p.ledgerDir,'api-budget-test.jsonl'),'utf8').includes('synthetic'));
});
test('unconfirmed API request consumes reservation and no subsequent request bypasses exhausted envelope',async t=>{
  const p={...budget(temp(t)),maxRequests:1},r=registry(p);let calls=0;
  const options={agentId:'cloud',task:'synthetic',timeoutMs:1000};
  const failed=await dispatchExternalAgent(r,options,{provider:async()=>{calls++;throw Error('timeout');}});
  assert.equal(failed.status,'timeout');assert.equal(failed.apiAdmission.admitted,true);
  const denied=await dispatchExternalAgent(r,options,{provider:async()=>{calls++;return {status:200,value:answer(),wallMs:1};}});
  assert.equal(denied.cleanup,'not-started');assert.equal(denied.apiAdmission.reason,'budget-or-quota-exhausted');assert.equal(calls,1);
});
const sse=x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\n\n';
test('SSE parsers require terminal event, reject mismatched identity and reconstruct three protocols',()=>{
  const chat={...route,stream:true};
  const events=[{model:chat.model,choices:[{index:0,delta:{role:'assistant',content:'fo'},finish_reason:null}]},{model:chat.model,choices:[{index:0,delta:{content:'ur'},finish_reason:'stop'}]},{model:chat.model,choices:[],usage:{prompt_tokens:7,completion_tokens:2,cost:0}},'[DONE]'];
  const stream=createProviderStream(chat);const bytes=Buffer.from(events.map(sse).join(''));for(let i=0;i<bytes.length;i+=7)stream.push(bytes.subarray(i,i+7));
  const result=stream.end();assert.equal(parseProviderInference(chat,result.value).text,'four');assert.ok(result.ttftMs>=0);
  const incomplete=createProviderStream(chat);incomplete.push(Buffer.from(events.slice(0,-1).map(sse).join('')));assert.throws(()=>incomplete.end(),/Missing terminal/);
  const wrong=createProviderStream(chat);assert.throws(()=>wrong.push(Buffer.from(sse({...events[0],model:'bad'}))),/mismatch/);
  const claude={provider:'anthropic',model:'test',maxOutputTokens:32,stream:true};
  const native=[{type:'message_start',message:{role:'assistant',model:'test',content:[],usage:{input_tokens:7,cache_read_input_tokens:10}}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'four'}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:2}},{type:'message_stop'}];
  const a=createProviderStream(claude);a.push(Buffer.from(native.map(sse).join('')));assert.equal(parseProviderInference(claude,a.end().value).inputTokens,17);
  const gem={provider:'gemini',model:'test',maxOutputTokens:32,stream:true};
  assert.match(buildProviderInference(gem,'synthetic').path,/streamGenerateContent\?alt=sse$/);
  const g=createProviderStream(gem);g.push(Buffer.from(sse({modelVersion:'test',candidates:[{index:0,content:{parts:[{text:'four'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2,thoughtsTokenCount:3}})));assert.equal(parseProviderInference(gem,g.end().value).outputTokens,5);
});
test('loopback streaming HTTP yields TTFT and rate headers without returning raw headers',async t=>{
  const server=createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
    assert.equal(body.stream,true);
    res.writeHead(200,{'content-type':'text/event-stream','x-ratelimit-remaining-requests':'8','x-ratelimit-remaining-tokens':'200','x-secret':'not-returned'});
    res.write(sse({model:body.model,choices:[{index:0,delta:{role:'assistant',content:'four'},finish_reason:null}]}));
    await new Promise(resolve=>setTimeout(resolve,20));
    res.end(sse({model:body.model,choices:[{index:0,delta:{},finish_reason:'stop'}]})+sse({model:body.model,choices:[],usage:{prompt_tokens:7,completion_tokens:2}})+sse('[DONE]'));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const api={provider:'local-compatible',model:'test',maxOutputTokens:32,port:server.address().port,stream:true};
  const r=await dispatchExternalAgent({schemaVersion:1,allowExport:true,agents:[{id:'local',kind:'custom',transport:'api',api}]},{agentId:'local',task:'synthetic',timeoutMs:2000});
  assert.equal(r.status,'completed');assert.ok(r.providerUsage.ttftMs>=0);assert.ok(r.providerUsage.wallMs>=r.providerUsage.ttftMs);assert.equal(r.providerUsage.quota.remainingRequests,8);assert.equal(r.providerUsage.quota.remainingTokens,200);
  assert.ok(!JSON.stringify(r).includes('not-returned'));assert.equal(readProviderQuota({'x-ratelimit-remaining-requests':'invalid'}),undefined);
});
test('universal council finds mixed distinct assignment with local admission and explicit budget',t=>{
  const p=budget(temp(t)),r=registry(p);
  const manifest={allowCloud:true,registry:r,localResourcePolicy:{gpuIndex:0,budget:{ramMiB:8000,vramMiB:4000},reserve:{ramMiB:1000,vramMiB:1000},models:[{model:'ollama/a:latest',ramMiB:2000,vramMiB:1000},{model:'lmstudio/b',ramMiB:2000,vramMiB:1000}]},roles:['coding','review'],expertCount:2,minLocal:2,minCloud:1,candidates:[{model:'external/cloud',roles:['chair','coding'],rank:100},{model:'ollama/a:latest',roles:['coding'],rank:80},{model:'lmstudio/b',roles:['review'],rank:90}]};
  const result=buildUniversalCouncil(manifest);assert.equal(result.status,'planned');assert.equal(result.localCount,2);assert.equal(result.cloudCount,1);assert.equal(result.config.chair.model,'external/cloud');
  assertTextRuntimeConfig(mergeWithDefaults(result.config));
  assert.equal(buildUniversalCouncil({...manifest,candidates:manifest.candidates.slice(0,2)}).status,'insufficient');
  assert.throws(()=>buildUniversalCouncil({...manifest,registry:{...r,allowExport:false}}),/approved cloud/);
});
test('replication reaches desired count, skips extras and stops after ambiguous remote mutation',async t=>{
  const dir=temp(t),ids=['d1','d2','d3'];
  const manifest={coordinatorLeaseDir:dir,inventory:{gateway:{executable:process.execPath,args:[]},targets:ids.map(deviceId=>({deviceId,nodePath:'C:\\node.exe',cliPath:'C:\\consilium\\main.js'}))},desiredReplicas:2,deadlineMs:60000,operations:ids.map(deviceId=>({deviceId,model:'ollama/test:latest',action:'pull',port:11434,timeoutMs:10000,leaseDir:'C:\\leases',allowMutation:true,allowDownload:true,keepAliveSeconds:0,gpuIndex:0,need:{vramMiB:0,ramMiB:0},reserve:{vramMiB:0,ramMiB:0}}))};
  const calls=[];
  const gateway=async(tool,args)=>{if(tool==='list_devices')return {devices:ids.map(deviceId=>({deviceId,online:true}))};calls.push(args.deviceId);return {exitCode:0,timedOut:false,truncated:false,stdout:JSON.stringify({schemaVersion:1,action:'pull',model:'ollama/test:latest',status:'completed',execution:true,leaseStatus:'released'})};};
  assert.equal((await replicateModel(manifest,{dryRun:true},gateway)).execution,false);assert.equal(calls.length,0);
  const done=await replicateModel(manifest,{},gateway);assert.equal(done.confirmedReplicas,2);assert.deepEqual(calls,['d1','d2']);assert.equal(done.results[2].reason,'desired-count-reached');
  const failed=await replicateModel(manifest,{},async(tool,args)=>tool==='list_devices'?gateway(tool,args):{timedOut:true});assert.equal(failed.status,'unconfirmed');assert.ok(failed.results.slice(1).every(r=>r.reason==='uncertain-cleanup'));
  assert.throws(()=>planReplicaDeployment({...manifest,operations:[manifest.operations[0],manifest.operations[0]]}),/unique destinations/);
});

test('OpenRouter quota reads only current-key accounting fields, not key metadata',async()=>{
  const {inspectProviderQuota}=await import('../dist/index.js');let calls=0;
  const transport=async(spec)=>{calls++;assert.deepEqual(spec,{provider:'openrouter',path:'/api/v1/key'});return {status:200,wallMs:10,value:{data:{label:'private-key-label',limit:1,limit_remaining:.75,usage:.25,usage_daily:.1,include_byok_in_limit:false,limit_reset:'daily'}}};};
  const preview=await inspectProviderQuota({provider:'openrouter'},{dryRun:true},transport);assert.equal(preview.network,false);assert.equal(calls,0);
  const r=await inspectProviderQuota({provider:'openrouter'},{},transport);assert.equal(r.remainingUsd,.75);assert.equal(r.usageUsd,.25);assert.equal(r.limitReset,'daily');assert.ok(!JSON.stringify(r).includes('private-key-label'));
  await assert.rejects(()=>inspectProviderQuota({provider:'openai'}, {},transport),/only for OpenRouter/);
});

test('budget observes usage on rejected answers and blocks missing correlated accounting on HTTP success',async t=>{
  const p={...budget(temp(t)),providerRequests:[{provider:route.provider,maxRequests:4}]},r=registry(p);
  const options={agentId:'cloud',task:'synthetic',timeoutMs:1000};
  const truncated=answer(route.model,{prompt_tokens:7,completion_tokens:2,cost:.000008});
  truncated.choices[0].finish_reason='length';
  const rejected=await dispatchExternalAgent(r,options,{provider:async()=>({status:200,wallMs:10,value:truncated})});
  assert.equal(rejected.status,'invalid-result');assert.equal(rejected.providerUsage.outputTokens,2);assert.equal(rejected.providerUsage.accountingRecorded,true);
  assert.equal(readApiBudget(p).accounting.costSamples,1);assert.equal(readApiBudget(p).blocked,false);
  const mismatch=await dispatchExternalAgent(r,options,{provider:async()=>({status:200,wallMs:10,value:answer('wrong-model')})});
  assert.equal(mismatch.status,'failed');assert.equal(readApiBudget(p).blocked,true);
  const deny=await dispatchExternalAgent(r,options,{provider:async()=>{throw Error('must not dispatch');}});
  assert.equal(deny.apiAdmission.reason,'budget-blocked');
});

test('initialized budget never resets after ledger deletion or truncation',async t=>{
  const dir=temp(t),p=budget(dir),file=join(dir,'api-budget-test.jsonl'),marker=file+'.initialized';
  assert.equal(readApiBudget(p).requests,0);
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).admitted,true);
  const bytes=readFileSync(file),witness=readFileSync(marker);
  unlinkSync(file);
  assert.throws(()=>readApiBudget(p));assert.throws(()=>reserveApiRequest(p,route,randomUUID(),100));
  assert.ok(!readdirSync(dir).includes('api-budget-test.jsonl'));
  writeFileSync(file,'');
  assert.throws(()=>readApiBudget(p),/Initialized budget ledger/);
  assert.throws(()=>reserveApiRequest(p,route,randomUUID(),100),/Initialized budget ledger/);
  assert.equal(readFileSync(file,'utf8'),'');
  writeFileSync(file,bytes);
  assert.equal(readApiBudget(p).requests,1);
  assert.deepEqual(readFileSync(marker),witness);
  writeFileSync(marker,'corrupt');
  let calls=0;
  const denied=await dispatchExternalAgent(registry(p),{agentId:'cloud',task:'synthetic',timeoutMs:1000},{provider:async()=>{calls++;return {status:200,value:answer(),wallMs:1};}});
  assert.equal(denied.cleanup,'not-started');assert.equal(calls,0);
});
test('existing valid legacy ledger is migrated without granting a new reservation',t=>{
  const dir=temp(t),p=budget(dir),id=randomUUID(),file=join(dir,'api-budget-test.jsonl'),marker=file+'.initialized';
  assert.equal(reserveApiRequest(p,route,id,100).admitted,true);
  const bytes=readFileSync(file);
  unlinkSync(marker); // emulate old release, not an actual budget reset
  assert.equal(reserveApiRequest(p,route,id,100).reason,'duplicate-request');
  assert.ok(readFileSync(marker).length>0);assert.deepEqual(readFileSync(file),bytes);
  assert.equal(readApiBudget(p).requests,1);
});

test('budget checkpoint detects valid prefix truncation and a changed valid row',t=>{
  const dir=temp(t),p=budget(dir),file=join(dir,'api-budget-test.jsonl'),marker=file+'.initialized';
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).admitted,true);
  const prefix=readFileSync(file,'utf8');
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).admitted,true);
  const full=readFileSync(file,'utf8'),checkpoint=readFileSync(marker,'utf8');
  assert.equal(JSON.parse(checkpoint).count,2);
  writeFileSync(file,prefix);
  assert.throws(()=>readApiBudget(p),/prefix mismatch/);
  assert.throws(()=>reserveApiRequest(p,route,randomUUID(),100),/prefix mismatch/);
  const lines=full.trimEnd().split('\n'),row=JSON.parse(lines[1]);row.requestId=randomUUID();lines[1]=JSON.stringify(row);
  writeFileSync(file,lines.join('\n')+'\n');
  assert.throws(()=>readApiBudget(p),/prefix mismatch/);
  assert.throws(()=>reserveApiRequest(p,route,randomUUID(),100),/prefix mismatch/);
  assert.equal(readFileSync(marker,'utf8'),checkpoint);
  writeFileSync(file,full);assert.equal(readApiBudget(p).requests,2);
});
test('checkpoint migration and interrupted admission retain every valid reservation',t=>{
  const dir=temp(t),p=budget(dir),file=join(dir,'api-budget-test.jsonl'),marker=file+'.initialized',id=randomUUID();
  assert.equal(reserveApiRequest(p,route,id,100).admitted,true);
  const old=JSON.parse(readFileSync(marker,'utf8'));
  writeFileSync(marker,JSON.stringify({schemaVersion:1,policyHash:old.policyHash})+'\n');
  assert.equal(reserveApiRequest(p,route,id,100).reason,'duplicate-request');
  assert.equal(JSON.parse(readFileSync(marker,'utf8')).schemaVersion,2);
  const row=JSON.parse(readFileSync(file,'utf8').trimEnd().split('\n')[1]);row.requestId=randomUUID();
  appendFileSync(file,JSON.stringify(row)+'\n'); // valid fsynced-ledger-before-checkpoint crash shape
  assert.equal(readApiBudget(p).requests,2);
  assert.equal(reserveApiRequest(p,route,row.requestId,100).reason,'duplicate-request');
  assert.equal(JSON.parse(readFileSync(marker,'utf8')).count,2);
  assert.equal(reserveApiRequest(p,route,randomUUID(),100).reason,'budget-or-quota-exhausted');
});

test('accounting write collision fails closed and blocks subsequent budget admission',async t=>{
 const p=budget(temp(t)),r=registry(p);let calls=0;
 const transport=async()=>{calls++;const ledger=readFileSync(join(p.ledgerDir,'api-budget-test.jsonl'),'utf8').trim().split('\n');const id=JSON.parse(ledger.at(-1)).requestId;
 writeFileSync(join(p.ledgerDir,'api-budget-test-'+id+'.result.json'),'pre-existing receipt');
 return {status:200,value:answer(),wallMs:1};};
 const denied=await dispatchExternalAgent(r,{agentId:'cloud',task:'synthetic',timeoutMs:1000},{provider:transport});
 assert.equal(denied.status,'failed');assert.equal(denied.providerUsage.accountingRecorded,false);assert.equal(readApiBudget(p).blocked,true);
 const next=await dispatchExternalAgent(r,{agentId:'cloud',task:'synthetic',timeoutMs:1000},{provider:transport});assert.equal(next.apiAdmission.reason,'budget-blocked');assert.equal(calls,1);
});
test('cumulative SSE accounting cannot be overwritten by a lower usage counter',()=>{
 for(const [r,events] of [
  [{...route,stream:true},[{model:route.model,choices:[{index:0,delta:{content:'x'},finish_reason:'stop'}],usage:{prompt_tokens:7,completion_tokens:33}},{choices:[],usage:{completion_tokens:1}}]],
  [{provider:'gemini',model:'test',maxOutputTokens:32,stream:true},[{modelVersion:'test',candidates:[{index:0,content:{parts:[{text:'x'}]},finishReason:'STOP'}],usageMetadata:{candidatesTokenCount:33}},{candidates:[],usageMetadata:{candidatesTokenCount:1}}]],
  [{provider:'anthropic',model:'test',maxOutputTokens:32,stream:true},[{type:'message_start',message:{role:'assistant',model:'test',content:[],usage:{input_tokens:7,output_tokens:33}}},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:1}}]]
 ]){const stream=createProviderStream(r);assert.throws(()=>stream.push(Buffer.from(events.map(sse).join(''))),/Regressive cumulative usage/);}
});

test('HTTP 200 with a corrupt or truncated stream blocks a budget rather than hiding unknown accounting',async t=>{
 const server=createServer((req,res)=>{req.resume();res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"choices":[]}\n\n');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const api={provider:'local-compatible',model:'test',maxOutputTokens:32,port:server.address().port,stream:true};
 const p={...budget(temp(t)),cards:[{...card,provider:api.provider,model:api.model}],providerRequests:[{provider:api.provider,maxRequests:2}]};
 const r={schemaVersion:1,allowExport:true,agents:[{id:'local',kind:'custom',transport:'api',api}],apiBudget:p};
 const options={agentId:'local',task:'synthetic',timeoutMs:2000};
 const denied=await dispatchExternalAgent(r,options);
 assert.equal(denied.status,'failed');assert.equal(denied.httpStatus,200);assert.equal(denied.cleanup,'unconfirmed');assert.equal(readApiBudget(p).blocked,true);
 const next=await dispatchExternalAgent(r,options,{provider:async()=>{throw Error('must not dispatch');}});
 assert.equal(next.apiAdmission.reason,'budget-blocked');
});

test('stop marker appearing during checkpoint publication consumes reservation but grants no dispatch',t=>{
 const p=budget(temp(t)),rename=fs.renameSync;
 // The ledger canonicalizes its directory before writing the checkpoint.
 // macOS tmpdir may traverse /var -> /private/var.
 const checkpoint=join(fs.realpathSync(p.ledgerDir),'api-budget-test.jsonl.initialized');
 let stopped=false;
 fs.renameSync=(from,to)=>{
  rename(from,to);
  if(!stopped&&to===checkpoint){
   stopped=true;blockApiBudget(p);
  }
 };
 syncBuiltinESMExports();
 try{assert.deepEqual(reserveApiRequest(p,route,randomUUID(),100),{admitted:false,reason:'budget-blocked'});}
 finally{fs.renameSync=rename;syncBuiltinESMExports();}
 assert.equal(stopped,true);const r=readApiBudget(p);assert.equal(r.blocked,true);assert.equal(r.requests,1);
 assert.equal(reserveApiRequest(p,route,randomUUID(),100).reason,'budget-blocked');
});
