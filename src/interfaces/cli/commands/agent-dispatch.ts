import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import type {CLIOptions} from '../../../domain/types.js';
import {parseExternalRegistry} from '../../../domain/external-agent.js';
import {dispatchExternalAgent,listExternalAgents,prepareExternalDispatch} from '../../../application/external-dispatch.js';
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
  if(options.externalAgent===undefined&&options.taskFile===undefined&&!options.dryRun){
    console.log(JSON.stringify(listExternalAgents(registry),null,2));return EXIT_CODES.success;
  }
  if(!options.externalAgent||!options.taskFile||options.taskFile==='-')throw new UsageError('External dispatch requires --external-agent and explicit --task-file');
  const loaded=loadConfig(options.config,{trustProjectConfig:options.config!==undefined});
  if(loaded.errors?.length)throw new UsageError('Invalid project configuration');
  if(options.localOnly||options.local||loaded.config.localOnly)throw new UsageError('localOnly forbids external agent export');
  if(options.maxCost!==undefined||loaded.config.maxCost!==undefined||loaded.config.budgetPolicy!==undefined)throw new UsageError('External agent cost telemetry is unavailable');
  const task=readBounded(options.taskFile,32768),timeoutMs=options.runDeadlineMs??120000;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const input={agentId:options.externalAgent,task,timeoutMs,signal:controller.signal};
  try{
    if(options.dryRun){console.log(JSON.stringify({network:false,execution:false,packet:prepareExternalDispatch(registry,input).packet},null,2));return EXIT_CODES.success;}
    process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
    const result=await dispatchExternalAgent(registry,input);
    console.log(JSON.stringify(result,null,2));
    return result.status==='completed'&&['exited','thread-closed'].includes(result.cleanup)?EXIT_CODES.success:EXIT_CODES.runFailed;
  }finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
