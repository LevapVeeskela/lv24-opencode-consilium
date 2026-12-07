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
import {loadConfig} from '../dist/config.js';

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
  return {calls,config,close:()=>new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()))};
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

test('mixed-text routes experts, debate and chair by exact model ID to both backends',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const lm=await server(t,(_req,res,body)=>{
    if(!body){res.end(JSON.stringify({data:[{id:'reviewer'}]}));return;}
    res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'review'}}],usage:{prompt_tokens:7,completion_tokens:3}}));
  });
  const config={...oll.config,runtime:'mixed-text',lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'},{name:'sec',model:'lmstudio/reviewer'}],chair:{agent:'general',model:'lmstudio/reviewer'}};
  const r=await new Consilium(config).run('synthetic review',{rounds:2});
  assert.equal(r.success,true);
  assert.equal(r.metadata.runtime,'mixed-text');
  assert.equal(r.metadata.costTelemetry,'missing');
  assert.equal(r.usage.cost,undefined);
  assert.equal(oll.calls.filter(c=>c.path==='/api/version').length,1);
  assert.equal(lm.calls.filter(c=>c.path==='/v1/models').length,1);
  assert.ok(oll.calls.filter(c=>c.body).every(c=>c.body.model==='a:latest'));
  assert.ok(lm.calls.filter(c=>c.body).every(c=>c.body.model==='reviewer'));
  assert.ok(r.metadata.modelAttempts.some(a=>a.phase==='debate'));
  assert.ok(r.metadata.modelAttempts.some(a=>a.phase==='chair'&&a.runtime==='lmstudio-text'));
  assert.ok(r.metadata.modelAttempts.every(a=>a.runtime===(a.requestedModel.startsWith('ollama/')?'ollama-text':'lmstudio-text')&&a.requestedModel===a.observedModels[0]));
  assert.equal(existsSync(join(config.cwd,'.opencode')),false);
});

test('mixed-text fallback changes backend only on eligible failure, records both attempts',async t=>{
  const oll=await server(t,(_req,res,body)=>{
    if(body.model==='missing:latest'){res.statusCode=404;res.end('{}');return;}
    success(res,body);
  });
  const lm=await server(t,(_req,res,body)=>{
    if(!body){res.end(JSON.stringify({data:[]}));return;}
    res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'review'}}]}));
  });
  const config={...oll.config,runtime:'mixed-text',lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/missing:latest'}],chair:{agent:'general',model:'ollama/c:latest'},fallbackModels:['lmstudio/backup']};
  const r=await new Consilium(config).run('synthetic review');
  assert.equal(r.success,true);
  assert.equal(r.experts[0].model,'lmstudio/backup');
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.phase==='expert').map(a=>[a.runtime,a.requestedModel,a.success,a.errorCode]),[
    ['ollama-text','ollama/missing:latest',false,'MODEL_UNAVAILABLE'],
    ['lmstudio-text','lmstudio/backup',true,undefined]
  ]);
  assert.equal(lm.calls.filter(c=>c.path==='/v1/chat/completions').length,1);
  assert.equal(r.usage.cost,undefined);
});

test('mixed-text validates every role and fallback before network, forbids unsafe configuration',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  const mixed={...config,runtime:'mixed-text'};
  for(const override of [{localOnly:false},{readOnly:false},{autoDiscoverAgents:true},{isolate:true},{session:'x'},{maxCost:0},{fallbackModels:['openai/cloud']},{experts:[{name:'arch'}]},{chair:{agent:'general',model:'ollama/a:cloud'}},{lmstudioPort:0,fallbackModels:['lmstudio/backup']}])
    await assert.rejects(()=>new Consilium({...mixed,...override}).run('synthetic review'),/mixed-text|lmstudioPort|monetary budget/);
  assert.equal(calls.length,0);
  assert.throws(()=>createBenchmarkRunner(mixed),/requires OpenCode/);
});

