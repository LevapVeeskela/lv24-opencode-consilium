/**
 * @fileoverview Запуск eval-набора: загрузка фикстур, инжектированный runner,
 * матчинг находок и сводка с catch/FP-метриками. Модели здесь не вызываются.
 * @module lv24-opencode-consilium
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { ModelAttempt } from '../domain/types.js';
import { redactDeep, redactHighConfidenceSecrets } from '../shared/redact.js';
import { normalizeClaim } from '../domain/council/findings.js';
import type { FindingSeverity } from '../domain/council/findings.js';
import { matchFindings } from '../domain/eval/matcher.js';
import { errorMessage } from '../shared/errors.js';
import { isRecord } from '../shared/record.js';
import type {
  EvalComparison,
  EvalComparisonInput,
  EvalExpectations,
  EvalFixture,
  EvalFixtureResult,
  EvalRounds,
  EvalRunInput,
  EvalRunner,
  EvalSummary,
  ExpectedFinding,
  FormatEvalOptions
} from '../domain/eval/types.js';

export type {
  EvalComparison,
  EvalComparisonDelta,
  EvalComparisonInput,
  EvalExpectations,
  EvalFixture,
  EvalFixtureResult,
  EvalFindingMatch,
  EvalMatchResult,
  EvalRounds,
  EvalRunError,
  EvalRunInput,
  EvalRunner,
  EvalRunnerOptions,
  EvalRunnerOutput,
  EvalSummary,
  ExpectedFinding,
  FormatEvalOptions
} from '../domain/eval/types.js';
export { matchFindings, matchesExpected } from '../domain/eval/matcher.js';

const SEVERITIES: readonly FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

/**
 * Загружает все фикстуры из каталога. Подкаталоги сортируются по имени
 * (лексикографически, без locale), чтобы прогон был воспроизводимым.
 */
