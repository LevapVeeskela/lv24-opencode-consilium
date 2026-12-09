/** Read-only recovery observations; PID reuse and unjournaled children prohibit automatic reclamation. */
import {createConnection} from 'node:net';
import {isRecord} from '../shared/record.js';
import {parseManagedCouncilHistory,inspectManagedCouncilHistory} from './managed-council.js';
import {inspectDeviceLease} from './device-lease.js';
export function parseManagedRecovery(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==2||typeof v.runId!=='string'||!/^[a-f0-9-]{36}$/.test(v.runId))throw Error('Invalid recovery query');
 return {runId:v.runId,leaseDir:parseManagedCouncilHistory({leaseDir:v.leaseDir,limit:1000}).leaseDir};
}
function observePort(port:number){
 return new Promise<{port:number;status:string}>(resolve=>{
  const s=createConnection({host:'127.0.0.1',port});
  let done=false;const finish=(status:string)=>{if(done)return;done=true;s.destroy();resolve({port,status});};
  s.setTimeout(500);s.once('connect',()=>finish('accepting'));s.once('timeout',()=>finish('unknown'));s.once('error',(e:NodeJS.ErrnoException)=>finish(e.code==='ECONNREFUSED'?'refused':'unknown'));
 });
}
export async function diagnoseManagedRecovery(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 const p=parseManagedRecovery(input),base={schemaVersion:1,runId:p.runId,execution:false,automaticReclamation:false};
 if(options.dryRun)return {...base,status:'planned',network:false};
 if(options.signal?.aborted)return {...base,status:'cancelled'};
 const history=inspectManagedCouncilHistory({leaseDir:p.leaseDir,limit:1000});
 const row=history.rows.find(r=>r.runId===p.runId);
 if(!row)return {...base,status:'unavailable',historyTruncated:history.truncated};
 const lease=inspectDeviceLease(p.leaseDir,String(row.deviceId));
 const correlation=lease.status==='present'?(row.leaseId===null?'legacy-unknown':lease.leaseId===row.leaseId?'matches':'different-owner'):lease.status;
 const ports=await Promise.all([...(row.ports as number[]),...(typeof row.servicePort==='number'?[row.servicePort]:[])].map(observePort));
 if(options.signal?.aborted)return {...base,status:'cancelled'};
 return {...base,status:'completed',journalState:row.recovery,lease,correlation,ports,processHints:row.processHints,coordinatorPid:row.coordinatorPid,terminal:row.terminal,recoveryDecision:'manual-verification-required',limitations:['loopback-connectivity-only','no-process-identity-attestation','pid-hints-may-be-reused','unjournaled-children-possible','no-process-kill-or-lease-removal']};
}
