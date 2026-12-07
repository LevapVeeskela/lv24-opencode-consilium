import test from 'node:test';
import assert from 'node:assert/strict';
import { Consilium, createBudgetReservations } from '../dist/index.js';
import { createCostTracker } from '../dist/domain/council/fallback.js';
import { callAgent } from '../dist/infrastructure/opencode/calls.js';
import { parseArgs } from '../dist/interfaces/cli/args.js';
import { createFakeOpenCode, createFakeConfig, cleanupDir } from './helpers/fake-opencode.mjs';

const block='\x60\x60\x60json\n'+JSON.stringify({findings:[{claim:'Missing guard',severity:'high',category:'security',evidence:'guard absent'}],rejected:[]})+'\n\x60\x60\x60';
const usage="console.log(JSON.stringify({type:'step_finish',part:{cost:0.1,tokens:{input:10,output:5}}}));";
test('budget reservations: concurrent experts cannot consume protected chair and judge capacity',async()=>{
  const f=createFakeOpenCode("await new Promise(r=>setTimeout(r,200)); emit("+JSON.stringify(block)+");"+usage);
  try{
    const budgetPolicy={limitMicros:700000,estimates:{expert:300000,chair:250000,judge:150000},protect:['chair','judge']};
    const cfg=createFakeConfig(f.opencodePath,f.dir,{findings:true,readOnly:true,judgeModel:'ollama/judge',budgetPolicy});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.experts.filter(e=>e.success).length,1);
    assert.equal(r.experts.filter(e=>e.errorCode==='COST_LIMIT').length,1);
    assert.equal(r.chair.success,true);
    assert.deepEqual(r.metadata.modelAttempts.map(a=>a.phase),['expert','chair','judge']);
    const b=r.metadata.budgetReservations;
    assert.equal(b.admissions,3);assert.equal(b.denied,1);assert.equal(b.pendingCalls,0);assert.equal(b.protectedMicros,0);
    assert.equal(b.knownSpentMicros,300000);assert.equal(r.metadata.cost.spent,.3);assert.equal(r.usage.inputTokens,30);
  }finally{cleanupDir(f.dir);}
});
test('budget reservations: unknown usage blocks chair and releases unused protection',async()=>{
  const f=createFakeOpenCode("emit('ok');");
  try{
    const cfg=createFakeConfig(f.opencodePath,f.dir,{experts:[{name:'build'}],budgetPolicy:{limitMicros:1000000,estimates:{expert:100000,chair:100000},protect:['chair']}});
    const r=await new Consilium(cfg).run('review');
    assert.equal(r.chair.errorCode,'COST_LIMIT');
    assert.equal(r.metadata.modelAttempts.length,1);
    const b=r.metadata.budgetReservations;
    assert.equal(b.unknownCalls,1);assert.equal(b.pendingCalls,0);assert.equal(b.protectedMicros,0);assert.equal(b.availableMicros,0);
  }finally{cleanupDir(f.dir);}
});
test('budget reservations: fallback is separately admitted or denied without double charging',async()=>{
  const f=createFakeOpenCode(usage+"if(args.includes('--model=ollama/primary')){process.stderr.write('Model unavailable');process.exitCode=1;}else emit('ok');");
  try{
    for(const limitMicros of [250000,400000]){
      const ledger=createBudgetReservations({limitMicros,estimates:{expert:200000}});
      const tracker=createCostTracker(limitMicros/1000000,ledger);
      const cfg=createFakeConfig(f.opencodePath,f.dir,{fallbackModels:['ollama/backup']});
      const attempts=[];
      const r=await callAgent('build','review',cfg,{model:'ollama/primary',retries:0,costTracker:tracker,modelAttempts:attempts});
      assert.equal(r.success,limitMicros===400000);
      assert.equal(attempts.length,limitMicros===400000?2:1);
      assert.equal(ledger.report().knownSpentMicros,limitMicros===400000?200000:100000);
      assert.equal(ledger.report().pendingCalls,0);
      assert.equal(tracker.report().spent,limitMicros===400000?.2:.1);
      if(limitMicros===250000)assert.equal(r.errorCode,'COST_LIMIT');
    }
  }finally{cleanupDir(f.dir);}
});
test('budget reservations: retry must obtain another reservation',async()=>{
  const f=createFakeOpenCode(usage+"process.stderr.write('Synthetic failure');process.exitCode=1;");
  try{
    const ledger=createBudgetReservations({limitMicros:250000,estimates:{expert:200000}});
    const tracker=createCostTracker(.25,ledger);
    const attempts=[];
    const r=await callAgent('build','review',createFakeConfig(f.opencodePath,f.dir),{model:'ollama/primary',retries:2,costTracker:tracker,modelAttempts:attempts});
    assert.equal(attempts.length,1);
    assert.equal(ledger.report().pendingCalls,0);
    assert.equal(ledger.report().knownSpentMicros,100000);
    assert.equal(r.errorCode,'COST_LIMIT');
    assert.equal(ledger.report().denied,1);
    assert.equal(r.success,false);
  }finally{cleanupDir(f.dir);}
});
test('budget policy tightens existing limit and validates protections before spawn',async()=>{
  const f=createFakeOpenCode("emit('ok');"+usage);
  try{
    const policy={limitMicros:1000000,estimates:{expert:100000,chair:250000},protect:['chair']};
    const cfg=()=>createFakeConfig(f.opencodePath,f.dir,{experts:[{name:'build'}],budgetPolicy:policy});
    await assert.rejects(()=>new Consilium(cfg()).run('review',{maxCost:.2}),/protected reservations exceed limit/);
    const r=await new Consilium(cfg()).run('review',{maxCost:.4});
    assert.equal(r.metadata.budgetReservations.limitMicros,400000);
    assert.equal(r.metadata.cost.limit,.4);
    assert.equal(policy.limitMicros,1000000);
    assert.deepEqual(parseArgs(['--budget-policy',JSON.stringify(policy),'review']).budgetPolicy,policy);
    assert.throws(()=>parseArgs(['--budget-policy','{}','review']),/budget-policy/);
  }finally{cleanupDir(f.dir);}
});

test('model-bound reservation rejects uncalibrated fallback before dispatch',async()=>{
  const f=createFakeOpenCode(usage+"if(args.includes('--model=ollama/primary')){process.stderr.write('Model unavailable');process.exitCode=1;}else emit('unexpected fallback');");
  try{
    const ledger=createBudgetReservations({limitMicros:1000000,estimates:{expert:200000},phaseModels:{expert:['ollama/primary']}});
    const tracker=createCostTracker(1,ledger);
    const cfg=createFakeConfig(f.opencodePath,f.dir,{fallbackModels:['ollama/other'],timeouts:{expert:20000,chair:5000,shutdown:1000}});
    const attempts=[];
    const r=await callAgent('build','review',cfg,{model:'ollama/primary',retries:0,costTracker:tracker,modelAttempts:attempts});
    assert.equal(r.errorCode,'COST_LIMIT');
    assert.match(r.errorMessage,/model-not-calibrated/);
    assert.equal(attempts.length,1);
    assert.equal(ledger.report().denied,1);
    assert.equal(ledger.report().knownSpentMicros,100000);
    assert.equal(ledger.report().pendingCalls,0);
    assert.deepEqual(ledger.admit('expert'),{admitted:false,reason:'model-not-calibrated'});
    assert.throws(()=>createBudgetReservations({limitMicros:1000000,estimates:{expert:100,chair:100},phaseModels:{expert:['ollama/primary']}}),/missing model allowlist/);
  }finally{cleanupDir(f.dir);}
});
