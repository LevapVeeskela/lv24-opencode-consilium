/**
 * @fileoverview Команда models: рейтинг бесплатных моделей и статистика надёжности
 * @module lv24-opencode-consilium/cli/commands/models
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildModelIntelligence } from '../../../domain/models/intelligence.js';
import { parseRoutingPolicy, recommendModel } from '../../../domain/models/router.js';
import { parseExpertSelectionPolicy, selectExpertRoster } from '../../../domain/council/expert-selection.js';
import { isExplicitLocalModel } from '../../../infrastructure/local-models.js';
import { UsageError } from '../args.js';
import { loadFeedbackManifest } from './feedback.js';
import type { CLIOptions } from '../../../domain/types.js';
import { fetchFreeModels } from '../../../infrastructure/models/sources.js';
import {
  filterLocalModels,
  formatLocalProviders,
  probeLocalProviders
} from '../../../infrastructure/local-models.js';
import {
  formatReliabilityTable,
  loadReliability,
  type ModelReliability,
  type ReliabilityStore
} from '../../../infrastructure/models/reliability.js';
import { verifyModels } from '../../../application/models/verify.js';
import { log } from '../output.js';

/** Зависимости команды models, подменяемые в тестах */
export interface ModelsCommandDependencies {
  /** Рабочая директория для .consilium/reliability.json */
  cwd?: string;
  /** Загрузчик каталога моделей */
  fetchModels?: typeof fetchFreeModels;
  /** Загрузчик статистики надёжности */
  loadReliabilityStore?: (dir?: string) => ReliabilityStore;
}

/** Строка JSON-вывода статистики надёжности */
type ReliabilityRow = { model: string } & ModelReliability;

function reliabilityRows(store: ReliabilityStore): ReliabilityRow[] {
  return Object.entries(store.models)
    .sort((a, b) => {
      if (b[1].attempts !== a[1].attempts) return b[1].attempts - a[1].attempts;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    })
    .map(([model, entry]) => ({ model, ...entry }));
}