test('mixed-text CLI accepts explicit trusted configuration and emits actual backend provenance',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const lm=await server(t,(_req,res,body)=>{
    if(!body){res.end(JSON.stringify({data:[]}));return;}
    res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'review'}}]}));
  });
  const conf=join(oll.config.cwd,'mixed.json');
  writeFileSync(conf,JSON.stringify({...oll.config,runtime:'mixed-text',lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'}],chair:{agent:'general',model:'lmstudio/chair'}}));
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const result=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'--config',conf,'--format','json','--silent','synthetic task'],{cwd:oll.config.cwd,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  assert.equal(result.code,0,result.stderr+' '+result.stdout);
  const json=JSON.parse(result.stdout);
  assert.equal(json.metadata.runtime,'mixed-text');
  assert.deepEqual(json.metadata.modelAttempts.map(a=>[a.phase,a.runtime]),[['expert','ollama-text'],['chair','lmstudio-text']]);
});
test('mixed-text refuses inference when a configured backend fails protocol preflight',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const lm=await server(t,(_req,res)=>{res.statusCode=401;res.end('{}');});
  const config={...oll.config,runtime:'mixed-text',lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'}],chair:{agent:'general',model:'lmstudio/chair'}};
  await assert.rejects(()=>new Consilium(config).run('synthetic review'),/Configured loopback API unavailable: mixed-text/);
  assert.ok(oll.calls.every(c=>c.body===undefined));
  assert.ok(lm.calls.every(c=>c.body===undefined));
});

test('mixed-text routes skeptic, judge and bounded revision without weakening review policy',async t=>{
  const block=payload=>'\x60\x60\x60json\n'+JSON.stringify(payload)+'\n\x60\x60\x60';
  const claim={claim:'does not filter by owner',severity:'high',category:'security',evidence:'changed lookup'};
  const reply=(model,prompt)=>{
    if(prompt.startsWith('You are a skeptical code reviewer')||prompt.startsWith('You are an independent final-review judge')){
      const data=JSON.parse(prompt.slice(prompt.indexOf('\n\n')+2));
      const skeptic=prompt.startsWith('You are a skeptical');
      return block({assessments:data.claims.map(c=>({claimId:c.claimId,verdict:skeptic?'supported':data.chair.includes('REVISED_MARKER')?'adequate':'needs-revision',reason:'synthetic evidence',assertionIds:[c.assertions[0].id]}))});
    }
    if(model==='chair'){
      const revised=prompt.includes('Revise the prior answer');
      return (revised?'REVISED_MARKER\n':'')+block({findings:revised?[claim]:[],rejected:[]});
    }
    return block({findings:[claim],rejected:[]});
  };
  const oll=await server(t,(_req,res,body)=>success(res,body,{response:reply(body.model,body.prompt.slice(body.prompt.indexOf('\n\n')+2))}));
  const lm=await server(t,(_req,res,body)=>{
    if(!body){res.end(JSON.stringify({data:[]}));return;}
    res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:reply(body.model,body.messages[1].content)}}]}));
  });
  const config={...oll.config,runtime:'mixed-text',lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'},{name:'sec',model:'lmstudio/expert'}],chair:{agent:'general',model:'lmstudio/chair'},findings:true,revisionRounds:1};
  const r=await new Consilium(config).run('review changed lookup',{skepticModel:'ollama/skeptic:latest',judgeModel:'lmstudio/judge'});
  assert.equal(r.success,true);
  assert.equal(r.metadata.revision.selectedRound,1);
  assert.equal(r.metadata.judge.recommendation,'accept');
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>['skeptic','judge','revision'].includes(a.phase)).map(a=>[a.phase,a.runtime]),[['skeptic','ollama-text'],['judge','lmstudio-text'],['revision','lmstudio-text'],['judge','lmstudio-text']]);
});

