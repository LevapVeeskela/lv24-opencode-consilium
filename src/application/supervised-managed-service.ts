/** Bounded foreground restart of a local service, never a replay of accepted work. */
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {isRecord} from '../shared/record.js';
import {parseStrictJson} from '../shared/strict-json.js';
import {parseManagedCouncil,runManagedCouncil,managedCouncilIdentity,type ManagedCouncilOptions} from '../infrastructure/managed-council.js';
import {inspectDeviceLease} from '../infrastructure/device-lease.js';
import {confirmLoopbackClosed} from '../infrastructure/managed-port-cleanup.js';
import {readBoundedRegularFile} from '../infrastructure/bounded-regular-file.js';
const int=(x:unknown,a:number,b:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=a&&x<=b;
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
export function parseSupervisedManagedService(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==5||v.allowRestart!==true||!int(v.maxStarts,1,4)||!int(v.backoffMs,100,10000)||!int(v.deadlineMs,1000,600000)||!isRecord(v.council))throw Error('Invalid supervised service');
 const raw=structuredClone(v.council),p=parseManagedCouncil(raw);
 if(!p.service||p.cloud||p.deadlineMs>v.deadlineMs)throw Error('Explicit local-only service required');
 return {raw,p,maxStarts:v.maxStarts,backoffMs:v.backoffMs,deadlineMs:v.deadlineMs};
}
const clean=(r:Record<string,unknown>)=>r.execution===true&&r.ownedProcessesExited===true&&r.portsClosed===true&&r.leaseStatus==='released'&&r.evidenceRecorded===true;
function serviceState(r:Record<string,unknown>){
 const s=r.service;
 if(!isRecord(s)||!int(s.accepted,0,16)||!int(s.completed,0,s.accepted)||!Array.isArray(s.rows)||s.rows.length!==s.accepted||typeof s.reason!=='string'||!['idle','job-limit','operator-stop','listener-error','deadline-or-cancelled','job-unconfirmed'].includes(s.reason))return undefined;
 const ids=new Set<string>();let completed=0;
 for(const row of s.rows){
  if(!isRecord(row)||!uuid(row.requestId)||ids.has(row.requestId)||typeof row.status!=='string'||!['completed','skipped','unconfirmed'].includes(row.status))return undefined;
  ids.add(row.requestId);if(row.status==='completed')completed++;
 }
 if(completed!==s.completed)return undefined;
 return {accepted:s.accepted,completed:s.completed,reason:s.reason,rowIdentity:s.rows.map(row=>[row.requestId,row.status])};
}
function matchesDisk(r:Record<string,unknown>,p:ReturnType<typeof parseSupervisedManagedService>['p'],expected:ReturnType<typeof managedCouncilIdentity>){
 if(!uuid(r.runId)||!clean(r))return false;
 try{
  const path=join(realpathSync(p.launches[0].leaseDir),'managed-council-'+r.runId+'.json');
  const j:unknown=parseStrictJson(readBoundedRegularFile(path,8192).text),t:unknown=parseStrictJson(readBoundedRegularFile(path+'.result',131072).text);
  if(!isRecord(j)||!isRecord(t)||j.schemaVersion!==1||t.schemaVersion!==1||r.schemaVersion!==1||j.mode!=='service'||j.runId!==r.runId||!uuid(r.leaseId)||j.leaseId!==r.leaseId||t.leaseId!==r.leaseId||j.deviceId!==p.launches[0].deviceId||j.servicePort!==p.service!.port||JSON.stringify(j.ports)!==JSON.stringify(p.launches.map(l=>l.port)))return false;
  if(!['caseHash','configurationHash'].every(k=>typeof r[k]==='string'&&/^[a-f0-9]{64}$/.test(r[k] as string)&&j[k]===r[k]&&t[k]===r[k]&&expected[k as keyof typeof expected]===r[k]))return false;
  const a=serviceState(r),b=serviceState(t);
  return t.mode==='service'&&t.runId===r.runId&&t.status===r.status&&t.execution===true&&t.ownedProcessesExited===true&&t.portsClosed===true&&t.leaseStatus==='released'&&t.unexpectedServerExit===r.unexpectedServerExit&&!!a&&!!b&&a.accepted<=p.service!.maxJobs&&a.accepted===b.accepted&&a.completed===b.completed&&a.reason===b.reason&&JSON.stringify(a.rowIdentity)===JSON.stringify(b.rowIdentity);
 }catch{return false;}
}
const wait=(ms:number,signal?:AbortSignal)=>new Promise<void>(resolve=>{
 const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);resolve();};
 const timer=setTimeout(finish,ms);signal?.addEventListener('abort',finish,{once:true});if(signal?.aborted)finish();
});
export async function runSupervisedManagedService(input:unknown,options:ManagedCouncilOptions={},run:typeof runManagedCouncil=runManagedCouncil){
 const spec=parseSupervisedManagedService(input),{p}=spec,base={schemaVersion:1,automaticReplay:false,maxStarts:spec.maxStarts};
 if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
 const attempts:Record<string,unknown>[]=[],start=performance.now(),seen=new Set<string>();
 let execution=false,executionUnknown=false;
 const finish=(status:string,reason:string)=>({...base,status,reason,execution,executionUnknown,starts:attempts.length,restarts:Math.max(0,attempts.length-1),attempts});
 for(let i=0;i<spec.maxStarts;i++){
  const remaining=Math.floor(spec.deadlineMs-(performance.now()-start));
  if(options.signal?.aborted||remaining<Math.max(1000,p.service!.jobTimeoutMs))return finish('cancelled','deadline-or-cancelled');
  const invocation={...spec.raw,deadlineMs:Math.min(p.deadlineMs,remaining)};
  const expected=managedCouncilIdentity(parseManagedCouncil(invocation));
  let r:Record<string,unknown>;
  try{r=await run(invocation,{signal:options.signal,...(options.onOwnedProcess?{onOwnedProcess:options.onOwnedProcess}:{})});}catch{executionUnknown=true;attempts.push({status:'missing-terminal-receipt',execution:null,cleanupVerified:false});return finish('unconfirmed','missing-terminal-receipt');}
  execution||=r.execution===true;
  const state=serviceState(r),fresh=uuid(r.runId)&&!seen.has(r.runId),verified=fresh&&matchesDisk(r,p,expected);
  if(uuid(r.runId))seen.add(r.runId);
  attempts.push({...(uuid(r.runId)?{runId:r.runId}:{}),status:r.status,execution:r.execution===true,cleanupVerified:verified,...(state?{accepted:state.accepted,completed:state.completed,reason:state.reason}:{})});
  if(options.signal?.aborted)return finish('cancelled','operator-cancelled');
  if(!verified||!state)return finish('unconfirmed','cleanup-or-service-state-unconfirmed');
  if(r.status==='completed'&&state.accepted===state.completed&&['idle','job-limit','operator-stop'].includes(state.reason))return finish('completed',state.reason);
  // Only a listener loss or owned model loss BEFORE accepting any task.
  const recoverable=state.accepted===0&&state.completed===0&&((state.reason==='listener-error'&&r.status==='partial')||(state.reason==='deadline-or-cancelled'&&r.status==='unconfirmed'&&r.unexpectedServerExit===true));
  if(!recoverable)return finish('unconfirmed','restart-not-safe');
  if(i+1===spec.maxStarts)return finish('unconfirmed','restart-limit');
  try{if(inspectDeviceLease(p.launches[0].leaseDir,p.launches[0].deviceId).status!=='missing')return finish('unconfirmed','device-lease-not-free');}catch{return finish('unconfirmed','device-lease-not-free');}
  if(!(await Promise.all([...p.launches.map(l=>l.port),p.service!.port].map(confirmLoopbackClosed))).every(Boolean))return finish('unconfirmed','port-not-free');
  const left=Math.floor(spec.deadlineMs-(performance.now()-start));
  if(left<Math.max(1000,p.service!.jobTimeoutMs))return finish('cancelled','deadline-or-cancelled');
  await wait(Math.min(spec.backoffMs,left),options.signal);
 }
 return finish('unconfirmed','restart-limit');
}
