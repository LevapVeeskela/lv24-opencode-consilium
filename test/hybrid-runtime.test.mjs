import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {Consilium,resolveRuntime,RUNTIME_CAPABILITIES} from '../dist/index.js';
import {getRuntimeAdapter,assertTextRuntimeConfig} from '../dist/infrastructure/runtime.js';
import {createRunController} from '../dist/infrastructure/opencode/controller.js';
import {parseHybridRoutes,allowsHybridFallback} from '../dist/infrastructure/hybrid-routing.js';
import {loadConfig,cloneConfig,mergeWithDefaults} from '../dist/config.js';
import {createFakeConfig,createFakeOpenCode,cleanupDir} from './helpers/fake-opencode.mjs';

const OLL='ollama/a:latest', LM='lmstudio/publisher/reviewer', OC='synthetic-provider/review';
const routes=[{model:OLL,runtime:'ollama-text'},{model:LM,runtime:'lmstudio-text'},{model:OC,runtime:'opencode'}];
const fakeBody="const fs=await import('node:fs');const overlay=JSON.parse(fs.readFileSync('.opencode/opencode.json','utf8'));if(overlay.agent[agent]?.tools.bash!==false||overlay.agent[agent]?.tools.edit!==false||!overlay.agents[agent]?.permissions.some(p=>p.action==='*'&&p.effect==='deny'))throw new Error('missing read-only overlay');const id=args.find(a=>a.startsWith('--model=')).slice(8);const slash=id.indexOf('/');console.log(JSON.stringify({type:'message.updated',properties:{info:{role:'assistant',providerID:id.slice(0,slash),modelID:id.slice(slash+1)}}}));emit('OpenCode synthetic review');console.log(JSON.stringify({type:'step_finish',part:{cost:0.01,tokens:{input:10,output:5}}}));";
async function endpoint(t,handler){
  const calls=[];
  const s=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=raw?JSON.parse(raw):undefined;calls.push({path:req.url,body});
    handler(req,res,body);
  });
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
  t.after(()=>{s.closeAllConnections();s.close();});
  return {port:s.address().port,calls};
}
const json=(res,x)=>res.end(JSON.stringify(x));
const ollama=(req,res,b)=>json(res,b?{model:b.model,response:'Ollama synthetic review',done:true,prompt_eval_count:3,eval_count:2}:{version:'test'});
const lmstudio=(req,res,b)=>json(res,b?{model:b.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'LM Studio synthetic review'}}]}:{data:[]});
function fake(t,body=fakeBody){
  const f=createFakeOpenCode(body);t.after(()=>cleanupDir(f.dir));return f;
}
async function setup(t,body){
  const f=fake(t,body);
  const oll=await endpoint(t,ollama),lm=await endpoint(t,lmstudio);
  const config=createFakeConfig(f.opencodePath,f.dir,{runtime:'hybrid',hybridAllowCloud:true,hybridRoutes:structuredClone(routes),localOnly:false,readOnly:true,ollamaPort:oll.port,lmstudioPort:lm.port,experts:[{name:'build',model:OLL},{name:'plan',model:LM},{name:'general',model:OC}],chair:{agent:'general',model:OC,timeout:20000},timeouts:{expert:20000,chair:20000,shutdown:1000}});
  return {f,oll,lm,config};
}
test('hybrid council executes all three physical backends with overlay and incomplete cost telemetry',async t=>{
  const {f,oll,lm,config}=await setup(t);
  config.localResourcePolicy={gpuIndex:0,budget:{vramMiB:0,ramMiB:2},reserve:{vramMiB:0,ramMiB:0},models:[{model:OLL,vramMiB:0,ramMiB:1},{model:LM,vramMiB:0,ramMiB:1}]};
  config.localInferenceConcurrency=2;
  const r=await new Consilium(config).run('synthetic task',{rounds:2});
  assert.equal(r.success,true,JSON.stringify(r.experts));
  assert.equal(r.metadata.runtime,'hybrid');
  assert.equal(r.metadata.costTelemetry,'missing');
  assert.equal(r.usage.cost,undefined);assert.equal(r.metadata.cost,undefined);
  assert.equal(r.metadata.reportedCostSubtotal,0.03);
  assert.deepEqual(r.metadata.hybridRouting.routes,routes);
  assert.equal(r.metadata.hybridRouting.allowCloud,true);
  assert.equal(r.metadata.modelAttempts.length,7);
  assert.ok(r.metadata.modelAttempts.every(a=>a.success&&a.runtime===routes.find(x=>x.model===a.requestedModel).runtime&&a.observedModels[0]===a.requestedModel));
  assert.ok(r.metadata.modelAttempts.filter(a=>a.runtime!=='opencode').every(a=>a.resourceAdmission.decision==='admitted'&&a.usage?.cost===undefined));
  assert.ok(r.metadata.modelAttempts.filter(a=>a.runtime==='opencode').every(a=>a.usage.cost===0.01&&a.resourceAdmission===undefined));
  assert.equal(oll.calls.filter(x=>x.body).length,2);assert.equal(lm.calls.filter(x=>x.body).length,2);
  assert.equal(existsSync(join(f.dir,'.opencode','opencode.json')),false);
});

test('hybrid validates every effective route and consent before contacting any backend',async t=>{
  const {oll,lm,config}=await setup(t);
  const variants=[
    {hybridRoutes:routes.slice(0,2)},
    {hybridRoutes:[...routes,routes[0]]},
    {hybridRoutes:[{model:OLL,runtime:['ollama-text']},...routes.slice(1)]},
    {hybridRoutes:[{model:OLL,runtime:'lmstudio-text'},...routes.slice(1)]},
    {hybridAllowCloud:false},
    {localOnly:true},
    {localOnly:true,hybridAllowCloud:false},
    {readOnly:false},{standalone:false},{autoDiscoverAgents:true},
    {isolate:true},{session:'test'},{autoApprove:true},{opencodeArgs:['--auto']},
    {maxCost:0},{fallbackModels:['synthetic-provider/unlisted']},
    {experts:[{name:'build'}]},{findings:true,skepticModel:'synthetic-provider/unlisted'}
  ];
  for(const override of variants){
    await assert.rejects(()=>new Consilium({...config,...override}).run('synthetic task'),/hybrid|monetary budget/i);
  }
  await assert.rejects(()=>new Consilium(config).run('synthetic task',{chair:'other'}),/explicitly configured chair/);
  await assert.rejects(()=>new Consilium(config).run('synthetic task',{fallbackModels:['synthetic-provider/unlisted']}),/explicit route/);
  await assert.rejects(()=>new Consilium({...config,findings:true}).run('synthetic task',{judgeModel:'synthetic-provider/unlisted'}),/explicit route/);
  assert.equal(oll.calls.length+lm.calls.length,0);
});
test('hybrid fallback stays in its trust class: direct local cannot escalate to OpenCode',async t=>{
  const f=fake(t);
  const oll=await endpoint(t,(req,res,b)=>{if(b){res.statusCode=404;json(res,{});}else ollama(req,res,b);});
  const lm=await endpoint(t,lmstudio);
  const config=createFakeConfig(f.opencodePath,f.dir,{runtime:'hybrid',hybridAllowCloud:true,hybridRoutes:structuredClone(routes),localOnly:false,readOnly:true,ollamaPort:oll.port,lmstudioPort:lm.port,experts:[{name:'build',model:OLL}],chair:{agent:'general',model:OC,timeout:20000},fallbackModels:[OC,LM]});
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true,JSON.stringify(r.experts));
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.phase==='expert').map(a=>[a.runtime,a.requestedModel,a.errorCode]),[['ollama-text',OLL,'MODEL_UNAVAILABLE'],['lmstudio-text',LM,undefined]]);
  assert.equal(r.experts[0].model,LM);
  assert.equal(r.metadata.modelAttempts.filter(a=>a.runtime==='opencode').length,1);
});

