import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PROVIDERS,parseProviderRoute,listProviderCapabilities,buildProviderInference,parseProviderInference,inspectProvider,providerRequest,dispatchExternalAgent,dispatchExternalBatch,parseExternalRegistry,externalAliasKey,externalRouteKey,executeLocalProviderOperation,parseLocalProviderOperation,parseNativeLocalCatalog,deployModel} from '../dist/index.js';
const cloud=(provider,model='test-model')=>({provider,model,maxOutputTokens:32});
const response=(model='test-model',text='four')=>({model,choices:[{finish_reason:'stop',message:{role:'assistant',content:text}}],usage:{prompt_tokens:7,completion_tokens:2}});
const reply=(value,status=200)=>({status,value,wallMs:100});
const agent=(id,api)=>({id,kind:'custom',transport:'api',api});
const registry=agents=>({schemaVersion:1,allowExport:true,agents});
function temp(t){const d=mkdtempSync(join(tmpdir(),'consilium-provider-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
test('direct API routes pin origins and credential names, reject arbitrary hosts, and build protocol-specific requests',()=>{
  assert.equal(listProviderCapabilities().length,15);
  assert.ok(Object.isFrozen(PROVIDERS)&&Object.isFrozen(PROVIDERS.openai));
  for(const [id,p] of Object.entries(PROVIDERS)){
    const route={...cloud(id),...(p.host==='127.0.0.1'?{port:1234}:{})};
    const request=buildProviderInference(route,'synthetic');
    assert.equal(request.provider,id);
    assert.ok(!JSON.stringify(request).includes('api_key'));
    if(p.protocol==='gemini')assert.equal(request.body.generationConfig.maxOutputTokens,32);
    else if(p.protocol==='anthropic')assert.equal(request.body.max_tokens,32);
    else assert.equal(request.body[p.protocol==='openai'?'max_completion_tokens':'max_tokens'],32);
  }
  for(const v of [{...cloud('openai'),port:1234},{...cloud('openai'),url:'https://example.com'},{...cloud('gemini'),model:'../invalid'},{...cloud('vllm')},{...cloud('openai'),maxOutputTokens:9000}])assert.throws(()=>parseProviderRoute(v));
  assert.equal(parseExternalRegistry(registry([agent('a',cloud('openai'))])).agents[0].executable,'');
  assert.throws(()=>parseExternalRegistry(registry([{...agent('a',cloud('openai')),executable:'C:\\bad.exe'}])));
});
test('all three API protocols reject wrong identity, incomplete answers and tool calls',()=>{
  assert.deepEqual(parseProviderInference(cloud('openai'),response()),{text:'four',reportedModel:'test-model',inputTokens:7,outputTokens:2,reportedCost:null});
  const native={model:'test-model',stop_reason:'end_turn',content:[{type:'text',text:'four'}],usage:{input_tokens:7,output_tokens:2}};
  assert.equal(parseProviderInference(cloud('anthropic'),native).outputTokens,2);
  const gem={modelVersion:'test-model',candidates:[{finishReason:'STOP',content:{parts:[{text:'four'}]}}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2}};
  assert.equal(parseProviderInference(cloud('gemini'),gem).text,'four');
  assert.throws(()=>parseProviderInference(cloud('gemini'),{...gem,modelVersion:'other'}),/identity/);
  assert.equal(parseProviderInference({...cloud('gemini'),expectedReportedModel:'other'},{...gem,modelVersion:'other'}).reportedModel,'other');
  assert.throws(()=>parseProviderInference(cloud('anthropic'),{...native,stop_reason:'tool_use'}));
  const tools=response();tools.choices[0].message.tool_calls=[{id:'tool'}];assert.throws(()=>parseProviderInference(cloud('openai'),tools));
  const truncated=response();truncated.choices[0].finish_reason='length';assert.throws(()=>parseProviderInference(cloud('openai'),truncated));
});
test('provider catalog distinguishes authentication, pagination and model advertisement',async()=>{
  let calls=0;
  const transport=async()=>{calls++;return reply({data:[{id:'other'}],has_more:true});};
  const preview=await inspectProvider(cloud('anthropic'),{dryRun:true},transport);assert.equal(preview.network,false);assert.equal(calls,0);
  const paged=await inspectProvider(cloud('anthropic'),{},transport);assert.equal(paged.modelAdvertised,null);assert.equal(paged.truncated,true);assert.equal(paged.inference,'unverified');
  const denied=await inspectProvider(cloud('openai'),{},async()=>reply(null,401));assert.equal(denied.status,'auth-or-access-denied');
  const gem=await inspectProvider(cloud('gemini'),{},async()=>reply({models:[{name:'models/test-model',supportedGenerationMethods:['generateContent']},{name:'models/embedding',supportedGenerationMethods:['embedContent']}]}));
  assert.deepEqual(gem.models,['test-model']);
});
test('API dispatch requires explicit export, preserves usage and stops queued calls on uncertain cleanup',async()=>{
  const a=agent('a',cloud('openai')),b=agent('b',cloud('anthropic'));
  const r=registry([a,b]);let calls=0;
  const transport=async(spec)=>{calls++;assert.ok(!JSON.stringify(spec).includes('requestId'));return reply(response());};
  await assert.rejects(()=>dispatchExternalAgent({...r,allowExport:false},{agentId:'a',task:'synthetic',timeoutMs:1000},{provider:transport}),/export consent/);
  assert.equal(calls,0);
  const done=await dispatchExternalAgent(r,{agentId:'a',task:'synthetic',timeoutMs:1000},{provider:transport});
  assert.equal(done.status,'completed');assert.equal(done.cleanup,'remote-terminal');assert.equal(done.providerUsage.outputTokens,2);assert.equal(done.providerUsage.reportedCost,null);
  assert.equal(externalAliasKey(parseExternalRegistry(r).agents[0]),externalAliasKey(parseExternalRegistry(registry([agent('same',cloud('openai'))])).agents[0]));
  assert.notEqual(externalRouteKey(parseExternalRegistry(r).agents[0]),externalRouteKey(parseExternalRegistry(registry([agent('same',{...cloud('openai'),maxOutputTokens:64})])).agents[0]));
  calls=0;
  const batch=await dispatchExternalBatch(r,{agentIds:['a','b'],task:'synthetic',timeoutMs:2000,concurrency:1},{provider:async()=>{calls++;return {...reply(null,429),retryAfterSeconds:8};}});
  assert.equal(calls,1);assert.equal(batch.results[0].receipt.httpStatus,429);assert.equal(batch.results[0].receipt.retryAfterSeconds,8);assert.equal(batch.results[1].skipped,'uncertain-cleanup');
});
test('real loopback HTTP transport does not follow redirects or pass cloud keys to local server',async t=>{
  const calls=[];let redirect=false;
  const previous=process.env.CONSILIUM_LOCAL_API_TOKEN,cloudKey=process.env.OPENAI_API_KEY;
  process.env.CONSILIUM_LOCAL_API_TOKEN='synthetic-local-key';process.env.OPENAI_API_KEY='synthetic-cloud-key';
  t.after(()=>{if(previous===undefined)delete process.env.CONSILIUM_LOCAL_API_TOKEN;else process.env.CONSILIUM_LOCAL_API_TOKEN=previous;if(cloudKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=cloudKey;});
  const server=createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;calls.push({path:req.url,auth:req.headers.authorization,body:raw?JSON.parse(raw):null});
    if(req.url==='/v1/models'&&!redirect)return res.end(JSON.stringify({data:[{id:'test-model'}]}));
    if(req.url==='/v1/chat/completions')return res.end(JSON.stringify(response()));
    res.writeHead(302,{location:'https://example.com'});res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const route={...cloud('local-compatible'),port:server.address().port};
  assert.equal((await inspectProvider(route)).modelAdvertised,true);
  const result=await dispatchExternalAgent(registry([agent('a',route)]),{agentId:'a',task:'synthetic',timeoutMs:2000});
  assert.equal(result.status,'completed');assert.equal(result.text,'four');
  assert.equal(calls.length,2);assert.ok(calls.every(c=>c.auth==='Bearer synthetic-local-key'));
  redirect=true;assert.equal((await inspectProvider(route)).status,'unavailable');assert.equal(calls.length,3);
  await assert.rejects(()=>providerRequest({provider:'local-compatible',port:route.port,path:'/other'},1000),/invalid-path/);
});
const localOp=(dir,provider='lmstudio',action='load')=>({...cloud(provider),port:1234,action,allowMutation:true,timeoutMs:5000,leaseDir:dir,deviceId:'dev-test',gpuIndex:0,need:{vramMiB:0,ramMiB:1},reserve:{vramMiB:0,ramMiB:0}});
test('LM Studio load/unload verifies specific instance and download job; uncertain state retains lease',async t=>{
  const dir=temp(t),op=localOp(dir),calls=[];let installed=true,instances=[];
  const transport=async({path,body})=>{calls.push({path,body});
    if(path==='/api/v1/models')return reply({models:installed?[{key:op.model,loaded_instances:instances.map(id=>({id}))}]:[]});
    if(path.endsWith('/load')){instances=['instance-a'];return reply({status:'loaded',instance_id:'instance-a'});}
    if(path.endsWith('/unload')){instances=instances.filter(i=>i!==body.instance_id);return reply({instance_id:body.instance_id});}
    if(path.endsWith('/download'))return reply({status:'downloading',job_id:'job_1'});
    if(path.endsWith('/job_1')){installed=true;return reply({status:'completed',job_id:'job_1'});}
    throw Error('unexpected');
  };
  assert.equal((await executeLocalProviderOperation({...op,contextLength:4096},{dryRun:true},transport)).execution,false);assert.equal(calls.length,0);
  assert.equal((await executeLocalProviderOperation({...op,contextLength:4096},{},transport)).status,'completed');
  assert.deepEqual(calls[1].body,{model:op.model,context_length:4096});
  instances.push('instance-b');
  assert.equal((await executeLocalProviderOperation({...op,action:'unload'},{},transport)).status,'instance-selection-required');
  assert.equal((await executeLocalProviderOperation({...op,action:'unload',instanceId:'instance-a'},{},transport)).status,'completed');
  assert.deepEqual(instances,['instance-b']);
  installed=false;instances=[];
  const downloaded=await executeLocalProviderOperation({...op,action:'pull',allowDownload:true},{},transport);
  assert.equal(downloaded.status,'completed');assert.equal(downloaded.jobId,'job_1');
  const lost=await executeLocalProviderOperation(op,{},async spec=>spec.path==='/api/v1/models'?transport(spec):reply({status:'loaded',instance_id:'unconfirmed'}));
  assert.equal(lost.leaseStatus,'retained');assert.equal(readdirSync(dir).filter(f=>f.endsWith('.lease')).length,1);
});
test('llama.cpp router lifecycle, vLLM benchmark and unsupported management are explicit',async t=>{
  const dir=temp(t),op=localOp(dir,'llamacpp');let state='unloaded';
  const transport=async({path})=>{if(path==='/models')return reply({data:[{id:op.model,status:{value:state}}]});if(path==='/models/load')state='loaded';else if(path==='/models/unload')state='unloaded';else throw Error('unexpected');return reply({success:true});};
  assert.equal((await executeLocalProviderOperation(op,{},transport)).status,'completed');
  assert.equal((await executeLocalProviderOperation({...op,action:'unload'},{},transport)).status,'completed');
  assert.throws(()=>parseNativeLocalCatalog('llamacpp',{data:[{id:'x'}]}),/Router mode/);
  assert.throws(()=>parseLocalProviderOperation(localOp(dir,'vllm')),/no supported weight lifecycle/);
  const benchmark=await executeLocalProviderOperation(localOp(dir,'vllm','benchmark'),{},async()=>reply(response()));
  assert.equal(benchmark.metrics.endToEndTokensPerSecond,20);assert.equal(benchmark.metrics.ttftMs,null);assert.equal(benchmark.metrics.exactMatch,true);
  assert.equal(benchmark.leaseStatus,'released');
});

test('provider price-card arithmetic is explicit, rounded and not reported cost',async()=>{
  const {estimateProviderPrice}=await import('../dist/index.js');
  const input={provider:'openai',model:'test-model',inputTokens:1234,outputTokens:100,inputMicrousdPerMillion:2000000,outputMicrousdPerMillion:8000000,priceAsOf:'2026-12-01'};
  const r=estimateProviderPrice(input);
  assert.equal(r.estimatedMicrousd,'3268');assert.equal(r.estimatedUsd,0.003268);assert.equal(r.reportedCost,null);
  assert.throws(()=>estimateProviderPrice({...input,priceAsOf:'2026-02-31'}));
  assert.throws(()=>estimateProviderPrice({...input,inputTokens:null}));
});

test('provider inspection and quota never dispatch pre-cancelled work or accept late metadata',async()=>{
 const {inspectProviderQuota}=await import('../dist/index.js');
 for(const invoke of [
  (signal,transport)=>inspectProvider(cloud('openai'),{signal},transport),
  (signal,transport)=>inspectProviderQuota({provider:'openrouter'},{signal},transport)
 ]){
  let calls=0;const cancelled=new AbortController();cancelled.abort();
  assert.equal((await invoke(cancelled.signal,async()=>{calls++;return reply({data:[]});})).status,'cancelled');assert.equal(calls,0);
  const late=new AbortController();const r=await invoke(late.signal,async()=>{calls++;late.abort();return reply({data:[]});});
  assert.equal(r.status,'cancelled');assert.equal(calls,1);
 }
});
test('malformed provider HTTP 200 is an invalid uncertain dispatch, never a completed answer',async()=>{
 const {invokeProviderPacket}=await import('../dist/infrastructure/provider-api.js');
 const p={requestId:'request',packetId:'packet',agentId:'agent',task:'synthetic'};
 const r=await invokeProviderPacket(cloud('openai'),p,new AbortController().signal,1000,async()=>reply({model:'test-model',choices:[],usage:{prompt_tokens:7,completion_tokens:2}}));
 assert.equal(r.status,'invalid-result');assert.equal(r.cleanup,'unconfirmed');assert.equal(r.providerUsage.inputTokens,7);assert.equal(r.raw,undefined);
});

test('loopback provider transport rejects ambiguous JSON and SSE, without external network access',async t=>{
 let mode='json';
 const server=createServer(async(req,res)=>{
  req.resume();
  if(mode==='json'){
   res.setHeader('content-type','application/json');
   res.end('{"model":"test-model","choices":[],"choic\\u0065s":[{"finish_reason":"stop","message":{"role":"assistant","content":"four"}}]}');
  }else{
   res.setHeader('content-type','text/event-stream');
   res.end('data: {"model":"test-model","choices":[{"index":0,"delta":{"tool_calls":[{"id":"hidden"}],"tool_calls":null,"content":"four"},"finish_reason":null}]}\n\n'+
    'data: {"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const route={...cloud('local-compatible'),port:server.address().port};
 const {buildProviderInference}=await import('../dist/infrastructure/provider-api.js');
 await assert.rejects(()=>providerRequest(buildProviderInference(route,'synthetic'),2000),/invalid-json/);
 mode='sse';
 await assert.rejects(()=>providerRequest(buildProviderInference({...route,stream:true},'synthetic'),2000),/invalid-response/);
});
