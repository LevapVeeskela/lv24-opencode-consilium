import {parseStrictJson} from '../../shared/strict-json.js';
/** Operator-owned managed topology for MCP and native plugin; tool callers only supply text. */
import {readBoundedRegularFile} from '../../infrastructure/bounded-regular-file.js';
import {isAbsolute} from 'node:path';
import {runIdempotentManagedDeliberation} from '../../application/idempotent-managed-deliberation.js';
import {inspectDeviceLease} from '../../infrastructure/device-lease.js';
import {isRecord} from '../../shared/record.js';
import {parseManagedDeliberation,runManagedDeliberation} from '../../application/managed-deliberation.js';
export const MANAGED_TOOL_SCHEMA={type:'object' as const,additionalProperties:false,properties:{operationId:{type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9._:-]+$',description:'Optional correlation ID; changing it cannot bypass exact-task deduplication.'},task:{type:'string',minLength:1,maxLength:8192},execute:{type:'boolean',default:false,description:'Requires operator enablement; otherwise dry-run only.'}},required:['task']};
export function managedToolConfigured(){return !!process.env.CONSILIUM_MANAGED_MANIFEST;}
let executing=false;
function loadManagedTopology(){
 const file=process.env.CONSILIUM_MANAGED_MANIFEST;
 let manifest:unknown;
 try{
  if(!file||!isAbsolute(file))throw Error('Invalid file');
  manifest=parseStrictJson(readBoundedRegularFile(file,128*1024).text);
  if(!isRecord(manifest)||Object.keys(manifest).length!==1||!isRecord(manifest.managedDeliberation))throw Error('Invalid manifest');
  const plan=parseManagedDeliberation(manifest.managedDeliberation);
  return {raw:manifest.managedDeliberation,plan};
 }catch{throw Error('Managed topology must be configured by the operator');}
}
export const MANAGED_STATUS_SCHEMA={type:'object' as const,additionalProperties:false,properties:{},required:[]};
/** Advisory, local-only metadata. No file paths, lease IDs, prompts, secrets,
 * process/port probes or launch authority are returned. */
export function managedToolStatus(input:unknown){
 if(!isRecord(input)||Object.keys(input).length!==0)throw Error('Invalid managed status input');
 const base={schemaVersion:1,execution:false,network:false,advisory:true,executionEnabled:process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION==='1',hostExecutionActive:executing};
 try{
  const {plan}=loadManagedTopology(),first=plan.launches[0];
  const lease=inspectDeviceLease(first.leaseDir,first.deviceId);
  return {...base,status:'completed',configured:true,leaseState:lease.status,profileCount:plan.launches.length,expertCount:plan.experts.length,limitations:['snapshot-only','missing-lease-is-not-device-idleness','no-resource-admission']};
 }catch{return {...base,status:'unavailable',configured:false};}
}

export async function runManagedTool(input:unknown,options:{signal?:AbortSignal}={}){
 if(!isRecord(input)||Object.keys(input).some(k=>!['task','execute','operationId'].includes(k))||typeof input.task!=='string'||!input.task.trim()||Buffer.byteLength(input.task)>8192||(input.execute!==undefined&&typeof input.execute!=='boolean')||(input.operationId!==undefined&&(typeof input.operationId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(input.operationId))))throw Error('Invalid managed tool input');
 if(input.execute===true&&process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION!=='1')throw Error('Managed execution is disabled by the operator');
 const {raw}=loadManagedTopology();
 if(input.execute!==true)return runManagedDeliberation({...raw,task:input.task},{dryRun:true,signal:options.signal});
 if(executing)return {status:'busy',execution:false};
 executing=true;
 try{return await runIdempotentManagedDeliberation({...raw,task:input.task},{signal:options.signal,operationId:input.operationId as string|undefined});}
 finally{executing=false;}
}

// Project only bounded, non-content diagnostics; never disclose task/answer or manifest paths.
export function managedFailureSummary(result:Record<string,unknown>):string{
 const status=typeof result.status==='string'&&['partial','cancelled','unconfirmed','busy','operation-conflict','operation-unconfirmed'].includes(result.status)?result.status:'unknown';
 const receipts=Array.isArray(result.receipts)?result.receipts:[];
 const completed=receipts.filter(r=>isRecord(r)&&r.status==='completed').length;
 const sessions=Array.isArray(result.sessions)?result.sessions:[];
 const allowed=new Set(['resident-admission','resident-inference','resident-response-validation']);
 const stages=sessions.flatMap(r=>isRecord(r)&&typeof r.failureStage==='string'&&allowed.has(r.failureStage)?[r.failureStage]:[]);
 return 'Managed deliberation did not complete (status='+status+', phases='+completed+'/'+receipts.length+(stages.length?', stages='+[...new Set(stages)].join(','):'')+')';
}
