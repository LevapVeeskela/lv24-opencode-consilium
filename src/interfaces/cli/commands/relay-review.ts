import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CLIOptions } from '../../../domain/types.js';
import { loadConfig } from '../../../application/consilium.js';
import { requestRelayReview } from '../../../application/relay-review.js';
import { createRelayStdioTransport } from '../../../infrastructure/opencode/relay-stdio.js';
import { UsageError, EXIT_CODES } from '../args.js';

export async function commandRelayReview(options: CLIOptions): Promise<number> {
  if (!options.relayCommand || !options.relayReviewer || !options.taskFile || options.taskFile === '-') {
    throw new UsageError('relay-review requires --relay-command <absolute path>, --relay-reviewer <label>, --task-file <file>');
  }
  if (options.task) throw new UsageError('relay-review accepts only explicit task-file content');
  const loaded=loadConfig(options.config,{trustProjectConfig:options.config!==undefined});
  if(options.localOnly || loaded.config.localOnly) throw new UsageError('localOnly forbids Agent Bus network export');
  const path=resolve(options.taskFile);
  const info=statSync(path);
  if(!info.isFile() || info.size>32768) throw new UsageError('Relay task file must be a regular file of at most 32768 bytes');
  const body=readFileSync(path,'utf8');
  const result=await requestRelayReview(createRelayStdioTransport(options.relayCommand,options.relayArgs),{
    reviewer:options.relayReviewer, body, timeoutMs:options.runDeadlineMs??120000
  });
  console.log(JSON.stringify(result,null,2));
  return result.status==='completed' && result.cleanup==='closed' ? EXIT_CODES.success : EXIT_CODES.runFailed;
}