test('hybrid cloud OpenCode fallback cannot silently switch to a direct-local model',async t=>{
  const backup='synthetic-provider/backup';
  const {config,oll,lm}=await setup(t,"if(args.includes('--model="+OC+"')){process.stderr.write('Model unavailable');process.exitCode=1;}else{"+fakeBody+"}");
  config.hybridRoutes.push({model:backup,runtime:'opencode'});
  config.experts=[{name:'build',model:OC},{name:'plan',model:LM}];
  config.chair.model=backup;
  config.fallbackModels=[OLL,backup];
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true,JSON.stringify(r.experts));
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.agent==='build').map(a=>[a.runtime,a.requestedModel,a.errorCode]),[['opencode',OC,'MODEL_UNAVAILABLE'],['opencode',backup,undefined]]);
  assert.equal(oll.calls.filter(x=>x.body).length,0);
  assert.equal(lm.calls.filter(x=>x.body).length,1);
});
test('hybrid rejects direct OpenCode dispatch without a run overlay and physical runtime mismatches',async t=>{
  const {config,oll,lm}=await setup(t);
  const controller=createRunController();
  const options={config,controller,agentName:'general',model:OC,prompt:'synthetic',attempt:0,timeoutMs:1000};
  await assert.rejects(()=>getRuntimeAdapter(config,OC).invoke(options),/active read-only overlay/);
  await assert.rejects(()=>getRuntimeAdapter(config,LM).invoke({...options,model:OLL}),/physical runtime mismatch/);
  assert.equal(oll.calls.length+lm.calls.length,0);
});
test('hybrid rejects reported OpenCode identity mismatch and preserves original project overlay bytes',async t=>{
  const {f,config}=await setup(t,"emit('bad answer');console.log(JSON.stringify({type:'message.updated',properties:{info:{role:'assistant',providerID:'other',modelID:'unexpected'}}}));");
  mkdirSync(join(f.dir,'.opencode'),{recursive:true});
  const path=join(f.dir,'.opencode','opencode.json');
  const bytes='{\n  "agent": {}\n}\n';
  writeFileSync(path,bytes);
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.chair.success,false);
  assert.equal(r.chair.errorCode,'PARSE_ERROR');
  assert.equal(r.metadata.modelAttempts.find(a=>a.phase==='chair').observedModels[0],'other/unexpected');
  assert.equal(readFileSync(path,'utf8'),bytes);
});

test('hybrid configuration is cloned and auto-discovery cannot downgrade it to OpenCode',async t=>{
  const {f,config,oll,lm}=await setup(t);
  const c=mergeWithDefaults(config);
  const copy=cloneConfig(c);copy.hybridRoutes[0].model='ollama/changed:latest';
  assert.equal(c.hybridRoutes[0].model,OLL);
  const path=join(f.dir,'consilium.config.json');
  writeFileSync(path,JSON.stringify(config));
  const untrusted=loadConfig(path,{trustProjectConfig:false});
  assert.equal(untrusted.config.runtime,'hybrid');
  assert.equal(untrusted.config.hybridRoutes,undefined);
  assert.equal(untrusted.config.hybridAllowCloud,undefined);
  assert.match(untrusted.errors.join(' '),/automatic OpenCode downgrade is prohibited/);
  await assert.rejects(()=>new Consilium(untrusted.config).run('synthetic task'),/hybridRoutes/);
  const trusted=loadConfig(path,{trustProjectConfig:true});
  assert.deepEqual(trusted.config.hybridRoutes,routes);
  assert.equal(trusted.config.hybridAllowCloud,true);
  assert.equal(oll.calls.length+lm.calls.length,0);
});
test('hybrid local OpenCode routes require local endpoint guard even with cloud permission',async t=>{
  const {config,oll,lm}=await setup(t);
  const local='ollama/opencode-local:latest';
  config.hybridRoutes.push({model:local,runtime:'opencode'});
  config.experts.push({name:'explore',model:local});
  const old=process.env.OLLAMA_HOST;
  try{
    process.env.OLLAMA_HOST='https://remote.example/v1';
    await assert.rejects(()=>new Consilium(config).run('synthetic task'),/localOnly: non-loopback OLLAMA_HOST/);
  }finally{if(old===undefined)delete process.env.OLLAMA_HOST;else process.env.OLLAMA_HOST=old;}
  assert.equal(oll.calls.length+lm.calls.length,0);
  assert.equal(allowsHybridFallback(config,local,OC),false);
  assert.equal(allowsHybridFallback(config,local,OLL),false);
  assert.throws(()=>assertTextRuntimeConfig({...config,localResourcePolicy:{gpuIndex:0,budget:{vramMiB:0,ramMiB:2},reserve:{vramMiB:0,ramMiB:0},models:[{model:OLL,vramMiB:0,ramMiB:1},{model:LM,vramMiB:0,ramMiB:1}]}}),/cannot account for local OpenCode inference/);
});
test('hybrid read-only overlay is checked again at dispatch and restored after tampering',async t=>{
  const {f,config}=await setup(t);
  config.experts=[{name:'build',model:OLL}];
  config.hooks={onStart:()=>writeFileSync(join(f.dir,'.opencode','opencode.json'),'{}')};
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,false);
  assert.match(r.chair.errorMessage,/overlay changed/);
  assert.equal(existsSync(join(f.dir,'.opencode','opencode.json')),false);
});

