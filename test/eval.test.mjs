import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchFindings, matchesExpected } from '../dist/domain/eval/matcher.js';
import {
  formatEvalSummary,
  loadEvalFixtures,
  runEvalSuite
} from '../dist/application/eval.js';

import { runBenchmark } from '../dist/application/eval.js';
import { createBenchmarkRunner, commandEval } from '../dist/interfaces/cli/commands/eval.js';
import { createFakeOpenCode, createFakeConfig, cleanupDir } from './helpers/fake-opencode.mjs';

const plan = {model:'ollama/qwen', repeats:2, seed:0, deadlineMs:5000};
const benchFixtures = [
  {name:'a',task:'review a',diff:'+ change a',expected:{mustFind:[{claimIncludes:'filter by owner'}],mustNotFind:[]}},
  {name:'b',task:'review b',expected:{mustFind:[{claimIncludes:'filter by owner'}],mustNotFind:[]}}
];

test('benchmark: paired rotation, no expected labels, provenance and stable hashes', async () => {
  const calls = [];
  const runner = async (fixture,arm,settings) => {
    assert.equal('expected' in fixture,false);
    assert.ok(Object.isFrozen(fixture));
    calls.push([fixture.name,arm]);
    return {findings:arm==='single-agent'?[]:[finding()],latencyMs:20,
      attempts:[{sequence:1,phase:'expert',agent:'build',retry:0,requestedModel:settings.model,
        success:true,durationMs:20,usage:{cost:0.01,inputTokens:10,outputTokens:5}}]};
  };
  const result = await runBenchmark(benchFixtures,plan,runner);
  assert.equal(result.complete,true);
  assert.equal(result.rows.length,12);
  assert.deepEqual(calls.slice(0,6),[['a','single-agent'],['a','council'],['a','debate'],['b','council'],['b','debate'],['b','single-agent']]);
  assert.deepEqual(result.summaries.map(x=>x.recall),[0,1,1]);
  assert.deepEqual(result.comparisons.map(x=>x.wins),[4,4]);
  assert.ok(result.rows.every(r=>r.costComplete && r.tokensComplete));
  assert.equal(result.corpusHash,(await runBenchmark(benchFixtures,plan,runner)).corpusHash);
  assert.notEqual(result.corpusHash,(await runBenchmark([{...benchFixtures[0],task:'changed'}],plan,runner)).corpusHash);
});

test('benchmark: unknown spend stops budgeted run, skipped cells stay in denominator', async () => {
  let calls=0;
  const result=await runBenchmark(benchFixtures,{...plan,maxCost:1},async()=>{
    calls++;
    return {findings:[finding()],latencyMs:10,attempts:[]};
  });
  assert.equal(calls,1);
  assert.equal(result.complete,false);
  assert.equal(result.rows.filter(r=>r.status==='skipped').length,11);
  assert.equal(result.comparisons[0].pairedCompleted,0);
  assert.equal(result.comparisons[0].meanRecallDelta,null);
});

test('benchmark: remaining budget is passed to runner, errors cannot disappear', async () => {
  const caps=[];
  const result=await runBenchmark(benchFixtures,{...plan,repeats:1,maxCost:0.15,armCost:0.1},async(_f,_a,p)=>{
    caps.push(p.armCost);
    return {findings:[],latencyMs:5,error:'failed',attempts:[{usage:{cost:0.1}}]};
  });
  assert.equal(caps.length,2);
  assert.ok(Math.abs(caps[1]-0.05)<1e-9);
  assert.equal(result.rows.filter(r=>r.status==='error').length,2);
  assert.equal(result.rows.filter(r=>r.status==='skipped').length,4);
  assert.equal(result.complete,false);
});

