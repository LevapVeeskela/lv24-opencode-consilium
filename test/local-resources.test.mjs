import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateQuantizedWeightMiB,estimateTransformerMemory,parseLocalResourcePolicy,decideResourceAdmission,fitsEnvelope} from '../dist/index.js';
import {isRetryable} from '../dist/infrastructure/opencode/retry.js';
import {cloneConfig,mergeWithDefaults,loadConfig} from '../dist/config.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const policy=()=>({gpuIndex:0,budget:{vramMiB:12000,ramMiB:20000},reserve:{vramMiB:1024,ramMiB:2048},models:[{model:'ollama/a:latest',vramMiB:6000,ramMiB:4000},{model:'lmstudio/b',vramMiB:5000,ramMiB:8000}]});
test('dense transformer estimates KV using GQA heads, sequences, precision and overhead',()=>{
  const args={residentWeightMiB:8192,layers:32,kvHeads:8,headDim:128,contextTokens:8192,sequences:1,kvBits:16,workspaceMiB:512,overheadPercent:10};
  assert.deepEqual(estimateTransformerMemory(args),{weightMiB:8192,kvMiB:1024,workspaceMiB:512,totalMiB:10701,kind:'advisory-dense-transformer'});
  assert.equal(estimateTransformerMemory({...args,sequences:2,kvBits:8}).kvMiB,1024);
  assert.throws(()=>estimateTransformerMemory({...args,kvBits:3}),/Invalid KV/);
  assert.throws(()=>estimateTransformerMemory({...args,contextTokens:1048576,sequences:1048576}),/exceeds supported/);
  assert.throws(()=>estimateTransformerMemory({...args,layers:0}),/Invalid memory estimate/);
});
test('strict resource policy rejects unknown keys, duplicate or unsafe profiles and impossible budgets',()=>{
  const p=policy();assert.deepEqual(parseLocalResourcePolicy(p),p);
  for(const bad of [{...p,gpuIndex:-1},{...p,budget:{...p.budget,vramMiB:1}},{...p,reserve:{...p.reserve,ramMiB:1.2}},{...p,models:[p.models[0],p.models[0]]},{...p,models:[{...p.models[0],model:'ollama/cloud:latest'}]},{...p,models:[{...p.models[0],ramMiB:0}]},{...p,extra:true}])assert.throws(()=>parseLocalResourcePolicy(bad),/localResourcePolicy/);
});
test('admission checks both budgets and live free memory, does not discount residency',()=>{
  const p=policy(),need={vramMiB:6000,ramMiB:4000},active={vramMiB:5000,ramMiB:8000};
  assert.equal(fitsEnvelope(need,active,p.budget),true);
  assert.deepEqual(decideResourceAdmission(p,need,active,{vramMiB:14000,ramMiB:30000}),{requested:need,active,available:p.budget,decision:'admitted'});
  assert.equal(decideResourceAdmission(p,need,active,{vramMiB:11000,ramMiB:30000}).decision,'insufficient-live-memory');
  assert.equal(decideResourceAdmission(p,need,active,{vramMiB:14000,ramMiB:13000}).decision,'insufficient-live-memory');
  assert.equal(decideResourceAdmission(p,need,active,undefined).decision,'telemetry-unavailable');
  assert.equal(isRetryable('RESOURCE_LIMIT'),false);
});
test('resource policy cloning is isolated and untrusted project config cannot enable it',t=>{
  const p=policy(),config=mergeWithDefaults({runtime:'mixed-text',localResourcePolicy:p});
  p.models[0].ramMiB=1;assert.equal(config.localResourcePolicy.models[0].ramMiB,4000);
  const c=cloneConfig(config);c.localResourcePolicy.budget.ramMiB=1;
  assert.equal(config.localResourcePolicy.budget.ramMiB,20000);
  const dir=mkdtempSync(join(tmpdir(),'local-resource-policy-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'config.json');writeFileSync(path,JSON.stringify(config));
  assert.equal(loadConfig(path,{trustProjectConfig:false}).config.localResourcePolicy,undefined);
  assert.deepEqual(loadConfig(path,{trustProjectConfig:true}).config.localResourcePolicy,config.localResourcePolicy);
});

test('quantized weight estimate uses total parameters and effective bit rate',()=>{
  assert.equal(estimateQuantizedWeightMiB(8_388_608,4),4);
  assert.equal(estimateQuantizedWeightMiB(8_388_608,4.5,2),7);
  for(const [p,b] of [[0,4],[8,NaN],[8,0],[1e13,4]])assert.throws(()=>estimateQuantizedWeightMiB(p,b),/Invalid quantized/);
});