async function unusedLoopbackPort(){
  const s=createServer();
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
  const port=s.address().port;
  await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()));
  return port;
}
const compatible=(res,body)=>res.end(JSON.stringify({model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'review'}}]}));
test('mixed-text opt-in failover skips refused backend and records skipped dispatches',async t=>{
  const lm=await server(t,(_req,res,body)=>body?compatible(res,body):res.end(JSON.stringify({data:[]})));
  const config={...lm.config,runtime:'mixed-text',ollamaPort:await unusedLoopbackPort(),lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'}],chair:{agent:'general',model:'lmstudio/chair'},fallbackModels:['ollama/b:latest','lmstudio/backup']};
  await assert.rejects(()=>new Consilium(config).run('review'),/Configured loopback API unavailable/);
  const r=await new Consilium({...config,localRuntimeFailover:true}).run('review');
  assert.equal(r.success,true);
  const attempts=r.metadata.modelAttempts.filter(a=>a.phase==='expert');
  assert.deepEqual(attempts.map(a=>[a.runtime,a.errorCode,a.dispatchSkipped]),[['ollama-text','RUNTIME_UNAVAILABLE',true],['ollama-text','RUNTIME_UNAVAILABLE',true],['lmstudio-text',undefined,undefined]]);
  assert.equal(r.experts[0].model,'lmstudio/backup');
  assert.equal(lm.calls.filter(c=>c.body).length,2);
});
test('mixed-text failover refuses invalid authentication/protocol and all-unavailable startup',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const lm=await server(t,(_req,res)=>{res.statusCode=401;res.end('{}');});
  const config={...oll.config,runtime:'mixed-text',localRuntimeFailover:true,lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'}],chair:{agent:'general',model:'lmstudio/chair'},fallbackModels:['ollama/b:latest']};
  await assert.rejects(()=>new Consilium(config).run('review'),/Configured loopback API unavailable/);
  assert.ok(oll.calls.every(c=>!c.body));
  assert.ok(lm.calls.every(c=>!c.body));
  await assert.rejects(async()=>new Consilium({...config,ollamaPort:await unusedLoopbackPort(),lmstudioPort:await unusedLoopbackPort()}).run('review'),/Configured loopback API unavailable/);
});
test('mixed-text handles a refused connection during dispatch, without classifying it as a model failure',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const config={...oll.config,runtime:'mixed-text',localRuntimeFailover:true,lmstudioPort:await unusedLoopbackPort(),fallbackModels:['lmstudio/backup']};
  const r=await getRuntimeAdapter(config,'lmstudio/backup').invoke({config,agentName:'arch',model:'lmstudio/backup',prompt:'test',timeoutMs:1000,attempt:0,controller:createRunController()});
  assert.equal(r.errorCode,'RUNTIME_UNAVAILABLE');
  assert.equal(r.dispatchSkipped,true);
  const strict={...config,localRuntimeFailover:false};
  const denied=await getRuntimeAdapter(strict,'lmstudio/backup').invoke({config:strict,agentName:'arch',model:'lmstudio/backup',prompt:'test',timeoutMs:1000,attempt:0,controller:createRunController()});
  assert.equal(denied.errorCode,'SPAWN_ERROR');
});

