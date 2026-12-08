import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseGgufHeader,scanGguf,rankLocalProfiles} from '../dist/index.js';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function fixture(t){const d=mkdtempSync(join(tmpdir(),'consilium-w13-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
test('bounded GGUF discovery reads headers only, rejects invalid files and honors scope',t=>{
  const d=fixture(t);const h=Buffer.alloc(24);h.write('GGUF');h.writeUInt32LE(3,4);h.writeBigUInt64LE(311n,8);h.writeBigUInt64LE(27n,16);
  assert.deepEqual(parseGgufHeader(h),{version:3,tensorCount:311,metadataCount:27});
  writeFileSync(join(d,'model-Q4_K_M.gguf'),h);writeFileSync(join(d,'bad.gguf'),'bad');mkdirSync(join(d,'nested'));writeFileSync(join(d,'nested','part-00001-of-00002.gguf'),h);mkdirSync(join(d,'ignored'));writeFileSync(join(d,'ignored','ignored.gguf'),h);
  try{symlinkSync(join(d,'nested'),join(d,'link'),process.platform==='win32'?'junction':'dir');}catch{}
  const p={root:d,maxDepth:2,maxEntries:20,maxModels:10,maxFileBytes:30,excludeDirectories:['ignored']};
  assert.equal(scanGguf(p,{dryRun:true}).execution,false);
  const r=scanGguf(p);assert.equal(r.models.length,2);assert.equal(r.rejected,1);assert.equal(r.excludedDirectories,1);assert.equal(r.models[0].quantizationHint,'Q4_K_M');assert.ok(r.models[1].split);assert.ok(r.models.every(m=>m.withinFileBudget));
  assert.equal(scanGguf({...p,maxEntries:1}).truncated,true);
  assert.throws(()=>scanGguf({...p,excludeDirectories:['..']}));
  h.writeUInt32LE(5,4);assert.throws(()=>parseGgufHeader(h),/version/);
});
test('profile ranking requires a complete matched matrix and configuration fingerprints',()=>{
  const cases=['a','b','c'].map(id=>({id,task:'Task '+id,expected:id}));
  const profiles=[{id:'cpu',model:'test',runtime:'test-runtime',gpuLayers:0,contextTokens:1024,kv:'f16'},{id:'gpu',model:'test',runtime:'test-runtime',gpuLayers:99,contextTokens:4096,kv:'q8_0'}];
  const measurements=profiles.flatMap(p=>cases.map(c=>({profileId:p.id,caseId:c.id,caseHash:hash(cases),profileHash:hash(p),completed:true,correct:true,wallMs:p.id==='cpu'?100:20,ttftMs:10,peakRamMiB:1000,peakVramMiB:p.id==='cpu'?200:400})));
  const input={cases,profiles,measurements,minCorrect:3,maxVramMiB:500,maxRamMiB:2000};
  assert.equal(rankLocalProfiles(input).recommendedProfile,'gpu');
  assert.equal(rankLocalProfiles({...input,maxVramMiB:300}).recommendedProfile,'cpu');
  assert.equal(rankLocalProfiles({...input,maxVramMiB:100}).status,'insufficient');
  const wrong=structuredClone(input);wrong.measurements[3].correct=false;assert.equal(rankLocalProfiles(wrong).recommendedProfile,'cpu');
  const missing=structuredClone(input);missing.measurements[3].peakVramMiB=null;assert.equal(rankLocalProfiles(missing).recommendedProfile,'cpu');
  const tamper=structuredClone(input);tamper.profiles[1].contextTokens=8192;assert.throws(()=>rankLocalProfiles(tamper),/Invalid observation/);
  assert.throws(()=>rankLocalProfiles({...input,measurements:[...measurements.slice(0,-1),measurements[0]]}),/Duplicate observation/);
});
