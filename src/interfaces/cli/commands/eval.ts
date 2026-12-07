/**
 * @fileoverview Команда eval: прогон набора фикстур с реальным консилиумом
 * или инжектированным runner-ом.
 * @module lv24-opencode-consilium/cli/commands/eval
 */

import { existsSync, statSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cloneConfig } from '../../../infrastructure/config/config.js';
import { callAgent, createRunController } from '../../../infrastructure/opencode/agents.js';
import { resolveOpenCodePath } from '../../../infrastructure/opencode/spawn.js';
import { getOpenCodeVersion } from '../../../infrastructure/opencode/version.js';
import { assertExecutionPolicy } from '../../../infrastructure/opencode/project-config-risk.js';
import { applyReadOnlyOverlay } from '../../../infrastructure/opencode/read-only.js';
import { buildExpertPrompt } from '../../../domain/council/prompts.js';
import { collectFindings } from '../../../application/findings.js';
import { createCostTracker } from '../../../domain/council/fallback.js';
import { isValidModelName } from '../../../infrastructure/opencode/args.js';
import { redactDeep, redactHighConfidenceSecrets } from '../../../shared/redact.js';
import type { ModelAttempt } from '../../../domain/types.js';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import type { CLIOptions, ConsiliumConfig } from '../../../domain/types.js';
import {
  runBenchmark, loadEvalFixtures, benchmarkDigest, type BenchmarkRunner, type BenchmarkPlan,
  formatEvalComparison,
  formatEvalSummary,
  runEvalComparison,
  runEvalSuite,
  type EvalComparison,
  type EvalRunner,
  type EvalRunnerOutput,
  type EvalSummary
} from '../../../application/eval.js';
import { Consilium, loadConfig } from '../../../application/consilium.js';
import { EXIT_CODES, UsageError } from '../args.js';
import { applyCliOverrides } from '../overrides.js';
import { log } from '../output.js';

/** Зависимости команды eval, подменяемые в тестах */
export interface EvalCommandDependencies {
  /** Готовый runner; по умолчанию — реальный Consilium */
  runner?: EvalRunner;
  benchmarkRunner?: BenchmarkRunner;
  /** Рабочая директория (по умолчанию process.cwd()) */
  cwd?: string;
}

/** Каталог фикстур по умолчанию относительно cwd */
const DEFAULT_FIXTURES_DIR = 'eval/fixtures';