test('benchmark: real runner path uses 1, 3, 5 model calls; scores final answer only', async () => {
  const f=createFakeOpenCode("emit('review\\n' + '\\x60\\x60\\x60json\\n' + JSON.stringify({findings:agent==='general'?[]:[{claim:'does not filter by owner',severity:'high',category:'security',evidence:'changed lookup'}],rejected:[]}) + '\\n\\x60\\x60\\x60'); console.log(JSON.stringify({type:'step_finish',part:{cost:0,tokens:{input:10,output:5}}}));");
  try {
    const runner=createBenchmarkRunner(createFakeConfig(f.opencodePath,f.dir,{variant:'high'}));
    // This is a topology/scoring test, not a latency test. Allow subprocess
    // startup contention in the parallel suite; deadline behavior is tested below.
    const report=await runBenchmark([benchFixtures[0]],{...plan,repeats:1,deadlineMs:20000},runner);
    assert.equal(report.complete,true,JSON.stringify(report.rows.map(r=>r.error)));
    assert.deepEqual(report.rows.map(r=>r.attempts.length),[1,3,5]);
    assert.deepEqual(report.rows.map(r=>r.knownTokens),[15,45,75]);
    assert.deepEqual(report.rows.map(r=>r.caught),[1,0,0], 'Only final answer is scored');
    assert.ok(report.rows.every(r=>r.attempts.every(a=>a.requestedModel===plan.model)));
  } finally {cleanupDir(f.dir);}
});

test('benchmark: real runner enforces a short explicit deadline on a stalled model',async()=>{
  const f=createFakeOpenCode("await new Promise(r=>setTimeout(r,15000)); emit('must not finish');");
  try{
    const runner=createBenchmarkRunner(createFakeConfig(f.opencodePath,f.dir));
    const result=await runner(benchFixtures[0],'single-agent',{...plan,repeats:1,deadlineMs:500});
    assert.equal(result.error,'DEADLINE');
    assert.deepEqual(result.findings,[]);
    assert.ok(result.attempts.every(a=>!a.success));
  }finally{cleanupDir(f.dir);}
});

test('benchmark CLI: JSON includes runtime and exits nonzero for incomplete budget', async t => {
  const root=makeTemp();
  t.after(()=>cleanup(root));
  const fixtures=join(root,'fixtures');
  writeFixture(fixtures,'a',benchFixtures[0].expected);
  const lines=[];
  t.mock.method(console,'log',(...args)=>lines.push(args.join(' ')));
  const result=await commandEval({task:'',command:'eval',fixtures:'fixtures',benchmarkModel:'ollama/qwen',maxCost:0}, {
    cwd:root, benchmarkRunner:async()=>{throw new Error('should not dispatch');}
  });
  assert.equal(result,1);
  const report=JSON.parse(lines.join('\n'));
  assert.equal(report.complete,false);
  assert.equal(report.runtime.injected,true);
  assert.equal(report.rows.length,3);
  assert.ok(report.rows.every(r=>r.status==='skipped'));
  assert.match(report.runtimeHash,/^[0-9a-f]{64}$/);
});

test('benchmark CLI: non-injected fake executable emits engine fingerprint and valid report', async t => {
  const f=createFakeOpenCode("emit('review\\n' + '\\x60\\x60\\x60json\\n' + JSON.stringify({findings:[],rejected:[]}) + '\\n\\x60\\x60\\x60'); console.log(JSON.stringify({type:'step_finish',part:{cost:0,tokens:{input:10,output:5}}}));");
  t.after(()=>cleanupDir(f.dir));
  const configPath=join(f.dir,'config.json');
  writeFileSync(configPath,JSON.stringify(createFakeConfig(f.opencodePath,f.dir,{variant:'high'})));
  writeFixture(join(f.dir,'fixtures'),'a',benchFixtures[0].expected);
  const logs=[];
  t.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
  const code=await commandEval({task:'',command:'eval',config:configPath,fixtures:'fixtures',benchmarkModel:plan.model,runDeadlineMs:8000}, {cwd:f.dir});
  const report=JSON.parse(logs.join('\n'));
  assert.equal(code,0,JSON.stringify(report.rows.map(r=>r.error)));
  assert.match(report.runtime.engineHash,/^[0-9a-f]{64}$/);
  assert.match(report.runtime.explicitConfigHash,/^[0-9a-f]{64}$/);
  assert.equal(report.runtime.opencode,'fake-opencode 1.0.0');
  assert.deepEqual(report.rows.map(r=>r.attempts.length),[1,3,5]);
  assert.ok(report.rows.every(r=>r.attempts.every(a=>a.requestedModel===plan.model)));
});

