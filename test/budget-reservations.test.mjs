import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetReservations, parseReservationPolicy } from '../dist/domain/council/budget-reservations.js';

const policy = () => ({limitMicros:1000000,estimates:{expert:300000,debate:200000,chair:250000,judge:150000,revision:250000},protect:['chair','judge']});
const admit = (ledger,phase) => {
  const result=ledger.admit(phase);
  assert.equal(result.admitted,true,JSON.stringify(result));
  return result.id;
};
test('concurrent admissions cannot double-spend pending or protected estimates',async()=>{
  const ledger=createBudgetReservations(policy());
  // Workers all reach admission before any actual usage is known.
  const calls=await Promise.all(Array.from({length:5},async()=>ledger.admit('expert')));
  assert.equal(calls.filter(c=>c.admitted).length,2);
  assert.equal(calls.filter(c=>!c.admitted&&c.reason==='protected-or-pending').length,3);
  assert.equal(ledger.report().pendingMicros,600000);
  assert.equal(ledger.report().protectedMicros,400000);
  assert.equal(ledger.report().availableMicros,0);
  for(const c of calls.filter(c=>c.admitted))ledger.settle(c.id,.3);
  const chair=admit(ledger,'chair');
  assert.equal(ledger.report().protectedMicros,150000);
  assert.equal(ledger.report().pendingMicros,250000);
  const judge=admit(ledger,'judge');
  ledger.settle(chair,.25);
  ledger.settle(judge,.15);
  assert.equal(ledger.report().knownSpentMicros,1000000);
  assert.equal(ledger.report().pendingCalls,0);
  assert.equal(ledger.report().overLimit,false);
  assert.deepEqual(ledger.admit('revision'),{admitted:false,reason:'budget-exhausted'});
});

test('settlement returns unused estimates and retains other protected slots',()=>{
  const ledger=createBudgetReservations(policy());
  const first=admit(ledger,'expert');
  ledger.settle(first,.1);
  assert.equal(ledger.report().availableMicros,500000);
  assert.equal(ledger.report().protectedMicros,400000);
  const second=admit(ledger,'debate');
  ledger.settle(second,.05);
  assert.equal(ledger.report().availableMicros,450000);
  ledger.releaseProtection('judge');
  ledger.releaseProtection('judge');
  assert.equal(ledger.report().protectedMicros,250000);
  assert.equal(ledger.report().availableMicros,600000);
});

test('unknown, invalid or missing cost blocks subsequent admissions including protected phases',()=>{
  for(const actual of [undefined,NaN,Infinity,-1]){
    const ledger=createBudgetReservations(policy());
    const a=admit(ledger,'expert');
    ledger.settle(a,actual);
    const r=ledger.report();
    assert.equal(r.unknownCalls,1);
    assert.equal(r.unknownEstimateMicros,300000);
    assert.equal(r.knownSpentMicros,0);
    assert.equal(r.availableMicros,0);
    assert.equal(r.pendingCalls,0);
    assert.deepEqual(ledger.admit('chair'),{admitted:false,reason:'unknown-spend'});
  }
});

test('estimate overruns are visible and cannot authorize new spend',()=>{
  const ledger=createBudgetReservations(policy());
  const a=admit(ledger,'expert'),b=admit(ledger,'expert');
  ledger.settle(a,.8);
  ledger.settle(b,.3);
  const r=ledger.report();
  assert.equal(r.estimateOverruns,1);
  assert.equal(r.knownSpentMicros,1100000);
  assert.equal(r.overLimit,true);
  assert.deepEqual(ledger.admit('judge'),{admitted:false,reason:'budget-exhausted'});
});

test('settlement is exactly once; snapshots and input mutations do not alter reservations',()=>{
  const config=policy();
  const ledger=createBudgetReservations(config);
  config.estimates.expert=0;config.protect.length=0;
  const snapshot=ledger.report();
  snapshot.protectedPhases.length=0;
  const a=admit(ledger,'expert');
  assert.equal(ledger.report().pendingMicros,300000);
  ledger.settle(a,.0000001);
  assert.equal(ledger.report().knownSpentMicros,1);
  assert.throws(()=>ledger.settle(a,0),/already settled/);
  assert.throws(()=>ledger.settle(999,0),/Unknown/);
  assert.equal(ledger.report().protectedMicros,400000);
});

test('policy validates finite integer amounts, phases and mandatory protected estimates',()=>{
  for(const input of [null,{}, {limitMicros:NaN,estimates:{expert:1}}, {limitMicros:1.5,estimates:{expert:1}},
    {limitMicros:100,estimates:{expert:-1}},{limitMicros:100,estimates:{bad:1}},
    {limitMicros:100,estimates:{chair:101},protect:['chair']},{limitMicros:100,estimates:{expert:1},protect:['chair']},
    {limitMicros:100,estimates:{chair:1},protect:['chair','chair']}, {...policy(),extra:true}]){
    assert.throws(()=>parseReservationPolicy(input),/Invalid budget reservation policy/);
  }
  const ledger=createBudgetReservations({limitMicros:0,estimates:{expert:0}});
  assert.deepEqual(ledger.admit('chair'),{admitted:false,reason:'missing-estimate'});
  for(let i=0;i<1000;i++)ledger.settle(admit(ledger,'expert'),0);
  assert.deepEqual(ledger.admit('expert'),{admitted:false,reason:'admission-limit'});
});
