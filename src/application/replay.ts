/**
 * @fileoverview Применение плана повтора запуска к конфигурации консилиума
 * @module lv24-opencode-consilium
 */

import type { ConsiliumConfig } from '../domain/types.js';
import type { ArtifactRun } from '../domain/artifacts/artifacts.js';
import { planReplay } from '../domain/artifacts/replay.js';
import type { ReplayPlan } from '../domain/artifacts/replay.js';
import { resolveRuntime, resolveTextBackend } from '../domain/runtime.js';

/** Опции применения плана повтора */
export interface ReplayConfigOptions {
  /** Запасной агент-председатель из текущей конфигурации */
  chairAgent?: string;
  /** Сохранять ли повторный запуск (true — в .consilium/runs, строка — каталог) */
  artifacts?: boolean | string;
  /** Необязательный фильтр экспертов (CLI `--experts`) */
  experts?: string[];
}

/** Результат применения плана повтора */
export interface ReplayConfigResult {
  /** Восстановленный план повтора */
  plan: ReplayPlan;
  /** Запрошенные эксперты, которых нет в артефакте */
  missing: string[];
  /** Фильтр экспертов не совпал ни с одним экспертом артефакта */
  emptySelection: boolean;
}

/**
 * Восстанавливает задачу, экспертов, председателя и replayable-опции
 * из артефакта в переданную конфигурацию (мутирует её, как и CLI).
 * Семантика плана остаётся в `planReplay`; функция только переносит план
 * в конфигурацию, чтобы CLI и MCP не расходились.
 */
export function applyReplayPlan(
  config: ConsiliumConfig,
  artifact: ArtifactRun,
  options: ReplayConfigOptions = {}
): ReplayConfigResult {
  // Artifacts never select an executable backend or endpoint; require the operator's current config to match.
  if(resolveRuntime(artifact.metadata?.runtime)!==resolveRuntime(config.runtime))throw new Error('Replay runtime mismatch: explicitly configure the original runtime before replay');
  if(config.externalReviewPolicy!==undefined||artifact.metadata?.externalReview!==undefined)throw new Error('External review replay is disabled; explicitly start a new trusted run');
  if(config.runtime==='hybrid')throw new Error('Hybrid replay is disabled until artifacts attest the explicit route policy; run with trusted config instead');
  const changeSet=artifact.metadata?.changeSet;
  if(changeSet!==undefined&&(!changeSet||typeof changeSet!=='object'||!('source' in changeSet)||changeSet.source!=='git'))throw new Error('Imported change-set replay requires re-importing the original review input');
  const plan = planReplay(artifact, {
    chairAgent: options.chairAgent,
    artifacts: options.artifacts
  });

  const byName = new Map(config.experts.map(expert => [expert.name, expert]));
  if(config.runtime==='mixed-text'){
    // In a mixed run the model ID selects the backend. Do not let an artifact
    // silently change the explicitly authorized role or fallback routing.
    const same=(actual:unknown,expected:unknown)=>{
      resolveTextBackend(actual);
      if(actual!==expected)throw new Error('Mixed-text replay requires matching explicit role model IDs');
    };
    for(const expert of plan.experts)same(expert.model,byName.get(expert.name)?.model);
    if(plan.chair.agent!==config.chair.agent)throw new Error('Mixed-text replay requires matching explicit chair agent');
    same(plan.chair.model,config.chair.model);
    const recorded=plan.options.fallbackModels??[];
    const configured=config.fallbackModels??[];
    if(recorded.length!==configured.length||recorded.some((m,i)=>m!==configured[i]))throw new Error('Mixed-text replay requires matching explicit fallback models');
    recorded.forEach(resolveTextBackend);
    if(plan.options.session!==undefined)throw new Error('Mixed-text replay cannot restore sessions');
  }
  config.experts = plan.experts.map((expert, index) => {
    const base = byName.get(expert.name) ?? {
      name: expert.name,
      enabled: true,
      priority: index + 1
    };
    return expert.model !== undefined ? { ...base, model: expert.model } : base;
  });

  let missing: string[] = [];
  let emptySelection = false;
  if (options.experts !== undefined) {
    const wanted = new Set(options.experts);
    const filtered = config.experts.filter(expert => wanted.has(expert.name));

    missing = options.experts.filter(
      name => !plan.experts.some(expert => expert.name === name)
    );
    emptySelection = filtered.length === 0;
    if (!emptySelection) {
      config.experts = filtered;
    }
  }

  config.chair = { ...config.chair, agent: plan.chair.agent };
  if (plan.chair.model !== undefined) {
    config.chair = { ...config.chair, model: plan.chair.model };
  }
  if (plan.options.consensus !== undefined) config.consensus = plan.options.consensus;
  if (plan.options.smartExperts !== undefined) config.smartExperts = plan.options.smartExperts;
  if (plan.options.localOnly === true) config.localOnly = true;
  if (plan.options.fallbackModels !== undefined) {
    config.fallbackModels = plan.options.fallbackModels;
  }
  if (plan.options.session !== undefined) config.session = plan.options.session;
  if (plan.options.artifacts !== undefined) config.artifacts = plan.options.artifacts;

  return { plan, missing, emptySelection };
}

/** Разбирает строку CLI `--experts` в список имён */
export function parseReplayExperts(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map(name => name.trim())
    .filter(name => name.length > 0);
}