test('adversarial benchmark rotates five arms and reports reference disagreement separately', async()=>{
  const result=await runBenchmark(benchFixtures,{...plan,adversarial:true,repeats:1},async(_fixture,arm)=>{
    const extended=arm==='skeptic-judge'||arm==='revision-loop';
    return {findings:arm==='revision-loop'?[finding()]:[],initialFindings:arm==='revision-loop'?[]:undefined,
      review:extended?{recommendation:'accept',judgeStatus:'completed',selectedRound:arm==='revision-loop'?1:0}:undefined,
      latencyMs:20,attempts:[{usage:{cost:0,inputTokens:10,outputTokens:5}}]};
  });
  assert.equal(result.schemaVersion,2);
  assert.equal(result.rows.length,10);
  assert.equal(result.comparisons.length,4);
  assert.deepEqual(result.rows.slice(0,5).map(r=>r.arm),['single-agent','council','debate','skeptic-judge','revision-loop']);
  assert.deepEqual(result.rows.slice(5,10).map(r=>r.arm),['council','debate','skeptic-judge','revision-loop','single-agent']);
  const skeptic=result.summaries.find(r=>r.arm==='skeptic-judge').review;
  const revision=result.summaries.find(r=>r.arm==='revision-loop').review;
  assert.equal(skeptic.acceptedReferenceDisagreements,2);
  assert.equal(revision.acceptedReferenceDisagreements,0);
  assert.equal(revision.acceptedRevision,2);
  assert.equal(revision.meanRecallDelta,1);
});

test('adversarial benchmark real runner: five topologies and conditional revision, final answer scored',async()=>{
  const f=createFakeOpenCode(`
    const block=payload=>'\\x60\\x60\\x60json\\n'+JSON.stringify(payload)+'\\n\\x60\\x60\\x60';
    const claim={claim:'does not filter by owner',severity:'high',category:'security',evidence:'changed lookup'};
    if(prompt.startsWith('You are a skeptical code reviewer')||prompt.startsWith('You are an independent final-review judge')){
      const data=JSON.parse(prompt.slice(prompt.indexOf('\\n\\n')+2));
      const skeptic=prompt.startsWith('You are a skeptical');
      emit(block({assessments:data.claims.map(c=>({claimId:c.claimId,verdict:skeptic?'supported':data.chair.includes('REVISED_MARKER')?'adequate':'needs-revision',reason:'test evidence',assertionIds:[c.assertions[0].id]}))}));
    }else if(agent==='general'){
      const revised=prompt.includes('Revise the prior answer');
      emit((revised?'REVISED_MARKER\\n':'')+block({findings:revised?[claim]:[],rejected:[]}));
    }else emit(block({findings:[claim],rejected:[]}));
    console.log(JSON.stringify({type:'step_finish',part:{cost:0,tokens:{input:10,output:5}}}));
  `);
  try{
    const report=await runBenchmark([benchFixtures[0]],{...plan,adversarial:true,repeats:1,deadlineMs:20000},createBenchmarkRunner(createFakeConfig(f.opencodePath,f.dir)));
    assert.equal(report.complete,true,JSON.stringify(report.rows.map(r=>r.error)));
    assert.deepEqual(report.rows.map(r=>r.attempts.length),[1,3,5,7,9]);
    assert.deepEqual(report.rows.map(r=>r.caught),[1,0,0,0,1]);
    assert.equal(report.rows[3].review.recommendation,'revise');
    assert.equal(report.rows[4].review.recommendation,'accept');
    assert.equal(report.rows[4].initial.caught,0);
    assert.equal(report.rows[4].review.selectedRound,1);
    assert.equal(report.rows[4].knownTokens,135);
    assert.ok(report.rows.every(r=>r.attempts.every(a=>a.requestedModel===plan.model)));
  }finally{cleanupDir(f.dir);}
});

test('adversarial corpus: four separately versioned synthetic cases including negative-only control',()=>{
  const fixtures=loadEvalFixtures(fileURLToPath(new URL('../eval/adversarial-fixtures/',import.meta.url)));
  assert.equal(fixtures.length,4);
  assert.equal(fixtures.filter(f=>f.expected.mustFind.length===0).length,1);
  assert.equal(fixtures.reduce((s,f)=>s+f.expected.mustFind.length,0),4);
  assert.ok(fixtures.every(f=>f.expected.mustNotFind.length>0));
});

test('adversarial benchmark CLI requires eval and explicit benchmark model',async()=>{
  const {parseArgs}=await import('../dist/interfaces/cli/args.js');
  const opts=parseArgs(['eval','--benchmark','ollama/qwen','--benchmark-adversarial']);
  assert.equal(opts.benchmarkAdversarial,true);
  assert.throws(()=>parseArgs(['eval','--benchmark-adversarial']));
  assert.throws(()=>parseArgs(['--benchmark-adversarial','task']));
});

