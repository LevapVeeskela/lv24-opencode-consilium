import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {runBenchmark} from '../dist/application/eval.js';
import {validateBenchmark,renderBenchmarkReport} from '../scripts/benchmark-report.mjs';
const script=fileURLToPath(new URL('../scripts/eval-report.mjs',import.meta.url));
const fixture={name:'case | <script>alert(1)</script>',task:'review',expected:{mustFind:[{claimIncludes:'missing guard'}],mustNotFind:[]}};
const finding={fingerprint:'f_a',severity:'high',category:'security',claim:'missing guard',sources:[],contested:false,rejectedBy:[]};
async function sample(adversarial){
  return runBenchmark([fixture],{model:'ollama/model',repeats:1,seed:0,deadlineMs:5000,...(adversarial?{adversarial:true}:{})},async(_f,arm)=>{
    const extended=arm==='skeptic-judge'||arm==='revision-loop';
    return {findings:arm==='single-agent'||arm==='skeptic-judge'?[]:[finding],
      initialFindings:arm==='revision-loop'?[]:undefined,
      review:extended?{recommendation:'accept',judgeStatus:'completed',...(arm==='revision-loop'?{selectedRound:1,revisionAttempts:1}:{})}:undefined,
      latencyMs:20,attempts:[{usage:{cost:0.1,inputTokens:10,outputTokens:5}}]};
  });
}
test('benchmark report renders both schemas, escapes untrusted table content and computes review metrics',async()=>{
  for(const extended of [false,true]){
    const v=await sample(extended);
    const report=renderBenchmarkReport(v);
    assert.match(report,/Architecture comparison/);
    assert.match(report,/case \\\| &lt;script&gt;/);
    assert.ok(!report.includes('<script>'));
    assert.equal(validateBenchmark(v).summaries.length,extended?5:3);
    if(extended){
      assert.match(report,/Adversarial review/);
      assert.match(report,/Accepted reference disagreements/);
      assert.equal(validateBenchmark(v).summaries[3].review.acceptedReferenceDisagreements,1);
      assert.equal(validateBenchmark(v).summaries[4].review.meanRecallDelta,1);
    }else assert.doesNotMatch(report,/Adversarial review/);
  }
});
test('benchmark report rejects invalid paired coverage and corrupted aggregate counts',async()=>{
  const v=await sample(true);
  for(const mutate of [x=>x.rows.pop(),x=>x.rows.push(x.rows[0]),x=>x.summaries[0].recall=0.8,x=>x.rows[0].caught=100,x=>x.comparisons[0].wins=100]){
    const copy=structuredClone(v);mutate(copy);assert.throws(()=>validateBenchmark(copy),/benchmark: invalid/);
  }
});
test('benchmark-report CLI check is nonmutating; invalid inputs cannot overwrite valid report',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bench-report-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'input.json'),out=join(dir,'out.md');
  const v=await sample(true);
  writeFileSync(path,JSON.stringify(v));
  const run=(...args)=>spawnSync(process.execPath,[script,'--benchmark',path,'--out',out,...args],{cwd:dir,encoding:'utf8'});
  assert.equal(run('--check').status,0);assert.equal(existsSync(out),false);
  const completed=run();assert.equal(completed.status,0,completed.stderr);
  const original=readFileSync(out,'utf8');assert.match(original,/Adversarial review/);
  v.rows.pop();writeFileSync(path,JSON.stringify(v));
  assert.equal(run().status,1);assert.equal(readFileSync(out,'utf8'),original);
});
