import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CLIOptions } from '../../../domain/types.js';
import { loadConfig } from '../../../application/consilium.js';
import { requestRelayReview } from '../../../application/relay-review.js';
import { buildRelayHandoff, requestRelayHandoff } from '../../../application/relay-handoff.js';
import { createRelayStdioTransport } from '../../../infrastructure/opencode/relay-stdio.js';
import { redactSecrets } from '../../../shared/redact.js';
import { UsageError, EXIT_CODES } from '../args.js';

function readBounded(path:string,limit:number):string{
  const file=resolve(path),info=statSync(file);
  if(!info.isFile()||info.size>limit)throw new UsageError('Relay input must be a bounded regular file');
  const bytes=readFileSync(file);
  if(bytes.length!==info.size||bytes.length>limit)throw new UsageError('Relay input changed while reading');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
}
export async function commandRelayReview(options: CLIOptions): Promise<number> {
  const structured=options.relayArtifact!==undefined;
  if (!options.relayCommand || !options.relayReviewer || (structured?options.taskFile!==undefined||!options.relayClaims?.length:!options.taskFile||options.taskFile==='-'||options.relayClaims!==undefined)) {
    throw new UsageError('relay-review requires --relay-command, --relay-reviewer and either --task-file or --relay-artifact with --relay-claim');
  }
  if (options.task) throw new UsageError('relay-review accepts only explicit file content');
  const loaded=loadConfig(options.config,{trustProjectConfig:options.config!==undefined});
  if(options.config&&(!loaded.configPath||(loaded.errors?.length??0)>0))throw new UsageError('Invalid explicit config');
  if(options.localOnly || options.local || loaded.config.localOnly) throw new UsageError('localOnly forbids Agent Bus network export');
  const reviewer=options.relayReviewer,timeoutMs=options.runDeadlineMs??120000;
  if(structured){
    const artifactText=readBounded(options.relayArtifact!,16*1024*1024),claimIds=options.relayClaims!;
    if(options.dryRun){console.log(buildRelayHandoff(artifactText,claimIds).body);return EXIT_CODES.success;}
    const result=await requestRelayHandoff(createRelayStdioTransport(options.relayCommand,options.relayArgs),{reviewer,timeoutMs,artifactText,claimIds});
    console.log(JSON.stringify(result,null,2));
    return result.assessment.status==='advisory'&&result.receipt.cleanup==='closed'?EXIT_CODES.success:EXIT_CODES.runFailed;
  }
  const body=readBounded(options.taskFile!,32768);
  if(options.dryRun){console.log(redactSecrets(body).trim());return EXIT_CODES.success;}
  const result=await requestRelayReview(createRelayStdioTransport(options.relayCommand,options.relayArgs),{reviewer,body,timeoutMs});
  console.log(JSON.stringify(result,null,2));
  return result.status==='completed' && result.cleanup==='closed' ? EXIT_CODES.success : EXIT_CODES.runFailed;
}
