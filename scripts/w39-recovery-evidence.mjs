import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readEvidence} from './verify-w39-endurance.mjs';
import {inspectServiceRequest} from '../dist/infrastructure/managed-service-ledger.js';
import {inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {managedCouncilIdentity,parseManagedCouncil} from '../dist/infrastructure/managed-council.js';
import {parseStrictJson} from '../dist/shared/strict-json.js';

export const runUuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const pid=value=>Number.isSafeInteger(value)&&value>0&&value<=2147483647;
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const identity=value=>typeof value==='string'&&/^(?:win32:\d{17,19}|linux:[a-f0-9-]{36}:\d+)$/.test(value);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const statuses=['completed','unconfirmed','busy','unauthorized','cancelled','skipped','failed'];

export function evidenceFailure(error){
 if(['EACCES','EPERM','ENOENT','EBUSY'].includes(error?.code)||error?.message==='File changed'||error?.message==='Evidence file changed')return 'unavailable';
 return 'corrupt';
}
function readLog(raw,generation){
 const records=raw.split(/\r?\n/),unfinished=records.pop()!=='';
 const [header,...lines]=records;
 assert.ok(header?.startsWith('EVIDENCE_DIR=')&&lines.length<=13,'Invalid log framing');
 const rows=[];
 let summary;
 for(const [i,line] of lines.entries()){
  const value=parseStrictJson(line);
  assert.ok(value&&typeof value==='object'&&!Array.isArray(value),'Invalid log row');
  if(i===lines.length-1&&typeof value.evidenceDir==='string'&&['completed','failed'].includes(value.status)){
   summary=value;
   break;
  }
  assert.ok(i<12&&value.index===i+1&&runUuid(value.requestId)&&statuses.includes(value.status)&&typeof value.answerPresent==='boolean','Invalid request row');
  assert.ok(value.status!=='completed'||value.answerPresent,'Completed client row lacks an answer');
  rows.push({generation,requestId:value.requestId,clientStatus:value.status});
 }
 // The log's paths are hints only. Never read an unreceipted path supplied by it.
 return {rows,runId:summary?.terminal?.attempts?.[0]?.runId,unfinished};
}

function inspectObservation(observe,ports,hints){
 const raw=observe?.(ports,hints.map(h=>h.pid));
 if(raw?.status!=='observed'||!Array.isArray(raw.processes)||!Array.isArray(raw.listeners))return {status:'unavailable'};
 const processes=hints.map(h=>{
  const row=raw.processes.find(p=>p.pid===h.pid);
  const start=Date.parse(row?.startedAt),event=Date.parse(h.at);
  let status='identity-unconfirmed';
  if(raw.unstablePids?.includes(h.pid))status='unstable';
  else if(!row)status='absent';
  else if(identity(h.identity)&&identity(row.identity))status=h.identity===row.identity?'identity-matches':'pid-reused';
  else if(Number.isFinite(start)&&start>event+2000)status='pid-reused';
  return {pid:h.pid,role:h.role,status};
 });
 const listeners=ports.map(port=>{
  const rows=raw.listeners.filter(p=>p.port===port);
  return {port,owners:[...new Set(rows.filter(p=>pid(p.pid)).map(p=>p.pid))],ownerUnavailable:rows.some(p=>!pid(p.pid))};
 });
 return {status:'observed',processes,listeners};
}

export function correlateInterruption(dir,unreceiptedLogs,context,{runId:operatorRunId,observe,archived=false}={}){
 const {plan,manifest,profile,service,leaseDir,runIds,requests:verifiedRequests}=context;
 const conflicts=new Set(),missing=new Set(),unavailable=new Set(),corrupt=new Set();
 const notes={conflicts,missing,unavailable,corrupt};
 const ledgerSnapshots=new Map();
 const snapshots=new Map();
 const snapshot=(path,limit)=>{
  try{
   const raw=readEvidence(path,limit);
   snapshots.set(path,{raw,limit});
   return raw;
  }catch(e){if(e?.code==='ENOENT')snapshots.set(path,{raw:null,limit});throw e;}
 };
 const read=(name,fn)=>{
  try{return fn();}catch(e){(e?.code==='ENOENT'?missing:notes[evidenceFailure(e)]).add(name);return undefined;}
 };
 const inspectRequest=requestId=>inspectServiceRequest(leaseDir,plan.deviceId,requestId);
 const readRequest=requestId=>{
  if(!ledgerSnapshots.has(requestId))ledgerSnapshots.set(requestId,read('request-ledger',()=>inspectRequest(requestId)));
  return ledgerSnapshots.get(requestId);
 };
 const rows=[],candidateRuns=new Set(),logRuns=new Set(),seen=new Set(verifiedRequests.map(row=>row.requestId));
 const generation=unreceiptedLogs.length===1?Number(unreceiptedLogs[0].slice(11,14)):null;
 if(unreceiptedLogs.length>1)conflicts.add('multiple-unreceipted-generations');
 if(generation!==null&&(generation!==runIds.length+1||generation>plan.maxGenerations))conflicts.add('generation-out-of-sequence');
 for(const log of unreceiptedLogs){
  const value=read(log,()=>readLog(snapshot(join(dir,log),131072),Number(log.slice(11,14))));
  if(!value)continue;
  if(value.unfinished)corrupt.add(log);
  if(runUuid(value.runId))logRuns.add(value.runId);
  for(const row of value.rows){
   if(seen.has(row.requestId)){conflicts.add('duplicate-request-id');row.duplicate=true;}
   seen.add(row.requestId);
   row.ledger=readRequest(row.requestId);
   if(row.ledger)candidateRuns.add(row.ledger.runId);
   rows.push(row);
  }
 }
 if(operatorRunId!==undefined){assert.ok(runUuid(operatorRunId),'Invalid operator run ID');candidateRuns.add(operatorRunId);}
 if(candidateRuns.size>1||logRuns.size>1)conflicts.add('generation-run-id-mismatch');
 const runId=candidateRuns.size===1?[...candidateRuns][0]:null;
 if(runId&&logRuns.size&&!logRuns.has(runId))conflicts.add('log-run-id-mismatch');
 if(runId&&runIds.includes(runId))conflicts.add('duplicate-run-id');

 const lease=read('device-lease',()=>inspectDeviceLease(leaseDir,plan.deviceId));
 if(lease?.status==='invalid')unavailable.add('device-lease');
 const ports=[profile.port,service.port], hints=[], workers=new Set(), terminalRows=new Map();
 let journal,terminal,terminalReason=null,cleanup=false,observations={status:'unavailable'};
 if(!runId)missing.add('run-id-binding');
 else{
  const path=join(leaseDir,`managed-council-${runId}.json`);
  const record=(file,limit)=>{
   const value=parseStrictJson(snapshot(file,limit));
   assert.ok(value&&typeof value==='object'&&!Array.isArray(value),'Invalid journal record');
   return value;
  };
  journal=read('journal-intent',()=>record(path,8192));
  terminal=read('terminal-receipt',()=>record(path+'.result',131072));
  if(journal){
   if(journal.schemaVersion!==1||journal.runId!==runId||journal.deviceId!==plan.deviceId||journal.mode!=='service'||!runUuid(journal.leaseId)||
      !digest(journal.configurationHash)||!digest(journal.caseHash)||!same(journal.ports,[profile.port])||journal.servicePort!==service.port||!same(journal.profiles,[profile.profileId]))conflicts.add('journal-intent-identity');
   const identity=read('managed-configuration',()=>managedCouncilIdentity(parseManagedCouncil(manifest.council)));
   if(identity&&(journal.caseHash!==identity.caseHash||journal.configurationHash!==identity.configurationHash))conflicts.add('manifest-journal-hash-mismatch');
   if(pid(journal.coordinatorPid)&&time(journal.createdAt))hints.push({pid:journal.coordinatorPid,at:journal.createdAt,identity:journal.coordinatorIdentity,role:'coordinator'});
   else missing.add('coordinator-identity');
   const events=read('journal-events',()=>{
    const raw=snapshot(path+'.events',8192);
    assert.ok(raw.endsWith('\n'),'Unfinished journal event');
    const lines=raw.slice(0,-1).split(/\r?\n/);
    assert.ok(lines.length<=13,'Too many launch events');
    return lines.map(parseStrictJson);
   });
   let last=Date.parse(journal.createdAt);
   for(const [i,event] of (events??[]).entries()){
    if(!event||!time(event.at)||event.pid!==null&&!pid(event.pid)||Date.parse(event.at)<last||
       (i===0?event.kind!=='server-start'||event.profileId!==profile.profileId:event.kind!=='worker-start')){
     conflicts.add('journal-event-sequence');continue;
    }
    last=Date.parse(event.at);
    if(pid(event.pid))hints.push({pid:event.pid,at:event.at,role:event.kind});
    if(event.requestId!==undefined){
     if(i===0||!runUuid(event.requestId)||workers.has(event.requestId)){conflicts.add('worker-request-identity');continue;}
     workers.add(event.requestId);
    }else if(i>0&&journal.requestLedgerVersion===1)conflicts.add('worker-request-id-missing');
   }
   if(terminal){
    const keys=['runId','leaseId','caseHash','configurationHash','mode','profiles','requestLedgerVersion'];
    if(terminal.schemaVersion!==1||keys.some(k=>!same(terminal[k],journal[k])))conflicts.add('terminal-intent-identity-mismatch');
    if(terminal.deviceId!==undefined&&terminal.deviceId!==journal.deviceId)conflicts.add('terminal-device-mismatch');
    cleanup=terminal.ownedProcessesExited===true&&terminal.portsClosed===true&&terminal.leaseStatus==='released';
    if(terminal.service!==undefined){
     const s=terminal.service;
     if(['operator-stop','deadline-or-cancelled','idle','job-limit','listener-error','job-unconfirmed'].includes(s?.reason))terminalReason=s.reason;
     if(!Array.isArray(s?.rows)||s.rows.length>12||s.accepted!==s.rows.length||s.completed!==s.rows.filter(row=>row?.status==='completed').length)conflicts.add('terminal-request-count');
     else for(const row of s.rows){
      if(!runUuid(row?.requestId)||terminalRows.has(row.requestId)||!statuses.includes(row.status))conflicts.add('terminal-request-identity');
      else terminalRows.set(row.requestId,row.status);
     }
    }
   }
   if(terminal&&cleanup&&lease?.status==='present'&&lease.leaseId===journal.leaseId)conflicts.add('released-lease-still-present');
   if(lease?.status==='present'&&lease.leaseId!==journal.leaseId&&!cleanup)conflicts.add('different-lease-owner-without-cleanup');
   observations=inspectObservation(observe,ports,hints);
   const current=observations.processes?.find(p=>p.role==='coordinator');
   if(current?.status==='pid-reused')conflicts.add('coordinator-pid-reused');
   if(current?.status==='unstable')unavailable.add('unstable-coordinator-identity');
   for(const listener of observations.listeners??[]){
    if(listener.ownerUnavailable)missing.add('listener-owner-unavailable');
    const allowed=hints.filter(h=>h.role===(listener.port===service.port?'coordinator':'server-start')).map(h=>h.pid);
    // Managed launchers can own children with a different PID. Report that
    // ownership as unresolved rather than assuming it is the journaled group.
    if(listener.owners.some(owner=>!allowed.includes(owner)))conflicts.add('listener-owner-unresolved');
    if(listener.port===service.port&&cleanup&&current?.status==='identity-matches'&&listener.owners.includes(current.pid))conflicts.add('released-coordinator-still-listening');
   }
  }else if(terminal)conflicts.add('terminal-without-intent');
 }
 if(observations.status==='unavailable')missing.add('live-process-and-port-ownership');
 if(observations.processes?.some(p=>p.status==='pid-reused'))conflicts.add('journaled-pid-reused');
 if(!cleanup)missing.add('terminal-cleanup');
 for(const requestId of new Set([...workers,...terminalRows.keys()])){
  if(rows.some(row=>row.requestId===requestId))continue;
  if(seen.has(requestId))conflicts.add('duplicate-request-id');
  rows.push({generation,requestId,clientStatus:null,ledger:readRequest(requestId)});
 }
 for(const [path,{raw,limit}] of snapshots){
  try{if(readEvidence(path,limit)!==raw)unavailable.add('snapshot-changed');}
  catch(e){if(raw!==null||e?.code!=='ENOENT')unavailable.add('snapshot-changed');}
 }
 for(const [requestId,previous] of ledgerSnapshots){
  if(previous===undefined)continue;
  try{if(!same(previous,inspectRequest(requestId)))unavailable.add('snapshot-changed');}
  catch{unavailable.add('snapshot-changed');}
 }
 if(lease!==undefined){
  try{if(!same(lease,inspectDeviceLease(leaseDir,plan.deviceId)))unavailable.add('snapshot-changed');}
  catch{unavailable.add('snapshot-changed');}
 }
 // Legacy receipts did not carry worker request IDs or ledger claims. Only
 // an explicit archived candidate and its complete ordered terminal rows can
 // link such a generation. The linkage never creates a campaign checkpoint.
 const archivedLegacyTerminalBound=archived&&operatorRunId!==undefined&&runId===operatorRunId&&
  journal!==undefined&&journal.requestLedgerVersion===undefined&&terminal!==undefined&&
  conflicts.size===0&&corrupt.size===0&&unavailable.size===0&&rows.length>0&&
  rows.every(row=>!row.ledger)&&same([...terminalRows],rows.map(row=>[row.requestId,row.clientStatus]));
 let generationBound=archivedLegacyTerminalBound;
 const requests=rows.map(({ledger,duplicate,...row})=>{
  const terminalStatus=terminalRows.get(row.requestId)??null,workerObserved=workers.has(row.requestId);
  const bindingMatches=ledger&&journal&&['runId','leaseId','deviceId','configurationHash','caseHash'].every(k=>ledger[k]===journal[k]);
  if(row.clientStatus!==null&&(bindingMatches||logRuns.has(runId)&&terminalStatus!==null))generationBound=true;
  const disagrees=duplicate||ledger&&journal&&!bindingMatches||row.clientStatus==='completed'&&terminal&&terminalStatus!=='completed'||
   terminalStatus&&ledger&&terminalStatus!==ledger.status||ledger?.status==='completed'&&journal?.requestLedgerVersion===1&&!workerObserved||
   bindingMatches&&ledger.status==='skipped'&&workerObserved||row.clientStatus==='completed'&&ledger?.status!=null&&ledger.status!=='completed';
  if(disagrees)conflicts.add('request-evidence-mismatch');
  if(!ledger)missing.add('durable-request-identity');
  const state=disagrees?'contradictory':bindingMatches&&ledger.status==='completed'&&workerObserved?'recorded-completed':
   bindingMatches&&ledger.status==='skipped'?'recorded-skipped':
   archivedLegacyTerminalBound&&terminalStatus==='completed'?'recorded-legacy-terminal-completed':
   ledger||row.clientStatus==='completed'||workerObserved||archivedLegacyTerminalBound?'execution-unconfirmed':'unverified';
  return {...row,state,terminalStatus,workerObserved,ledgerStatus:ledger?.status??null};
 });
 if(!generationBound)missing.add('generation-run-binding');
 const coordinator=observations.processes?.find(p=>p.role==='coordinator');
 const live=coordinator?.status==='identity-matches'&&lease?.status==='present'&&lease.leaseId===journal?.leaseId&&
  !observations.listeners.some(p=>p.ownerUnavailable)&&observations.listeners.some(p=>p.port===service.port&&same(p.owners,[coordinator.pid]));
 return {generation,runId,leaseId:runUuid(journal?.leaseId)?journal.leaseId:null,
  configurationHash:digest(journal?.configurationHash)?journal.configurationHash:null,caseHash:digest(journal?.caseHash)?journal.caseHash:null,
  requests,confirmed:{generationBound,archivedLegacyTerminalBound,intentObserved:!!journal,terminalObserved:!!terminal,terminalCleanupRecorded:cleanup,terminalStatus:typeof terminal?.status==='string'?terminal.status:null,terminalReason,lease:lease??null,observations},
  assumptions:[...(operatorRunId?['operator-run-id-is-a-candidate']:[]),...(logRuns.size?['log-run-id-is-unqualified']:[])],
  conflicts:[...conflicts],missing:[...missing],unavailable:[...unavailable],corrupt:[...corrupt],live};
}