test('local inference slots are shared across Ollama and LM Studio and preserve FIFO',async t=>{
  let active=0,peak=0;const observed=[];
  const delayed=async(res,body,backend)=>{
    active++;peak=Math.max(peak,active);observed.push(backend+':'+body.model);
    await new Promise(resolve=>setTimeout(resolve,30));
    active--;
    if(backend==='ollama')success(res,body);else compatible(res,body);
  };
  const oll=await server(t,(_req,res,body)=>delayed(res,body,'ollama'));
  const lm=await server(t,(_req,res,body)=>body?delayed(res,body,'lmstudio'):res.end(JSON.stringify({data:[]})));
  const config={...oll.config,runtime:'mixed-text',localInferenceConcurrency:1,lmstudioPort:lm.config.ollamaPort,experts:[{name:'a',model:'ollama/a:latest'},{name:'b',model:'lmstudio/b'},{name:'c',model:'ollama/c:latest'}],chair:{agent:'general',model:'lmstudio/chair'},retry:{...oll.config.retry,maxConcurrency:3}};
  const r=await new Consilium(config).run('review');
  assert.equal(r.success,true);
  assert.equal(peak,1);
  assert.deepEqual(observed,['ollama:a:latest','lmstudio:b','ollama:c:latest','lmstudio:chair']);
  assert.ok(r.metadata.modelAttempts.every(a=>Number.isSafeInteger(a.queueMs)&&a.queueMs>=0));
  assert.ok(r.metadata.modelAttempts[1].queueMs>0);
});
test('local queue timeout and cancellation never dispatch waiting requests, and slots release',async t=>{
  let release,started;
  const entered=new Promise(resolve=>{started=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const oll=await server(t,async(_req,res,body)=>{
    if(body.model==='a:latest'){started();await hold;}
    success(res,body);
  });
  const config={...oll.config,localInferenceConcurrency:1};
  const controller=createRunController();
  const adapter=getRuntimeAdapter(config);
  const call=(model,timeoutMs)=>adapter.invoke({config,agentName:'arch',model,prompt:'test',timeoutMs,attempt:0,controller});
  const running=call('ollama/a:latest',3000);
  try{
    await entered;
    const queued=await call('ollama/b:latest',30);
    assert.equal(queued.errorCode,'TIMEOUT');
    assert.equal(queued.dispatchSkipped,true);
    assert.equal(oll.calls.filter(c=>c.body).length,1);
    const waiting=call('ollama/b:latest',3000);
    controller.cancel();
    const cancelled=await waiting;
    assert.equal(cancelled.errorCode,'CANCELLED');
    assert.equal(cancelled.dispatchSkipped,true);
    assert.equal((await running).errorCode,'CANCELLED');
    controller.reset();
    assert.equal((await call('ollama/b:latest',1000)).success,true);
    assert.deepEqual(oll.calls.filter(c=>c.body).map(c=>c.body.model),['a:latest','b:latest']);
  }finally{release();}
});
test('local concurrency configuration is validated before network and budget limits remain prohibited',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  for(const override of [{localInferenceConcurrency:0},{localInferenceConcurrency:9},{localInferenceConcurrency:1.5},{localRuntimeFailover:true},{localRuntimeFailover:'true'},{localInferenceConcurrency:1,maxCost:0},{runtime:'opencode',localInferenceConcurrency:1}]){
    await assert.rejects(()=>new Consilium({...config,...override}).run('review'),/localInferenceConcurrency|localRuntimeFailover|monetary budget/);
  }
  assert.equal(calls.length,0);
});

test('mixed-text failover works when a ready backend stops before inference',async t=>{
  const oll=await server(t,(_req,res,body)=>success(res,body));
  const lm=await server(t,(_req,res,body)=>body?compatible(res,body):res.end(JSON.stringify({data:[]})));
  const config={...oll.config,runtime:'mixed-text',localRuntimeFailover:true,lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'}],chair:{agent:'general',model:'lmstudio/chair'},fallbackModels:['lmstudio/backup'],hooks:{onExpertStart:()=>oll.close()}};
  const r=await new Consilium(config).run('review');
  assert.equal(r.success,true);
  assert.equal(r.experts[0].model,'lmstudio/backup');
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.phase==='expert').map(a=>[a.runtime,a.errorCode,a.dispatchSkipped]),[['ollama-text','RUNTIME_UNAVAILABLE',true],['lmstudio-text',undefined,undefined]]);
  assert.equal(oll.calls.filter(c=>c.body).length,0);
});
test('mixed-text opt-in does not fall back on authenticated API errors or invalid generation',async t=>{
  let mode='auth';
  const oll=await server(t,(_req,res,body)=>{if(mode==='auth'){res.statusCode=401;res.end('{}');}else success(res,body,{model:'wrong:latest'});});
  const lm=await server(t,(_req,res,body)=>body?compatible(res,body):res.end(JSON.stringify({data:[]})));
  const config={...oll.config,runtime:'mixed-text',localRuntimeFailover:true,lmstudioPort:lm.config.ollamaPort,experts:[{name:'arch',model:'ollama/a:latest'},{name:'sec',model:'lmstudio/sec'}],chair:{agent:'general',model:'lmstudio/chair'},fallbackModels:['lmstudio/backup']};
  for(const m of ['auth','identity']){
    mode=m;
    const r=await new Consilium(config).run('review');
    assert.equal(r.experts[0].success,false);
    assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.agent==='arch').map(a=>a.errorCode),[m==='auth'?'EXIT_ERROR':'PARSE_ERROR']);
  }
  assert.ok(lm.calls.filter(c=>c.body).every(c=>c.body.model!=='backup'));
});
test('project configuration cannot opt in to local failover or concurrency without explicit trust',async t=>{
  const {config}=await server(t,(_req,res,body)=>success(res,body));
  const path=join(config.cwd,'mixed.json');
  writeFileSync(path,JSON.stringify({...config,runtime:'mixed-text',localRuntimeFailover:true,localInferenceConcurrency:1}));
  const untrusted=loadConfig(path,{trustProjectConfig:false}).config;
  assert.equal(untrusted.localRuntimeFailover,undefined);
  assert.equal(untrusted.localInferenceConcurrency,undefined);
  const trusted=loadConfig(path,{trustProjectConfig:true}).config;
  assert.equal(trusted.localRuntimeFailover,true);
  assert.equal(trusted.localInferenceConcurrency,1);
});

