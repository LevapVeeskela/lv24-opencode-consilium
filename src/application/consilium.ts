/**
 * @fileoverview Основной API Consilium
 * @module lv24-opencode-consilium
 */

import type {
  ConsiliumConfig,
  ConsiliumResult,
  AgentResult,
  ModelAttempt,
  RunOptions,
  ProgressCallback,
  ProgressEvent,
  ConsiliumStatus,
  ConsiliumPlugin
} from '../domain/types.js';
import { loadConfig, mergeWithDefaults, cloneConfig } from '../infrastructure/config/config.js';
import {
  callAgent,
  callExpertsParallel,
  callChair,
  createRunController,
  type RunController
} from '../infrastructure/opencode/agents.js';
import { resolveCwd } from '../infrastructure/opencode/spawn.js';
import { getRuntimeAdapter, assertTextRuntimeConfig, authorizeHybridOverlay, clearHybridOverlay } from '../infrastructure/runtime.js';
import { redactDeep, redactHighConfidenceSecrets } from '../shared/redact.js';
import {
  findProjectConfigRisks,
  formatProjectConfigRisks
} from '../infrastructure/opencode/project-config-risk.js';
import {
  applyReadOnlyOverlay,
  type ReadOnlyOverlay
} from '../infrastructure/opencode/read-only.js';
import {
  assertIsolatedReadOnlyPreflight,
  cleanupStaleWorktrees,
  resolveIsolateRoot
} from '../infrastructure/opencode/isolate.js';
import { DEFAULT_CONFIG, DEFAULT_CHAIR_PROMPT_TEMPLATE } from '../domain/defaults.js';
import { applyPreset } from '../domain/council/presets.js';
import { auditLocalOnly } from '../infrastructure/local-models.js';
import { selectSmartExperts } from '../domain/council/smart-experts.js';
import { createCostTracker } from '../domain/council/fallback.js';
import { createBudgetReservations, parseReservationPolicy } from '../domain/council/budget-reservations.js';
import {
  appendFindingsInstruction,
  buildChairPrompt,
  buildExpertPrompt,
  resolvePromptProfile
} from '../domain/council/prompts.js';
import { collectFindings } from './findings.js';
import { buildEvidenceGraph } from '../domain/council/evidence-graph.js';
import {parseExternalReviewPolicy,emptyExternalReview,type ExternalReviewReport} from '../domain/council/external-review.js';
import {reviewExternalClaims} from './external-claim-review.js';
import {localHybridReplayFingerprint,localHybridAttemptsMatch} from './hybrid-replay.js';
import {assertExternalRoleConfig,isExternalModel,resolveExternalRole} from '../domain/council/external-roles.js';
import {createExternalSelector,type ExternalSelection} from '../infrastructure/external-selector.js';
import { assessDeliberation, compareDeliberation, optionalPhaseBlock, type DeliberationReport } from '../domain/council/deliberation.js';
import { buildSkepticRequest, parseSkepticResponse, type SkepticReport } from '../domain/council/skeptic.js';
import { sumUsage } from './helpers.js';
import { buildJudgeRequest, emptyJudgeReport, parseJudgeResponse, type JudgeReport } from '../domain/council/judge.js';
import { buildRevisionNote, missingOriginalClaims, type RevisionReport, type RevisionCandidate } from '../domain/council/revision.js';
import {
  normalizeDebateRounds,
  runDebateRound,
  withDebateChairNote,
  type DebateOutcome
} from './debate.js';
import {
  applyCostTelemetryWarning,
  buildCancelledMetadata,
  buildCompletedResult,
  redactResultSecrets,
  buildDeadlineChairNote,
  buildDeadlineFailureChair,
  buildDeadlineMetadata,
  createCancelledResult,
  runExpertPhaseWithDeadline,
  sanitizeDeadlineMs,
  saveArtifactRun,
  saveResult,
  selectChairAgent,
  selectExperts,
  summarizeDeadline,
  withDeadlineChairNote
} from './run.js';

/**
 * Класс Consilium - основной интерфейс для работы с консилиумом
 */
export class Consilium {
  private config: ConsiliumConfig;
  private status: ConsiliumStatus = 'idle';
  private progressCallbacks: Set<ProgressCallback> = new Set();
  private plugins: ConsiliumPlugin[] = [];
  private warnings: string[] = [];
  private controller: RunController | null = null;
  private startTime = 0;
  /** Отмена запрошена пользователем (не дедлайном) */
  private cancelRequested = false;

  constructor(config?: Partial<ConsiliumConfig> | string) {
    if (typeof config === 'string') {
      const result = loadConfig(config, { trustProjectConfig: true });
      this.config = result.config;
      this.warnings = result.warnings;
    } else if (config) {
      this.config = mergeWithDefaults(config);
    } else {
      const result = loadConfig();
      this.config = result.config;
      this.warnings = result.warnings;
    }
    this.plugins = this.config.plugins ? [...this.config.plugins] : [];
  }

  /**
   * Получить копию текущей конфигурации
   */
  getConfig(): ConsiliumConfig {
    return cloneConfig(this.config);
  }

  /**
   * Предупреждения, полученные при загрузке конфигурации
   */
  getWarnings(): string[] {
    return [...this.warnings];
  }

  /**
   * Получить текущий статус
   */
  getStatus(): ConsiliumStatus {
    return this.status;
  }

  /**
   * Добавить callback для отслеживания прогресса
   */
  onProgress(callback: ProgressCallback): () => void {
    this.progressCallbacks.add(callback);
    return () => {
      this.progressCallbacks.delete(callback);
    };
  }

  /**
   * Зарегистрировать плагин (инициализируется перед запуском)
   */
  use(plugin: ConsiliumPlugin): this {
    this.plugins.push(plugin);
    if (plugin.hooks) {
      this.config.hooks = {
        ...this.config.hooks,
        ...plugin.hooks
      };
    }
    return this;
  }

  /**
   * Отменить текущий запуск
   */
  cancel(): void {
    this.cancelRequested = true;
    this.controller?.cancel();
  }