function finding(overrides = {}) {
  return {
    fingerprint: 'f_aaaaaaaa',
    severity: 'high',
    category: 'security',
    claim: 'The project lookup does not filter by owner',
    sources: [],
    contested: false,
    rejectedBy: [],
    ...overrides
  };
}

function expectation(overrides = {}) {
  return { claimIncludes: 'does not filter by owner', ...overrides };
}

function makeTemp() {
  return mkdtempSync(join(tmpdir(), 'consilium-eval-'));
}

function cleanup(directory) {
  rmSync(directory, { recursive: true, force: true });
}

function writeFixture(root, name, expected, options = {}) {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'task.md'), options.task ?? `Review ${name}\n`, 'utf8');
  if (options.diff !== undefined) {
    writeFileSync(join(directory, 'changes.diff'), options.diff, 'utf8');
  }
  writeFileSync(
    join(directory, 'expected.json'),
    `${JSON.stringify(expected, null, 2)}\n`,
    'utf8'
  );
  return directory;
}

function sampleFixtures(root) {
  writeFixture(
    root,
    '01-caught',
    {
      mustFind: [
        {
          claimIncludes: 'sql injection',
          file: 'src/db/search.ts',
          category: 'security',
          minSeverity: 'high'
        }
      ],
      mustNotFind: [{ claimIncludes: 'query result should be cached' }]
    },
    { diff: '--- a/src/db/search.ts\n+++ b/src/db/search.ts\n' }
  );
  writeFixture(root, '02-missed', {
    mustFind: [
      {
        claimIncludes: 'path traversal',
        file: 'src/files/download.ts',
        category: 'security',
        minSeverity: 'high'
      }
    ],
    mustNotFind: []
  });
  writeFixture(root, '03-noisy', {
    mustFind: [
      {
        claimIncludes: 'race condition',
        file: 'src/account/withdraw.ts',
        category: 'concurrency',
        minSeverity: 'high'
      }
    ],
    mustNotFind: [{ claimIncludes: 'benign false alarm' }]
  });
  writeFixture(root, '04-runner-error', {
    mustFind: [
      {
        claimIncludes: 'swallows the payment error',
        file: 'src/payments/capture.ts',
        category: 'reliability',
        minSeverity: 'high'
      }
    ],
    mustNotFind: []
  });
}

async function runSampleSuite(root) {
  return runEvalSuite({
    fixturesDir: root,
    runner: async fixture => {
      if (fixture.name === '01-caught') {
        return {
          findings: [
            finding({
              claim: 'SQL injection in the search query',
              file: 'src/db/search.ts',
              category: 'security',
              severity: 'critical'
            })
          ],
          latencyMs: 10,
          cost: 0.1
        };
      }
      if (fixture.name === '02-missed') {
        return {
          findings: [
            finding({
              claim: 'Style issue in the download handler',
              file: 'src/files/download.ts',
              category: 'security',
              severity: 'high'
            })
          ],
          latencyMs: 30,
          cost: 0.3
        };
      }
      if (fixture.name === '03-noisy') {
        return {
          findings: [
            finding({
              claim: 'A race condition allows concurrent withdrawals to overdraw',
              file: 'src/account/withdraw.ts',
              category: 'concurrency',
              severity: 'high'
            }),
            finding({
              claim: 'This is a benign false alarm',
              file: 'src/account/withdraw.ts',
              category: 'concurrency',
              severity: 'low'
            })
          ],
          latencyMs: 20,
          cost: 0.2
        };
      }
      return { findings: [], latencyMs: 40, error: 'runner crashed' };
    }
  });
}

test('matchFindings: claim normalization, file, category and severity', () => {
  const expected = {
    mustFind: [
      expectation({
        claimIncludes: 'does not filter by OWNER!',
        file: 'src/api/projects.ts',
        category: 'Security',
        minSeverity: 'high'
      })
    ],
    mustNotFind: []
  };
  const result = matchFindings(
    [
      finding({
        claim: '  The project lookup   does NOT filter by owner  ',
        file: 'src\\api\\projects.ts',
        category: 'security',
        severity: 'high'
      })
    ],
    expected
  );

  assert.equal(result.caught.length, 1);
  assert.equal(result.missed.length, 0);
  assert.equal(result.falsePositives.length, 0);
  assert.equal(result.catchRate, 1);
  assert.equal(result.falsePositiveRate, 0);
  assert.equal(result.caught[0].expected.claimIncludes, 'does not filter by OWNER!');
});