test('hybrid CLI uses explicit trusted configuration; auto-discovered config cannot dispatch',async t=>{
  const {f,config,oll,lm}=await setup(t);
  config.experts=[{name:'build',model:OLL},{name:'plan',model:LM}];
  const path=join(f.dir,'consilium.config.json');writeFileSync(path,JSON.stringify(config));
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const run=args=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args,'--format','json','--silent','synthetic task'],{cwd:f.dir,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  const denied=await run([]);
  assert.notEqual(denied.code,0);
  assert.equal(oll.calls.length+lm.calls.length,0);
  const result=await run(['--config',path]);
  assert.equal(result.code,0,result.stderr+' '+result.stdout);
  const r=JSON.parse(result.stdout);
  assert.equal(r.metadata.runtime,'hybrid');
  assert.deepEqual(r.metadata.modelAttempts.map(a=>[a.phase,a.runtime]),[['expert','ollama-text'],['expert','lmstudio-text'],['chair','opencode']]);
  assert.equal(r.usage.cost,undefined);
});
test('hybrid preflight denies invalid local API before inference even with failover enabled',async t=>{
  const {config,oll}=await setup(t);
  const lm=await endpoint(t,(_req,res)=>{res.statusCode=401;json(res,{});});
  config.lmstudioPort=lm.port;config.localRuntimeFailover=true;
  await assert.rejects(()=>new Consilium(config).run('synthetic task'),/Configured loopback API unavailable: hybrid/);
  assert.ok(oll.calls.every(c=>!c.body));assert.ok(lm.calls.every(c=>!c.body));
});

test('hybrid OpenCode never retries with an implicit default agent after AGENT_NOT_FOUND',async t=>{
  const {config}=await setup(t,"process.stderr.write('Agent not found');process.exitCode=1;");
  config.experts=[{name:'build',model:OLL}];
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.chair.success,false);
  assert.equal(r.chair.errorCode,'AGENT_NOT_FOUND');
  assert.equal(r.metadata.modelAttempts.filter(a=>a.runtime==='opencode').length,1);
});
test('hybrid local-only council allows explicitly guarded local OpenCode and direct model routes',async t=>{
  const {config,oll,lm}=await setup(t);
  const local='ollama/opencode-local:latest';
  config.hybridRoutes=[{model:OLL,runtime:'ollama-text'},{model:LM,runtime:'lmstudio-text'},{model:local,runtime:'opencode'}];
  config.localOnly=true;config.hybridAllowCloud=false;
  config.experts=[{name:'build',model:OLL},{name:'plan',model:LM}];config.chair.model=local;
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true,JSON.stringify(r.chair));
  assert.equal(r.metadata.localOnly,true);assert.equal(r.metadata.hybridRouting.allowCloud,false);
  assert.deepEqual(r.metadata.modelAttempts.map(a=>a.runtime),['ollama-text','lmstudio-text','opencode']);
  assert.ok(oll.calls.some(c=>c.body));assert.ok(lm.calls.some(c=>c.body));
});
test('hybrid replay and fixed topology benchmark cannot infer authority from an artifact',async t=>{
  const {config}=await setup(t);
  const {applyReplayPlan}=await import('../dist/application/replay.js');
  const {createBenchmarkRunner}=await import('../dist/interfaces/cli/commands/eval.js');
  assert.throws(()=>applyReplayPlan(mergeWithDefaults(config),{metadata:{runtime:'hybrid'}}),/Hybrid replay is disabled/);
  assert.throws(()=>createBenchmarkRunner(mergeWithDefaults(config)),/requires OpenCode/);
});

test('hybrid reviewer overrides and bounded revision use explicit physical routes',async t=>{
  const block=x=>'\x60\x60\x60json\n'+JSON.stringify(x)+'\n\x60\x60\x60';
  const claim={claim:'does not filter by owner',severity:'high',category:'security',evidence:'changed lookup'};
  const f=fake(t,"const revised=prompt.includes('Revise the prior answer');emit(revised?"+JSON.stringify('REVISED_MARKER\n'+block({findings:[claim],rejected:[]}))+":"+JSON.stringify(block({findings:[],rejected:[]}))+");");
  const reply=(prompt)=>{
    if(prompt.startsWith('You are a skeptical code reviewer')||prompt.startsWith('You are an independent final-review judge')){
      const data=JSON.parse(prompt.slice(prompt.indexOf('\n\n')+2));
      const skeptic=prompt.startsWith('You are a skeptical');
      return block({assessments:data.claims.map(c=>({claimId:c.claimId,verdict:skeptic?'supported':data.chair.includes('REVISED_MARKER')?'adequate':'needs-revision',reason:'synthetic evidence',assertionIds:[c.assertions[0].id]}))});
    }
    return block({findings:[claim],rejected:[]});
  };
  const oll=await endpoint(t,(_req,res,b)=>json(res,b?{model:b.model,response:reply(b.prompt.slice(b.prompt.indexOf('\n\n')+2)),done:true}:{version:'test'}));
  const lm=await endpoint(t,(_req,res,b)=>json(res,b?{model:b.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:reply(b.messages[1].content)}}]}:{data:[]}));
  const config=createFakeConfig(f.opencodePath,f.dir,{runtime:'hybrid',hybridAllowCloud:true,hybridRoutes:structuredClone(routes),localOnly:false,readOnly:true,ollamaPort:oll.port,lmstudioPort:lm.port,experts:[{name:'build',model:OLL},{name:'plan',model:LM}],chair:{agent:'general',model:OC,timeout:20000},findings:true,revisionRounds:1});
  const r=await new Consilium(config).run('review changed lookup',{skepticModel:OLL,judgeModel:LM});
  assert.equal(r.success,true,JSON.stringify(r.chair));
  assert.equal(r.metadata.revision.selectedRound,1);
  assert.equal(r.metadata.judge.recommendation,'accept');
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>['skeptic','judge','revision'].includes(a.phase)).map(a=>[a.phase,a.runtime]),[['skeptic','ollama-text'],['judge','lmstudio-text'],['revision','opencode'],['judge','lmstudio-text']]);
  assert.equal(r.metadata.reportedCostSubtotal,null);
});

test('hybrid service failover skips refused loopback backend but never escalates to OpenCode',async t=>{
  const {config,lm}=await setup(t);
  const closed=createServer();
  await new Promise((resolve,reject)=>{closed.once('error',reject);closed.listen(0,'127.0.0.1',resolve);});
  config.ollamaPort=closed.address().port;
  await new Promise((resolve,reject)=>closed.close(e=>e?reject(e):resolve()));
  config.experts=[{name:'build',model:OLL}];config.fallbackModels=[OC,LM];
  await assert.rejects(()=>new Consilium(config).run('synthetic task'),/Configured loopback API unavailable: hybrid/);
  config.localRuntimeFailover=true;
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true);
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.phase==='expert').map(a=>[a.runtime,a.errorCode,a.dispatchSkipped]),[['ollama-text','RUNTIME_UNAVAILABLE',true],['lmstudio-text',undefined,undefined]]);
  assert.equal(lm.calls.filter(c=>c.body).length,1);
});

