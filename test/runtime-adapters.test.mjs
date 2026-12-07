import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,existsSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {Consilium, RUNTIME_CAPABILITIES, resolveRuntime, isOllamaTextModel} from '../dist/index.js';
import {getRuntimeAdapter} from '../dist/infrastructure/runtime.js';
import {createRunController} from '../dist/infrastructure/opencode/controller.js';
import {createBenchmarkRunner} from '../dist/interfaces/cli/commands/eval.js';

async function server(t,respond){
  const calls=[];
  const s=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
    calls.push({path:req.url,method:req.method,body});
    if(req.url==='/api/version'){res.end(JSON.stringify({version:'test'}));return;}
    await respond(req,res,body);
  });
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
  t.after(()=>{s.closeAllConnections();s.close();});
  const cwd=mkdtempSync(join(tmpdir(),'ollama-runtime-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const config={runtime:'ollama-text',ollamaPort:s.address().port,cwd,localOnly:true,readOnly:true,autoDiscoverAgents:false,
    experts:[{name:'arch',model:'ollama/a:latest'},{name:'sec',model:'ollama/b:latest'}],chair:{agent:'general',model:'ollama/c:latest'},
    retry:{expertRetries:0,chairRetries:0,delay:0,exponentialBackoff:false,maxConcurrency:2},
    output:{file:false,progress:false,logLevel:'silent',format:'json'},artifacts:false,opencodePath:'never-spawn-this'};
  return {calls,config};
}
const success=(res,body,more={})=>res.end(JSON.stringify({model:body.model,response:'answer',done:true,prompt_eval_count:12,eval_count:3,...more}));
test('runtime capability contract is explicit and rejects unknown runtime',()=>{
  assert.equal(resolveRuntime(undefined),'opencode');
  assert.equal(RUNTIME_CAPABILITIES.opencode.worktree,true);
  assert.equal(RUNTIME_CAPABILITIES['ollama-text'].tools,false);
  assert.throws(()=>resolveRuntime('unknown'),/Unsupported runtime/);
  assert.equal(isOllamaTextModel('ollama/a:latest'),true);
  for(const id of ['ollama/a','ollama/a:cloud','ollama/a-cloud:latest','ollama/a:latest#high','openai/a:latest'])assert.equal(isOllamaTextModel(id),false);
});
test('direct text runtime uses loopback only, shared council phases and provenance, no OpenCode overlay',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  const result=await new Consilium(config).run('Review supplied evidence');
  assert.equal(result.success,true);
  assert.equal(result.metadata.runtime,'ollama-text');
  assert.equal(result.metadata.modelAttempts.length,3);
  assert.ok(result.metadata.modelAttempts.every(a=>a.runtime==='ollama-text'&&a.requestedModel===a.observedModels[0]&&a.usage.cost===undefined));
  assert.equal(result.usage.inputTokens,36);
  assert.equal(result.usage.outputTokens,9);
  assert.equal(result.usage.cost,undefined);
  assert.equal(calls.filter(c=>c.path==='/api/version').length,1);
  assert.equal(calls.filter(c=>c.path==='/api/generate').length,3);
  assert.ok(calls.filter(c=>c.body).every(c=>Object.keys(c.body).sort().join(',')==='model,prompt,stream'&&c.body.stream===false));
  assert.equal(existsSync(join(config.cwd,'.opencode')),false);
  assert.equal(existsSync(join(config.cwd,'.consilium','reliability.json')),false);
  assert.equal(result.metadata.costTelemetry,'missing');
});
test('direct runtime preflight rejects unsupported options before HTTP',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  for(const override of [{localOnly:false},{readOnly:false},{isolate:true},{session:'x'},{autoApprove:true},{autoDiscoverAgents:true},{opencodeArgs:['--auto']},{maxCost:1},{budgetPolicy:{limitMicros:1,estimates:{expert:0}}},{chair:{agent:'general',model:'ollama/a:cloud'}},{ollamaPort:0}]){
    await assert.rejects(()=>new Consilium({...config,...override}).run('test'),/ollama-text|ollamaPort/);
  }
  assert.equal(calls.length,0);
  assert.throws(()=>createBenchmarkRunner(config),/requires OpenCode/);
});
test('direct runtime fallback is shared and model mismatch is not successful',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>{
    if(body.model==='a:latest'){res.statusCode=404;res.end(JSON.stringify({error:'not found'}));return;}
    if(body.model==='b:latest'){success(res,body,{model:'other:latest'});return;}
    success(res,body);
  });
  const result=await new Consilium({...config,fallbackModels:['ollama/backup:latest']}).run('review');
  assert.equal(result.experts[0].model,'ollama/backup:latest');
  assert.equal(result.experts[0].success,true);
  assert.equal(result.experts[1].success,false);
  assert.equal(result.experts[1].errorCode,'PARSE_ERROR');
  assert.ok(result.metadata.modelAttempts.some(a=>a.errorCode==='MODEL_UNAVAILABLE'));
  assert.ok(result.metadata.modelAttempts.some(a=>a.observedModels?.includes('ollama/other:latest')));
  assert.ok(calls.some(c=>c.body?.model==='backup:latest'));
});
test('direct runtime rejects redirect, malformed response, incomplete generation and oversized body',async t=>{
  let mode='redirect';
  const {config}=await server(t,(_req,res,body)=>{
    if(mode==='redirect'){res.statusCode=302;res.setHeader('location','http://192.0.2.1/');res.end('{}');}
    else if(mode==='malformed')res.end('bad json');
    else if(mode==='incomplete')success(res,body,{done:false});
    else res.end('x'.repeat(1024*1024+1));
  });
  const adapter=getRuntimeAdapter(config);
  for(const m of ['redirect','malformed','incomplete','oversized']){
    mode=m;
    const r=await adapter.invoke({config,agentName:'arch',model:'ollama/a:latest',prompt:'test',timeoutMs:1000,attempt:0,controller:createRunController()});
    assert.equal(r.success,false,m);
  }
});
test('direct runtime timeout and cancellation stop the client request',async t=>{
  const {config}=await server(t,()=>{});
  const adapter=getRuntimeAdapter(config);
  const call=(controller,timeoutMs)=>adapter.invoke({config,agentName:'arch',model:'ollama/a:latest',prompt:'test',timeoutMs,attempt:0,controller});
  assert.equal((await call(createRunController(),50)).errorCode,'TIMEOUT');
  const controller=createRunController();
  const running=call(controller,2000);
  setTimeout(()=>controller.cancel(),50);
  assert.equal((await running).errorCode,'CANCELLED');
});