function resourcePolicy(models,ramMiB=2){
  return {gpuIndex:0,budget:{vramMiB:0,ramMiB},reserve:{vramMiB:0,ramMiB:0},models:models.map(model=>({model,vramMiB:0,ramMiB:1}))};
}
test('resource gate serializes reservations across mixed runtime, ledger records each admission',async t=>{
  let active=0,peak=0;const observed=[];
  const delayed=async(res,body,backend)=>{
    active++;peak=Math.max(peak,active);observed.push(backend+':'+body.model);
    await new Promise(resolve=>setTimeout(resolve,80));
    active--;
    if(backend==='ollama')success(res,body);else compatible(res,body);
  };
  const oll=await server(t,(_req,res,body)=>delayed(res,body,'ollama'));
  const lm=await server(t,(_req,res,body)=>body?delayed(res,body,'lmstudio'):res.end(JSON.stringify({data:[]})));
  const models=['ollama/a:latest','lmstudio/b','lmstudio/chair'];
  const config={...oll.config,runtime:'mixed-text',localInferenceConcurrency:3,localResourcePolicy:resourcePolicy(models,1),lmstudioPort:lm.config.ollamaPort,experts:[{name:'a',model:models[0]},{name:'b',model:models[1]}],chair:{agent:'general',model:models[2]}};
  const r=await new Consilium(config).run('review');
  assert.equal(r.success,true);
  assert.equal(peak,1);assert.deepEqual(observed,['ollama:a:latest','lmstudio:b','lmstudio:chair']);
  assert.ok(r.metadata.modelAttempts.every(a=>a.resourceAdmission.decision==='admitted'&&a.resourceAdmission.active.ramMiB===0&&a.resourceAdmission.requested.ramMiB===1));
});
test('resource gate missing model profile or invalid policy fails before network',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  const models=[...config.experts.map(e=>e.model),config.chair.model];
  for(const override of [{localResourcePolicy:resourcePolicy(models.slice(0,2))},{localResourcePolicy:resourcePolicy(models),fallbackModels:['ollama/unprofiled:latest']},{localResourcePolicy:resourcePolicy(models),runtime:'opencode'},{localResourcePolicy:resourcePolicy(models),findings:true,skepticModel:'ollama/unprofiled:latest'}]){
    await assert.rejects(()=>new Consilium({...config,...override}).run('review'),/localResourcePolicy/);
  }
  assert.equal(calls.length,0);
});
test('resource gate skips every inference when required NVIDIA device is absent',async t=>{
  const {inspectHardware}=await import('../dist/infrastructure/hardware.js');
  const h=await inspectHardware();
  const used=new Set(h.nvidia.gpus.map(g=>g.index));
  const index=Array.from({length:64},(_,i)=>i).find(i=>!used.has(i));
  if(index===undefined){t.skip('all supported GPU indices present');return;}
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  const models=[...config.experts.map(e=>e.model),config.chair.model];
  const p=resourcePolicy(models);
  p.gpuIndex=index;p.budget.vramMiB=1;p.models.forEach(m=>m.vramMiB=1);
  const c={...config,localResourcePolicy:p};
  const r=await getRuntimeAdapter(c).invoke({config:c,agentName:'a',model:models[0],prompt:'test',timeoutMs:10000,attempt:0,controller:createRunController()});
  assert.equal(r.errorCode,'RESOURCE_LIMIT');
  assert.equal(r.dispatchSkipped,true);assert.equal(r.resourceAdmission.decision,'telemetry-unavailable');
  assert.equal(calls.length,0);
});

