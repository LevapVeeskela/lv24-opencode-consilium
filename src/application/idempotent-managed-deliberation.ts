/** Shared operator-approved idempotent entry point for Native, MCP and CLI. */
import {createHash} from 'node:crypto';
import {parseManagedDeliberation,runManagedDeliberation} from './managed-deliberation.js';
import {executeManagedOperation} from '../infrastructure/managed-operation-ledger.js';
export async function runIdempotentManagedDeliberation(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal;operationId?:string}={}){
 const parsed=parseManagedDeliberation(input),first=parsed.launches[0];
 if(options.dryRun)return runManagedDeliberation(input,options);
 if(options.signal?.aborted)return {status:'cancelled',execution:false};
 const configurationHash=createHash('sha256').update(JSON.stringify({...parsed,task:undefined})).digest('hex');
 return executeManagedOperation({leaseDir:first.leaseDir,deviceId:first.deviceId,task:parsed.task,configurationHash,operationId:options.operationId},()=>runManagedDeliberation(input,{signal:options.signal}));
}
