import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {planModelMemory,buildLocalCouncil,parseModelOperation,executeModelOperation,deployModel,parseHubQuery,projectHubModels,tryDeviceLease} from '../dist/index.js';
import {mergeWithDefaults} from '../dist/config.js';
import {assertTextRuntimeConfig} from '../dist/infrastructure/runtime.js';
function temp(t){const d=mkdtempSync(join(tmpdir(),'consilium-models-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
const memory={model:'ollama/test:latest',parameters:7e9,bitsPerWeight:4.5,extraWeightMiB:100,layers:32,kvHeads:8,headDim:128,contextTokens:32768,sequences:1,kvBits:16,workspaceMiB:512,overheadPercent:10,gpuWeightPercent:100,gpuKvPercent:100,free:{vramMiB:6500,ramMiB:32000},reserve:{vramMiB:1000,ramMiB:2000}};
test('memory planner charges weights and KV conservatively and finds maximum fitting context',()=>{
  const r=planModelMemory(memory);
  assert.equal(r.desired.kvMiB,4096);assert.equal(r.desired.fits,false);assert.ok(r.maxFittingContextTokens>0&&r.maxFittingContextTokens<memory.contextTokens);
  assert.equal(r.fitting.fits,true);
  assert.equal(planModelMemory({...memory,contextTokens:r.maxFittingContextTokens+1}).desired.fits,false);
  assert.throws(()=>planModelMemory({...memory,bitsPerWeight:0}),/weight estimate/);
});
test('council assignment solves distinct chair/expert overlap and returns safe direct config',()=>{
  const make=(model,roles,rank)=>({model,roles,rank,resident:false,ramMiB:100,vramMiB:0});
  const input={budget:{vramMiB:0,ramMiB:200},roles:['coding','review'],expertCount:2,models:[make('ollama/a:latest',['chair','coding'],100),make('ollama/b:latest',['chair'],80),make('lmstudio/c',['review'],90)]};
  const r=buildLocalCouncil(input);assert.equal(r.status,'planned');assert.equal(r.config.chair.model,'ollama/b:latest');
  assert.deepEqual(r.config.experts.map(e=>e.model),['ollama/a:latest','lmstudio/c']);
  assertTextRuntimeConfig(mergeWithDefaults(r.config));
  assert.equal(buildLocalCouncil({...input,models:input.models.slice(0,2)}).status,'insufficient');
});
test('Hub projection excludes gated/private and split files, never infers size or runtime compatibility',()=>{
  const q=parseHubQuery({search:'Qwen GGUF',limit:3,maxFileBytes:8000});
  const row={id:'owner/model',private:false,gated:false,sha:'a'.repeat(40),siblings:[{rfilename:'model-Q4_K_M.gguf',size:7000},{rfilename:'model-Q8_0.gguf'},{rfilename:'model-00001-of-00002.gguf',size:3000},{rfilename:'mmproj.gguf',size:100}]};
  const r=projectHubModels([row,{...row,id:'owner/gated',gated:'auto'},{...row,id:'owner/private',private:true}],q);
  assert.equal(r.models.length,1);assert.deepEqual(r.models[0].files.map(f=>[f.quantization,f.withinFileBudget]),[['Q4_K_M',true],['Q8_0',null]]);
  assert.throws(()=>parseHubQuery({...q,search:'https://evil.com'}),/Invalid public/);
});
async function setup(t){
  const dir=temp(t),state={installed:false,loaded:false,mode:'normal',posts:[]};
  const server=createServer(async(req,res)=>{
    const send=(v)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(v));};
    if(req.url==='/api/tags')return send({models:state.installed?[{name:'test:latest',size:1024}]:[]});
    if(req.url==='/api/ps')return send({models:state.loaded?[{name:'test:latest',size:1024,size_vram:0}]:[]});
    if(req.url==='/v1/models')return send({data:[]});
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);state.posts.push({path:req.url,body});
    if(state.mode==='broken'){res.end('bad json');return;}
    if(req.url==='/api/pull'){state.installed=true;return send({status:'success'});}
    if(req.url!=='/api/generate'){res.statusCode=404;return res.end();}
    state.loaded=body.keep_alive!==0;
    if(body.stream){res.write(JSON.stringify({model:'test:latest',response:'four',done:false})+'\n');res.end(JSON.stringify({model:'test:latest',response:'',done:true,done_reason:'stop',eval_count:4,eval_duration:200000000,load_duration:1000000,prompt_eval_count:8})+'\n');}
    else send({model:'test:latest',response:'',done:true,done_reason:state.loaded?'load':'unload'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const op={action:'load',model:'ollama/test:latest',port:server.address().port,timeoutMs:10000,leaseDir:dir,deviceId:'synthetic-device',allowMutation:true,keepAliveSeconds:60,gpuIndex:0,need:{vramMiB:0,ramMiB:1},reserve:{vramMiB:0,ramMiB:0}};
  return {dir,state,op};
}
test('local lifecycle installs, loads, benchmarks and unloads only explicit model; metrics are observed',async t=>{
  const {dir,state,op}=await setup(t);
  const pull={...op,action:'pull',allowDownload:true,keepAliveSeconds:0};
  assert.equal((await executeModelOperation(pull,{dryRun:true})).execution,false);assert.equal(state.posts.length,0);
  assert.equal((await executeModelOperation(op)).status,'not-installed');
  assert.throws(()=>parseModelOperation({...pull,allowDownload:false}),/Invalid explicit/);
  assert.equal((await executeModelOperation(pull)).status,'completed');
  assert.equal((await executeModelOperation(pull)).status,'already-installed');
  assert.equal((await executeModelOperation(op)).status,'completed');
  assert.equal((await executeModelOperation(op)).status,'already-loaded');
  const r=await executeModelOperation({...op,action:'benchmark'});
  assert.equal(r.status,'completed');assert.equal(r.metrics.tokensPerSecond,20);assert.equal(r.metrics.exactMatch,true);assert.ok(r.metrics.ttftMs>=0);assert.equal(r.metrics.peakMemory,null);
  assert.equal((await executeModelOperation({...op,action:'unload',keepAliveSeconds:0})).status,'completed');
  assert.equal(state.loaded,false);assert.equal(readdirSync(dir).filter(f=>f.endsWith('.lease')).length,0);
  assert.deepEqual(state.posts.map(p=>p.path),['/api/pull','/api/generate','/api/generate','/api/generate']);
});
test('resource gate and ambiguous mutation retain safety across operations',async t=>{
  const {dir,state,op}=await setup(t);state.installed=true;
  const denied=await executeModelOperation({...op,need:{ramMiB:1048576,vramMiB:1048576}});
  assert.equal(denied.status,'resource-denied');assert.equal(state.posts.length,0);
  state.mode='broken';const failed=await executeModelOperation(op);
  assert.equal(failed.status,'unconfirmed');assert.equal(failed.leaseStatus,'retained');
  assert.equal((await executeModelOperation(op)).status,'busy');assert.equal(state.posts.length,1);
  assert.equal(readdirSync(dir).filter(f=>f.endsWith('.lease')).length,1);
});
test('deployment uses only explicit fixed remote CLI and retains lease on ambiguous result',async t=>{
  const {dir,op}=await setup(t);
  const coordinator=temp(t),manifest={coordinatorLeaseDir:coordinator,inventory:{gateway:{executable:process.execPath,args:[]},targets:[{deviceId:op.deviceId,nodePath:'C:\\node.exe',cliPath:'C:\\consilium\\main.js'}]},operation:op};
  const calls=[];
  const gateway=async(tool,args)=>{calls.push({tool,args});if(tool==='list_devices')return {devices:[{deviceId:op.deviceId,online:true}]};return {exitCode:0,timedOut:false,truncated:false,stdout:JSON.stringify({schemaVersion:1,action:op.action,model:op.model,status:'completed',execution:true,leaseStatus:'released'})};};
  assert.equal((await deployModel(manifest,{dryRun:true},gateway)).execution,false);assert.equal(calls.length,0);
  assert.equal((await deployModel(manifest,{},gateway)).status,'completed');
  assert.deepEqual(calls.map(c=>c.tool),['list_devices','execute_command']);assert.equal(calls[1].args.shell,false);
  assert.deepEqual(calls[1].args.args.slice(0,3),['C:\\consilium\\main.js','model-manage','--model-spec']);
  assert.equal(JSON.parse(calls[1].args.args[3]).model,op.model);
  const bad=await deployModel(manifest,{},async(tool,args)=>tool==='list_devices'?gateway(tool,args):{timedOut:true});
  assert.equal(bad.coordinatorLeaseStatus,'retained');
  assert.equal((await deployModel(manifest,{},gateway)).status,'busy');
});
test('model-manage CLI preview rejects ambiguous flags and performs no local mutation',async t=>{
  const {dir,state,op}=await setup(t);const manifest=join(dir,'operation.json');
  writeFileSync(manifest,JSON.stringify({operation:op}));
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const run=args=>new Promise((resolve,reject)=>{
    const c=spawn(process.execPath,[cli,...args],{cwd:dir,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';c.stdout.on('data',d=>stdout+=d);c.stderr.on('data',d=>stderr+=d);
    c.once('error',reject);c.once('close',code=>resolve({code,stdout,stderr}));
  });
  const result=await run(['model-manage','-c',manifest,'--dry-run']);assert.equal(result.code,0,result.stderr);assert.equal(JSON.parse(result.stdout).execution,false);
  const json=await run(['model-manage','-c',manifest,'--dry-run','--json']);assert.equal(json.code,0,json.stderr);assert.equal(JSON.parse(json.stdout).execution,false);
  assert.equal((await run(['model-manage','-c',manifest,'--local-only'])).code,2);
  assert.equal((await run(['model-manage','--model-spec',JSON.stringify(op),'--dry-run'])).code,0);
  const duplicate=JSON.stringify(op).replace('"allowMutation":true','"allowMutation":false,"allowMutation":true');
  assert.notEqual((await run(['model-manage','--model-spec',duplicate,'--dry-run'])).code,0);
  writeFileSync(manifest,'{"operation":'+duplicate+'}');
  assert.notEqual((await run(['model-manage','-c',manifest,'--dry-run'])).code,0);
  assert.equal(state.posts.length,0);
});