test('hybrid council executes external advisory phase after three-backend synthesis without replacing chair',async t=>{
  const finding={claim:'synthetic auth defect',category:'security',severity:'high',evidence:'missing check'};
  const text='\x60\x60\x60json\n'+JSON.stringify({findings:[finding],rejected:[]})+'\n\x60\x60\x60';
  const {f,config}=await setup(t,fakeBody.replace("emit('OpenCode synthetic review')","emit("+JSON.stringify(text)+")"));
  const path=join(f.dir,'external-review.mjs');
  writeFileSync(path,"let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw),c=JSON.parse(p.task);console.log(JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:JSON.stringify({schemaVersion:1,kind:'consilium.claim-verdicts',packetId:c.packetId,verdicts:c.claims.map(x=>({claimId:x.id,verdict:'unsupported',reason:'synthetic challenge'}))})}));");
  config.findings=true;
  config.externalReviewPolicy={registry:{schemaVersion:1,allowExport:true,agents:[{id:'reviewer',kind:'custom',transport:'stdio',executable:process.execPath,args:[path]}]},agentIds:['reviewer'],maxClaims:1,timeoutMs:10000,concurrency:1};
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true,JSON.stringify(r.metadata));
  assert.equal(r.metadata.runtime,'hybrid');
  assert.equal(r.metadata.externalReview.status,'completed');
  assert.equal(r.metadata.externalReview.claims[0].pattern,'objection-reported');
  assert.equal(r.chair.success,true);
  assert.match(r.chair.text,/synthetic auth defect/);
  assert.ok(r.metadata.modelAttempts.some(a=>a.runtime==='ollama-text'));
  assert.ok(r.metadata.modelAttempts.some(a=>a.runtime==='lmstudio-text'));
  assert.ok(r.metadata.modelAttempts.some(a=>a.runtime==='opencode'));
});

function roleBridge(f,id,body){
  const path=join(f.dir,'role-'+id+'.mjs');
  writeFileSync(path,"let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw);"+body+";console.log(JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text}));");
  return {id,kind:'custom',transport:'stdio',executable:process.execPath,args:[path]};
}
function roleConfig(config,agents,roles,extra={}){
  config.hybridRoutes.push(...agents.map(a=>({model:'external/'+a.id,runtime:'external-agent'})));
  config.externalRolePolicy={registry:{schemaVersion:1,allowExport:true,agents},allowFullPrompt:true,roles,concurrency:2,perDeviceConcurrency:1,...extra};
}
test('external role routing integrates every phase including debate and bounded revision',async t=>{
  const empty='\x60\x60\x60json\n'+JSON.stringify({findings:[],rejected:[]})+'\n\x60\x60\x60';
  const {f,config}=await setup(t,fakeBody.replace("emit('OpenCode synthetic review')","emit("+JSON.stringify(empty)+")"));
  const local=await endpoint(t,(_req,res,body)=>json(res,body?{model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:empty}}]}:{data:[]}));config.lmstudioPort=local.port;
  const a=roleBridge(f,'expert',"const text='\x60\x60\x60json\\n'+JSON.stringify({findings:[{claim:'missing ownership check',severity:'high',category:'security',evidence:'changed lookup'}],rejected:[]})+'\\n\x60\x60\x60'");
  const reviewBody="const task=p.task;const d=JSON.parse(task.slice(task.indexOf('\\n\\n')+2));const skeptic=task.startsWith('You are a skeptical');const text='\x60\x60\x60json\\n'+JSON.stringify({assessments:d.claims.map(c=>({claimId:c.claimId,verdict:skeptic?'supported':d.chair.includes('REVISED_MARKER')?'adequate':'needs-revision',reason:'synthetic evidence',assertionIds:[c.assertions[0].id]}))})+'\\n\x60\x60\x60'";
  const skeptic=roleBridge(f,'skeptic',reviewBody),judge=roleBridge(f,'judge',reviewBody);
  const chair=roleBridge(f,'chair',"const revised=p.task.includes('Revise the prior answer');const text=(revised?'REVISED_MARKER\\n':'')+'\x60\x60\x60json\\n'+JSON.stringify({findings:revised?[{claim:'missing ownership check',severity:'high',category:'security',evidence:'changed lookup'}]:[],rejected:[]})+'\\n\x60\x60\x60'");
  const history=join(f.dir,'history');mkdirSync(history);
  roleConfig(config,[a,skeptic,judge,chair],[{agentId:'expert',phases:['expert','debate']},{agentId:'skeptic',phases:['skeptic']},{agentId:'judge',phases:['judge']},{agentId:'chair',phases:['chair','revision']}],{historyDir:history});
  config.experts=[{name:'build',model:'external/expert'},{name:'plan',model:LM},{name:'general',model:OC}];
  config.chair.model='external/chair';config.findings=true;config.revisionRounds=1;
  const r=await new Consilium(config).run('review changed lookup',{rounds:2,skepticModel:'external/skeptic',judgeModel:'external/judge'});
  assert.equal(r.success,true,JSON.stringify(r.metadata));
  assert.equal(r.metadata.revision.selectedRound,1,JSON.stringify({revision:r.metadata.revision,judge:r.metadata.judge,attempts:r.metadata.modelAttempts}));
  assert.equal(r.metadata.judge.recommendation,'accept');
  const attempts=r.metadata.modelAttempts.filter(a=>a.runtime==='external-agent');
  assert.deepEqual(attempts.map(a=>a.phase),['expert','debate','skeptic','chair','judge','revision','judge']);
  assert.ok(attempts.every(a=>a.success&&a.externalReceipt.advisory&&a.externalReceipt.historyRecorded&&a.externalReceipt.phase===a.phase&&!a.observedModels));
  assert.equal(r.metadata.costTelemetry,'missing');
  assert.equal(r.usage.cost,undefined);
  assert.match(r.text,/External role outputs are advisory/);
  const {readExternalRoleHistory}=await import('../dist/index.js');
  const h=readExternalRoleHistory(history,config.externalRolePolicy.registry,'judge');
  assert.equal(h.metrics.find(x=>x.agentId==='judge').samples,2);
  assert.equal(h.metric,'successful-correlated-role-response-rate');
});