  /**
   * Запустить консилиум
   */
  async run(task: string, options: RunOptions = {}): Promise<ConsiliumResult> {
    if (!task || task.trim().length === 0) {
      throw new Error('Задача не может быть пустой');
    }

    if (this.status === 'running_experts' || this.status === 'running_chair') {
      throw new Error(`Consilium уже запущен (статус: ${this.status})`);
    }

    // Захватываем запуск синхронно, до любых await, чтобы исключить гонку.
    const controller = createRunController();
    this.controller = controller;
    this.status = 'running_experts';
    this.startTime = Date.now();
    const monotonicStart = performance.now();
    this.cancelRequested = false;

    let hooks: ConsiliumConfig['hooks'] | undefined;
    /** Временный read-only слой; восстанавливается на любом пути выхода */
    let readOnlyOverlay: ReadOnlyOverlay | undefined;
    let runTimer: NodeJS.Timeout | undefined;

    try {
    let runConfig = cloneConfig(this.config);
    runConfig.hooks = { ...this.config.hooks, ...options.hooks };

    for (const plugin of this.plugins) {
      if (plugin.init) {
        runConfig = await plugin.init(runConfig);
      }
    }

    if (options.preset) {
      runConfig = applyPreset(runConfig, options.preset, runConfig.presets);
    }

    if (options.timeout !== undefined && Number.isFinite(options.timeout) && options.timeout > 0) {
      runConfig.timeouts.expert = options.timeout;
      runConfig.experts = runConfig.experts.map(expert => ({ ...expert, timeout: options.timeout }));
    }

    // Опции запуска переопределяют конфигурацию; сами значения нужны и агентам.
    const artifactsSetting = options.artifacts ?? runConfig.artifacts;
    const consensusEnabled = options.consensus ?? runConfig.consensus === true;
    const findingsEnabled = options.findings ?? runConfig.findings === true;
    const smartEnabled = options.smartExperts ?? runConfig.smartExperts === true;
    let maxCost = options.maxCost ?? runConfig.maxCost;
    const budgetInput = options.budgetPolicy !== undefined ? options.budgetPolicy : runConfig.budgetPolicy;
    const budgetPolicy = budgetInput === undefined ? undefined : parseReservationPolicy(budgetInput);
    if (budgetPolicy !== undefined) {
      if (maxCost !== undefined && (!Number.isFinite(maxCost) || maxCost < 0)) throw new Error('budgetPolicy requires valid maxCost');
      const limitMicros = maxCost === undefined ? budgetPolicy.limitMicros : Math.min(budgetPolicy.limitMicros, Math.floor(maxCost * 1_000_000));
      budgetPolicy.limitMicros = limitMicros;
      // Validate protected slots under the tighter of the two limits before dispatch.
      parseReservationPolicy(budgetPolicy);
      maxCost = limitMicros / 1_000_000;
    }
    const reservations = budgetPolicy === undefined ? undefined : createBudgetReservations(budgetPolicy);
    const fallbackModels = options.fallbackModels ?? runConfig.fallbackModels ?? [];
    const session = options.session ?? runConfig.session;
    const deadlineMs = sanitizeDeadlineMs(options.deadlineMs ?? runConfig.deadlineMs);
    const runDeadlineMs = sanitizeDeadlineMs(options.runDeadlineMs ?? runConfig.runDeadlineMs);
    let runDeadlineHit = false;
    const expireRun = (): void => {
      runDeadlineHit = true;
      controller.cancel();
    };
    const checkRunDeadline = (): boolean => {
      if (runDeadlineMs !== undefined && performance.now() - monotonicStart >= runDeadlineMs && !runDeadlineHit) expireRun();
      return runDeadlineHit;
    };
    if (runDeadlineMs !== undefined) {
      const remaining = runDeadlineMs - (performance.now() - monotonicStart);
      if (remaining <= 0) expireRun();
      else {
        runTimer = setTimeout(expireRun, remaining);
        runTimer.unref();
      }
    }
    const totalDeadlineMetadata = () => runDeadlineMs === undefined ? {} : {
      runDeadline: { limitMs: runDeadlineMs, hit: runDeadlineHit }
    };
    const requestedRounds = options.rounds ?? runConfig.rounds;
    const rounds = normalizeDebateRounds(requestedRounds);
    const readOnly = options.readOnly ?? runConfig.readOnly === true;
    const isolate = options.isolate ?? runConfig.isolate === true;
    const safety = { readOnly, isolate };
    const adaptive = options.adaptiveDeliberation ?? runConfig.adaptiveDeliberation ?? false;
    if (typeof adaptive !== 'boolean') throw new Error('adaptiveDeliberation must be boolean');
    if (adaptive && (!findingsEnabled || !readOnly)) throw new Error('adaptiveDeliberation requires findings and readOnly');
    if (adaptive && (runConfig.autoApprove === true || (runConfig.opencodeArgs?.length ?? 0) > 0)) throw new Error('adaptiveDeliberation forbids autoApprove and arbitrary opencodeArgs');
    let judgeModel = options.judgeModel ?? runConfig.judgeModel;
    if (budgetPolicy !== undefined) {
      if ((runConfig.opencodeArgs?.length ?? 0) > 0) throw new Error('budgetPolicy forbids arbitrary opencodeArgs');
      if (budgetPolicy.protect?.includes('judge') && judgeModel === undefined) throw new Error('judge budget protection requires judgeModel');
    }
    const revisionRounds = options.revisionRounds ?? runConfig.revisionRounds ?? 0;
    if (!Number.isInteger(revisionRounds) || revisionRounds < 0 || revisionRounds > 2) throw new Error('revisionRounds must be 0, 1 or 2');
    if (revisionRounds > 0 && judgeModel === undefined) throw new Error('revisionRounds requires judgeModel');
    if (judgeModel !== undefined && (typeof judgeModel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@-]*\/[A-Za-z0-9][A-Za-z0-9._:@/#+-]*$/.test(judgeModel) || judgeModel.length > 256)) throw new Error('judgeModel requires an explicit provider/model');
    if (judgeModel !== undefined && (!findingsEnabled || !readOnly)) throw new Error('judgeModel requires findings and readOnly');
    if (judgeModel !== undefined && (runConfig.autoApprove === true || (runConfig.opencodeArgs?.length ?? 0) > 0)) throw new Error('judgeModel forbids autoApprove and arbitrary opencodeArgs');
    let skepticModel = options.skepticModel ?? runConfig.skepticModel;
    if (skepticModel !== undefined && (typeof skepticModel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@-]*\/[A-Za-z0-9][A-Za-z0-9._:@/#+-]*$/.test(skepticModel) || skepticModel.length > 256)) throw new Error('skepticModel requires an explicit provider/model');
    if (skepticModel !== undefined && (!findingsEnabled || !readOnly)) throw new Error('skepticModel requires findings and readOnly');
    if (skepticModel !== undefined && (runConfig.autoApprove === true || (runConfig.opencodeArgs?.length ?? 0) > 0)) throw new Error('skepticModel forbids autoApprove and arbitrary opencodeArgs');

    runConfig.consensus = consensusEnabled;
    if (options.findings !== undefined) {
      runConfig.findings = findingsEnabled;
    }
    runConfig.fallbackModels = fallbackModels;
    runConfig.session = session;
    runConfig.readOnly = readOnly;
    runConfig.isolate = isolate;
    if (maxCost !== undefined) runConfig.maxCost = maxCost;
    if (deadlineMs !== undefined) {
      runConfig.deadlineMs = deadlineMs;
    } else {
      delete runConfig.deadlineMs;
    }

    const runtime = getRuntimeAdapter(runConfig);
    assertTextRuntimeConfig({...runConfig, budgetPolicy, skepticModel, judgeModel});
    const rolePolicy=assertExternalRoleConfig(runConfig);
    const externalSelections:ExternalSelection[]=[];
    if(rolePolicy){
      const checkRole=(model:unknown,phase:ModelAttempt['phase'])=>{if(isExternalModel(model))resolveExternalRole(rolePolicy,model,phase);};
      for(const expert of runConfig.experts){checkRole(expert.model,'expert');if(rounds===2)checkRole(expert.model,'debate');}
      checkRole(runConfig.chair.model,'chair');
      if(revisionRounds>0)checkRole(runConfig.chair.model,'revision');
      checkRole(skepticModel,'skeptic');checkRole(judgeModel,'judge');
      const select=createExternalSelector(rolePolicy);
      const choose=(model:string|undefined,phase:ModelAttempt['phase'])=>{
        const choice=select(model,phase);if(!choice)return model;
        externalSelections.push(choice);return choice.selectedModel;
      };
      runConfig.experts=runConfig.experts.map(e=>({...e,model:choose(e.model,'expert')}));
      runConfig.chair={...runConfig.chair,model:choose(runConfig.chair.model,'chair')};
      skepticModel=choose(skepticModel,'skeptic');judgeModel=choose(judgeModel,'judge');
      runConfig.skepticModel=skepticModel;runConfig.judgeModel=judgeModel;
      assertTextRuntimeConfig({...runConfig,budgetPolicy,skepticModel,judgeModel});
    }
    const externalPolicy=runConfig.externalReviewPolicy===undefined?undefined:parseExternalReviewPolicy(runConfig.externalReviewPolicy);
    if(externalPolicy){
      if(!findingsEnabled||!readOnly||runConfig.localOnly===true||isolate||session!==undefined||runConfig.autoApprove===true||(runConfig.opencodeArgs?.length??0)>0)throw new Error('externalReviewPolicy requires findings, readOnly, export permission and no isolation/session/autoApprove/raw arguments');
      if(maxCost!==undefined||budgetPolicy!==undefined)throw new Error('externalReviewPolicy cannot enforce monetary budgets');
      if(runtime.id!=='opencode'&&runtime.id!=='hybrid')throw new Error('externalReviewPolicy requires OpenCode or hybrid runtime');
    }
    if(runtime.id==='hybrid'&&options.chair!==undefined&&options.chair!==runConfig.chair.agent)throw new Error('hybrid requires the explicitly configured chair');
    // Model selection policy, not a network sandbox.
    if (runConfig.localOnly === true) {
      if (options.chair !== undefined && options.chair !== runConfig.chair.agent) {
        throw new Error('localOnly requires an explicitly configured model for the requested chair');
      }
      const audit = auditLocalOnly([
        ...runConfig.experts.map(expert => ({
          label: `эксперт ${expert.name}`,
          model: expert.model
        })),
        { label: `председатель ${runConfig.chair.agent}`, model: runConfig.chair.model },
        ...(skepticModel === undefined ? [] : [{ label: 'skeptic', model: skepticModel }]),
        ...(judgeModel === undefined ? [] : [{ label: 'judge', model: judgeModel }]),
        ...fallbackModels.map((model, index) => ({ label: `fallbackModels[${index}]`, model }))
      ]);
      // Raw CLI arguments could override the model or attach a remote server.
      if ((runConfig.opencodeArgs?.length ?? 0) > 0) {
        throw new Error('localOnly не допускает произвольные opencodeArgs');
      }
      if (audit.missing.length > 0) {
        throw new Error(
          'localOnly требует явную локальную модель для каждого агента. ' +
            `Без модели: ${audit.missing.join(', ')}`
        );
      }
      if (audit.nonLocal.length > 0) {
        throw new Error(
          'localOnly требует только локальных провайдеров. ' +
            `Нелокальные модели: ${audit.nonLocal.join(', ')}`
        );
      }
    }

    const baseHooks = runConfig.hooks ?? {};
    runConfig.hooks = {
      ...baseHooks,
      onLog: (level, message, data) => baseHooks.onLog?.(
        level, redactHighConfidenceSecrets(message), redactDeep(data, redactHighConfidenceSecrets)
      ),
      onExpertStart: async (expert: string, expertTask: string) => {
        this.emitProgress({
          type: 'expert_start',
          agent: expert,
          status: 'running_experts',
          progress: 0,
          timestamp: Date.now()
        });
        await baseHooks.onExpertStart?.(expert, expertTask);
      },
      onExpertEnd: async (result: AgentResult) => {
        this.emitProgress({
          type: 'expert_end',
          agent: result.agent,
          status: 'running_experts',
          progress: 0,
          timestamp: Date.now(),
          data: result
        });
        await baseHooks.onExpertEnd?.(result);
      },
      onChairStart: async (chairTask: string, expertResults: AgentResult[]) => {
        this.emitProgress({
          type: 'chair_start',
          status: 'running_chair',
          progress: 50,
          timestamp: Date.now()
        });
        await baseHooks.onChairStart?.(chairTask, expertResults);
      },
      onChairEnd: async (result: AgentResult) => {
        this.emitProgress({
          type: 'chair_end',
          agent: result.agent,
          status: 'running_chair',
          progress: 95,
          timestamp: Date.now(),
          data: result
        });
        await baseHooks.onChairEnd?.(result);
      }
    };
    hooks = runConfig.hooks;

    if (requestedRounds !== undefined && requestedRounds !== rounds) {
      hooks.onLog?.(
        'warn',
        `rounds=${String(requestedRounds)} не поддерживается: допустимо 1 или 2; ` +
          'выполняется 1 раунд'
      );
    }

      if (!checkRunDeadline() && !(await runtime.preflight({...runConfig,skepticModel,judgeModel}, controller)) && !checkRunDeadline() && !this.cancelRequested) {
        throw new Error(
          runtime.id==='opencode'?'OpenCode CLI не найден. Установите: npm install -g opencode-ai (или укажите opencodePath в конфиге)':'Configured loopback API unavailable: '+runtime.id
        );
      }

      const selectedExperts = selectExperts(runConfig, options.experts, hooks);

      // Fail fast до создания worktree, хуков и вызова моделей: JSONC в корне
      // репозитория перекрывает per-worktree read-only слой (SPAWN_ERROR).
      assertIsolatedReadOnlyPreflight({
        cwd: resolveCwd(runConfig),
        readOnly,
        isolate
      });

      if (isolate) {
        // Проверяем git до вызова моделей и заранее убираем осиротевшие
        // worktree прошлых запусков. Без репозитория изоляция невозможна.
        const isolateRoot = resolveIsolateRoot(resolveCwd(runConfig));
        cleanupStaleWorktrees({
          root: isolateRoot,
          onLog: (level, message) => hooks?.onLog?.(level, message)
        });
      }

      if (readOnly && runtime.capabilities.projectReadOnly) {
        // Read-only ограничивает инструменты агентов, но не MCP/плагины/провайдеров
        // из проектного opencode.json: предупреждаем до применения слоя.
        const riskWarning = formatProjectConfigRisks(
          findProjectConfigRisks(resolveCwd(runConfig))
        );
        if (riskWarning !== undefined) hooks.onLog?.('warn', riskWarning);
      }

      if (readOnly && !isolate && runtime.capabilities.projectReadOnly) {
        // Слой пишется до запуска агентов и снимается в finally.
        // Проектный .opencode/opencode.json приоритетнее прямого opencode.json,
        // поэтому OpenCode читает эти deny-правила для каждого дочернего процесса.
        // При --isolate слой живёт внутри worktree каждого агента.
        readOnlyOverlay = await applyReadOnlyOverlay({
          cwd: resolveCwd(runConfig),
          agents: [
            ...new Set([
              ...selectedExperts.map(expert => expert.name),
              options.chair ?? runConfig.chair.agent,
              ...(skepticModel === undefined && judgeModel === undefined ? [] : ['general'])
            ])
          ],
          onLog: (level, message) => hooks?.onLog?.(level, message)
        });
      }

      if(runtime.id==='hybrid'&&readOnlyOverlay)authorizeHybridOverlay(controller,runConfig);
      await hooks.onStart?.(redactHighConfidenceSecrets(task), runConfig);

      let councilExperts = selectedExperts;
      let smartSelection: ReturnType<typeof selectSmartExperts> | undefined;

      if (smartEnabled) {
        smartSelection = selectSmartExperts(selectedExperts, task);
        if (smartSelection.dropped.length > 0) {
          hooks.onLog?.(
            'info',
            `Умный выбор экспертов: ${smartSelection.experts.map(expert => expert.name).join(', ')} ` +
              `(пропущены: ${smartSelection.dropped.join(', ')})`
          );
        }
        councilExperts = smartSelection.experts;
      }

      const costTracker = createCostTracker(maxCost, reservations);
      const budgetMetadata = () => {
        if (!reservations) return {};
        // The run has no further dispatches after constructing final metadata.
        reservations.releaseProtection('chair');
        reservations.releaseProtection('judge');
        return {budgetReservations: reservations.report()};
      };
      const modelAttempts: ModelAttempt[] = [];
      const replayConfig={...runConfig,experts:councilExperts,rounds,findings:findingsEnabled,consensus:consensusEnabled,smartExperts:smartEnabled,adaptiveDeliberation:adaptive,skepticModel,judgeModel,revisionRounds,deadlineMs,runDeadlineMs};
      const replayFingerprint=runtime.id==='hybrid'&&options.experts===undefined&&options.preset===undefined&&!this.plugins.length?localHybridReplayFingerprint(replayConfig):undefined;
      const hybridMetadata=()=>runtime.id==='hybrid'?{hybridRouting:{routes:structuredClone(runConfig.hybridRoutes),allowCloud:runConfig.hybridAllowCloud===true,fallbackBoundary:'same-trust-class'},hybridReplay:replayFingerprint&&localHybridAttemptsMatch(replayConfig,modelAttempts)?{schemaVersion:1,fingerprint:replayFingerprint,scope:'local-fixed-topology'}:null}:{};
      let externalReview:ExternalReviewReport|undefined=externalPolicy?emptyExternalReview(undefined,'not-reached'):undefined;
      const externalMetadata=()=>({...externalReview?{externalReview}:{},...rolePolicy?{externalRoleRouting:{advisory:true,allowFullPrompt:true,concurrency:rolePolicy.concurrency,perDeviceConcurrency:rolePolicy.perDeviceConcurrency,historyEnabled:rolePolicy.historyDir!==undefined,clusterResourceAdmission:rolePolicy.clusterResources!==undefined,roles:rolePolicy.roles,selections:externalSelections}}:{}});
      const markHybridCost=(result:ConsiliumResult)=>{
        if(runtime.id!=='hybrid'&&!externalPolicy)return;
        if(result.usage)delete result.usage.cost;
        if(result.metadata){
          delete result.metadata.cost;
          const known=modelAttempts.filter(a=>typeof a.usage?.cost==='number'&&Number.isFinite(a.usage.cost)&&a.usage.cost>=0);
          result.metadata.reportedCostSubtotal=known.length?costTracker.report().spent:null;
          result.metadata.costTelemetry='missing';
        }
      };
      const parallelStarted = Date.now();
      let expertResults: AgentResult[];
      let debate: DebateOutcome | undefined;
      let deadlineHit: boolean;
      let deliberation: DeliberationReport | undefined;
      const optionalBlock = () => optionalPhaseBlock(costTracker.report(),modelAttempts,checkRunDeadline()||controller.isCancelled());
      const initializeDeliberation=(results:AgentResult[])=>{
        const initial=assessDeliberation(results,task);
        deliberation={mode:'adaptive',maxRounds:rounds,rounds:1,initial:initial.signals,final:initial.signals,debate:'skipped',debateReason:rounds===1?'round-limit':'not-started',skeptic:skepticModel===undefined?'not-configured':'skipped',judge:judgeModel===undefined?'not-configured':'skipped'};
        return initial;
      };

      if (rounds === 2) {
        const debatePhase = await runExpertPhaseWithDeadline(
          deadlineMs,
          controller,
          async () => {
            const firstRound = await callExpertsParallel(councilExperts, task, runConfig, {
              controller,
              costTracker,
              modelAttempts
            });

            const initial=adaptive?initializeDeliberation(firstRound):undefined;
            if(initial&&deliberation){
              const block=optionalBlock();
              if(block||firstRound.filter(r=>r.success).length<2){deliberation.debate='blocked';deliberation.debateReason=block??'fewer-than-two-successful-experts';return {results:firstRound,debate:undefined};}
              if(initial.signals.reasons.length===0){deliberation.debateReason='low-risk-literal-support';return {results:firstRound,debate:undefined};}
              deliberation.debateReason=initial.signals.reasons.join(', ');
            }
            const successful = firstRound.filter(result => result.success);
            if (successful.length < 2 || controller.isCancelled()) {
              return { results: firstRound, debate: undefined };
            }
            if (costTracker.exceeded()) {
              hooks?.onLog?.(
                'warn',
                `Лимит стоимости превышен после первого раунда: ` +
                  `$${costTracker.report().spent.toFixed(4)} из $${maxCost ?? 0}; ` +
                  'второй раунд дебатов пропущен'
              );
              return { results: firstRound, debate: undefined };
            }

            const outcome = await runDebateRound(firstRound, task, runConfig, {
              rounds,
              controller,
              costTracker,
              modelAttempts
            });
            if(initial&&deliberation){
              if(!outcome){deliberation.debate='blocked';deliberation.debateReason='debate-not-started';}
              else{
                deliberation.debate='performed';deliberation.rounds=2;
                const candidate=assessDeliberation(outcome.results,task);
                const completed=new Set(modelAttempts.filter(a=>a.phase==='debate'&&a.success).map(a=>a.agent));
                if(outcome.metadata.participants.some(a=>!completed.has(a))){
                  candidate.signals.incomplete=true;candidate.signals.reasons.push('incomplete-debate');
                }
                const comparison=compareDeliberation(initial,candidate);
                deliberation.progress=comparison.progress;
                deliberation.missingOriginalClaimIds=comparison.missingOriginalClaimIds;
                deliberation.final=candidate.signals;
                if(comparison.missingOriginalClaimIds.length){
                  deliberation.retainedInitial=true;
                  deliberation.initialGraph=initial.graph;deliberation.candidateGraph=candidate.graph;
                  deliberation.final={...initial.signals,reasons:[...initial.signals.reasons,'original-claims-lost-in-debate']};
                  // Retain original positions, but preserve combined per-expert usage.
                  const retained=firstRound.map((r,i)=>({...r,usage:outcome.results[i]?.usage??r.usage,duration:outcome.results[i]?.duration??r.duration}));
                  outcome.note='Adaptive debate: original positions retained because a candidate omitted original claim IDs; candidate graph preserved in metadata.';
                  return {results:retained,debate:outcome};
                }
              }
            }
            return {
              results: outcome?.results ?? firstRound,
              debate: outcome
            };
          }
        );

        expertResults = debatePhase.value.results;
        debate = debatePhase.value.debate;
        deadlineHit = debatePhase.hit;
      } else {
        const expertPhase = await runExpertPhaseWithDeadline(
          deadlineMs,
          controller,
          () => callExpertsParallel(councilExperts, task, runConfig, { controller, costTracker, modelAttempts })
        );
        expertResults = expertPhase.value;
        deadlineHit = expertPhase.hit;
        if(adaptive)initializeDeliberation(expertResults);
      }

      const parallelTime = Date.now() - parallelStarted;

      const deadlineSummary =
        deadlineMs !== undefined ? summarizeDeadline(expertResults) : undefined;
      const deadlineMetadata =
        deadlineMs !== undefined && deadlineSummary !== undefined
          ? buildDeadlineMetadata(deadlineMs, deadlineHit, deadlineSummary)
          : undefined;

      // Дедлайн отменяет общий контроллер, чтобы завершить дочерние процессы,
      // но председатель должен получить шанс синтезировать частичный результат.
      // Пользовательскую отмену не сбрасываем.
      if (deadlineHit && !this.cancelRequested && !checkRunDeadline()) {
        controller.reset();
      }

      let skeptic: SkepticReport | undefined;
      let skepticResult: AgentResult | undefined;
      let judge: JudgeReport | undefined;
      let judgeResult: AgentResult | undefined;
      let revision: RevisionReport | undefined;
      const revisionUsage: AgentResult[] = [];
      if(deliberation&&deadlineHit){deliberation.final={...deliberation.final,incomplete:true,reasons:[...deliberation.final.reasons,'expert-deadline']};}
      const skepticBlock=deliberation?optionalBlock():undefined;
      const skepticNeeded=!deliberation||deliberation.final.reasons.length>0;
      if(deliberation&&skepticModel!==undefined){deliberation.skeptic=skepticNeeded&&!skepticBlock?'requested':'skipped';deliberation.skepticReason=skepticBlock??(skepticNeeded?'evidence-risk':'low-risk-literal-support');}
      if (skepticModel !== undefined && skepticNeeded && !skepticBlock) {
        const request = buildSkepticRequest(buildEvidenceGraph(expertResults, undefined, task), task);
        skeptic = {status:'skipped',requestedModel:skepticModel,assessments:[],missingClaimIds:request.selected.map(c=>c.claimId),omittedClaims:request.omittedClaims};
        if (!checkRunDeadline() && !controller.isCancelled() && !costTracker.exceeded() && request.selected.length > 0) {
          try {
            const cfg = cloneConfig(runConfig);
            cfg.session = undefined;
            cfg.fallbackModels = [];
            skepticResult = await callAgent('general', request.prompt, cfg, {model:skepticModel,retries:0,fallbackModels:[],controller,costTracker,modelAttempts,phase:'skeptic'});
            skeptic = skepticResult.success ? parseSkepticResponse(skepticResult.text, request, skepticModel) : {...skeptic,status:'failed',error:skepticResult.errorCode ?? 'review failed'};
          } catch {
            skeptic = {...skeptic,status:'failed',error:'review dispatch failed'};
          }
        } else {
          skeptic.error = request.selected.length === 0 ? 'no claims to assess' : 'cancelled, deadline or budget';
          if(deliberation){deliberation.skeptic='skipped';deliberation.skepticReason=skeptic.error;}
        }
      }
      let costExceeded = costTracker.exceeded();
      if (costExceeded) {
        hooks.onLog?.(
          'warn',
          `Лимит стоимости превышен после экспертов: $${costTracker.report().spent.toFixed(4)} ` +
            `из $${maxCost ?? 0}; председатель не запускается`
        );
      }

      checkRunDeadline();
      if (this.cancelRequested || (controller.isCancelled() && !runDeadlineHit)) {
        const result = createCancelledResult(
          expertResults,
          undefined,
          parallelTime,
          this.startTime,
          runConfig
        );
        result.metadata = {
          ...(result.metadata ?? {}),
          ...buildCancelledMetadata(
            expertResults,
            undefined,
            options.metadata,
            costTracker.report(),
            session,
            findingsEnabled ? collectFindings(expertResults) : undefined,
            safety
          ),
          ...(debate !== undefined ? { debate: debate.metadata } : {}),
          ...(deadlineMetadata !== undefined ? { deadline: deadlineMetadata } : {}),
          ...totalDeadlineMetadata(),
          modelAttempts,
          runtime: runtime.id,
          ...hybridMetadata(),
          ...externalMetadata(),
          ...(runtime.capabilities.reportedCost?{}:{costTelemetry:'missing'}),
          ...budgetMetadata(),
          ...(deliberation === undefined ? {} : {deliberation}),
          ...(skeptic === undefined ? {} : {skeptic}),
          ...(judge === undefined ? {} : {judge}),
          ...(revision === undefined ? {} : {revision}),
          evidenceGraph: findingsEnabled ? buildEvidenceGraph(expertResults, undefined, task) : undefined,
          localOnly: runConfig.localOnly === true
        };
        if (skepticResult !== undefined || judgeResult !== undefined || revisionUsage.length > 0) result.usage = sumUsage([...result.experts, result.chair, ...[skepticResult,judgeResult].filter((r): r is AgentResult => r !== undefined),...revisionUsage]);
        markHybridCost(result);
        redactResultSecrets(result);
        this.status = 'cancelled';
        saveArtifactRun(result, task, artifactsSetting, runConfig, hooks);
        redactResultSecrets(result);
        await hooks.onEnd?.(redactDeep(result, redactHighConfidenceSecrets));
        return result;
      }

      this.status = 'running_chair';
      const chairAgent = selectChairAgent(runConfig, options.chair);

      let chairResult: AgentResult;
      if (checkRunDeadline()) {
        chairResult = { agent: chairAgent, text: '[Дедлайн всего запуска]', success: false, errorCode: 'DEADLINE', errorMessage: `Run deadline ${runDeadlineMs} ms reached; chair not started` };
      } else if (
        deadlineHit &&
        deadlineMs !== undefined &&
        deadlineSummary !== undefined &&
        deadlineSummary.completed === 0
      ) {
        // Дедлайн не оставил ни одного успешного эксперта: синтезировать нечего.
        chairResult = buildDeadlineFailureChair(chairAgent, deadlineMs, deadlineSummary);
      } else if (costTracker.exceeded()) {
        costExceeded = true;
        const spent = costTracker.report().spent;
        chairResult = {
          agent: chairAgent,
          text: '',
          success: false,
          attempt: 0,
          exitCode: null,
          errorCode: 'COST_LIMIT',
          errorMessage:
            `Лимит стоимости $${maxCost ?? 0} превышен ($${spent.toFixed(4)}); ` +
            'председатель не запускался'
        };
      } else {
        const successfulResults =
          deadlineHit && deadlineSummary !== undefined
            ? expertResults.filter(result => result.success)
            : expertResults;
        let chairConfig =
          debate !== undefined ? withDebateChairNote(runConfig, debate.note) : runConfig;
        if (deadlineHit && deadlineSummary !== undefined) {
          chairConfig = withDeadlineChairNote(
            chairConfig,
            buildDeadlineChairNote(deadlineSummary)
          );
        }
        try {
          chairResult = await callChair(successfulResults, task, chairConfig, { controller, costTracker, modelAttempts, skepticNote: skeptic === undefined ? undefined : JSON.stringify(skeptic) });
          costExceeded = costTracker.exceeded();
        } catch (error) {
          // Ни один эксперт не ответил (или другая ошибка синтеза): сохраняем
          // частичный результат, чтобы артефакт и -o работали для post-mortem.
          chairResult = {
            agent: chairAgent,
            text: '',
            success: false,
            attempt: 0,
            exitCode: null,
            errorCode: 'EXIT_ERROR',
            errorMessage: (error as Error).message
          };
        }
      }

      if (checkRunDeadline() && !this.cancelRequested) {
        chairResult = { ...chairResult, success: false, errorCode: 'DEADLINE', errorMessage: `Run deadline ${runDeadlineMs} ms reached`, text: '[Дедлайн всего запуска]' };
      }
      reservations?.releaseProtection('chair');
      // Preserve the actual chair answer; judge failures cannot rewrite it.
      const judgeBlock=deliberation?optionalBlock():undefined;
      const judgeNeeded=!deliberation||revisionRounds>0||deliberation.final.reasons.length>0||deliberation.skeptic==='requested'||assessDeliberation(expertResults,task,chairResult).signals.reasons.length>0;
      if(deliberation&&judgeModel!==undefined){deliberation.judge=judgeNeeded&&!judgeBlock?'requested':'skipped';deliberation.judgeReason=judgeBlock??(judgeNeeded?'evidence-risk-or-revision':'low-risk-literal-support');}
      if (judgeModel !== undefined && judgeNeeded && !judgeBlock) {
        const request = buildJudgeRequest(buildEvidenceGraph(expertResults,chairResult,task),chairResult,task,skeptic);
        judge = emptyJudgeReport(request,judgeModel);
        if (!chairResult.success || checkRunDeadline() || controller.isCancelled() || costTracker.exceeded() || request.selected.length === 0) {
          judge.error = !chairResult.success ? 'chair failed' : request.selected.length === 0 ? 'no claims to assess' : 'cancelled, deadline or budget';
          if(deliberation){deliberation.judge='skipped';deliberation.judgeReason=judge.error;}
        } else {
          try {
            const cfg=cloneConfig(runConfig);
            cfg.session=undefined;
            cfg.fallbackModels=[];
            judgeResult=await callAgent('general',request.prompt,cfg,{model:judgeModel,retries:0,fallbackModels:[],controller,costTracker,modelAttempts,phase:'judge'});
            judge=judgeResult.success && !checkRunDeadline() ? parseJudgeResponse(judgeResult.text,request,judgeModel) : {...judge,status:'failed',error:judgeResult.errorCode??'review failed or deadline'};
          } catch {
            judge={...judge,status:'failed',error:'judge dispatch failed'};
          }
        }
        checkRunDeadline();
        costExceeded=costTracker.exceeded();
      }
      reservations?.releaseProtection('judge');
      if (revisionRounds > 0 && judge !== undefined && judgeModel !== undefined) {
        const originalGraph = buildEvidenceGraph(expertResults,chairResult,task);
        revision = {limit:revisionRounds,status:'not-needed',initialChair:chairResult,initialGraph:originalGraph,initialJudge:judge,candidates:[],selectedRound:0};
        let previousChair = chairResult;
        let previousJudge = judge;
        let previousGraph = originalGraph;
        if (judge.recommendation === 'revise') {
          revision.status = 'unresolved';
          for (let round=1;round<=revisionRounds;round++) {
            if (this.cancelRequested) {revision.status='cancelled';break;}
            if (checkRunDeadline() || controller.isCancelled()) {revision.status='deadline';break;}
            if (costTracker.exceeded() || (deliberation && optionalBlock())) {revision.status='budget';break;}
            try {
              // No session continuation or fallback for either re-review call.
              const cfg=cloneConfig(runConfig);
              cfg.session=undefined;
              cfg.fallbackModels=[];
              cfg.retry={...cfg.retry,chairRetries:0};
              // Keep the model actually requested by the initial successful chair.
              cfg.chair={...cfg.chair,agent:chairResult.agent,model:chairResult.model??cfg.chair.model};
              const candidate=await callChair(expertResults,task,cfg,{controller,costTracker,modelAttempts,skepticNote:skeptic===undefined?undefined:JSON.stringify(skeptic),revisionNote:buildRevisionNote(previousChair,previousJudge,previousGraph)});
              revisionUsage.push(candidate);
              const row:RevisionCandidate={round,chair:candidate,missingOriginalClaimIds:[]};
              revision.candidates.push(row);
              if(this.cancelRequested){revision.status='cancelled';break;}
              if(checkRunDeadline()||controller.isCancelled()){revision.status='deadline';break;}
              if(!candidate.success){revision.status='failed';break;}
              row.graph=buildEvidenceGraph(expertResults,candidate,task);
              row.missingOriginalClaimIds=missingOriginalClaims(originalGraph,row.graph);
              if(costTracker.exceeded()||(deliberation&&optionalBlock())){revision.status='budget';break;}
              const request=buildJudgeRequest(row.graph,candidate,task,skeptic);
              if(request.selected.length===0){row.judge={...emptyJudgeReport(request,judgeModel),error:'no claims to assess'};break;}
              const reviewed=await callAgent('general',request.prompt,cfg,{model:judgeModel,retries:0,fallbackModels:[],controller,costTracker,modelAttempts,phase:'judge'});
              revisionUsage.push(reviewed);
              row.judge=reviewed.success&&!checkRunDeadline()?parseJudgeResponse(reviewed.text,request,judgeModel):{...emptyJudgeReport(request,judgeModel),status:'failed',error:reviewed.errorCode??'review failed or deadline'};
              if(this.cancelRequested){revision.status='cancelled';break;}
              if(checkRunDeadline()||controller.isCancelled()){revision.status='deadline';break;}
              if(costTracker.exceeded()||(deliberation&&optionalBlock())){revision.status='budget';break;}
              if(row.judge.recommendation==='accept'&&row.missingOriginalClaimIds.length===0&&!originalGraph.truncated){
                // Usage of the replaced chair is retained, candidate usage is now the selected chair.
                revisionUsage.splice(revisionUsage.indexOf(candidate),1);
                revisionUsage.push(chairResult);
                chairResult=candidate;
                judge=row.judge;
                revision.selectedRound=round;
                revision.status='accepted';
                break;
              }
              if(row.judge.recommendation!=='revise')break;
              previousChair=candidate;previousJudge=row.judge;previousGraph=row.graph;
            }catch{
              revision.status='failed';break;
            }
          }
        } else if (judge.recommendation !== 'accept') revision.status='unresolved';
        costExceeded=costTracker.exceeded();
        checkRunDeadline();
      }
      const findingsSummary = findingsEnabled
        ? collectFindings(expertResults, chairResult)
        : undefined;
      const evidenceGraph = findingsEnabled ? buildEvidenceGraph(expertResults, chairResult, task) : undefined;
      if(externalPolicy){
        if(!evidenceGraph||!chairResult.success||this.cancelRequested||checkRunDeadline()||controller.isCancelled()){
          externalReview=emptyExternalReview(evidenceGraph,'chair-failed-cancelled-or-deadline');
        }else{
          const abort=new AbortController();
          const watch=setInterval(()=>{if(this.cancelRequested||checkRunDeadline()||controller.isCancelled())abort.abort();},20);
          const remaining=runDeadlineMs===undefined?externalPolicy.timeoutMs:Math.floor(runDeadlineMs-(performance.now()-monotonicStart));
          try{
            externalReview=await reviewExternalClaims(evidenceGraph,externalPolicy,{timeoutMs:remaining,signal:abort.signal,localOnly:runConfig.localOnly});
          }catch{
            externalReview={...emptyExternalReview(evidenceGraph,'external-review-failed'),status:'unavailable'};
          }finally{clearInterval(watch);}
        }
        checkRunDeadline();
      }
      if (runTimer !== undefined) { clearTimeout(runTimer); runTimer = undefined; }

      if (this.cancelRequested || (controller.isCancelled() && !runDeadlineHit)) {
        const result = createCancelledResult(
          expertResults,
          chairResult,
          parallelTime,
          this.startTime,
          runConfig
        );
        result.metadata = {
          ...(result.metadata ?? {}),
          ...buildCancelledMetadata(
            expertResults,
            chairResult,
            options.metadata,
            costTracker.report(),
            session,
            findingsSummary,
            safety
          ),
          ...(debate !== undefined ? { debate: debate.metadata } : {}),
          ...(deadlineMetadata !== undefined ? { deadline: deadlineMetadata } : {}),
          ...totalDeadlineMetadata(),
          modelAttempts,
          runtime: runtime.id,
          ...hybridMetadata(),
          ...externalMetadata(),
          ...(runtime.capabilities.reportedCost?{}:{costTelemetry:'missing'}),
          ...budgetMetadata(),
          ...(deliberation === undefined ? {} : {deliberation}),
          ...(skeptic === undefined ? {} : {skeptic}),
          ...(judge === undefined ? {} : {judge}),
          ...(revision === undefined ? {} : {revision}),
          evidenceGraph,
          localOnly: runConfig.localOnly === true
        };
        if (skepticResult !== undefined || judgeResult !== undefined || revisionUsage.length > 0) result.usage = sumUsage([...result.experts, result.chair, ...[skepticResult,judgeResult].filter((r): r is AgentResult => r !== undefined),...revisionUsage]);
        markHybridCost(result);
        redactResultSecrets(result);
        this.status = 'cancelled';
        saveArtifactRun(result, task, artifactsSetting, runConfig, hooks);
        redactResultSecrets(result);
        await hooks.onEnd?.(redactDeep(result, redactHighConfidenceSecrets));
        return result;
      }

      this.status = 'completed';

      const result = buildCompletedResult({
        experts: expertResults,
        chair: chairResult,
        parallelTime,
        startTime: this.startTime,
        metadata: {
          ...options.metadata,
          ...(debate !== undefined ? { debate: debate.metadata } : {}),
          ...totalDeadlineMetadata(),
          modelAttempts,
          runtime: runtime.id,
          ...hybridMetadata(),
          ...externalMetadata(),
          ...(runtime.capabilities.reportedCost?{}:{costTelemetry:'missing'}),
          ...budgetMetadata(),
          ...(deliberation === undefined ? {} : {deliberation}),
          ...(skeptic === undefined ? {} : {skeptic}),
          ...(judge === undefined ? {} : {judge}),
          ...(revision === undefined ? {} : {revision}),
          evidenceGraph,
          localOnly: runConfig.localOnly === true
        },
        cost: costTracker.report(),
        costExceeded,
        consensusEnabled,
        findings: findingsSummary,
        smartSelection,
        session,
        fallbackModels,
        safety
      });
      if (skepticResult !== undefined || judgeResult !== undefined || revisionUsage.length > 0) result.usage = sumUsage([...result.experts,result.chair,...[skepticResult,judgeResult].filter((r): r is AgentResult => r !== undefined),...revisionUsage]);
      if (revision !== undefined) result.text += `\n\n[Revision: ${revision.status}; selected round ${revision.selectedRound}. See metadata.revision.]`;
      if(rolePolicy)result.text+='\n\n[External role outputs are advisory; model identity is not independently authenticated. See metadata.modelAttempts.]';
      if(externalReview)result.text+='\n\n[External advisory review: '+externalReview.status+'; see metadata.externalReview. Findings and chair verdict unchanged.]';
      if (runDeadlineHit) result.success = false;
      if (judge !== undefined && judge.recommendation !== 'accept') {
        result.text += `\n\n[Independent judge: ${judge.recommendation}; ${judge.status}. See metadata.judge.]`;
      }
      markHybridCost(result);
      redactResultSecrets(result);

      if (deadlineMetadata !== undefined) {
        result.metadata = { ...result.metadata, deadline: deadlineMetadata };
        if (
          deadlineHit &&
          deadlineSummary !== undefined &&
          deadlineSummary.completed > 0 &&
          deadlineSummary.missing.length > 0
        ) {
          // Недостающие роли должны быть видны и в тексте, не только в JSON.
          const note =
            `Дедлайн экспертной фазы: ${deadlineSummary.completed} из ` +
            `${deadlineSummary.total} экспертов завершили работу; не ответили: ` +
            deadlineSummary.missing.join(', ');
          result.text = result.text.length > 0 ? `${result.text}\n\n[${note}]` : `[${note}]`;
        }
      }

      applyCostTelemetryWarning(result, maxCost, hooks);

      const explicitOutput = options.outputFile;
      const configuredFile = runConfig.output.file;
      const outputTarget = explicitOutput ?? (configuredFile !== false ? configuredFile : undefined);

      if (outputTarget) {
        try {
          const fullPath = saveResult(result, outputTarget, runConfig);
          result.metadata = { ...result.metadata, savedFile: fullPath };
        } catch (error) {
          result.metadata = {
            ...result.metadata,
            saveError: (error as Error).message
          };
          hooks.onLog?.('warn', `Не удалось сохранить результат: ${(error as Error).message}`);
        }
      }

      saveArtifactRun(result, task, artifactsSetting, runConfig, hooks);

      redactResultSecrets(result);
      await hooks.onEnd?.(redactDeep(result, redactHighConfidenceSecrets));
      return result;
    } catch (error) {
      this.status = 'failed';
      try {
        const safeError = new Error(redactHighConfidenceSecrets(error instanceof Error ? error.message : String(error)));
        if (error instanceof Error) {
          safeError.name = redactHighConfidenceSecrets(error.name);
          safeError.stack = error.stack === undefined ? undefined : redactHighConfidenceSecrets(error.stack);
        }
        await hooks?.onError?.(safeError, redactDeep({ task, options }, redactHighConfidenceSecrets));
      } catch {
        // Ошибка в хуке не должна маскировать исходную
      }
      this.emitProgress({
        type: 'error',
        status: 'failed',
        progress: 0,
        timestamp: Date.now(),
        data: new Error(redactHighConfidenceSecrets(error instanceof Error ? error.message : String(error)))
      });
      throw error;
    } finally {
      if (runTimer !== undefined) clearTimeout(runTimer);
      // Снимаем временный слой до выхода из run: успех, ошибка и отмена.
      clearHybridOverlay(controller);
      readOnlyOverlay?.restore();
      if (this.controller === controller) {
        this.controller = null;
      }
    }
  }

  /**
   * Запустить консилиум и вернуть только текст
   */
  async runSimple(task: string, options: RunOptions = {}): Promise<string> {
    const result = await this.run(task, options);
    return result.text;
  }

  /**
   * Dry run - возвращает сформированные промпты без вызова агентов
   */
  dryRun(task: string): {
    expertPrompts: Array<{ agent: string; prompt: string; model?: string }>;
    chairPromptTemplate: string;
  } {
    const experts = this.config.experts.filter(expert => expert.enabled !== false);
    const findingsEnabled = this.config.findings === true;
    const profile = resolvePromptProfile(this.config);

    const expertPrompts = experts.map(expert => ({
      agent: expert.name,
      model: expert.model,
      prompt: buildExpertPrompt(expert, task, findingsEnabled, profile)
    }));

    const placeholderResults: AgentResult[] = experts.map(expert => ({
      agent: expert.name,
      model: expert.model,
      text: `[ответ эксперта ${expert.name}]`,
      success: true
    }));

    const baseChairPrompt = this.config.chair.promptTemplate
      ? this.config.chair.promptTemplate(task, placeholderResults)
      : profile === 'review'
        ? buildChairPrompt(
            task,
            placeholderResults,
            this.config.chair.maxExpertTextLength ?? 3000,
            false,
            false,
            profile
          )
        : DEFAULT_CHAIR_PROMPT_TEMPLATE(task, placeholderResults);
    const chairPromptTemplate = findingsEnabled
      ? appendFindingsInstruction(baseChairPrompt, 'chair')
      : baseChairPrompt;

    return {
      expertPrompts,
      chairPromptTemplate
    };
  }

  private emitProgress(event: ProgressEvent): void {
    for (const callback of this.progressCallbacks) {
      try {
        callback(redactDeep(event, redactHighConfidenceSecrets));
      } catch {
        // Ошибки подписчиков не влияют на запуск
      }
    }
  }
}

// Convenience exports

/**
 * Создать экземпляр Consilium
 */
export function createConsilium(config?: Partial<ConsiliumConfig> | string): Consilium {
  return new Consilium(config);
}

/**
 * Быстрый запуск консилиума
 */
export async function runConsilium(
  task: string,
  config?: Partial<ConsiliumConfig>
): Promise<ConsiliumResult> {
  const instance = new Consilium(config);
  return instance.run(task);
}

/**
 * Быстрый запуск с возвратом только текста
 */
export async function askConsilium(
  task: string,
  config?: Partial<ConsiliumConfig>
): Promise<string> {
  const instance = new Consilium(config);
  return instance.runSimple(task);
}

// Re-export types and utilities
export * from '../domain/types.js';
export * from '../infrastructure/config/config.js';
export * from '../infrastructure/opencode/agents.js';
export * from '../domain/models/models.js';
export * from '../infrastructure/models/sources.js';
export * from '../domain/council/presets.js';
export * from '../infrastructure/config/compat.js';
export * from '../domain/artifacts/artifacts.js';
export * from '../infrastructure/artifacts/store.js';
export * from '../domain/council/consensus.js';
export * from '../domain/council/findings.js';
export * from './findings.js';
export * from '../domain/council/smart-experts.js';
export * from '../domain/council/fallback.js';
export * from '../domain/artifacts/report.js';
export * from '../infrastructure/watch.js';
export * from '../domain/council/variants.js';
export * from '../domain/artifacts/replay.js';
export * from './models/verify.js';
export {
  ISOLATION_JSONC_UNSUPPORTED,
  IsolationConfigError,
  assertIsolatedReadOnlyPreflight,
  isIsolationConfigError,
  type IsolatedReadOnlyPreflightOptions
} from '../infrastructure/opencode/isolate.js';
export { DEFAULT_CONFIG } from '../domain/defaults.js';
