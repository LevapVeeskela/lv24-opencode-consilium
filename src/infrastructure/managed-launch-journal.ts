import {parseStrictJson} from '../shared/strict-json.js';
/** Durable append-only launch evidence; never authority for killing or reclaiming a lease. */
import {openSync,closeSync,writeFileSync,fsyncSync,fstatSync,realpathSync,constants} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {inspectDeviceLease} from './device-lease.js';
import {openCheckedFile,readBoundedRegularFile,type FileIdentity} from './bounded-regular-file.js';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const integer=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
function durable(path:string,value:unknown,identity?:FileIdentity,expected?:string):FileIdentity{
 const line=JSON.stringify(value)+'\n';
 if(identity&&readBoundedRegularFile(path,8192,identity).text!==expected)throw Error('Journal prefix changed');
 const fd=identity?openCheckedFile(path,constants.O_WRONLY|constants.O_APPEND,8192-Buffer.byteLength(line),identity).fd:openSync(path,'wx',0o600);
 try{writeFileSync(fd,line);fsyncSync(fd);const st=fstatSync(fd,{bigint:true});return {dev:st.dev,ino:st.ino};}finally{closeSync(fd);}
}
export function createLaunchJournal(root:string,info:{deviceId:string;leaseId:string;profileId:string;port:number;configurationHash:string;ownershipMode?:'windows-job'|'posix-watchdog'|'direct-child'}){
 const runId=randomUUID(),file=join(realpathSync(root),'managed-launch-'+runId+'.jsonl');
 const intent={schemaVersion:1,kind:'intent',runId,deviceId:info.deviceId,leaseId:info.leaseId,profileId:info.profileId,port:info.port,configurationHash:info.configurationHash,...(info.ownershipMode===undefined?{}:{ownershipMode:info.ownershipMode}),coordinatorPid:process.pid,at:new Date().toISOString()};
 if(!uuid(info.leaseId)||!id(info.deviceId)||!id(info.profileId)||!integer(info.port,1024,65535)||typeof info.configurationHash!=='string'||!/^[a-f0-9]{64}$/.test(info.configurationHash)||info.ownershipMode!==undefined&&!['windows-job','posix-watchdog','direct-child'].includes(info.ownershipMode))throw Error('Invalid journal intent');
 const identity=durable(file,intent);
 let prefix=JSON.stringify(intent)+'\n',state:'intent'|'spawn'|'terminal'='intent';
 const append=(event:Record<string,unknown>)=>{durable(file,event,identity,prefix);prefix+=JSON.stringify(event)+'\n';};
 return {runId,started(pid:number|null){
  if(state!=='intent'||pid!==null&&!integer(pid,1,2147483647))throw Error('Invalid spawn transition');
  append({kind:'spawn',pid,at:new Date().toISOString()});state='spawn';
 },terminal(exited:boolean,leaseStatus:string){
  if(state==='terminal'||typeof exited!=='boolean'||!['released','retained'].includes(leaseStatus)||leaseStatus==='released'&&!exited)throw Error('Invalid terminal transition');
  append({kind:'terminal',exited,leaseStatus,at:new Date().toISOString()});state='terminal';
 }};
}
export function parseLaunchRecovery(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==2||!uuid(v.runId)||typeof v.leaseDir!=='string'||!isAbsolute(v.leaseDir)||v.leaseDir.length>1024||/[\x00-\x1f]/.test(v.leaseDir))throw Error('Invalid launch recovery query');
 return {runId:v.runId,leaseDir:v.leaseDir};
}
export function inspectLaunchRecovery(v:unknown,options:{dryRun?:boolean}={}){
 const p=parseLaunchRecovery(v),base={schemaVersion:1,runId:p.runId,execution:false,automaticReclamation:false};
 if(options.dryRun)return {...base,status:'planned'};
 try{
  const path=join(realpathSync(p.leaseDir),'managed-launch-'+p.runId+'.jsonl');
  const raw=readBoundedRegularFile(path,8192).text;if(!raw.endsWith('\n'))throw Error('Incomplete journal');
  const rows=raw.trimEnd().split('\n').map(s=>parseStrictJson(s));
  const [a,...rest]=rows;
  if(rows.length<1||rows.length>3||!isRecord(a)||a.kind!=='intent'||a.schemaVersion!==1||a.runId!==p.runId||!uuid(a.leaseId)||!id(a.deviceId)||!id(a.profileId)||!integer(a.port,1024,65535)||!integer(a.coordinatorPid,1,2147483647)||typeof a.configurationHash!=='string'||!/^[a-f0-9]{64}$/.test(a.configurationHash))throw Error('Invalid intent');
  if(a.ownershipMode!==undefined&&(typeof a.ownershipMode!=='string'||!['windows-job','posix-watchdog','direct-child'].includes(a.ownershipMode)))throw Error('Invalid ownership mode');
  if(typeof a.at!=='string'||!Number.isFinite(Date.parse(a.at)))throw Error('Invalid intent timestamp');
  let pid:number|null=null,terminal:Record<string,unknown>|null=null;
  for(const [i,r] of rest.entries()){
   if(!isRecord(r)||terminal||typeof r.at!=='string'||!Number.isFinite(Date.parse(r.at)))throw Error('Invalid event');
   if(r.kind==='spawn'&&i===0&&(r.pid===null||integer(r.pid,1,2147483647)))pid=r.pid;
   else if(r.kind==='terminal'&&typeof r.exited==='boolean'&&(r.leaseStatus==='released'||r.leaseStatus==='retained')&&!(r.leaseStatus==='released'&&!r.exited))terminal={exited:r.exited,leaseStatus:r.leaseStatus};
   else throw Error('Invalid event');
  }
  const lease=inspectDeviceLease(p.leaseDir,a.deviceId),correlation=lease.status==='present'?(lease.leaseId===a.leaseId?'matches':'different-owner'):lease.status;
  return {...base,status:'completed',journalState:terminal?'terminal':'incomplete',profileId:a.profileId,deviceId:a.deviceId,port:a.port,pidHint:pid,pidHintRole:a.ownershipMode==='windows-job'?'job-wrapper':a.ownershipMode==='posix-watchdog'?'posix-watchdog':'direct-child-or-legacy',coordinatorPid:a.coordinatorPid,terminal,correlation,lease,recoveryDecision:'manual-verification-required',limitations:['pid-hints-not-process-identity','no-automatic-kill-or-reclaim']};
 }catch{return {...base,status:'unavailable'};}
}
