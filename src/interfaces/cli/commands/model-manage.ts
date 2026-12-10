import {parseStrictJson} from '../../../shared/strict-json.js';
import type {CLIOptions} from '../../../domain/types.js';
import {readBoundedRegularFile} from '../../../infrastructure/bounded-regular-file.js';
import {runSupervisedManagedService} from '../../../application/supervised-managed-service.js';
import {isRecord} from '../../../shared/record.js';
import {executeModelOperation} from '../../../infrastructure/model-lifecycle.js';
import {executeLocalProviderOperation} from '../../../infrastructure/local-provider-management.js';
import {deployModel} from '../../../infrastructure/model-deployment.js';
import {replicateModel} from '../../../infrastructure/model-replication.js';
import {discoverHubModels,parseHubQuery} from '../../../infrastructure/hub-discovery.js';
import {planModelMemory,buildLocalCouncil} from '../../../domain/models/model-planning.js';
import {UsageError} from '../args.js';
import {inspectProvider,inspectProviderQuota} from '../../../infrastructure/provider-api.js';
import {listProviderCapabilities} from '../../../domain/models/providers.js';
import {estimateProviderPrice} from '../../../domain/models/provider-price.js';
import {readApiBudget} from '../../../infrastructure/api-budget-ledger.js';
import {parseApiBudget} from '../../../domain/models/api-budget.js';
import {buildUniversalCouncil} from '../../../domain/models/universal-council.js';
import {inspectIntegrationReadiness} from '../../../infrastructure/integration-readiness.js';
import {compareExternalBenchmarks} from '../../../application/benchmark-comparison.js';
import {rankLocalProfiles} from '../../../application/local-profile-ranking.js';
import {rankRepeatedLocalProfiles,planResidentProfiles} from '../../../application/repeated-local-profiles.js';
import {benchmarkLocalSeries} from '../../../infrastructure/local-benchmark-series.js';
import {runManagedBenchmark,runQualifiedManagedBenchmark} from '../../../infrastructure/managed-benchmark.js';
import {runManagedCouncil,runQualifiedManagedCouncil,inspectManagedCouncilHistory,parseManagedCouncilHistory} from '../../../infrastructure/managed-council.js';
import {runManagedCouncilSeries,compareManagedCouncilSeries,runSelectedManagedCouncil} from '../../../application/managed-council-series.js';
import {diagnoseManagedRecovery} from '../../../infrastructure/managed-recovery.js';
import {inspectLaunchRecovery} from '../../../infrastructure/managed-launch-journal.js';
import {submitServiceTask,controlManagedService} from '../../../infrastructure/managed-service-queue.js';
import {runManagedTaskSchedule} from '../../../application/managed-task-schedule.js';
import {runPhaseCouncil} from '../../../application/managed-phase-council.js';
import {runAutoManagedSchedule} from '../../../application/auto-managed-schedule.js';
import {runEvidenceManagedSchedule} from '../../../application/evidence-managed-schedule.js';
import {runIdempotentManagedDeliberation} from '../../../application/idempotent-managed-deliberation.js';
import {runManagedDeliberation} from '../../../application/managed-deliberation.js';
import {runManagedPlacementStudy} from '../../../application/managed-placement-study.js';
import {scanGguf} from '../../../infrastructure/gguf-discovery.js';
function read(path:string):unknown{return parseStrictJson(readBoundedRegularFile(path,128*1024).text);}
export async function commandModelManage(options:CLIOptions):Promise<number>{
  if(Object.keys(options).some(k=>!['task','command','failOn','config','modelSpec','dryRun','json','format'].includes(k))||(options.format!==undefined&&(options.format!=='json'||options.json!==true))||options.task||Boolean(options.config)===Boolean(options.modelSpec)||options.failOn!=='none')throw new UsageError('model-manage requires exactly one explicit manifest (-c or --model-spec), optional --dry-run or --json');
  const controller=new AbortController(),cancel=()=>controller.abort();
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  try{
    const manifest:unknown=options.modelSpec!==undefined?{operation:parseStrictJson(options.modelSpec)}:read(options.config!);
    if(!isRecord(manifest)||Object.keys(manifest).length!==1)throw new Error('Specify exactly one model management action');
    const opts={dryRun:options.dryRun,signal:controller.signal};
    let result:unknown;
    if(manifest.operation!==undefined)result=isRecord(manifest.operation)&&manifest.operation.provider!==undefined?await executeLocalProviderOperation(manifest.operation,opts):await executeModelOperation(manifest.operation,opts);
    else if(manifest.ggufScan!==undefined)result=scanGguf(manifest.ggufScan,opts);
    else if(manifest.managedCouncilHistory!==undefined)result=options.dryRun?{status:'planned',execution:false,query:parseManagedCouncilHistory(manifest.managedCouncilHistory)}:inspectManagedCouncilHistory(manifest.managedCouncilHistory);
    else if(manifest.managedPhaseCouncil!==undefined)result=await runPhaseCouncil(manifest.managedPhaseCouncil,opts);
    else if(manifest.managedPlacementStudy!==undefined)result=await runManagedPlacementStudy(manifest.managedPlacementStudy,opts);
    else if(manifest.idempotentManagedDeliberation!==undefined){
      const v=manifest.idempotentManagedDeliberation;
      if(!isRecord(v)||Object.keys(v).some(k=>!['deliberation','operationId'].includes(k))||!isRecord(v.deliberation)||(v.operationId!==undefined&&(typeof v.operationId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(v.operationId))))throw Error('Invalid idempotent managed action');
      result=await runIdempotentManagedDeliberation(v.deliberation,{...opts,operationId:v.operationId as string|undefined});
    }
    else if(manifest.managedDeliberation!==undefined)result=await runManagedDeliberation(manifest.managedDeliberation,opts);
    else if(manifest.evidenceManagedSchedule!==undefined)result=await runEvidenceManagedSchedule(manifest.evidenceManagedSchedule,opts);
    else if(manifest.autoManagedSchedule!==undefined)result=await runAutoManagedSchedule(manifest.autoManagedSchedule,opts);
    else if(manifest.managedTaskSchedule!==undefined)result=await runManagedTaskSchedule(manifest.managedTaskSchedule,opts);
    else if(manifest.supervisedManagedService!==undefined)result=await runSupervisedManagedService(manifest.supervisedManagedService,opts);
    else if(manifest.managedServiceControl!==undefined)result=await controlManagedService(manifest.managedServiceControl,opts);
    else if(manifest.managedServiceSubmit!==undefined)result=await submitServiceTask(manifest.managedServiceSubmit,opts);
    else if(manifest.managedLaunchRecovery!==undefined)result=inspectLaunchRecovery(manifest.managedLaunchRecovery,opts);
    else if(manifest.managedRecovery!==undefined)result=await diagnoseManagedRecovery(manifest.managedRecovery,opts);
    else if(manifest.selectedManagedCouncil!==undefined)result=await runSelectedManagedCouncil(manifest.selectedManagedCouncil,opts);
    else if(manifest.managedCouncilSeries!==undefined)result=await runManagedCouncilSeries(manifest.managedCouncilSeries,opts);
    else if(manifest.managedCouncilComparison!==undefined)result=compareManagedCouncilSeries(manifest.managedCouncilComparison);
    else if(manifest.qualifiedManagedCouncil!==undefined)result=await runQualifiedManagedCouncil(manifest.qualifiedManagedCouncil,opts);
    else if(manifest.managedCouncil!==undefined)result=await runManagedCouncil(manifest.managedCouncil,opts);
    else if(manifest.qualifiedManagedBenchmark!==undefined)result=await runQualifiedManagedBenchmark(manifest.qualifiedManagedBenchmark,opts);
    else if(manifest.managedBenchmark!==undefined)result=await runManagedBenchmark(manifest.managedBenchmark,opts);
    else if(manifest.benchmarkSeries!==undefined)result=await benchmarkLocalSeries(manifest.benchmarkSeries,opts);
    else if(manifest.repeatedProfileRanking!==undefined)result=rankRepeatedLocalProfiles(manifest.repeatedProfileRanking);
    else if(manifest.residentProfilePlan!==undefined)result=planResidentProfiles(manifest.residentProfilePlan);
    else if(manifest.localProfileRanking!==undefined)result=rankLocalProfiles(manifest.localProfileRanking);
    else if(manifest.benchmarkComparison!==undefined)result=compareExternalBenchmarks(manifest.benchmarkComparison);
    else if(manifest.readiness!==undefined)result=await inspectIntegrationReadiness(manifest.readiness,opts);
    else if(manifest.provider!==undefined)result=await inspectProvider(manifest.provider,opts);
    else if(manifest.providerQuota!==undefined)result=await inspectProviderQuota(manifest.providerQuota,opts);
    else if(manifest.apiBudget!==undefined){const budget=parseApiBudget(manifest.apiBudget);result=options.dryRun?{status:'planned',execution:false}:readApiBudget(budget);}
    else if(manifest.pricing!==undefined)result=estimateProviderPrice(manifest.pricing);
    else if(manifest.providers===true)result={schemaVersion:1,providers:listProviderCapabilities()};
    else if(manifest.replication!==undefined)result=await replicateModel(manifest.replication,opts);
    else if(manifest.deployment!==undefined)result=await deployModel(manifest.deployment,opts);
    else if(manifest.memory!==undefined)result=planModelMemory(manifest.memory);
    else if(manifest.universalCouncil!==undefined)result=buildUniversalCouncil(manifest.universalCouncil);
    else if(manifest.council!==undefined)result=buildLocalCouncil(manifest.council);
    else if(manifest.discovery!==undefined){const query=parseHubQuery(manifest.discovery);result=options.dryRun?{status:'planned',execution:false,network:false,query}:await discoverHubModels(query,controller.signal);}
    else throw new Error('Unknown model management action');
    console.log(JSON.stringify(result,null,2));
    return isRecord(result)&&typeof result.status==='string'&&!['planned','completed','replayed','already-installed','already-loaded','already-unloaded'].includes(result.status)?1:0;
  }catch{throw new UsageError('Model management manifest or operation failed');}
  finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