test('external role authorization, consent and fallback are fail-closed before network',async t=>{
  const {f,config,oll,lm}=await setup(t);
  const a=roleBridge(f,'a',"const text='external answer'");
  roleConfig(config,[a],[{agentId:'a',phases:['expert']}]);
  config.experts=[{name:'build',model:'external/a'}];
  for(const override of [
    {externalRolePolicy:undefined},
    {localOnly:true},
    {hybridAllowCloud:false},
    {maxCost:0},
    {readOnly:false},
    {fallbackModels:['external/a']},
    {externalRolePolicy:{...config.externalRolePolicy,allowFullPrompt:false}},
    {externalRolePolicy:{...config.externalRolePolicy,roles:[{agentId:'a',phases:['chair']}]}},
    {localResourcePolicy:{gpuIndex:0,budget:{vramMiB:0,ramMiB:1},reserve:{vramMiB:0,ramMiB:0},models:[]}}
  ])await assert.rejects(()=>new Consilium({...config,...override}).run('synthetic'),/external|hybrid|resource|budget|localResourcePolicy/i);
  await assert.rejects(()=>new Consilium(config).run('synthetic',{rounds:2}),/not authorized for phase debate/);
  assert.equal(oll.calls.length+lm.calls.length,0);
  assert.equal(allowsHybridFallback(config,'external/a',OC),false);
  assert.equal(allowsHybridFallback(config,OC,'external/a'),false);
  const controller=createRunController();
  await assert.rejects(()=>getRuntimeAdapter(config,'external/a').invoke({config,controller,agentName:'build',model:'external/a',phase:'expert',prompt:'synthetic',attempt:0,timeoutMs:1000}),/active read-only overlay/);
  const path=join(f.dir,'consilium.config.json');writeFileSync(path,JSON.stringify(config));
  const untrusted=loadConfig(path,{trustProjectConfig:false});
  assert.equal(untrusted.config.externalRolePolicy,undefined);assert.equal(untrusted.config.runtime,'hybrid');
  const trusted=loadConfig(path,{trustProjectConfig:true});assert.deepEqual(trusted.config.externalRolePolicy,config.externalRolePolicy);
});
test('failed external role is not retried or redirected to a local/cloud fallback',async t=>{
  const {f,config,oll,lm}=await setup(t);
  const a=roleBridge(f,'a',"process.exit(4);const text='unreachable'");
  roleConfig(config,[a],[{agentId:'a',phases:['expert']}]);
  config.experts=[{name:'build',model:'external/a'},{name:'plan',model:LM}];
  config.fallbackModels=[OC,OLL];config.retry={...config.retry,expertRetries:3};
  const r=await new Consilium(config).run('synthetic');
  const attempts=r.metadata.modelAttempts.filter(a=>a.agent==='build');
  assert.equal(attempts.length,1);assert.equal(attempts[0].errorCode,'EXTERNAL_FAILED');
  assert.equal(attempts[0].externalReceipt.status,'failed');
  assert.equal(oll.calls.filter(x=>x.body).length,0);
  assert.equal(lm.calls.filter(x=>x.body).length,1);
});

test('adaptive role selection uses persisted phase-specific receipts and pins the route for the run',async t=>{
  const {f,config}=await setup(t);
  const a=roleBridge(f,'a',"const text='primary'"),b=roleBridge(f,'b',"const text='selected alternative'"),c=roleBridge(f,'c',"const text='unauthorized alternative'");
  const history=join(f.dir,'history');mkdirSync(history);
  roleConfig(config,[a,b,c],[{agentId:'a',phases:['expert','debate']},{agentId:'b',phases:['expert','debate']},{agentId:'c',phases:['expert','debate']}],{historyDir:history,adaptiveRoutes:[{primary:'a',candidates:['b']}]});
  const {readExternalRoleHistory,recordExternalRoleReceipt,externalRouteKey}=await import('../dist/index.js');
  const {randomUUID}=await import('node:crypto');
  const receipt=(agent,phase='expert')=>({agentId:agent.id,routeKey:externalRouteKey(agent),phase,status:'completed',cleanup:'exited',durationMs:100,requestId:randomUUID(),identity:'correlated-not-authenticated',advisory:true});
  for(let i=0;i<8;i++){assert.equal(recordExternalRoleReceipt(history,receipt(b),true),true);assert.equal(recordExternalRoleReceipt(history,receipt(c),true),true);}
  for(let i=0;i<8;i++)assert.equal(recordExternalRoleReceipt(history,receipt(a,'chair'),true),true);
  const one=receipt(b);assert.equal(recordExternalRoleReceipt(history,one,true),true);assert.equal(recordExternalRoleReceipt(history,one,false),false);
  config.experts=[{name:'build',model:'external/a'},{name:'plan',model:LM}];
  const r=await new Consilium(config).run('synthetic',{rounds:2});
  assert.equal(r.success,true,JSON.stringify(r.metadata));
  assert.deepEqual(r.metadata.externalRoleRouting.selections.map(s=>[s.requestedModel,s.selectedModel,s.reason]),[['external/a','external/b','observed-reliability']]);
  assert.deepEqual(r.metadata.modelAttempts.filter(a=>a.agent==='build').map(a=>[a.phase,a.requestedModel]),[['expert','external/b'],['debate','external/b']]);
  assert.equal(config.experts[0].model,'external/a');
  const h=readExternalRoleHistory(history,config.externalRolePolicy.registry,'expert');assert.equal(h.metrics.find(m=>m.agentId==='b').samples,10);
  const stored=JSON.parse(readFileSync(join(history,one.requestId+'.json'),'utf8'));
  assert.deepEqual(Object.keys(stored).sort(),['agentId','durationMs','phase','recordedAt','requestId','routeKey','schemaVersion','status']);
  const file=join(history,one.requestId+'.json');
  writeFileSync(file,JSON.stringify(stored).replace('"status":"valid"','"status":"unavailable","status":"valid"'));
  const ambiguous=readExternalRoleHistory(history,config.externalRolePolicy.registry,'expert');
  assert.equal(ambiguous.malformed,1);assert.equal(ambiguous.metrics.find(m=>m.agentId==='b').samples,9);
});
test('adaptive routing preserves fixed primary on missing, corrupt or insufficient history and denies new authority',async t=>{
  const {f,config}=await setup(t);
  const a=roleBridge(f,'a',"const text='primary'"),b=roleBridge(f,'b',"const text='alternative'");
  const history=join(f.dir,'history');mkdirSync(history);
  roleConfig(config,[a,b],[{agentId:'a',phases:['expert','debate']},{agentId:'b',phases:['expert','debate']}],{historyDir:history,adaptiveRoutes:[{primary:'a',candidates:['b']}]});
  const {createExternalSelector,parseExternalRolePolicy}=await import('../dist/index.js');
  const {randomUUID}=await import('node:crypto');
  assert.equal(createExternalSelector(parseExternalRolePolicy(config.externalRolePolicy))('external/a','expert').reason,'insufficient-evidence');
  writeFileSync(join(history,randomUUID()+'.json'),'bad JSON');
  assert.equal(createExternalSelector(parseExternalRolePolicy(config.externalRolePolicy))('external/a','expert').reason,'history-unavailable');
  assert.throws(()=>parseExternalRolePolicy({...config.externalRolePolicy,roles:[{agentId:'a',phases:['expert','debate']},{agentId:'b',phases:['expert']}]}),/lacks primary phase/);
  assert.throws(()=>assertTextRuntimeConfig({...config,hybridRoutes:config.hybridRoutes.filter(r=>r.model!=='external/b')}),/all be explicitly mapped/);
});

