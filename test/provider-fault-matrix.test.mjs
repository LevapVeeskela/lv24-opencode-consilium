import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {PROVIDERS} from '../dist/domain/models/providers.js';
import {invokeProviderPacket,buildProviderInference,providerRequest} from '../dist/infrastructure/provider-api.js';
const packet={requestId:'synthetic-request',packetId:'synthetic-packet',agentId:'synthetic-agent',task:'Synthetic fixture'};
const answer=(protocol,model)=>protocol==='anthropic'?{model,stop_reason:'end_turn',content:[{type:'text',text:'four'}],usage:{input_tokens:7,output_tokens:2}}:protocol==='gemini'?{modelVersion:model,candidates:[{finishReason:'STOP',content:{parts:[{text:'four'}]}}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:2}}:{model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'four'}}],usage:{prompt_tokens:7,completion_tokens:2}};
for(const [provider,p] of Object.entries(PROVIDERS)){
 test(provider+' offline protocol fault matrix',async()=>{
  const route={provider,model:'fixture-model',maxOutputTokens:32,...(p.host==='127.0.0.1'?{port:12345}:{})};
  const valid=answer(p.protocol,route.model);
  const matrix=[
   ['valid',200,valid,'completed','remote-terminal'],
   ['wrong identity',200,answer(p.protocol,'wrong'),'invalid-result','unconfirmed'],
   ['empty',200,{},'invalid-result','unconfirmed'],
   ['unauthorized',401,null,'failed','unconfirmed'],
   ['forbidden',403,null,'failed','unconfirmed'],
   ['rate limited',429,null,'failed','unconfirmed'],
   ['server error',503,null,'failed','unconfirmed'],
   ['redirect',302,null,'failed','unconfirmed']
  ];
  let calls=0;
  for(const [name,status,value,expected,cleanup] of matrix){
   const result=await invokeProviderPacket(route,packet,new AbortController().signal,2000,async spec=>{
    calls++;assert.equal(spec.provider,provider);assert.equal(spec.port,route.port);
    assert.equal(spec.path,buildProviderInference(route,packet.task).path);
    assert.ok(!JSON.stringify(spec.body).includes('synthetic-request'));
    return {status,value,wallMs:1,...(status===429?{retryAfterSeconds:7}:{})};
   });
   assert.equal(result.status,expected,name);assert.equal(result.cleanup,cleanup,name);
   if(expected==='completed')assert.equal(JSON.parse(result.raw).text,'four');else assert.equal(result.raw,undefined);
   if(status===429)assert.equal(result.retryAfterSeconds,7);
  }
  const ctl=new AbortController();ctl.abort();
  const refused=await invokeProviderPacket(route,packet,ctl.signal,1000,async()=>{calls++;throw Error('must not dispatch');});
  assert.equal(refused.cleanup,'not-started');assert.equal(calls,matrix.length);
  const late=new AbortController();
  const cancelled=await invokeProviderPacket(route,packet,late.signal,1000,async()=>{late.abort();return {status:200,value:valid,wallMs:1};});
  assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.raw,undefined);
  const timeout=await invokeProviderPacket(route,packet,new AbortController().signal,1000,async()=>{throw Error('timeout');});
  assert.equal(timeout.status,'timeout');assert.equal(timeout.cleanup,'unconfirmed');
 });
}
test('real loopback HTTP deadline, cancellation, limits and strict stream media type',async t=>{
 let mode='hang',seen=0;
 const server=createServer((req,res)=>{
  req.resume();seen++;
  if(mode==='hang')return;
  if(mode==='wrong-media'){res.writeHead(200,{'content-type':'text/event-stream-invalid'});res.end('');return;}
  if(mode==='invalid-utf8'){res.writeHead(200,{'content-type':'application/json'});res.end(Buffer.from([0xff]));return;}
  if(mode==='oversize'){res.writeHead(200,{'content-type':'application/json'});res.end(Buffer.alloc(2*1024*1024+1,65));return;}
  if(mode==='truncated'){res.writeHead(200,{'content-type':'application/json','content-length':'10000'});res.write('{"partial":');setTimeout(()=>res.destroy(),10);return;}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const route={provider:'local-compatible',model:'fixture-model',port:server.address().port,maxOutputTokens:32},spec=buildProviderInference(route,'synthetic');
 const before=performance.now();await assert.rejects(providerRequest(spec,100),/timeout/);assert.ok(performance.now()-before<3000);
 const ctl=new AbortController(),pending=assert.rejects(providerRequest(spec,2000,ctl.signal),/cancelled/);
 for(let i=0;i<100&&seen<2;i++)await delay(5);assert.equal(seen,2);ctl.abort();await pending;
 mode='wrong-media';await assert.rejects(providerRequest(buildProviderInference({...route,stream:true},'synthetic'),2000),/invalid-stream-content-type/);
 mode='invalid-utf8';await assert.rejects(providerRequest(spec,2000),/invalid-json/);
 mode='oversize';await assert.rejects(providerRequest(spec,2000),/invalid-response/);
 mode='truncated';await assert.rejects(providerRequest(spec,2000),/interrupted|response-error/);
 assert.equal(seen,6);
});
