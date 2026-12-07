import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import type {CLIOptions} from '../../../domain/types.js';
import {parseExternalRegistry} from '../../../domain/external-agent.js';
import {dispatchExternalAgent,dispatchExternalBatch,listExternalAgents,prepareExternalDispatch,probeExternalAgents,successfulExternalReceipt} from '../../../application/external-dispatch.js';
import {benchmarkExternalAgents,prepareExternalBenchmark} from '../../../application/external-benchmark.js';
import {runExternalRelayWorker} from '../../../application/external-worker.js';
import {loadConfig} from '../../../infrastructure/config/load.js';
import {UsageError,EXIT_CODES} from '../args.js';

function readBounded(path:string,limit:number):string{
  const file=resolve(path),stat=statSync(file);
  if(!stat.isFile()||stat.size>limit)throw new UsageError('Expected bounded regular input file');
  const bytes=readFileSync(file);
  if(bytes.length!==stat.size||bytes.length>limit)throw new UsageError('Input changed while reading');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
export async function commandAgentDispatch(options:CLIOptions):Promise<number>{
  if(!options.externalRegistry||options.task)throw new UsageError('agent-dispatch requires an explicit --external-registry and no positional task');
  let registry;
  try{registry=parseExternalRegistry(JSON.parse(readBounded(options.externalRegistry,128*1024)));}catch{throw new UsageError('Invalid external agent registry');}
  const agents=options.externalAgents??(options.externalAgent?[options.externalAgent]:[]);
  const worker=options.externalWorkerThread!==undefined||options.externalPacket!==undefined||options.externalRelayAgent!==undefined;
  const benchmark=options.externalBenchmark!==undefined;
  if(benchmark&&(worker||options.externalProbe||options.taskFile!==undefined||options.externalConcurrency!==undefined||!agents.length))throw new UsageError('Benchmark requires explicit agents and manifest, no worker, probe, task file or concurrency override');
  const concurrency=options.externalConcurrency??2;
  if(agents.length>8||new Set(agents).size!==agents.length||!Number.isInteger(concurrency)||concurrency<1||concurrency>4)throw new UsageError('Expected up to eight unique agents and concurrency 1..4');
  if(options.externalProbe&&(agents.length||worker||options.taskFile!==undefined||options.dryRun||options.externalConcurrency!==undefined))throw new UsageError('External probe is a standalone operation');
  if(!options.externalProbe&&!worker&&!agents.length&&options.taskFile===undefined&&!options.dryRun&&options.externalConcurrency===undefined){
    console.log(JSON.stringify(listExternalAgents(registry),null,2));return EXIT_CODES.success;
  }
  if(worker&&(agents.length!==1||!options.externalWorkerThread||!options.externalPacket||!options.externalRelayAgent||options.taskFile!==undefined||options.dryRun||options.externalConcurrency!==undefined))throw new UsageError('Worker requires one executor, relay agent, explicit thread and packet; no task file or dry-run');
  if(!benchmark&&!worker&&!options.externalProbe&&(!agents.length||!options.taskFile||options.taskFile==='-'))throw new UsageError('External dispatch requires --external-agent and explicit --task-file');
  const loaded=loadConfig(options.config,{trustProjectConfig:options.config!==undefined});
  if(loaded.errors?.length)throw new UsageError('Invalid project configuration');
  if(!options.externalProbe&&(options.localOnly||options.local||loaded.config.localOnly))throw new UsageError('localOnly forbids external agent export');
  if(!options.externalProbe&&(options.maxCost!==undefined||options.budgetPolicy!==undefined||loaded.config.maxCost!==undefined||loaded.config.budgetPolicy!==undefined))throw new UsageError('External agent cost telemetry is unavailable');
  const timeoutMs=options.runDeadlineMs??120000;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  try{
    if(benchmark){
      const manifest:unknown=JSON.parse(readBounded(options.externalBenchmark!,256*1024));
      const plan=prepareExternalBenchmark(registry,manifest,{agentIds:agents,timeoutMs});
      if(options.dryRun){console.log(JSON.stringify({execution:false,network:false,manifestHash:plan.manifestHash,agentIds:plan.agentIds,attempts:plan.attempts,timeoutMs:plan.timeoutMs},null,2));return EXIT_CODES.success;}
      process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
      const result=await benchmarkExternalAgents(registry,manifest,{agentIds:agents,timeoutMs,signal:controller.signal});
      console.log(JSON.stringify(result,null,2));return result.results.every(r=>r.status==='completed')?EXIT_CODES.success:EXIT_CODES.runFailed;
    }
    if(!options.externalProbe&&!worker&&options.dryRun){
      const task=readBounded(options.taskFile!,32768);
      const packets=agents.map(agentId=>prepareExternalDispatch(registry,{agentId,task,timeoutMs}).packet);
      console.log(JSON.stringify({network:false,execution:false,...(packets.length===1?{packet:packets[0]}:{packets})},null,2));return EXIT_CODES.success;
    }
    process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
    if(options.externalProbe){
      const result=await probeExternalAgents(registry,controller.signal);console.log(JSON.stringify(result,null,2));return result.cancelled?EXIT_CODES.runFailed:EXIT_CODES.success;
    }
    if(worker){
      const result=await runExternalRelayWorker(registry,{relayAgentId:options.externalRelayAgent!,executorId:agents[0],threadId:options.externalWorkerThread!,packetId:options.externalPacket!,timeoutMs,signal:controller.signal});
      console.log(JSON.stringify(result,null,2));return ['posted','already-replied'].includes(result.status)?EXIT_CODES.success:EXIT_CODES.runFailed;
    }
    const task=readBounded(options.taskFile!,32768);
    if(agents.length>1){
      const result=await dispatchExternalBatch(registry,{agentIds:agents,task,timeoutMs,concurrency,signal:controller.signal});
      console.log(JSON.stringify(result,null,2));return result.successful===result.total?EXIT_CODES.success:EXIT_CODES.runFailed;
    }
    const result=await dispatchExternalAgent(registry,{agentId:agents[0],task,timeoutMs,signal:controller.signal});
    console.log(JSON.stringify(result,null,2));
    return successfulExternalReceipt(result)?EXIT_CODES.success:EXIT_CODES.runFailed;
  }finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