test('resource gate admits concurrent reservations within the same budget',async t=>{
  let active=0,peak=0,release;
  const barrier=new Promise(resolve=>{release=resolve;});
  const {config,calls}=await server(t,async(_req,res,body)=>{
    if(body.model!=='c:latest'){
      active++;peak=Math.max(peak,active);
      if(active===2)release();
      await Promise.race([barrier,new Promise(resolve=>setTimeout(resolve,3000))]);
      active--;
    }
    success(res,body);
  });
  const models=[...config.experts.map(e=>e.model),config.chair.model];
  const r=await new Consilium({...config,localInferenceConcurrency:2,localResourcePolicy:resourcePolicy(models,2)}).run('review');
  assert.equal(r.success,true);assert.equal(peak,2);
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.phase==='expert').map(a=>a.resourceAdmission.active.ramMiB).sort(),[0,1]);
  assert.equal(calls.filter(c=>c.body).length,3);
});
test('resource gate blocks subsequent dispatch after ambiguous failure even after controller reset',async t=>{
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body,{model:'wrong:latest'}));
  const models=[...config.experts.map(e=>e.model),config.chair.model];
  const c={...config,localResourcePolicy:resourcePolicy(models)};
  const controller=createRunController();
  const adapter=getRuntimeAdapter(c);
  const call=(model,config=c)=>adapter.invoke({config,agentName:'a',model,prompt:'test',timeoutMs:10000,attempt:0,controller});
  const first=await call(models[0]);
  assert.equal(first.errorCode,'PARSE_ERROR');
  assert.equal(first.resourceAdmission.decision,'admitted');
  controller.reset();
  const second=await call(models[1]);
  assert.equal(second.errorCode,'RESOURCE_LIMIT');
  assert.equal(second.dispatchSkipped,true);assert.equal(second.resourceAdmission.decision,'uncertain-previous-dispatch');
  await assert.rejects(()=>call(models[1],{...c,localResourcePolicy:undefined}),/cannot change within a run controller/);
  assert.equal(calls.filter(c=>c.body).length,1);
});
test('resource gate times out waiting for budget without issuing a second inference request',async t=>{
  let release,entered;
  const hold=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  const {config,calls}=await server(t,async(_req,res,body)=>{
    if(body.model==='a:latest'){entered();await hold;}
    success(res,body);
  });
  const models=[...config.experts.map(e=>e.model),config.chair.model];
  const c={...config,localResourcePolicy:resourcePolicy(models,1),localInferenceConcurrency:2};
  const controller=createRunController();
  const call=(model,timeoutMs)=>getRuntimeAdapter(c).invoke({config:c,agentName:'a',model,prompt:'test',timeoutMs,attempt:0,controller});
  const first=call(models[0],10000);
  try{
    await started;
    const second=await call(models[1],30);
    assert.equal(second.errorCode,'TIMEOUT');assert.equal(second.dispatchSkipped,true);
    assert.equal(calls.filter(c=>c.body).length,1);
  }finally{release();await first;}
  assert.equal((await call(models[1],10000)).success,true);
});

test('resource gate tries only explicitly configured profiled fallback after live memory denial',async t=>{
  const {totalmem}=await import('node:os');
  const required=Math.floor(totalmem()/1048576)+1;
  if(required>1048576){t.skip('host memory exceeds policy range');return;}
  const {config,calls}=await server(t,(_req,res,body)=>success(res,body));
  const models=[...config.experts.map(e=>e.model),config.chair.model,'ollama/small:latest'];
  const p=resourcePolicy(models,required);
  p.models[0].ramMiB=required;
  const r=await new Consilium({...config,localResourcePolicy:p,fallbackModels:['ollama/small:latest']}).run('review');
  assert.equal(r.success,true);
  const a=r.metadata.modelAttempts.filter(a=>a.agent==='arch');
  assert.equal(a.length,2);
  assert.equal(a[0].errorCode,'RESOURCE_LIMIT');
  assert.equal(a[0].resourceAdmission.decision,'insufficient-live-memory');
  assert.equal(a[0].dispatchSkipped,true);
  assert.equal(a[1].requestedModel,'ollama/small:latest');
  assert.equal(a[1].resourceAdmission.decision,'admitted');
  assert.equal(calls.some(c=>c.body?.model==='a:latest'),false);
});