test('run-scoped external device slots serialize local subprocesses and block uncertain cleanup',async t=>{
  const {f,config}=await setup(t);
  const log=join(f.dir,'role-log.txt');
  const body="const fs=await import('node:fs');fs.appendFileSync("+JSON.stringify(log)+",p.agentId+':start\\n');await new Promise(r=>setTimeout(r,150));fs.appendFileSync("+JSON.stringify(log)+",p.agentId+':end\\n');const text='role reply'";
  const a=roleBridge(f,'a',body),b=roleBridge(f,'b',body);
  roleConfig(config,[a,b],[{agentId:'a',phases:['expert']},{agentId:'b',phases:['expert']}]);
  config.experts=[{name:'build',model:'external/a'},{name:'plan',model:'external/b'}];config.retry={...config.retry,maxConcurrency:3};
  const r=await new Consilium(config).run('synthetic');
  assert.equal(r.success,true);
  const rows=readFileSync(log,'utf8').trim().split('\n');
  assert.deepEqual(rows,['a:start','a:end','b:start','b:end']);
  assert.ok(r.metadata.modelAttempts.find(a=>a.requestedModel==='external/b').queueMs>100);
  const slow=roleBridge(f,'slow',"await new Promise(r=>setTimeout(r,15000));const text='late'");
  roleConfig(config,[slow],[{agentId:'slow',phases:['expert']}]);
  // Use only the new registry and routes for the second council.
  config.hybridRoutes=config.hybridRoutes.filter(r=>r.runtime!=='external-agent'||r.model==='external/slow');
  config.experts=[{name:'build',model:'external/slow',timeout:1200},{name:'plan',model:'external/slow',timeout:6000},{name:'general',model:OC}];
  const stopped=await new Consilium(config).run('synthetic');
  const attempts=stopped.metadata.modelAttempts.filter(a=>a.runtime==='external-agent');
  assert.equal(attempts.length,2);
  assert.equal(attempts[0].externalReceipt.status,'timeout');
  assert.equal(attempts[0].externalReceipt.cleanup,'termination-requested');
  assert.equal(attempts[1].dispatchSkipped,true);
  assert.equal(attempts[1].errorCode,'EXTERNAL_FAILED');
});

test('external benchmark scores exact answers including failures without exposing prompts or answers',async t=>{
  const {f,config}=await setup(t);
  const a=roleBridge(f,'a',"const text=p.task.includes('case-two')?'wrong':'correct'");
  const b=roleBridge(f,'b',"const text='correct'");
  const registry={schemaVersion:1,allowExport:true,agents:[a,b]};
  const manifest={schemaVersion:1,caseTimeoutMs:5000,cases:[{id:'one',task:'case-one private prompt',expected:'correct'},{id:'two',task:'case-two private prompt',expected:'correct'}]};
  const {benchmarkExternalAgents,prepareExternalBenchmark}=await import('../dist/index.js');
  const plan=prepareExternalBenchmark(registry,manifest,{agentIds:['a','b'],timeoutMs:10000});
  const result=await benchmarkExternalAgents(registry,manifest,{agentIds:['a','b'],timeoutMs:10000});
  assert.equal(result.manifestHash,plan.manifestHash);
  assert.deepEqual(result.metrics.map(m=>[m.agentId,m.planned,m.completed,m.correct,m.exactMatchRate,m.reportedCost]),[['a',2,2,1,.5,null],['b',2,2,2,1,null]]);
  assert.ok(!JSON.stringify(result).includes('private prompt'));
  assert.ok(result.results.every(r=>!('text'in r)&&!('expected'in r)));
  assert.throws(()=>prepareExternalBenchmark(registry,manifest,{agentIds:['a','missing'],timeoutMs:10000}),/trusted registry/);
  const controller=new AbortController();controller.abort();
  const stopped=await benchmarkExternalAgents(registry,manifest,{agentIds:['a'],timeoutMs:10000,signal:controller.signal});
  assert.equal(stopped.cancelled,true);assert.equal(stopped.metrics[0].exactMatchRate,0);assert.ok(stopped.results.every(r=>r.status==='skipped'));
  const registryPath=join(f.dir,'registry.json'),manifestPath=join(f.dir,'benchmark.json');
  writeFileSync(registryPath,JSON.stringify(registry));writeFileSync(manifestPath,JSON.stringify(manifest));
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const flags=['agent-dispatch','--external-registry',registryPath,'--external-agent','a','--external-benchmark',manifestPath,'--run-deadline','10000'];
  const run=args=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:f.dir,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  const preview=await run([...flags,'--dry-run']);assert.equal(preview.code,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).execution,false);assert.equal(JSON.parse(preview.stdout).attempts,2);
  const executed=await run(flags);assert.equal(executed.code,0,executed.stderr);assert.equal(JSON.parse(executed.stdout).metrics[0].exactMatchRate,.5);
});

test('distributed role scheduler overlaps distinct synthetic RDC devices but serializes a shared device',async t=>{
  const {f,config}=await setup(t);
  const script=join(f.dir,'rdc-gateway.mjs'),log=join(f.dir,'rdc-role-log.txt');
  writeFileSync(script,"import {createInterface} from 'node:readline';import {appendFileSync,readFileSync} from 'node:fs';const log="+JSON.stringify(log)+";for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));continue;}if(m.method!=='tools/call')continue;const {name,arguments:a}=m.params;let r;if(name==='start_agent_run'){appendFileSync(log,a.deviceId+':'+a.model+':start\\n');r={runId:a.model,agent:a.agent,status:'running',events:[],nextCursor:0,totalEvents:0};}else if(name==='read_agent_stream'){const end=Date.now()+5000;while(!readFileSync(log,'utf8').includes('device-two:second:start')&&Date.now()<end)await new Promise(r=>setTimeout(r,25));await new Promise(r=>setTimeout(r,100));appendFileSync(log,a.deviceId+':'+a.runId+':end\\n');r={runId:a.runId,agent:'codex',status:'completed',events:[{v:1,run_id:a.runId,seq:1,ts:'2026-12-07T10:00:00Z',agent:'codex',event:'text',payload:{text:'Remote review'}}],nextCursor:1,totalEvents:1,hasMore:false,exitCode:0};}else process.exit(3);console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(r)}]}}));}");
  const agents=['first','second','third'].map((id,i)=>({id,kind:'lv24-rdc',transport:'rdc',executable:process.execPath,args:[script],deviceId:i===1?'device-two':'device-one',remoteAgent:'codex',remoteCwd:'C:\\isolated',model:id}));
  roleConfig(config,agents,agents.map(a=>({agentId:a.id,phases:['expert']})));
  config.experts=agents.map((a,i)=>({name:['build','plan','explore'][i],model:'external/'+a.id,timeout:20000}));
  config.retry={...config.retry,maxConcurrency:3};
  const r=await new Consilium(config).run('synthetic');
  assert.equal(r.success,true,JSON.stringify(r.experts));
  assert.ok(r.metadata.modelAttempts.filter(a=>a.runtime==='external-agent').every(a=>a.success&&a.externalReceipt.cleanup==='remote-terminal'));
  const rows=readFileSync(log,'utf8').trim().split('\n');
  const firstEnd=rows.indexOf('device-one:first:end');
  assert.ok(rows.indexOf('device-two:second:start')<firstEnd);
  assert.ok(rows.indexOf('device-one:third:start')>firstEnd);
});

