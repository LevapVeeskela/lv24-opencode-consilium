/** Durable append-only launch evidence; never authority for killing or reclaiming a lease. */
import {openSync,closeSync,writeFileSync,fsyncSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {inspectDeviceLease} from './device-lease.js';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const integer=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
function durable(path:string,value:unknown,flag:'wx'|'a'){
 const fd=openSync(path,flag,0o600);try{writeFileSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
}
export function createLaunchJournal(root:string,info:{deviceId:string;leaseId:string;profileId:string;port:number;configurationHash:string;ownershipMode?:'windows-job'|'posix-watchdog'|'direct-child'}){
 const runId=randomUUID(),file=join(realpathSync(root),'managed-launch-'+runId+'.jsonl');
 durable(file,{schemaVersion:1,kind:'intent',runId,...info,coordinatorPid:process.pid,at:new Date().toISOString()},'wx');
 return {runId,started(pid:number|null){durable(file,{kind:'spawn',pid,at:new Date().toISOString()},'a');},terminal(exited:boolean,leaseStatus:string){durable(file,{kind:'terminal',exited,leaseStatus,at:new Date().toISOString()},'a');}};
}
export function parseLaunchRecovery(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==2||!uuid(v.runId)||typeof v.leaseDir!=='string'||!isAbsolute(v.leaseDir)||v.leaseDir.length>1024||/[\x00-\x1f]/.test(v.leaseDir))throw Error('Invalid launch recovery query');
 return {runId:v.runId,leaseDir:v.leaseDir};
}
export function inspectLaunchRecovery(v:unknown,options:{dryRun?:boolean}={}){
 const p=parseLaunchRecovery(v),base={schemaVersion:1,runId:p.runId,execution:false,automaticReclamation:false};
 if(options.dryRun)return {...base,status:'planned'};
 try{
  const path=join(realpathSync(p.leaseDir),'managed-launch-'+p.runId+'.jsonl'),st=lstatSync(path);
  if(!st.isFile()||st.size>8192)throw Error('Invalid launch journal');
  const raw=readFileSync(path,'utf8');if(!raw.endsWith('\n'))throw Error('Incomplete journal');
  const rows=raw.trimEnd().split('\n').map(s=>JSON.parse(s));
  const [a,...rest]=rows;
  if(rows.length<1||rows.length>3||!isRecord(a)||a.kind!=='intent'||a.schemaVersion!==1||a.runId!==p.runId||!uuid(a.leaseId)||!id(a.deviceId)||!id(a.profileId)||!integer(a.port,1024,65535)||!integer(a.coordinatorPid,1,2147483647)||typeof a.configurationHash!=='string'||!/^[a-f0-9]{64}$/.test(a.configurationHash))throw Error('Invalid intent');
  let pid:number|null=null,terminal:Record<string,unknown>|null=null;
  for(const [i,r] of rest.entries()){
   if(!isRecord(r)||terminal)throw Error('Invalid event');
   if(r.kind==='spawn'&&i===0&&(r.pid===null||integer(r.pid,1,2147483647)))pid=r.pid;
   else if(r.kind==='terminal'&&typeof r.exited==='boolean'&&(r.leaseStatus==='released'||r.leaseStatus==='retained')&&!(r.leaseStatus==='released'&&!r.exited))terminal={exited:r.exited,leaseStatus:r.leaseStatus};
   else throw Error('Invalid event');
  }
  const lease=inspectDeviceLease(p.leaseDir,a.deviceId),correlation=lease.status==='present'?(lease.leaseId===a.leaseId?'matches':'different-owner'):lease.status;
  return {...base,status:'completed',journalState:terminal?'terminal':'incomplete',profileId:a.profileId,deviceId:a.deviceId,port:a.port,pidHint:pid,pidHintRole:a.ownershipMode==='windows-job'?'job-wrapper':a.ownershipMode==='posix-watchdog'?'posix-watchdog':'direct-child-or-legacy',coordinatorPid:a.coordinatorPid,terminal,correlation,lease,recoveryDecision:'manual-verification-required',limitations:['pid-hints-not-process-identity','no-automatic-kill-or-reclaim']};
 }catch{return {...base,status:'unavailable'};}
}