test('matchesExpected: file, category and severity filters reject otherwise matching claims', () => {
  const base = finding({ file: 'src/api/projects.ts' });
  assert.equal(matchesExpected(base, expectation({ file: 'src/api/projects.ts' })), true);
  assert.equal(matchesExpected(base, expectation({ file: 'src/api/other.ts' })), false);
  assert.equal(matchesExpected(base, expectation({ category: 'security' })), true);
  assert.equal(matchesExpected(base, expectation({ category: 'performance' })), false);
  assert.equal(matchesExpected(base, expectation({ minSeverity: 'high' })), true);
  assert.equal(matchesExpected(base, expectation({ minSeverity: 'critical' })), false);
  assert.equal(matchesExpected(base, expectation({ claimIncludes: '   ' })), false);
});

test('matchFindings: misses and mustNotFind false positives are counted', () => {
  const result = matchFindings(
    [
      finding({ claim: 'SQL injection in search' }),
      finding({ claim: 'The query result should be cached', category: 'performance' })
    ],
    {
      mustFind: [expectation({ claimIncludes: 'sql injection' })],
      mustNotFind: [{ claimIncludes: 'query result should be cached' }]
    }
  );

  assert.equal(result.caught.length, 1);
  assert.equal(result.missed.length, 0);
  assert.equal(result.falsePositives.length, 1);
  assert.equal(result.catchRate, 1);
  assert.equal(result.falsePositiveRate, 0.5);
});

test('matchFindings: empty expectations produce zero rates', () => {
  const result = matchFindings([], { mustFind: [], mustNotFind: [] });
  assert.deepEqual(result.caught, []);
  assert.deepEqual(result.missed, []);
  assert.deepEqual(result.falsePositives, []);
  assert.equal(result.catchRate, 0);
  assert.equal(result.falsePositiveRate, 0);
});

test('loadEvalFixtures: sorted directories, optional diff, BOM and CRLF normalization', t => {
  const root = makeTemp();
  t.after(() => cleanup(root));

  writeFixture(
    root,
    '02-beta',
    { mustFind: [{ claimIncludes: 'beta bug' }], mustNotFind: [] },
    { task: 'Review beta' }
  );
  writeFixture(
    root,
    '01-alpha',
    {
      mustFind: [
        { claimIncludes: 'alpha bug', file: 'src/alpha.ts', minSeverity: 'medium' }
      ],
      mustNotFind: [{ claimIncludes: 'alpha noise' }]
    },
    {
      task: '\uFEFFReview alpha\n',
      diff: '--- a/src/alpha.ts\r\n+++ b/src/alpha.ts\r\n'
    }
  );

  const fixtures = loadEvalFixtures(root);
  assert.deepEqual(fixtures.map(fixture => fixture.name), ['01-alpha', '02-beta']);
  assert.equal(fixtures[0].task, 'Review alpha');
  assert.equal(fixtures[0].diff, '--- a/src/alpha.ts\n+++ b/src/alpha.ts\n');
  assert.equal(fixtures[0].expected.mustFind[0].file, 'src/alpha.ts');
  assert.equal(fixtures[0].expected.mustFind[0].minSeverity, 'medium');
  assert.equal(fixtures[0].expected.mustNotFind[0].claimIncludes, 'alpha noise');
  assert.equal(fixtures[1].diff, undefined);
});

test('loadEvalFixtures: invalid expected.json fails with fixture context', t => {
  const root = makeTemp();
  t.after(() => cleanup(root));
  const directory = writeFixture(root, 'broken', { mustFind: [], mustNotFind: [] });
  writeFileSync(join(directory, 'expected.json'), '{ broken', 'utf8');

  assert.throws(() => loadEvalFixtures(root), /broken.*invalid expected\.json/);
});