test('local hybrid replay uses current explicit config and complete original model receipts',async t=>{
  const {f,config}=await setup(t);
  const local='ollama/opencode-local:latest';
  config.hybridRoutes=[{model:OLL,runtime:'ollama-text'},{model:LM,runtime:'lmstudio-text'},{model:local,runtime:'opencode'}];
  config.localOnly=true;config.hybridAllowCloud=false;
  config.experts=[{name:'build',model:OLL},{name:'plan',model:LM}];config.chair.model=local;
  config.artifacts=join(f.dir,'artifacts');
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(r.success,true);
  assert.match(r.metadata.hybridReplay.fingerprint,/^[a-f0-9]{64}$/);
  const {loadArtifact}=await import('../dist/infrastructure/artifacts/store.js');
  const {applyReplayPlan}=await import('../dist/application/replay.js');
  const artifact=loadArtifact(r.metadata.artifacts.id,config.artifacts);
  const trusted=mergeWithDefaults(config);
  const replay=applyReplayPlan(trusted,artifact,{artifacts:false});
  assert.equal(replay.plan.task,'synthetic task');assert.equal(trusted.artifacts,false);
  assert.deepEqual(trusted.hybridRoutes,config.hybridRoutes);
  const repeated=await new Consilium(trusted).run(replay.plan.task);
  assert.equal(repeated.success,true);
  assert.equal(repeated.metadata.hybridReplay.fingerprint,r.metadata.hybridReplay.fingerprint);
  for(const override of [{localOnly:false},{hybridAllowCloud:true},{ollamaPort:config.ollamaPort+1},{fallbackModels:[LM]},{rounds:2},{findings:!config.findings},{smartExperts:true}]){
    assert.throws(()=>applyReplayPlan({...mergeWithDefaults(config),...override},artifact),/Hybrid replay is disabled/);
  }
  const changed=structuredClone(artifact);changed.metadata.modelAttempts[0].observedModels=[LM];
  assert.throws(()=>applyReplayPlan(mergeWithDefaults(config),changed),/Hybrid replay is disabled/);
  const altered=structuredClone(artifact);altered.experts[0].model=LM;
  assert.throws(()=>applyReplayPlan(mergeWithDefaults(config),altered),/does not match configured roles/);
});

test('RDC external role admits only live memory and retains device lease on ambiguous start',async t=>{
  const {f,config}=await setup(t);
  const script=join(f.dir,'cluster-gateway.mjs'),log=join(f.dir,'cluster-calls.txt'),mode=join(f.dir,'mode.txt'),leaseDir=join(f.dir,'leases');mkdirSync(leaseDir);
  const inventory={schemaVersion:1,sampledAt:new Date().toISOString(),hardware:{host:{platform:'win32',arch:'x64',logicalCpus:22,availableParallelism:22,ramTotalBytes:96*1073741824,ramFreeBytes:32*1073741824},nvidia:{status:'ok',gpus:[{index:0,name:'Synthetic GPU',totalMiB:16303,freeMiB:12000,usedMiB:4303,utilizationPercent:5}]}},providers:{ollama:{loaded:{status:'unavailable'}},lmstudio:{advertised:{status:'unavailable'}}}};
  writeFileSync(script,"import {createInterface} from 'node:readline';import {appendFileSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';const log="+JSON.stringify(log)+",mode=readFileSync("+JSON.stringify(mode)+",'utf8'),leaseDir="+JSON.stringify(leaseDir)+",inv="+JSON.stringify(inventory)+";for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));continue;}if(m.method!=='tools/call')continue;const {name,arguments:a}=m.params;appendFileSync(log,name+'\\n');if(readdirSync(leaseDir).length!==1)process.exit(4);let r;if(name==='list_devices')r={devices:[{deviceId:'dev-test',online:true}]};else if(name==='execute_command'){if(a.shell!==false||a.args[1]!=='inventory'||a.args[2]!=='--json')process.exit(2);inv.sampledAt=new Date().toISOString();if(mode==='stale'){inv.sampledAt='2000-01-01T00:00:00Z';}if(mode==='low'){inv.hardware.nvidia.gpus[0].freeMiB=100;}r={exitCode:0,timedOut:false,truncated:false,stdout:JSON.stringify(inv)};}else if(name==='start_agent_run'){if(mode==='lost')process.exit(3);if(mode==='tampered')writeFileSync(join(leaseDir,readdirSync(leaseDir)[0]),'replaced lease');r={runId:'remote-test',agent:'codex',status:'completed',events:[{v:1,run_id:'remote-test',seq:1,ts:'2026-12-07T10:00:00Z',agent:'codex',event:'text',payload:{text:'Remote answer'}}],nextCursor:1,totalEvents:1,exitCode:0};}else process.exit(3);console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(r)}]}}));}");
  const a={id:'remote',kind:'lv24-rdc',transport:'rdc',executable:process.execPath,args:[script],deviceId:'dev-test',remoteAgent:'codex',remoteCwd:'C:\\isolated',model:'test-model'};
  roleConfig(config,[a],[{agentId:'remote',phases:['expert']}],{clusterResources:{inventory:{gateway:{executable:a.executable,args:a.args},targets:[{deviceId:a.deviceId,nodePath:'C:\\node.exe',cliPath:'C:\\consilium\\main.js'}]},leaseDir,devices:[{deviceId:a.deviceId,gpuIndex:0,budget:{vramMiB:14000,ramMiB:30000},reserve:{vramMiB:1000,ramMiB:2000}}],profiles:[{agentId:'remote',vramMiB:8000,ramMiB:10000}]}});
  config.experts=[{name:'build',model:'external/remote',timeout:15000},{name:'plan',model:LM}];
  const fs=await import('node:fs');
  for(const scenario of ['stale','low','ok','tampered','lost']){
    writeFileSync(mode,scenario);writeFileSync(log,'');
    const r=await new Consilium(config).run('synthetic task');
    const attempt=r.metadata.modelAttempts.find(x=>x.runtime==='external-agent');
    const calls=readFileSync(log,'utf8').trim().split('\n');
    if(scenario==='stale'){assert.equal(attempt.errorCode,'RESOURCE_LIMIT');assert.equal(attempt.resourceAdmission.decision,'telemetry-unavailable');assert.deepEqual(calls,['list_devices','execute_command']);assert.equal(fs.readdirSync(leaseDir).length,0);}
    else if(scenario==='low'){assert.equal(attempt.errorCode,'RESOURCE_LIMIT');assert.equal(attempt.resourceAdmission.decision,'insufficient-live-memory');assert.deepEqual(calls,['list_devices','execute_command']);assert.equal(fs.readdirSync(leaseDir).length,0);}
    else if(scenario==='ok'){assert.equal(attempt.success,true,JSON.stringify(attempt));assert.equal(attempt.resourceAdmission.decision,'admitted');assert.equal(attempt.externalReceipt.leaseStatus,'released');assert.deepEqual(calls,['list_devices','execute_command','start_agent_run']);assert.equal(fs.readdirSync(leaseDir).length,0);}
    else if(scenario==='tampered'){
      assert.equal(attempt.success,false);assert.equal(attempt.externalReceipt.status,'failed');
      assert.equal(attempt.externalReceipt.cleanup,'remote-terminal');assert.equal(attempt.externalReceipt.leaseStatus,'release-unconfirmed');
      assert.equal(r.experts.find(x=>x.agent==='build').text,'');
      assert.equal(fs.readdirSync(leaseDir).length,1);
      const file=join(leaseDir,fs.readdirSync(leaseDir)[0]);assert.equal(readFileSync(file,'utf8'),'replaced lease');
      fs.unlinkSync(file); // fixture only, after validating failure and no mutation
    }
    else{assert.equal(attempt.success,false);assert.equal(attempt.externalReceipt.leaseStatus,'retained');assert.equal(fs.readdirSync(leaseDir).length,1);}
  }
  // Use a fresh fixture directory only. Never remove a real retained lease.
  const retained=join(leaseDir,fs.readdirSync(leaseDir)[0]);fs.unlinkSync(retained);
  writeFileSync(mode,'tampered');writeFileSync(log,'');
  config.experts=[{name:'build',model:'external/remote',timeout:15000},{name:'plan',model:'external/remote',timeout:15000}];
  const blocked=await new Consilium(config).run('synthetic queued task');
  const attempts=blocked.metadata.modelAttempts.filter(x=>x.runtime==='external-agent');
  assert.equal(attempts.length,2);
  assert.equal(attempts.filter(x=>x.externalReceipt?.leaseStatus==='release-unconfirmed').length,1);
  assert.equal(attempts.filter(x=>x.dispatchSkipped&&x.errorCode==='EXTERNAL_FAILED').length,1);
  assert.equal(readFileSync(log,'utf8').trim().split('\n').filter(x=>x==='start_agent_run').length,1);
  assert.equal(fs.readdirSync(leaseDir).length,1);
  const policy=config.externalRolePolicy;
  assert.throws(()=>assertTextRuntimeConfig({...config,externalRolePolicy:{...policy,perDeviceConcurrency:2}}),/device-wide lease slot/);
  assert.throws(()=>assertTextRuntimeConfig({...config,externalRolePolicy:{...policy,clusterResources:{...policy.clusterResources,profiles:[]}}}),/clusterResourcePolicy/);
});

