/** Internal execution scope, never configured through project files. */
import {AsyncLocalStorage} from 'node:async_hooks';
import type {ProcessCallOptions} from './opencode/spawn.js';
import type {AgentResult} from '../domain/types.js';
import type {ExternalAgent} from '../domain/external-agent.js';
type ManagedScope={invoke:(options:ProcessCallOptions,agent:ExternalAgent,remaining:()=>number,signal:AbortSignal)=>Promise<AgentResult>};
const storage=new AsyncLocalStorage<ManagedScope>();
export function withManagedRoleScope<T>(scope:ManagedScope,run:()=>Promise<T>){return storage.run(scope,run);}
export function currentManagedRoleScope(){return storage.getStore();}
