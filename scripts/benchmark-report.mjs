/** Validate and render fixed-topology benchmark schemas 1 and 2, without model calls. */
const baseArms=['single-agent','council','debate'];
const extendedArms=[...baseArms,'skeptic-judge','revision-loop'];
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const assert=(ok,path)=>{if(!ok)throw new Error('benchmark: invalid '+path);};
const nonneg=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const rate=(n,d)=>d?n/d:0;
const sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
const near=(a,b)=>Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(a),Math.abs(b));
const avg=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const median=values=>{const a=[...values].sort((a,b)=>a-b);return a.length?(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2:0;};
const escape=v=>String(v??'—').slice(0,1000).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])).replace(/[\r\n\u2028\u2029]/g,' ').replace(/[\\|\[\]()`*_!]/g,'\\$&');
const pct=v=>(v*100).toFixed(1)+'%';
const delta=v=>v===null?'—':(v*100).toFixed(1)+' pp';
const num=v=>v===null?'—':v.toFixed(2);
const status=['completed','partial','failed','skipped'];

/** Recompute aggregates from validated paired rows; never trust supplied summary numbers. */
export function validateBenchmark(value){
  assert(record(value),'root');
  const v=value;
  assert(v.schemaVersion===1||v.schemaVersion===2,'schemaVersion');
  const arms=v.schemaVersion===2?extendedArms:baseArms;
  assert(v.scoringVersion==='one-to-one-v1','scoringVersion');
  assert(digest(v.corpusHash)&&digest(v.planHash),'hashes');
  const plan=v.plan;
  assert(record(plan)&&typeof plan.model==='string'&&plan.model.includes('/')&&integer(plan.repeats)&&plan.repeats>=1&&plan.repeats<=100&&integer(plan.seed)&&integer(plan.deadlineMs)&&plan.deadlineMs>=1&&plan.deadlineMs<=86400000,'plan');
  assert((plan.adversarial===true)===(v.schemaVersion===2),'plan.adversarial');
  assert(Array.isArray(v.rows)&&v.rows.length>0&&v.rows.length<=500000,'rows');
  const groups=new Map(),fixtureExpected=new Map();
  for(const [i,r] of v.rows.entries()){
    const p='rows['+i+']';
    assert(record(r)&&typeof r.fixture==='string'&&r.fixture.length>0&&integer(r.repeat)&&r.repeat<plan.repeats&&arms.includes(r.arm)&&['ok','error','skipped'].includes(r.status),p);
    for(const k of ['caught','expected','findings','unexpected','falsePositives','knownTokens'])assert(integer(r[k]),p+'.'+k);
    assert(r.caught<=r.expected&&r.caught<=r.findings&&r.unexpected===r.findings-r.caught,p+'.counts');
    assert(nonneg(r.latencyMs)&&nonneg(r.knownCost)&&typeof r.costComplete==='boolean'&&typeof r.tokensComplete==='boolean'&&Array.isArray(r.attempts),p+'.usage');
    if(r.status==='skipped')assert(r.attempts.length===0&&r.knownCost===0&&r.knownTokens===0&&r.findings===0,p+'.skipped');
    if(r.initial!==undefined){
      assert(v.schemaVersion===2&&r.arm==='revision-loop'&&record(r.initial),p+'.initial');
      for(const k of ['caught','findings','unexpected','falsePositives'])assert(integer(r.initial[k]),p+'.initial.'+k);
      assert(r.initial.caught<=r.expected&&r.initial.caught<=r.initial.findings&&r.initial.unexpected===r.initial.findings-r.initial.caught,p+'.initial.counts');
    }
    if(r.review!==undefined){
      const x=r.review;
      assert(v.schemaVersion===2&&extendedArms.slice(3).includes(r.arm)&&record(x)&&['accept','revise','unresolved'].includes(x.recommendation),p+'.review');
      for(const k of ['judgeStatus','skepticStatus'])if(x[k]!==undefined)assert(status.includes(x[k]),p+'.review.'+k);
      for(const k of ['revisionAttempts','selectedRound'])if(x[k]!==undefined)assert(integer(x[k])&&x[k]<=1,p+'.review.'+k);
      if(x.selectedRound>0)assert(r.arm==='revision-loop'&&x.revisionAttempts>=x.selectedRound&&x.recommendation==='accept',p+'.review.selectedRound');
    }
    const key=JSON.stringify([r.fixture,r.repeat]);
    const g=groups.get(key)??new Map();
    assert(!g.has(r.arm),p+'.duplicate arm');g.set(r.arm,r);groups.set(key,g);
    assert(!fixtureExpected.has(r.fixture)||fixtureExpected.get(r.fixture)===r.expected,p+'.expected');
    fixtureExpected.set(r.fixture,r.expected);
  }
  assert(groups.size===fixtureExpected.size*plan.repeats&&[...groups.values()].every(g=>g.size===arms.length),'paired coverage');
  assert(typeof v.complete==='boolean'&&v.complete===v.rows.every(r=>r.status==='ok'),'complete');
  assert(nonneg(v.knownCost)&&near(v.knownCost,sum(v.rows,'knownCost')),'knownCost');
  const summaries=arms.map(arm=>{
    const cells=v.rows.filter(r=>r.arm===arm);
    const caught=sum(cells,'caught'),expected=sum(cells,'expected'),findings=sum(cells,'findings');
    const review=cells.filter(r=>r.review!==undefined);
    const accepted=review.filter(r=>r.review.recommendation==='accept');
    const pairs=cells.filter(r=>r.status==='ok'&&r.initial!==undefined);
    return {arm,planned:cells.length,ok:cells.filter(r=>r.status==='ok').length,errors:cells.filter(r=>r.status==='error').length,skipped:cells.filter(r=>r.status==='skipped').length,caught,expected,findings,recall:rate(caught,expected),precision:rate(caught,findings),falsePositives:sum(cells,'falsePositives'),unexpected:sum(cells,'unexpected'),knownCost:sum(cells,'knownCost'),knownTokens:sum(cells,'knownTokens'),costComplete:cells.every(r=>r.costComplete),tokensComplete:cells.every(r=>r.tokensComplete),p50LatencyMs:median(cells.filter(r=>r.status!=='skipped').map(r=>r.latencyMs)),
      ...(extendedArms.slice(3).includes(arm)?{review:{reviewed:review.length,accept:accepted.length,revise:review.filter(r=>r.review.recommendation==='revise').length,unresolved:review.filter(r=>r.review.recommendation==='unresolved').length,missingReview:cells.length-review.length,acceptedReferenceDisagreements:accepted.filter(r=>r.status==='ok'&&(r.caught<r.expected||r.falsePositives>0)).length,acceptedWithErrors:accepted.filter(r=>r.status!=='ok').length,notAcceptedRate:rate(cells.length-accepted.filter(r=>r.status==='ok').length,cells.length),acceptedRevision:review.filter(r=>(r.review.selectedRound??0)>0).length,beforeAfterPairs:pairs.length,meanRecallDelta:avg(pairs.map(r=>rate(r.caught-r.initial.caught,r.expected))),meanUnexpectedDelta:avg(pairs.map(r=>r.unexpected-r.initial.unexpected)),meanFalsePositiveDelta:avg(pairs.map(r=>r.falsePositives-r.initial.falsePositives))}}:{})};
  });
  const comparisons=arms.slice(1).map(arm=>{
    const ds=[];
    for(const g of groups.values()){const a=g.get(arm),b=g.get('single-agent');if(a.status==='ok'&&b.status==='ok')ds.push(rate(a.caught,a.expected)-rate(b.caught,b.expected));}
    return {arm,planned:groups.size,pairedCompleted:ds.length,meanRecallDelta:avg(ds),wins:ds.filter(x=>x>0).length,ties:ds.filter(x=>x===0).length,losses:ds.filter(x=>x<0).length};
  });
  // Verify supplied core aggregates, reject inconsistent inputs before writing.
  assert(Array.isArray(v.summaries)&&v.summaries.length===arms.length,'summaries');
  for(const [i,s] of summaries.entries()){
    const raw=v.summaries[i];assert(record(raw)&&raw.arm===s.arm,'summary arm');
    for(const k of ['planned','ok','errors','skipped','caught','expected','findings','recall','precision','knownCost','knownTokens','p50LatencyMs'])assert(nonneg(raw[k])&&near(raw[k],s[k]),'summary '+s.arm+'.'+k);
    for(const k of ['costComplete','tokensComplete'])assert(raw[k]===s[k],'summary '+s.arm+'.'+k);
  }
  assert(Array.isArray(v.comparisons)&&v.comparisons.length===comparisons.length,'comparisons');
  for(const [i,c] of comparisons.entries()){
    const raw=v.comparisons[i];assert(record(raw)&&raw.arm===c.arm,'comparison arm');
    for(const k of ['planned','pairedCompleted','wins','ties','losses'])assert(raw[k]===c[k],'comparison '+c.arm+'.'+k);
    assert(c.meanRecallDelta===null?raw.meanRecallDelta===null:typeof raw.meanRecallDelta==='number'&&near(raw.meanRecallDelta,c.meanRecallDelta),'comparison delta');
  }
  return {...v,summaries,comparisons};
}

export function renderBenchmarkReport(report){
  const v=validateBenchmark(report);
  const lines=['# Consilium benchmark results','','Measured values from supplied JSON; aggregates independently recomputed from paired rows.','',
    '| Experiment | Value |','| --- | --- |',
    '| Schema | '+v.schemaVersion+' |','| Model | '+escape(v.plan.model)+' |','| Corpus SHA-256 | '+v.corpusHash+' |','| Plan SHA-256 | '+v.planHash+' |','| Repeats | '+v.plan.repeats+' |','| Seed | '+v.plan.seed+' |','| Deadline per cell (ms) | '+v.plan.deadlineMs+' |','| Complete | '+(v.complete?'yes':'no')+' |','| Runtime SHA-256 | '+(digest(v.runtimeHash)?v.runtimeHash:'—')+' |','| Engine | '+escape(v.runtime?.engine)+' |','| OpenCode | '+escape(v.runtime?.opencode)+' |','',
    '## Architecture comparison','','| Arm | OK / planned | Errors | Skips | Recall | Precision | False positives | Unexpected | Known tokens | Known USD | Median ms |','| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  for(const s of v.summaries)lines.push('| '+s.arm+' | '+s.ok+' / '+s.planned+' | '+s.errors+' | '+s.skipped+' | '+pct(s.recall)+' | '+pct(s.precision)+' | '+s.falsePositives+' | '+s.unexpected+' | '+s.knownTokens+(s.tokensComplete?'':' (partial)')+' | '+s.knownCost.toFixed(4)+(s.costComplete?'':' (partial)')+' | '+s.p50LatencyMs+' |');
  lines.push('','## Paired recall comparisons vs single-agent','','| Arm | Completed / planned | Mean delta | Wins | Ties | Losses |','| --- | ---: | ---: | ---: | ---: | ---: |');
  for(const c of v.comparisons)lines.push('| '+c.arm+' | '+c.pairedCompleted+' / '+c.planned+' | '+delta(c.meanRecallDelta)+' | '+c.wins+' | '+c.ties+' | '+c.losses+' |');
  if(v.schemaVersion===2){
    lines.push('','## Adversarial review','','| Arm | Accept | Revise | Unresolved | Missing | Accepted reference disagreements | Accepted with errors | Not accepted rate | Accepted revisions |','| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for(const s of v.summaries.filter(s=>s.review)){const r=s.review;lines.push('| '+s.arm+' | '+r.accept+' | '+r.revise+' | '+r.unresolved+' | '+r.missingReview+' | '+r.acceptedReferenceDisagreements+' | '+r.acceptedWithErrors+' | '+pct(r.notAcceptedRate)+' | '+r.acceptedRevision+' |');}
    lines.push('','| Arm | Before/after pairs | Recall delta | Unexpected delta | False-positive delta |','| --- | ---: | ---: | ---: | ---: |');
    for(const s of v.summaries.filter(s=>s.review)){const r=s.review;lines.push('| '+s.arm+' | '+r.beforeAfterPairs+' | '+delta(r.meanRecallDelta)+' | '+num(r.meanUnexpectedDelta)+' | '+num(r.meanFalsePositiveDelta)+' |');}
  }
  lines.push('','## Per-cell results','','| Fixture | Repeat | Arm | Status | Caught / expected | Findings | False positives | Judge | Selected round |','| --- | ---: | --- | --- | ---: | ---: | ---: | --- | ---: |');
  for(const r of v.rows)lines.push('| '+escape(r.fixture)+' | '+r.repeat+' | '+r.arm+' | '+r.status+' | '+r.caught+' / '+r.expected+' | '+r.findings+' | '+r.falsePositives+' | '+escape(r.review?.recommendation)+' | '+escape(r.review?.selectedRound)+' |');
  lines.push('','## Interpretation limits','','- Fixed-model topology comparison, not compute-matched evidence.','- Errors and skipped cells remain in planned denominators. Paired deltas use successful pairs only.','- No-positive fixtures have recall zero by convention; inspect false positives.','- Judge acceptance is not independently verified truth. Reference matching is heuristic.','- Cost and token totals are only known telemetry; partial values are not zero cost.','- These descriptive metrics do not establish statistical superiority.','');
  return lines.join('\n');
}
