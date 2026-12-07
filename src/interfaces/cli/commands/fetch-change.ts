import {loadConfig} from '../../../application/consilium.js';
import {fetchRemoteChange,parseRemoteChangeRef,type RemoteGet} from '../../../infrastructure/remote-changeset.js';
import type {CLIOptions} from '../../../domain/types.js';
import {UsageError} from '../args.js';
/** Explicit download only. Stdout is a portable bundle, never a credential or execution request. */
export async function commandFetchChange(options:CLIOptions,deps:{get?:RemoteGet}={}):Promise<number>{
  if(!options.remoteChange||options.task||options.taskFile||options.changeSetFile)throw new UsageError('fetch-change requires --remote-change <github:owner/repo#number or gitlab:group/project#number>');
  const loaded=loadConfig(options.config,{trustProjectConfig:options.config!==undefined});
  if(options.config&&(!loaded.configPath||(loaded.errors?.length??0)>0))throw new UsageError('Invalid explicit config');
  if(options.localOnly||options.local||loaded.config.localOnly)throw new UsageError('localOnly forbids network fetch; use a separate explicit download configuration');
  const ref=parseRemoteChangeRef(options.remoteChange);
  if(options.dryRun){console.log(JSON.stringify({source:ref.source,repository:ref.repository,number:ref.number,network:false}));return 0;}
  const token=process.env[ref.source==='github'?'CONSILIUM_GITHUB_TOKEN':'CONSILIUM_GITLAB_TOKEN'];
  const bundle=await fetchRemoteChange(options.remoteChange,{token,timeoutMs:options.runDeadlineMs??30000,get:deps.get});
  console.log(JSON.stringify(bundle));
  return 0;
}
