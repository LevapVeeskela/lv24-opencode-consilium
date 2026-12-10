import {parseStrictJson} from '../shared/strict-json.js';
/** At-most-one cooperating dispatch per operation identity. Operator-private
 * directory; no answers or task text are persisted. No reclaim/replay of an
 * incomplete operation, including after process death. Not exactly-once. */
import {createHash} from 'node:crypto';
import {openSync,closeSync,writeFileSync,fsyncSync,realpathSync,lstatSync,fstatSync} from 'node:fs';
import {join} from 'node:path';
import {readBoundedRegularFile,sameFile,type FileIdentity} from './bounded-regular-file.js';
import {isRecord} from '../shared/record.js';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const durable=(path:string,value:unknown)=>{
 const fd=openSync(path,'wx',0o600);
 try{writeFileSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);const st=fstatSync(fd,{bigint:true});return {dev:st.dev,ino:st.ino};}finally{closeSync(fd);}
};
const read=(path:string)=>parseStrictJson(readBoundedRegularFile(path,8192).text) as unknown;
const missing=(e:unknown)=>isRecord(e)&&e.code==='ENOENT';
export type OperationScope={leaseDir:string;deviceId:string;task:string;configurationHash:string;operationId?:string};
export async function executeManagedOperation(scope:OperationScope,dispatch:()=>Promise<Record<string,unknown>>):Promise<Record<string,unknown>>{
 if(!id(scope.deviceId)||!digest(scope.configurationHash)||typeof scope.task!=='string'||!scope.task.trim()||Buffer.byteLength(scope.task)>8192||(scope.operationId!==undefined&&!id(scope.operationId)))throw Error('Invalid operation scope');
 // Exact task identity cannot be bypassed by a model changing operation IDs.
 // Explicit IDs bind to the same task and configuration, never grant new authority.
 const taskHash=hash(scope.task),operationKey=hash(JSON.stringify([scope.deviceId,'task',taskHash]));
 const base={schemaVersion:1,operationKey,execution:false};
 const unavailable=(status:string)=>({...base,status});
 let root:string;
 try{root=realpathSync.native(scope.leaseDir);if(!lstatSync(root).isDirectory())throw Error('Invalid ledger directory');}catch{return unavailable('unconfirmed');}
 const intentPath=join(root,'managed-operation-'+operationKey+'.intent.json'),terminalPath=join(root,'managed-operation-'+operationKey+'.terminal.json');
 const intent={schemaVersion:1,operationKey,taskHash,configurationHash:scope.configurationHash};
 const matches=(v:unknown,terminal=false)=>isRecord(v)&&Object.keys(v).length===(terminal?6:4)&&v.schemaVersion===1&&v.operationKey===operationKey&&v.taskHash===taskHash&&v.configurationHash===scope.configurationHash;
 // A terminal without its original intent is contradictory evidence. Do not
 // recreate the missing intent and make a later retry appear to be a replay.
 try{lstatSync(intentPath);}catch(e){
  if(!missing(e))return unavailable('operation-unconfirmed');
  try{lstatSync(terminalPath);return unavailable('operation-unconfirmed');}catch(e){if(!missing(e))return unavailable('operation-unconfirmed');}
 }
 // Claim the optional caller correlation key before claiming the task.
 // A crash between these two claims cannot have dispatched a task.
 if(scope.operationId!==undefined){
  const bindingPath=join(root,'managed-operation-'+hash(JSON.stringify([scope.deviceId,'id',scope.operationId]))+'.binding.json');
  try{durable(bindingPath,intent);}catch(e){
   if(!isRecord(e)||e.code!=='EEXIST')return unavailable('operation-unconfirmed');
   try{if(!matches(read(bindingPath)))return unavailable('operation-conflict');}catch{return unavailable('operation-unconfirmed');}
  }
 }

 let identity:FileIdentity;
 try{identity=durable(intentPath,intent);}catch(e){
  if(!isRecord(e)||e.code!=='EEXIST')return unavailable('unconfirmed');
  try{
   const previous=read(intentPath);
   if(!matches(previous))return unavailable('operation-conflict');
   let terminal:unknown;
   try{terminal=read(terminalPath);}catch(e){if(missing(e))return unavailable('operation-unconfirmed');throw e;}
   if(!matches(terminal,true)||!isRecord(terminal)||typeof terminal.previousExecution!=='boolean'||typeof terminal.previousStatus!=='string'||(terminal.previousStatus==='completed'&&terminal.previousExecution!==true)||!['completed','unconfirmed','cancelled','partial'].includes(terminal.previousStatus))return unavailable('operation-unconfirmed');
   return {...base,status:terminal.previousStatus==='completed'?'replayed':'operation-unconfirmed',previousStatus:terminal.previousStatus,previousExecution:terminal.previousExecution,receiptOnly:true};
  }catch{return unavailable('operation-unconfirmed');}
 }
 // Ensure the newly-created intent still names the same regular file. A
 // pre-existing terminal is a contradiction, never authority to dispatch.
 try{
  const snapshot=readBoundedRegularFile(intentPath,8192,identity);
  if(!matches(parseStrictJson(snapshot.text)))return unavailable('operation-unconfirmed');
  try{lstatSync(terminalPath);return unavailable('operation-unconfirmed');}catch(e){if(!missing(e))return unavailable('operation-unconfirmed');}
 }catch{return unavailable('operation-unconfirmed');}
 let result:Record<string,unknown>;
 try{result=await dispatch();if(!isRecord(result))throw Error('Invalid operation result');}catch{return {...base,status:'operation-unconfirmed',executionUnknown:true};}
 const validStatus=typeof result.status==='string'&&['completed','partial','cancelled','unconfirmed'].includes(result.status);
 const status=validStatus?String(result.status):'unconfirmed';
 const previousStatus=status==='completed'&&result.execution!==true?'unconfirmed':status;
 try{
  const current=readBoundedRegularFile(intentPath,8192,identity);
  if(!sameFile(current.identity,identity)||!matches(parseStrictJson(current.text)))throw Error('Intent changed');
  durable(terminalPath,{...intent,previousStatus,previousExecution:result.execution===true});
 }catch{return {...base,status:'operation-unconfirmed',execution:result.execution===true,executionUnknown:true};}
 if(!validStatus||status==='completed'&&result.execution!==true)return {...base,status:'operation-unconfirmed',execution:result.execution===true,executionUnknown:true,operationRecorded:true};
 return {...result,operationKey,operationRecorded:true};
}