test('loadEvalFixtures: repository corpus contains exactly twenty-two valid fixtures', () => {
  const directory = fileURLToPath(new URL('../eval/fixtures/', import.meta.url));
  const fixtures = loadEvalFixtures(directory);
  assert.equal(fixtures.length, 22);
  const names = fixtures.map(fixture => fixture.name);
  assert.equal(new Set(names).size, names.length, 'fixture names must be unique');
  for (const fixture of fixtures) {
    assert.ok(fixture.task.length > 0, `${fixture.name} has no task`);
    assert.ok(fixture.expected.mustFind.length >= 1, `${fixture.name} has no mustFind`);
    assert.ok(fixture.expected.mustNotFind.length >= 1, `${fixture.name} has no mustNotFind`);
    assert.ok((fixture.diff ?? '').length > 0, `${fixture.name} has no diff`);
    for (const expected of fixture.expected.mustFind) {
      assert.ok(
        expected.claimIncludes !== undefined ||
          expected.file !== undefined ||
          expected.category !== undefined ||
          expected.minSeverity !== undefined,
        `${fixture.name} has an empty mustFind entry`
      );
    }
  }
});

test('runEvalSuite: aggregate metrics and per-fixture detail', async t => {
  const root = makeTemp();
  t.after(() => cleanup(root));
  sampleFixtures(root);

  const summary = await runSampleSuite(root);

  assert.equal(summary.totalFixtures, 4);
  assert.deepEqual(summary.fixtures.map(fixture => fixture.name), [
    '01-caught',
    '02-missed',
    '03-noisy',
    '04-runner-error'
  ]);
  assert.equal(summary.caught, 2);
  assert.equal(summary.missed, 2);
  assert.equal(summary.falsePositives, 1);
  assert.equal(summary.catchRate, 0.5);
  assert.equal(summary.falsePositiveRate, 1 / 3);
  assert.equal(summary.p50LatencyMs, 25);
  assert.ok(Math.abs(summary.totalCost - 0.6) < 1e-9);
  assert.deepEqual(summary.errors, [{ fixture: '04-runner-error', message: 'runner crashed' }]);

  const caught = summary.fixtures.find(fixture => fixture.name === '01-caught');
  assert.equal(caught.caught.length, 1);
  assert.equal(caught.missed.length, 0);
  assert.equal(caught.catchRate, 1);

  const noisy = summary.fixtures.find(fixture => fixture.name === '03-noisy');
  assert.equal(noisy.falsePositives.length, 1);
  assert.equal(noisy.falsePositiveRate, 0.5);

  const errored = summary.fixtures.find(fixture => fixture.name === '04-runner-error');
  assert.equal(errored.error, 'runner crashed');
  assert.equal(errored.missed.length, 1);
  assert.equal(errored.catchRate, 0);
});

test('runEvalSuite: thrown runner errors do not abort the suite', async t => {
  const root = makeTemp();
  t.after(() => cleanup(root));
  writeFixture(root, 'throws', {
    mustFind: [{ claimIncludes: 'planted bug' }],
    mustNotFind: []
  });

  const summary = await runEvalSuite({
    fixturesDir: root,
    runner: async () => {
      throw new Error('model unavailable');
    }
  });

  assert.equal(summary.totalFixtures, 1);
  assert.equal(summary.caught, 0);
  assert.equal(summary.missed, 1);
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0].message, /model unavailable/);
});

test('formatEvalSummary: JSON is parseable and preserves aggregate metrics', async t => {
  const root = makeTemp();
  t.after(() => cleanup(root));
  sampleFixtures(root);

  const summary = await runSampleSuite(root);
  const parsed = JSON.parse(formatEvalSummary(summary, { json: true }));
  assert.equal(parsed.totalFixtures, 4);
  assert.equal(parsed.catchRate, 0.5);
  assert.equal(parsed.falsePositiveRate, 1 / 3);
  assert.equal(parsed.p50LatencyMs, 25);
  assert.ok(Math.abs(parsed.totalCost - 0.6) < 1e-9);
  assert.equal(parsed.errors[0].fixture, '04-runner-error');
});

test('formatEvalSummary: markdown includes aggregate, fixtures, misses and errors', async t => {
  const root = makeTemp();
  t.after(() => cleanup(root));
  sampleFixtures(root);

  const summary = await runSampleSuite(root);
  const text = formatEvalSummary(summary);

  assert.match(text, /^# Consilium eval/m);
  assert.match(text, /Catch rate: 50\.0%/);
  assert.match(text, /False-positive rate: 33\.3%/);
  assert.match(text, /p50 latency: 25 ms/);
  assert.match(text, /01-caught/);
  assert.match(text, /## Missed findings/);
  assert.match(text, /path traversal/);
  assert.match(text, /## False positives/);
  assert.match(text, /benign false alarm/);
  assert.match(text, /## Errors/);
  assert.match(text, /runner crashed/);
});