/** Фикстуры, поставляемые в npm-пакете (dist/interfaces/cli/commands → корень пакета) */
export function packagedFixturesDir(): string {
  return fileURLToPath(new URL('../../../../eval/fixtures', import.meta.url));
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Создаёт runner, который для каждой фикстуры запускает Consilium
 * с включёнными находками, без сохранения файла и артефактов.
 */
export function resolveEvalRunner(options: CLIOptions): EvalRunner {
  const loaded = loadConfig(options.config, {
    trustProjectConfig: options.config !== undefined
  });
  if (!options.silent) {
    for (const warning of loaded.warnings) {
      log(options, `⚠️ ${warning}`);
    }
  }

  const baseConfig = applyCliOverrides(loaded.config, options);
  if(baseConfig.externalReviewPolicy!==undefined)throw new UsageError('Evaluation forbids external review policy');
  if(baseConfig.runtime!==undefined&&baseConfig.runtime!=='opencode')throw new UsageError('Evaluation currently requires OpenCode runtime');
  const runnerConfig: Partial<ConsiliumConfig> = {
    ...baseConfig,
    findings: true,
    artifacts: false,
    output: { ...baseConfig.output, file: false }
  };
  // --max-cost в eval — бюджет всего набора, а не отдельного запуска.
  delete runnerConfig.maxCost;

  return async (fixture, runnerOptions) => {
    const diff = fixture.diff;
    const task = diff !== undefined && diff.trim().length > 0
      ? `${fixture.task}\n\n${diff}`
      : fixture.task;

    const consilium = new Consilium(runnerConfig);
    const result = await consilium.run(task, { rounds: runnerOptions?.rounds });

    const output: EvalRunnerOutput = {
      findings: result.metadata?.findings?.items ?? [],
      latencyMs: result.totalTime
    };
    if (typeof result.usage?.cost === 'number') {
      output.cost = result.usage.cost;
    }
    if (!result.success) {
      output.error =
        result.chair.errorMessage ??
        result.chair.errorCode ??
        'consilium run failed';
    }
    return output;
  };
}


/** Fixed topology and fresh workspace per cell; score the final answer only. */
export function createBenchmarkRunner(base: ConsiliumConfig): BenchmarkRunner {
  if(base.externalReviewPolicy!==undefined)throw new Error('Fixed-topology benchmark forbids external review policy');
  if(base.runtime!==undefined&&base.runtime!=='opencode')throw new Error('Fixed-topology benchmark currently requires OpenCode runtime');
  return async (fixture, arm, plan) => {
    const cwd = mkdtempSync(join(tmpdir(), 'consilium-bench-'));
    const start = performance.now();
    const config = cloneConfig(base);
    const model = plan.model;
    const attempts: ModelAttempt[] = [];
    const task = fixture.diff ? fixture.task + '\n\n' + fixture.diff : fixture.task;
    const expert = { name: 'build', model };
    Object.assign(config, {
      cwd, standalone: true, readOnly: true, isolate: false, autoApprove: false,
      autoDiscoverAgents: false, smartExperts: false, consensus: false,
      findings: true, skepticModel: undefined, judgeModel: undefined, revisionRounds: 0, adaptiveDeliberation: false, budgetPolicy: undefined, promptProfile: 'review', artifacts: false, fallbackModels: [],
      session: undefined, variant: undefined, deadlineMs: undefined, runDeadlineMs: plan.deadlineMs,
      maxCost: plan.armCost, opencodeArgs: [], plugins: [], hooks: {},
      experts: [expert, { name: 'plan', model }], chair: { agent: 'general', model },
      timeouts: { ...config.timeouts, expert: plan.deadlineMs, chair: plan.deadlineMs },
      retry: { ...config.retry, expertRetries: 0, chairRetries: 0, maxConcurrency: 2 },
      output: { ...config.output, file: false, progress: false, logLevel: 'silent' }
    });
    try {
      assertExecutionPolicy(config, cwd);
      if (arm !== 'single-agent') {
        const adversarial=arm==='skeptic-judge'||arm==='revision-loop';
        if(adversarial){
          config.skepticModel=model;
          config.judgeModel=model;
          config.revisionRounds=arm==='revision-loop'?1:0;
        }
        const result = await new Consilium(config).run(task, { rounds: arm === 'council' ? 1 : 2 });
        const final = collectFindings([], result.chair);
        const initial=result.metadata?.revision?.initialChair;
        const initialSummary=initial?collectFindings([],initial):undefined;
        const review=adversarial?{
          skepticStatus:result.metadata?.skeptic?.status,
          judgeStatus:result.metadata?.judge?.status,
          recommendation:result.metadata?.judge?.recommendation??'unresolved' as const,
          revisionStatus:result.metadata?.revision?.status,
          revisionAttempts:result.metadata?.revision?.candidates.length,
          selectedRound:result.metadata?.revision?.selectedRound
        }:undefined;
        return { findings: result.chair.success ? final.items : [], attempts: result.metadata?.modelAttempts ?? [],
          initialFindings:initialSummary&&initial?.success&&!initialSummary.parseErrors.length?initialSummary.items:undefined,
          review,
          latencyMs: result.totalTime, error: !result.success ? (result.chair.errorCode ?? 'run failed') :
            final.parseErrors.length ? final.parseErrors.join('; ') :
            (result.experts.some(e=>!e.success) ? 'incomplete expert phase' : undefined) };
      }
      const controller = createRunController();
      let expired = false;
      const timer = setTimeout(() => { expired = true; controller.cancel(); }, plan.deadlineMs);
      const overlay = await applyReadOnlyOverlay({ cwd, agents: [expert.name] }).catch(error => { clearTimeout(timer); throw error; });
      try {
        const result = await callAgent(expert.name, buildExpertPrompt(expert, task, true, 'review'), config, {
          model, retries: 0, controller, modelAttempts: attempts, costTracker: createCostTracker(plan.armCost)
        });
        const final = collectFindings([result]);
        return { findings: result.success && !expired ? final.items : [], attempts,
          latencyMs: Math.round(performance.now()-start),
          error: expired ? 'DEADLINE' : !result.success ? (result.errorCode ?? 'run failed') :
            final.parseErrors.length ? final.parseErrors.join('; ') : undefined };
      } finally {
        clearTimeout(timer);
        overlay.restore();
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  };
}

/** Fingerprint shipped JS, including local unreleased builds with the same version. */
function engineFingerprint(): string {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const entries: Array<[string,string]> = [];
  function walk(directory: string, prefix: string): void {
    for (const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
      const path = join(directory,entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) walk(path,name+'/');
      else if (entry.isFile() && name.endsWith('.js')) entries.push([name,benchmarkDigest(readFileSync(path,'utf8'))]);
    }
  }
  walk(root,'');
  return benchmarkDigest(entries);
}

async function commandBenchmark(options: CLIOptions, fixturesDir: string, deps: EvalCommandDependencies): Promise<number> {
  if (options.compareRounds || options.rounds !== undefined || options.failUnder !== undefined) {
    throw new UsageError('--benchmark is independent of --compare-rounds, --rounds and --fail-under');
  }
  const model = options.benchmarkModel!;
  if (!model.includes('/') || !isValidModelName(model)) throw new UsageError('--benchmark requires an explicit provider/model');
  const plan: BenchmarkPlan = {
    model, ...(options.benchmarkAdversarial === true ? {adversarial:true} : {}), repeats: options.benchmarkRepeats ?? 1, seed: options.benchmarkSeed ?? 0,
    deadlineMs: options.runDeadlineMs ?? 180000, armCost: options.benchmarkArmCost, maxCost: options.maxCost
  };
  const fixtures = loadEvalFixtures(fixturesDir);
  let runner = deps.benchmarkRunner;
  let runtime: Record<string, unknown> = { node: process.version, platform: process.platform, arch: process.arch, injected: Boolean(runner) };
  if (!runner) {
    const config = loadConfig(options.config, { trustProjectConfig: options.config !== undefined }).config;
    // All roles use the explicit benchmark model; do not silently substitute a configured model.
    config.experts = [{name:'build', model}, {name:'plan', model}];
    config.chair = {agent:'general', model};
    config.fallbackModels = [];
    if (config.opencodeArgs?.length) throw new UsageError('Benchmark rejects arbitrary opencodeArgs');
    const base = applyCliOverrides(config, {task:'',localOnly:options.localOnly});
    if(base.runtime!==undefined&&base.runtime!=='opencode')throw new UsageError('Fixed-topology benchmark currently requires OpenCode runtime');
    base.opencodePath = resolveOpenCodePath(base);
    const probeDir = mkdtempSync(join(tmpdir(), 'consilium-bench-probe-'));
    let version: string | null;
    try {
      assertExecutionPolicy({ ...base, standalone: true, readOnly: true }, probeDir);
      version = await getOpenCodeVersion({ ...base, cwd: probeDir });
    } finally { rmSync(probeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    if (version === null) throw new UsageError('Benchmark requires an available OpenCode executable');
    runtime = { ...runtime, opencode: version,
      engineHash: engineFingerprint(),
      engine: JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url),'utf8')).version,
      topology: { experts: ['build','plan'], chair: 'general', ...(plan.adversarial?{skeptic:'general',judge:'general',revisionRounds:1}: {}) }, localOnly: base.localOnly === true,
      explicitConfigHash: options.config ? benchmarkDigest(readFileSync(resolve(options.config),'utf8')) : null };
    runner = createBenchmarkRunner(base);
  }
  const report = await runBenchmark(fixtures, plan, runner);
  console.log(JSON.stringify(redactDeep({...report, runtime, runtimeHash: benchmarkDigest(runtime)},redactHighConfidenceSecrets),null,2));
  return report.complete ? EXIT_CODES.success : EXIT_CODES.runFailed;
}

function nonNegativeCost(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Оборачивает runner общим бюджетом: при достижении --max-cost следующие
 * фикстуры не запускаются, а возвращают ошибку `skipped`.
 */
function createBudgetRunner(
  baseRunner: EvalRunner,
  maxCost: number | undefined
): EvalRunner {
  let spent = 0;

  return async (fixture, runnerOptions) => {
    if (maxCost !== undefined && spent >= maxCost) {
      return {
        findings: [],
        latencyMs: 0,
        error:
          `skipped: превышен лимит --max-cost $${maxCost.toFixed(4)} ` +
          `(потрачено $${spent.toFixed(4)})`
      };
    }

    const output = await baseRunner(fixture, runnerOptions);
    spent += nonNegativeCost(output.cost);
    return output;
  };
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatCompactSummary(label: string, summary: EvalSummary): string {
  const expected = summary.caught + summary.missed;
  const errors = summary.errors.length > 0 ? `, errors ${summary.errors.length}` : '';
  return (
    `${label}: fixtures ${summary.totalFixtures}, ` +
    `catch ${formatPercent(summary.catchRate)} (${summary.caught}/${expected}), ` +
    `FP ${formatPercent(summary.falsePositiveRate)}, ` +
    `p50 ${Number(summary.p50LatencyMs.toFixed(2))} ms, ` +
    `cost $${summary.totalCost.toFixed(4)}${errors}`
  );
}

/** Компактная сводка одного прогона сравнения; ошибки и skipped — отдельными строками. */
function printComparisonRun(label: string, summary: EvalSummary): void {
  console.log(formatCompactSummary(label, summary));
  for (const error of summary.errors) {
    console.log(`  ${error.fixture}: ${error.message}`);
  }
}

export async function commandEval(
  options: CLIOptions,
  deps: EvalCommandDependencies | EvalRunner = {}
): Promise<number> {
  if (options.compareRounds === true && options.rounds !== undefined) {
    throw new UsageError(
      'Флаги --compare-rounds и --rounds взаимоисключающие: выберите один.'
    );
  }

  const dependencies: EvalCommandDependencies =
    typeof deps === 'function' ? { runner: deps } : deps;
  const cwd = dependencies.cwd ?? process.cwd();
  const fixturesDir = options.fixtures
    ? resolve(cwd, options.fixtures)
    : resolve(cwd, DEFAULT_FIXTURES_DIR);

  if (!isDirectory(fixturesDir)) {
    // Набор из пакета не подставляется молча: eval — это десятки вызовов
    // моделей, запуск должен быть явным. Сообщаем, где лежит готовый набор.
    const packaged = packagedFixturesDir();
    const hint = isDirectory(packaged)
      ? ` Готовый набор из пакета: --fixtures "${packaged}".`
      : '';
    throw new UsageError(
      `Каталог eval-фикстур не найден: ${fixturesDir}. ` +
        `Создайте eval/fixtures или укажите --fixtures <dir>.${hint}`
    );
  }

  if (options.benchmarkModel !== undefined) return commandBenchmark(options, fixturesDir, dependencies);
  const baseRunner = dependencies.runner ?? resolveEvalRunner(options);
  const budgetRunner = createBudgetRunner(baseRunner, options.maxCost);

  if (options.compareRounds === true) {
    let comparison: EvalComparison;
    try {
      comparison = await runEvalComparison({ fixturesDir, runner: budgetRunner });
    } catch (error) {
      throw new UsageError(`Eval: ${(error as Error).message}`);
    }

    if (options.json === true) {
      console.log(JSON.stringify(comparison, null, 2));
    } else {
      console.log(formatEvalComparison(comparison).trimEnd());
      console.log('');
      printComparisonRun('Single (rounds=1)', comparison.single);
      console.log('');
      printComparisonRun('Debate (rounds=2)', comparison.debate);
    }

    // В compare-режиме порог проверяет качество дебатов, а не одиночного прогона.
    if (
      options.failUnder !== undefined &&
      comparison.debate.catchRate * 100 < options.failUnder
    ) {
      log(
        options,
        `❌ Debate catch rate ${formatPercent(comparison.debate.catchRate)} ` +
          `ниже --fail-under ${options.failUnder}%`
      );
      return EXIT_CODES.policyGate;
    }

    return EXIT_CODES.success;
  }

  let summary;
  try {
    summary = await runEvalSuite({
      fixturesDir,
      runner: budgetRunner,
      rounds: options.rounds ?? 1
    });
  } catch (error) {
    throw new UsageError(`Eval: ${(error as Error).message}`);
  }

  console.log(formatEvalSummary(summary, { json: options.json }).trimEnd());

  if (
    options.failUnder !== undefined &&
    summary.catchRate * 100 < options.failUnder
  ) {
    log(
      options,
      `❌ Catch rate ${(summary.catchRate * 100).toFixed(1)}% ` +
        `ниже --fail-under ${options.failUnder}%`
    );
    return EXIT_CODES.policyGate;
  }

  return EXIT_CODES.success;
}