export function loadEvalFixtures(directory: string): EvalFixture[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Eval fixtures: cannot read ${directory}: ${errorMessage(error)}`);
  }

  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort(compareText)
    .map(name => loadEvalFixture(join(directory, name), name));
}

/** Загружает одну фикстуру; `name` по умолчанию — имя каталога. */
export function loadEvalFixture(directory: string, name: string = basename(directory)): EvalFixture {
  const task = readFixtureText(join(directory, 'task.md'), name, 'task.md').trim();
  if (task.length === 0) {
    throw new Error(`Eval fixture "${name}": task.md is empty`);
  }

  const expected = parseExpected(
    readFixtureJson(join(directory, 'expected.json'), name),
    name
  );

  const diffPath = join(directory, 'changes.diff');
  const diffText = existsSync(diffPath)
    ? normalizeText(readFixtureText(diffPath, name, 'changes.diff'))
    : '';
  const fixture: EvalFixture = { name, task, expected };
  if (diffText.trim().length > 0) fixture.diff = diffText;
  return fixture;
}

/**
 * Прогоняет все фикстуры через инжектированный runner и агрегирует метрики.
 * Фикстуры выполняются последовательно; ошибка runner-а не прерывает набор,
 * а попадает в `error` и учитывается как пропущенная находка.
 */
export async function runEvalSuite(input: EvalRunInput): Promise<EvalSummary> {
  return runFixtures(selectFixtures(input), input.runner, input.rounds ?? 1);
}

/**
 * Прогоняет одни и те же фикстуры дважды — с rounds=1 и rounds=2 — и
 * возвращает обе сводки с per-fixture результатами и абсолютную дельту
 * debate − single (доли остаются долями, не процентами от процентов).
 */
export async function runEvalComparison(
  input: EvalComparisonInput
): Promise<EvalComparison> {
  const fixtures = selectFixtures(input);
  const single = await runFixtures(fixtures, input.runner, 1);
  const debate = await runFixtures(fixtures, input.runner, 2);
  return {
    single,
    debate,
    delta: {
      catchRate: debate.catchRate - single.catchRate,
      falsePositiveRate: debate.falsePositiveRate - single.falsePositiveRate,
      p50LatencyMs: debate.p50LatencyMs - single.p50LatencyMs,
      totalCost: debate.totalCost - single.totalCost
    }
  };
}

function selectFixtures(input: {
  fixturesDir: string;
  names?: string[];
}): EvalFixture[] {
  const wanted =
    input.names === undefined || input.names.length === 0
      ? null
      : new Set(input.names);
  return loadEvalFixtures(input.fixturesDir).filter(
    fixture => wanted === null || wanted.has(fixture.name)
  );
}

async function runFixtures(
  fixtures: EvalFixture[],
  runner: EvalRunner,
  rounds: EvalRounds
): Promise<EvalSummary> {
  const results: EvalFixtureResult[] = [];
  for (const fixture of fixtures) {
    results.push(await runFixture(fixture, runner, rounds));
  }
  return summarize(results);
}

/** Форматирует сводку как markdown или JSON. */
export function formatEvalSummary(
  summary: EvalSummary,
  options: FormatEvalOptions = {}
): string {
  if (options.json === true) return `${JSON.stringify(summary, null, 2)}\n`;

  const totalExpected = summary.caught + summary.missed;
  const lines = [
    '# Consilium eval',
    '',
    `Fixtures: ${summary.totalFixtures} | ` +
      `Catch rate: ${formatRate(summary.catchRate)} (${summary.caught}/${totalExpected}) | ` +
      `False-positive rate: ${formatRate(summary.falsePositiveRate)} ` +
      `(${summary.falsePositives}/${summary.caught + summary.falsePositives}) | ` +
      `Precision: ${formatRate(summary.precision)} ` +
      `(${summary.findings - summary.unexpected}/${summary.findings}, unexpected: ${summary.unexpected}) | ` +
      `p50 latency: ${formatNumber(summary.p50LatencyMs)} ms | ` +
      `Total cost: $${summary.totalCost.toFixed(4)}`,
    '',
    '| Fixture | Caught | Missed | False positives | Catch rate | FP rate | Latency | Cost |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];

  for (const fixture of summary.fixtures) {
    lines.push(
      `| ${cell(fixture.name)} | ${fixture.caught.length} | ${fixture.missed.length} | ` +
        `${fixture.falsePositives.length} | ${formatRate(fixture.catchRate)} | ` +
        `${formatRate(fixture.falsePositiveRate)} | ` +
        `${formatNumber(fixture.latencyMs)} ms | ${formatCost(fixture.cost)} |`
    );
  }

  const missed = summary.fixtures.filter(fixture => fixture.missed.length > 0);
  if (missed.length > 0) {
    lines.push('', '## Missed findings');
    for (const fixture of missed) {
      for (const target of fixture.missed) {
        lines.push(`- **${cell(fixture.name)}**: ${cell(describeExpected(target))}`);
      }
    }
  }

  const noise = summary.fixtures.filter(fixture => fixture.falsePositives.length > 0);
  if (noise.length > 0) {
    lines.push('', '## False positives');
    for (const fixture of noise) {
      for (const match of fixture.falsePositives) {
        lines.push(`- **${cell(fixture.name)}**: ${cell(describeExpected(match.expected))}`);
      }
    }
  }

  if (summary.errors.length > 0) {
    lines.push('', '## Errors');
    for (const error of summary.errors) {
      lines.push(`- **${cell(error.fixture)}**: ${cell(error.message)}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Форматирует сравнение single/debate как компактную markdown-таблицу.
 * Дельта — абсолютная разница debate − single: п.п. для долей, мс и USD.
 */
export function formatEvalComparison(comparison: EvalComparison): string {
  const { single, debate, delta } = comparison;
  const verdict: string[] = [];
  if (delta.catchRate > 0) {
    verdict.push(
      `debate catches more (${formatRate(single.catchRate)} → ${formatRate(debate.catchRate)})`
    );
  }
  if (delta.totalCost > 0) {
    verdict.push(
      `costs more (${formatCost(single.totalCost)} → ${formatCost(debate.totalCost)})`
    );
  }
  const verdictLine =
    verdict.length === 0
      ? 'Verdict: debate shows no catch-rate or cost increase.'
      : `Verdict: ${verdict.join(' and ')}.`;

  return [
    '# Consilium eval comparison',
    '',
    '| metric | single | debate | delta |',
    '| --- | ---: | ---: | ---: |',
    `| Catch rate | ${formatRate(single.catchRate)} | ${formatRate(debate.catchRate)} | ` +
      `${formatRateDelta(delta.catchRate)} |`,
    `| FP rate | ${formatRate(single.falsePositiveRate)} | ` +
      `${formatRate(debate.falsePositiveRate)} | ` +
      `${formatRateDelta(delta.falsePositiveRate)} |`,
    `| p50 latency | ${formatNumber(single.p50LatencyMs)} ms | ` +
      `${formatNumber(debate.p50LatencyMs)} ms | ` +
      `${formatLatencyDelta(delta.p50LatencyMs)} |`,
    `| Total cost | ${formatCost(single.totalCost)} | ` +
      `${formatCost(debate.totalCost)} | ${formatCostDelta(delta.totalCost)} |`,
    '',
    verdictLine,
    ''
  ].join('\n');
}

async function runFixture(
  fixture: EvalFixture,
  runner: EvalRunner,
  rounds: EvalRounds
): Promise<EvalFixtureResult> {
  const startedAt = Date.now();
  try {
    const output = await runner(fixture, { rounds });
    const findings = Array.isArray(output.findings) ? output.findings : [];
    const elapsed = Math.max(0, Date.now() - startedAt);
    const latencyMs = nonNegative(output.latencyMs) ?? elapsed;
    const cost = nonNegative(output.cost);
    const error =
      typeof output.error === 'string' && output.error.trim().length > 0
        ? output.error
        : undefined;
    return buildResult(fixture, findings, latencyMs, cost, error);
  } catch (error) {
    return buildResult(
      fixture,
      [],
      Math.max(0, Date.now() - startedAt),
      undefined,
      errorMessage(error)
    );
  }
}

function buildResult(
  fixture: EvalFixture,
  findings: EvalFixtureResult['findings'],
  latencyMs: number,
  cost: number | undefined,
  error: string | undefined
): EvalFixtureResult {
  const match = matchFindings(findings, fixture.expected);
  const result: EvalFixtureResult = {
    name: fixture.name,
    task: fixture.task,
    expected: fixture.expected,
    findings,
    caught: match.caught,
    missed: match.missed,
    falsePositives: match.falsePositives,
    catchRate: match.catchRate,
    falsePositiveRate: match.falsePositiveRate,
    unexpected: match.unexpected,
    precision: match.precision,
    latencyMs
  };
  if (cost !== undefined) result.cost = cost;
  if (error !== undefined) result.error = error;
  return result;
}

function summarize(results: EvalFixtureResult[]): EvalSummary {
  let caught = 0;
  let missed = 0;
  let falsePositives = 0;
  let findings = 0;
  let unexpected = 0;
  let totalCost = 0;
  const latencies: number[] = [];
  const errors: EvalSummary['errors'] = [];

  for (const result of results) {
    caught += result.caught.length;
    missed += result.missed.length;
    falsePositives += result.falsePositives.length;
    findings += result.findings.length;
    unexpected += result.unexpected.length;
    totalCost += result.cost ?? 0;
    latencies.push(result.latencyMs);
    if (result.error !== undefined) {
      errors.push({ fixture: result.name, message: result.error });
    }
  }

  return {
    fixtures: results,
    totalFixtures: results.length,
    caught,
    missed,
    falsePositives,
    catchRate: caught + missed === 0 ? 0 : caught / (caught + missed),
    falsePositiveRate:
      caught + falsePositives === 0 ? 0 : falsePositives / (caught + falsePositives),
    findings,
    unexpected,
    precision: findings === 0 ? 0 : (findings - unexpected) / findings,
    p50LatencyMs: median(latencies),
    totalCost,
    errors
  };
}

function parseExpected(value: unknown, name: string): EvalExpectations {
  if (!isRecord(value)) {
    throw new Error(`Eval fixture "${name}": expected.json must be an object`);
  }
  const mustFind = value['mustFind'];
  if (!Array.isArray(mustFind)) {
    throw new Error(`Eval fixture "${name}": expected.json mustFind must be an array`);
  }
  const mustNotFind = value['mustNotFind'];
  if (mustNotFind !== undefined && !Array.isArray(mustNotFind)) {
    throw new Error(`Eval fixture "${name}": expected.json mustNotFind must be an array`);
  }
  return {
    mustFind: mustFind.map((item, index) =>
      parseExpectedFinding(item, name, `mustFind[${index}]`)
    ),
    mustNotFind: (mustNotFind ?? []).map((item, index) =>
      parseExpectedFinding(item, name, `mustNotFind[${index}]`)
    )
  };
}

function parseExpectedFinding(value: unknown, name: string, field: string): ExpectedFinding {
  if (!isRecord(value)) {
    throw new Error(`Eval fixture "${name}": ${field} must be an object`);
  }

  let claimIncludes: string | string[] | undefined;
  const rawClaim = value['claimIncludes'];
  if (rawClaim !== undefined) {
    const alternatives = Array.isArray(rawClaim) ? rawClaim : [rawClaim];
    if (alternatives.length === 0) {
      throw new Error(`Eval fixture "${name}": ${field}.claimIncludes must not be empty`);
    }
    const claims = alternatives.map((item): string => {
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw new Error(
          `Eval fixture "${name}": ${field}.claimIncludes must contain non-empty strings`
        );
      }
      if (normalizeClaim(item).length === 0) {
        throw new Error(`Eval fixture "${name}": ${field}.claimIncludes has no searchable text`);
      }
      return item.trim();
    });
    claimIncludes = claims.length === 1 ? claims[0] : claims;
  }

  const file = optionalString(value['file'], name, `${field}.file`);
  const category = optionalString(value['category'], name, `${field}.category`);
  const minSeverity = value['minSeverity'];

  if (
    claimIncludes === undefined &&
    file === undefined &&
    category === undefined &&
    minSeverity === undefined
  ) {
    throw new Error(
      `Eval fixture "${name}": ${field} needs at least one of claimIncludes, file, category, minSeverity`
    );
  }

  const result: ExpectedFinding = {};
  if (claimIncludes !== undefined) result.claimIncludes = claimIncludes;
  if (file !== undefined) result.file = file;
  if (category !== undefined) result.category = category;
  if (minSeverity !== undefined) {
    if (typeof minSeverity !== 'string' || !(SEVERITIES as readonly string[]).includes(minSeverity)) {
      throw new Error(
        `Eval fixture "${name}": ${field}.minSeverity must be one of ${SEVERITIES.join(', ')}`
      );
    }
    result.minSeverity = minSeverity as FindingSeverity;
  }
  return result;
}