test('direct runtime honors total run deadline; no chair request after expiry',async t=>{
  const {config,calls}=await server(t,()=>{});
  const result=await new Consilium(config).run('review',{runDeadlineMs:300});
  assert.equal(result.success,false);
  assert.equal(result.metadata.runDeadline.hit,true);
  assert.equal(result.metadata.runtime,'ollama-text');
  assert.ok(calls.every(c=>c.body?.model!=='c:latest'));
});
test('CLI imports a declared incomplete GitLab patch with direct runtime and fails closed at policy gate',async t=>{
  const block='\x60\x60\x60json\n'+JSON.stringify({findings:[],rejected:[]})+'\n\x60\x60\x60';
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body,{response:block}));
  const patch='diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n';
  const manifest={schemaVersion:1,source:'gitlab',repository:'owner/repo',number:1,baseSha:'a'.repeat(40),headSha:'b'.repeat(40),patchFile:'patch.diff',patchSha256:createHash('sha256').update(patch).digest('hex'),complete:false};
  const conf=join(config.cwd,'runtime.json'),review=join(config.cwd,'review.json');
  writeFileSync(conf,JSON.stringify({...config,findings:true}));
  writeFileSync(review,JSON.stringify(manifest));writeFileSync(join(config.cwd,'patch.diff'),patch);
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const result=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'--config',conf,'--changeset-file',review,'--fail-on','high','--format','json','--silent'],{cwd:config.cwd,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  assert.equal(result.code,3,result.stderr+' '+result.stdout);
  const json=JSON.parse(result.stdout);
  assert.equal(json.metadata.runtime,'ollama-text');
  assert.equal(json.metadata.changeSet.source,'gitlab');
  assert.equal(json.metadata.changeSet.complete,false);
  assert.equal(json.metadata.policyGate.state,'inconclusive');
  assert.ok(json.metadata.policyGate.reasons.some(r=>r.kind==='diff_truncated'));
  assert.ok(calls.filter(c=>c.body).some(c=>c.body.prompt.includes('Review only the supplied change set')));
});

test('LM Studio compatible runtime uses shared topology and exact model identity',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>{
    if(!body){res.end(JSON.stringify({data:[{id:'publisher/model'}]}));return;}
    res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'review',tool_calls:[]}}],usage:{prompt_tokens:7,completion_tokens:3}}));
  });
  const lm={...config,runtime:'lmstudio-text',lmstudioPort:config.ollamaPort,experts:[{name:'arch',model:'lmstudio/publisher/model'},{name:'sec',model:'lmstudio/publisher/model'}],chair:{agent:'general',model:'lmstudio/publisher/model'}};
  const r=await new Consilium(lm).run('review');
  assert.equal(r.success,true);
  assert.equal(r.metadata.runtime,'lmstudio-text');
  assert.equal(r.usage.inputTokens,21);
  assert.equal(r.usage.outputTokens,9);
  assert.equal(r.usage.cost,undefined);
  assert.equal(calls[0].path,'/v1/models');
  assert.equal(calls.filter(c=>c.path==='/v1/chat/completions').length,3);
  assert.ok(calls.filter(c=>c.body).every(c=>c.body.model==='publisher/model'&&c.body.stream===false&&c.body.tools===undefined&&c.body.messages.length===2));
  assert.ok(r.metadata.modelAttempts.every(a=>a.runtime==='lmstudio-text'&&a.observedModels[0]===a.requestedModel));
  await assert.rejects(()=>new Consilium({...lm,maxCost:0}).run('review'),/monetary budget/);
  await assert.rejects(()=>new Consilium({...lm,experts:config.experts}).run('review'),/compatible model IDs/);
});
test('LM Studio compatible response rejects mismatched identity, tool calls and truncation',async t=>{
  let mode='mismatch';
  const {config}=await server(t,(_req,res,body)=>{
    res.end(JSON.stringify({model:mode==='mismatch'?'different':body.model,choices:[{finish_reason:mode==='length'?'length':'stop',message:{role:'assistant',content:'review',...(mode==='tool'?{tool_calls:[{id:'call'}]}:{})}}]}));
  });
  const lm={...config,runtime:'lmstudio-text',lmstudioPort:config.ollamaPort,experts:[{name:'arch',model:'lmstudio/model'}],chair:{agent:'general',model:'lmstudio/model'}};
  for(const m of ['mismatch','tool','length']){
    mode=m;
    const r=await getRuntimeAdapter(lm).invoke({config:lm,agentName:'arch',model:'lmstudio/model',prompt:'test',timeoutMs:1000,attempt:0,controller:createRunController()});
    assert.equal(r.success,false,m);assert.equal(r.errorCode,'PARSE_ERROR');
  }
});