test('direct API transport participates in hybrid roles without CLI subprocess or fake cost',async t=>{
  const {config}=await setup(t);
  const api=await endpoint(t,(_req,res,body)=>json(res,{model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'API synthetic review'}}],usage:{prompt_tokens:11,completion_tokens:3}}));
  const agent={id:'api-review',kind:'custom',transport:'api',api:{provider:'local-compatible',model:'test-model',maxOutputTokens:128,port:api.port}};
  roleConfig(config,[agent],[{agentId:agent.id,phases:['expert','debate','chair']}]);
  config.experts=[{name:'build',model:'external/api-review'},{name:'plan',model:LM}];
  config.chair.model='external/api-review';
  config.hybridRoutes=config.hybridRoutes.filter(x=>x.runtime!=='opencode');
  config.opencodePath='C:\\not-installed\\opencode.exe';
  const r=await new Consilium(config).run('synthetic task',{rounds:2});
  assert.equal(r.success,true,JSON.stringify(r.metadata));
  assert.equal(api.calls.length,3);
  assert.ok(api.calls.every(c=>c.path==='/v1/chat/completions'&&c.body.model==='test-model'&&c.body.max_tokens===128));
  const attempts=r.metadata.modelAttempts.filter(a=>a.runtime==='external-agent');
  assert.deepEqual(attempts.map(a=>a.phase),['expert','debate','chair']);
  assert.ok(attempts.every(a=>a.success&&a.externalReceipt.providerUsage.reportedModel==='test-model'&&a.usage.inputTokens===11&&a.usage.outputTokens===3&&a.usage.cost===undefined));
  assert.equal(r.metadata.costTelemetry,'missing');
  assert.equal(r.usage.cost,undefined);
});

test('budgeted direct API council refuses chair after cumulative budget is exhausted without calling server',async t=>{
  const {f,config}=await setup(t);
  const api=await endpoint(t,(_req,res,body)=>json(res,{model:body.model,choices:[{finish_reason:'stop',message:{role:'assistant',content:'API synthetic review'}}],usage:{prompt_tokens:11,completion_tokens:3}}));
  const a={id:'api-review',kind:'custom',transport:'api',api:{provider:'local-compatible',model:'test-model',maxOutputTokens:128,port:api.port}};
  roleConfig(config,[a],[{agentId:a.id,phases:['expert','chair']}]);
  config.experts=[{name:'build',model:'external/api-review'}];
  config.chair.model='external/api-review';
  config.hybridRoutes=[{model:'external/api-review',runtime:'external-agent'}];
  const dir=join(f.dir,'budget');mkdirSync(dir);
  config.externalRolePolicy.registry.apiBudget={ledgerDir:dir,budgetId:'council',maxMicrousd:0,maxRequests:1,maxReservedTokens:100000,cards:[{provider:'local-compatible',model:'test-model',inputTokenCeiling:32768,inputMicrousdPerMillion:0,outputMicrousdPerMillion:0,priceAsOf:'2026-12-01'}]};
  const r=await new Consilium(config).run('synthetic task');
  assert.equal(api.calls.length,1);
  assert.equal(r.success,false);
  const attempts=r.metadata.modelAttempts.filter(a=>a.runtime==='external-agent');
  assert.equal(attempts[0].externalReceipt.apiAdmission.admitted,true);
  assert.equal(attempts[1].errorCode,'COST_LIMIT');
  assert.equal(attempts[1].externalReceipt.apiAdmission.reason,'budget-or-quota-exhausted');
});