/** Explicit offline registry; never fetches a catalog or probes a provider. */
function commandIntelligence(options: CLIOptions,deps: ModelsCommandDependencies): number {
  if(options.verify||options.refresh||options.probeLocal||options.available) throw new UsageError('--intelligence cannot be combined with provider/catalog operations');
  const cwd=deps.cwd??process.cwd();
  const files=options.intelligenceFiles!;
  if(files.length===0||files.length>16) throw new UsageError('--intelligence requires 1..16 benchmark files');
  let total=0;
  const reports=files.map(file=>{
    const path=resolve(cwd,file);
    const info=statSync(path);
    total+=info.size;
    if(!info.isFile()||info.size>32*1024*1024||total>64*1024*1024)throw new UsageError('Intelligence inputs must be regular files; max 32 MiB each, 64 MiB total');
    const data=readFileSync(path,'utf8');
    return JSON.parse(data.replace(/^\uFEFF/,''));
  });
  const registry=buildModelIntelligence(reports);
  if(options.expertPolicy!==undefined){
    if(options.routePolicy!==undefined)throw new UsageError('--expert-policy cannot be combined with --route-policy');
    const path=resolve(cwd,options.expertPolicy);
    const info=statSync(path);
    if(!info.isFile()||info.size>64*1024)throw new UsageError('Expert policy must be a regular JSON file up to 64 KiB');
    const policy=parseExpertSelectionPolicy(JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')));
    if(!options.taskFile||options.taskFile==='-'||options.task)throw new UsageError('--expert-policy requires an explicit --task-file, no inline task');
    const taskPath=resolve(cwd,options.taskFile),taskInfo=statSync(taskPath);
    if(!taskInfo.isFile()||taskInfo.size>128000)throw new UsageError('Expert task must be a regular text file up to 128000 bytes');
    const decision=selectExpertRoster(registry,{...policy,localOnly:policy.localOnly||options.localOnly===true||options.local===true},readFileSync(taskPath,'utf8'),isExplicitLocalModel);
    if(options.json)console.log(JSON.stringify(decision,null,2));
    else {
      console.log('Advisory expert selection: '+decision.status);
      console.log(decision.explanation);
      for(const a of decision.assignments)console.log(a.kind+' '+a.role+' | '+a.model+' | F1 '+a.metrics.f1.toFixed(3));
      for(const a of decision.assessments)if(a.reason)console.log(a.role+' | '+a.reason);
      console.log('Omitted roles: '+(decision.omittedRoles.join(', ')||'none'));
    }
    return decision.status==='recommended'?0:1;
  }
  if(options.routePolicy!==undefined){
    const path=resolve(cwd,options.routePolicy);
    const info=statSync(path);
    if(!info.isFile()||info.size>64*1024)throw new UsageError('Routing policy must be a regular JSON file up to 64 KiB');
    const policy=parseRoutingPolicy(JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')));
    const feedback=options.feedbackFile===undefined?undefined:loadFeedbackManifest(options.feedbackFile,cwd);
    const review=feedback?.routingReview;
    if(feedback&&(!review||review.corpusHash!==policy.corpusHash||review.arm!==policy.arm))throw new UsageError('Feedback routing review must explicitly match routing corpus and arm');
    const decision=recommendModel(registry,{...policy,localOnly:policy.localOnly||options.localOnly===true||options.local===true},isExplicitLocalModel,new Set(review?.excludedModels));
    if(options.json)console.log(JSON.stringify({...decision,...(feedback?{feedbackHash:feedback.feedbackHash,routingReview:review}:{})},null,2));
    else {
      console.log('Advisory routing: '+decision.status+' · '+(decision.selectedModel??'no selection'));
      console.log(decision.explanation);
      console.log('Comparison cohorts: '+(decision.comparisonHashes.join(', ')||'none'));
      for(const c of decision.candidates)console.log(c.model+' | '+(c.reasons.length?c.reasons.join(', '):'eligible · F1 '+c.metrics!.f1.toFixed(3)+' · worst ms '+c.metrics!.maxLatencyMs));
    }
    return decision.status==='recommended'?0:1;
  }
  const profiles=(options.local||options.localOnly)?registry.profiles.filter(p=>isExplicitLocalModel(p.requestedModel)):registry.profiles;
  const visible=profiles.slice(0,options.limit??profiles.length);
  const reliability=options.reliability?(deps.loadReliabilityStore??loadReliability)(cwd):undefined;
  const payload={...registry,profiles:visible,matchedProfiles:profiles.length,
    ...(reliability===undefined?{}:{operationalReliability:reliabilityRows(reliability).filter(r=>visible.some(p=>p.requestedModel===r.model))})};
  if(options.json){console.log(JSON.stringify(payload,null,2));return 0;}
  console.log('Model intelligence: '+visible.length+' profiles; '+registry.uniqueReports+' unique reports; '+registry.duplicateReports+' duplicates.');
  console.log('Reference scores are corpus/topology-specific; requested model identity is not independently verified.');
  const pct=(v:number|null)=>v===null?'unknown':(v*100).toFixed(1)+'%';
  for(const p of visible){
    console.log('\n'+p.requestedModel);
    for(const s of p.studies){
      console.log('  corpus '+s.corpusHash.slice(0,12)+' · plan '+s.planHash.slice(0,12)+' · runtime '+(s.runtimeHash?.slice(0,12)??'unknown')+' · '+s.runtimeTrust+' · '+(s.complete?'complete':'incomplete'));
      for(const a of s.evidence)console.log('  '+[a.arm,a.completed+'/'+a.planned+' OK','recall '+pct(a.recall),'precision '+pct(a.precision),'tokens '+a.knownTokens+(a.tokensComplete?'':' partial'),'USD '+a.knownCost.toFixed(4)+(a.costComplete?'':' partial'),'identity match/mismatch/unknown '+[a.matchingIdentityAttempts,a.mismatchingIdentityAttempts,a.unknownIdentityAttempts].join('/')].join(' | '));
    }
  }
  if(reliability!==undefined){console.log('\nHistorical operational reliability (separate from quality):');console.log(formatReliabilityTable({version:1,models:Object.fromEntries(payload.operationalReliability!.map(({model,...entry})=>[model,entry]))}));}
  return 0;
}

export async function commandModels(
  options: CLIOptions,
  deps: ModelsCommandDependencies = {}
): Promise<number> {
  if(options.feedbackFile!==undefined&&(!options.intelligenceFiles?.length||options.routePolicy===undefined||options.expertPolicy!==undefined))throw new UsageError('--feedback-file requires explicit intelligence routing policy');
  if(options.intelligenceFiles !== undefined) return commandIntelligence(options,deps);
  if(options.routePolicy!==undefined||options.expertPolicy!==undefined)throw new UsageError('Routing policies require --intelligence');
  const cwd = deps.cwd ?? process.cwd();
  const fetchModels = deps.fetchModels ?? fetchFreeModels;
  const result = await fetchModels({
    forceRefresh: options.refresh,
    includeUnavailable: !options.available
  });

  const limit = options.limit ?? 20;
  // Каталог уже отсортирован по рейтингу; фильтр сохраняет порядок.
  const catalog = options.local ? filterLocalModels(result.models) : result.models;
  const models = catalog.slice(0, limit);

  let checks = new Map<string, { ok: boolean; error?: string }>();
  if (options.verify) {
    log(options, `🔬 Проверяю ${models.length} моделей реальным запросом...`);
    const verified = await verifyModels(models, { timeoutMs: 60000, concurrency: 4 });
    checks = new Map(verified.map(item => [item.model.id, { ok: item.ok, error: item.error }]));
    const working = verified.filter(item => item.ok).length;
    log(options, `🔬 Рабочих моделей: ${working}/${verified.length}`);
  }

  const reliabilityStore = options.reliability
    ? (deps.loadReliabilityStore ?? loadReliability)(cwd)
    : undefined;

  const localProviders = options.probeLocal ? await probeLocalProviders() : undefined;

  if (options.json) {
    const enriched = models.map(model => ({ ...model, verified: checks.get(model.id)?.ok }));
    const payload: Record<string, unknown> = { ...result, models: enriched };
    if (reliabilityStore !== undefined) {
      payload.reliability = reliabilityRows(reliabilityStore);
    }
    if (localProviders !== undefined) {
      payload.localProviders = localProviders;
    }
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  if (!options.silent) {
    for (const source of result.sources) {
      if (!source.ok) console.error(`⚠️ ${source.source}: ${source.error ?? 'ошибка'}`);
    }
  }

  if (localProviders !== undefined) {
    console.log(formatLocalProviders(localProviders));
    console.log('');
  }

  console.log(`Бесплатные модели (${result.fromCache ? 'кэш' : 'свежие данные'}, всего кандидатов: ${catalog.length}):\n`);
  const header = ['#', 'model', 'ctx', 'tools', 'score', 'доступна', 'источник', 'проверка'];
  console.log(header.join('\t'));
  models.forEach((model, index) => {
    const check = checks.get(model.id);
    console.log([
      String(index + 1),
      model.id,
      `${Math.round(model.context / 1000)}k`,
      model.toolCall ? 'yes' : 'no',
      model.score.toFixed(3),
      model.available ? 'yes' : 'no',
      model.source,
      check ? (check.ok ? 'OK' : `FAIL: ${check.error ?? ''}`) : (options.verify ? '-' : 'не проверялась')
    ].join('\t'));
  });
  if (models.length === 0) {
    console.log('Нет моделей по заданным критериям.');
  }

  if (reliabilityStore !== undefined) {
    console.log('');
    console.log(formatReliabilityTable(reliabilityStore));
  }
  return 0;
}