function optionalString(value: unknown, name: string, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Eval fixture "${name}": ${field} must be a non-empty string`);
  }
  return value.trim();
}

function readFixtureText(path: string, name: string, file: string): string {
  try {
    return normalizeText(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Eval fixture "${name}": cannot read ${file}: ${errorMessage(error)}`);
  }
}

function readFixtureJson(path: string, name: string): unknown {
  const text = readFixtureText(path, name, 'expected.json');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`Eval fixture "${name}": invalid expected.json: ${errorMessage(error)}`);
  }
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nonNegative(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function formatRate(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatNumber(value: number): string {
  return Number(value.toFixed(2)).toString();
}

function formatCost(value: number | undefined): string {
  return value === undefined ? '—' : `$${value.toFixed(4)}`;
}

/** Дельта долей в процентных пунктах: +25.0 pp, -5.0 pp, 0.0 pp. */
function formatRateDelta(value: number): string {
  const points = Number((value * 100).toFixed(1));
  return `${points > 0 ? '+' : ''}${points.toFixed(1)} pp`;
}

function formatLatencyDelta(value: number): string {
  const rounded = Number(value.toFixed(2));
  return `${rounded > 0 ? '+' : ''}${formatNumber(rounded)} ms`;
}

function formatCostDelta(value: number): string {
  const rounded = Number(value.toFixed(4));
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
  return `${sign}$${Math.abs(rounded).toFixed(4)}`;
}

function describeExpected(target: ExpectedFinding): string {
  if (target.claimIncludes !== undefined) {
    const claims = Array.isArray(target.claimIncludes) ? target.claimIncludes : [target.claimIncludes];
    const text = claims
      .map(claim => claim.trim())
      .filter(claim => claim.length > 0)
      .join(' | ');
    if (text.length > 0) return text;
  }
  const parts: string[] = [];
  if (target.file !== undefined && target.file.length > 0) parts.push(target.file);
  if (target.minSeverity !== undefined) parts.push(`>= ${target.minSeverity}`);
  return parts.length > 0 ? parts.join(' ') : '—';
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}


export const BENCHMARK_ARMS = ['single-agent', 'council', 'debate'] as const;
export const ADVERSARIAL_BENCHMARK_ARMS = [...BENCHMARK_ARMS, 'skeptic-judge', 'revision-loop'] as const;
export type BenchmarkArm = typeof ADVERSARIAL_BENCHMARK_ARMS[number];
export interface BenchmarkPlan {
  model: string;
  adversarial?: boolean;
  repeats: number;
  seed: number;
  deadlineMs: number;
  armCost?: number;
  maxCost?: number;
}
export interface BenchmarkOutput {
  findings: EvalFixtureResult['findings'];
  initialFindings?: EvalFixtureResult['findings'];
  review?: BenchmarkReview;
  latencyMs: number;
  attempts: ModelAttempt[];
  error?: string;
}
export type BenchmarkRunner = (
  fixture: Readonly<Pick<EvalFixture, 'name' | 'task' | 'diff'>>,
  arm: BenchmarkArm,
  plan: Readonly<BenchmarkPlan>
) => Promise<BenchmarkOutput>;
export interface BenchmarkReview {
  skepticStatus?: 'completed' | 'partial' | 'failed' | 'skipped';
  judgeStatus?: 'completed' | 'partial' | 'failed' | 'skipped';
  recommendation: 'accept' | 'revise' | 'unresolved';
  revisionStatus?: string;
  revisionAttempts?: number;
  selectedRound?: number;
}
export interface BenchmarkRow {
  initial?: {caught:number; findings:number; unexpected:number; falsePositives:number};
  review?: BenchmarkReview;
  fixture: string;
  repeat: number;
  arm: BenchmarkArm;
  status: 'ok' | 'error' | 'skipped';
  caught: number;
  expected: number;
  findings: number;
  unexpected: number;
  falsePositives: number;
  latencyMs: number;
  knownCost: number;
  costComplete: boolean;
  knownTokens: number;
  tokensComplete: boolean;
  attempts: ModelAttempt[];
  error?: string;
}

/** Hash semantic fixtures, not machine-specific paths or line endings. */
export function benchmarkDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function knownNonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Paired, rotated arm order; failures and budget skips are explicit, never dropped. */
export async function runBenchmark(fixtures: readonly EvalFixture[], plan: BenchmarkPlan, runner: BenchmarkRunner) {
  if (!Number.isSafeInteger(plan.repeats) || plan.repeats < 1 || plan.repeats > 100 ||
      !Number.isSafeInteger(plan.seed) || plan.seed < 0 ||
      !Number.isSafeInteger(plan.deadlineMs) || plan.deadlineMs < 1 || plan.deadlineMs > 86400000 ||
      !plan.model.includes('/') ||
      (plan.armCost !== undefined && !knownNonnegative(plan.armCost)) ||
      (plan.maxCost !== undefined && !knownNonnegative(plan.maxCost))) throw new Error('Invalid benchmark plan');
  if (fixtures.length === 0 || new Set(fixtures.map(f => f.name)).size !== fixtures.length) {
    throw new Error('Benchmark requires nonempty unique fixtures');
  }
  const snapshot = structuredClone(fixtures);
  const settings = Object.freeze({ ...plan });
  const corpusHash = benchmarkDigest(snapshot);
  const arms = plan.adversarial === true ? ADVERSARIAL_BENCHMARK_ARMS : BENCHMARK_ARMS;
  const rows: BenchmarkRow[] = [];
  let spent = 0;
  let stop: string | undefined;
  for (let repeat = 0; repeat < plan.repeats; repeat++) {
    for (let index = 0; index < snapshot.length; index++) {
      const fixture = snapshot[index];
      const offset = ((plan.seed % arms.length) + repeat + index) % arms.length;
      for (let step = 0; step < arms.length; step++) {
        const arm = arms[(offset + step) % arms.length];
        if (plan.maxCost !== undefined && spent >= plan.maxCost) stop ??= 'total cost limit reached';
        const row: BenchmarkRow = {
          fixture: fixture.name, repeat, arm, status: stop ? 'skipped' : 'error',
          caught: 0, expected: fixture.expected.mustFind.length, findings: 0, unexpected: 0,
          falsePositives: 0, latencyMs: 0, knownCost: 0, costComplete: false,
          knownTokens: 0, tokensComplete: false, attempts: []
        };
        if (stop) row.error = stop;
        else {
          try {
            // Never expose ground-truth expectations to the runner.
            const remaining = settings.maxCost === undefined ? undefined : Math.max(0, settings.maxCost - spent);
            const effective = Object.freeze({ ...settings, armCost: remaining === undefined ? settings.armCost : Math.min(settings.armCost ?? remaining, remaining) });
            const output = await runner(Object.freeze({ name: fixture.name, task: fixture.task, diff: fixture.diff }), arm, effective);
            const match = matchFindings(output.findings, fixture.expected);
            row.status = output.error ? 'error' : 'ok';
            row.error = output.error;
            row.caught = match.caught.length;
            row.findings = output.findings.length;
            row.unexpected = match.unexpected.length;
            row.falsePositives = match.falsePositives.length;
            if(output.initialFindings !== undefined) {
              const initial=matchFindings(output.initialFindings,fixture.expected);
              row.initial={caught:initial.caught.length,findings:output.initialFindings.length,unexpected:initial.unexpected.length,falsePositives:initial.falsePositives.length};
            }
            if(output.review !== undefined) row.review=structuredClone(output.review);
            row.latencyMs = output.latencyMs;
            row.attempts = structuredClone(output.attempts);
            row.costComplete = row.attempts.length > 0 && row.attempts.every(a => knownNonnegative(a.usage?.cost));
            row.tokensComplete = row.attempts.length > 0 && row.attempts.every(a => knownNonnegative(a.usage?.inputTokens) && knownNonnegative(a.usage?.outputTokens));
            for (const attempt of row.attempts) {
              const u = attempt.usage;
              if (knownNonnegative(u?.cost)) row.knownCost += u.cost;
              if (knownNonnegative(u?.inputTokens)) row.knownTokens += u.inputTokens;
              if (knownNonnegative(u?.outputTokens)) row.knownTokens += u.outputTokens;
            }
            spent += row.knownCost;
          } catch (error) {
            row.error = errorMessage(error);
          }
          // Missing spend telemetry is not free: a budgeted run stops conservatively.
          if (plan.maxCost !== undefined && !row.costComplete) stop = 'incomplete cost telemetry';
        }
        rows.push(redactDeep(row, redactHighConfidenceSecrets));
      }
    }
  }
  const summaries = arms.map(arm => {
    const cells = rows.filter(r => r.arm === arm);
    const caught = cells.reduce((sum, r) => sum + r.caught, 0);
    const expected = cells.reduce((sum, r) => sum + r.expected, 0);
    const findings = cells.reduce((sum, r) => sum + r.findings, 0);
    const reviewed = cells.filter(r => r.review !== undefined);
    const beforeAfter = cells.filter(r => r.status === 'ok' && r.initial !== undefined);
    const accepted = reviewed.filter(r => r.review?.recommendation === 'accept');
    const reviewArm = arm === 'skeptic-judge' || arm === 'revision-loop';
    const review = plan.adversarial === true && reviewArm ? {
      reviewed: reviewed.length,
      judgeCompleted: reviewed.filter(r=>r.review?.judgeStatus==='completed').length,
      judgePartial: reviewed.filter(r=>r.review?.judgeStatus==='partial').length,
      judgeFailed: reviewed.filter(r=>r.review?.judgeStatus==='failed').length,
      judgeSkipped: reviewed.filter(r=>r.review?.judgeStatus==='skipped').length,
      accept: accepted.length,
      revise: reviewed.filter(r=>r.review?.recommendation==='revise').length,
      unresolved: reviewed.filter(r=>r.review?.recommendation==='unresolved').length,
      missingReview: cells.length-reviewed.length,
      // Operational success and reference disagreement are separate from judge acceptance.
      acceptedReferenceDisagreements: accepted.filter(r=>r.status==='ok'&&(r.caught<r.expected||r.falsePositives>0)).length,
      acceptedWithErrors: accepted.filter(r=>r.status!=='ok').length,
      notAcceptedRate: rateForBenchmark(cells.length-accepted.filter(r=>r.status==='ok').length,cells.length),
      acceptedRevision: reviewed.filter(r=>(r.review?.selectedRound??0)>0).length,
      beforeAfterPairs: beforeAfter.length,
      meanRecallDelta: beforeAfter.length?beforeAfter.reduce((s,r)=>s+rateForBenchmark(r.caught-r.initial!.caught,r.expected),0)/beforeAfter.length:null,
      meanUnexpectedDelta: beforeAfter.length?beforeAfter.reduce((s,r)=>s+r.unexpected-r.initial!.unexpected,0)/beforeAfter.length:null,
      meanFalsePositiveDelta: beforeAfter.length?beforeAfter.reduce((s,r)=>s+r.falsePositives-r.initial!.falsePositives,0)/beforeAfter.length:null
    }:undefined;
    return { ...(review===undefined?{}:{review}), arm, planned: cells.length, ok: cells.filter(r => r.status === 'ok').length,
      errors: cells.filter(r => r.status === 'error').length, skipped: cells.filter(r => r.status === 'skipped').length,
      caught, expected, findings, recall: rateForBenchmark(caught, expected), precision: rateForBenchmark(caught, findings),
      knownCost: cells.reduce((s,r)=>s+r.knownCost,0),
      costComplete: cells.every(r=>r.costComplete), knownTokens: cells.reduce((s,r)=>s+r.knownTokens,0),
      tokensComplete: cells.every(r=>r.tokensComplete),
      p50LatencyMs: median(cells.filter(r=>r.status!=='skipped').map(r=>r.latencyMs)) };
  });
  const comparisons = arms.slice(1).map(arm => {
    const baseline = rows.filter(r=>r.arm==='single-agent');
    const target = new Map(rows.filter(r=>r.arm===arm).map(r=>[JSON.stringify([r.fixture,r.repeat]),r]));
    const deltas: number[] = [];
    for (const base of baseline) {
      const other = target.get(JSON.stringify([base.fixture,base.repeat]));
      if (base.status !== 'ok' || other?.status !== 'ok') continue;
      deltas.push(rateForBenchmark(other.caught,other.expected)-rateForBenchmark(base.caught,base.expected));
    }
    return { arm, pairedCompleted: deltas.length, planned: baseline.length,
      meanRecallDelta: deltas.length ? deltas.reduce((a,b)=>a+b,0)/deltas.length : null,
      wins: deltas.filter(d=>d>0).length, ties: deltas.filter(d=>d===0).length, losses: deltas.filter(d=>d<0).length };
  });
  return { schemaVersion: plan.adversarial === true ? 2 : 1, scoringVersion: 'one-to-one-v1', corpusHash,
    planHash: benchmarkDigest(settings), plan: settings, rows, summaries, comparisons,
    complete: rows.every(r=>r.status==='ok'), knownCost: spent };
}

function rateForBenchmark(n: number, d: number): number { return d > 0 ? n/d : 0; }
