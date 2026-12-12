import {verifyEndurance} from './verify-w39-endurance.mjs';
import {lstatSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {correlateInterruption,evidenceFailure} from './w39-recovery-evidence.mjs';
import {observeLocalLinux,observeLocalWindows} from './w39-local-observations.mjs';

const inventory=dir=>readdirSync(dir).filter(n=>n==='result.json'||/^generation-\d{3}\.(json|log)$/.test(n)).sort();
export function inspectInterruption(dir,pin,options={}){
 assert.ok(options.copyOf===undefined||!options.observe,'Historical copies cannot be combined with live observations');
 if(options.copyOf!==undefined)assert.ok(lstatSync(dir).isDirectory(),'Historical campaign must be a real directory');
 const names=inventory(dir);
 let context;
 const verified=verifyEndurance(dir,pin,{allowIncomplete:true,copyOf:options.copyOf,collectIdentity:v=>{context=v;}});
 const receipts=new Set(names.filter(n=>/^generation-\d{3}\.json$/.test(n)));
 const unreceiptedLogs=names.filter(n=>/^generation-\d{3}\.log$/.test(n)&&!receipts.has(n.replace(/\.log$/,'.json'))).sort();
 const evidence=verified.enduranceCompleted?null:correlateInterruption(dir,unreceiptedLogs,context,{...options,archived:options.copyOf!==undefined});
 if(JSON.stringify(names)!==JSON.stringify(inventory(dir))){
  const error=new Error('Campaign inventory changed');error.code='EBUSY';throw error;
 }
 const campaign={id:pin,planSha256:pin,manifestSha256:context.plan.manifestSha256,deviceId:context.plan.deviceId};
 return {schemaVersion:1,verified,campaign,unreceiptedLogs,terminalObserved:names.includes('result.json'),
  executionState:verified.enduranceCompleted?'recorded-completed':'unknown',verifiedRequests:context.requests,evidence,
  retryAuthorized:false,leaseReleaseAuthorized:false};
}

function campaignState(report){
 const e=report.evidence,v=report.verified;
 if(report.evidenceFailure)return `evidence-${report.evidenceFailure}`;
 if(e?.unavailable.includes('snapshot-changed'))return 'evidence-unavailable';
 if(e?.conflicts.length)return 'contradictory-evidence';
 if(e?.corrupt.length)return 'evidence-corrupt';
 if(e?.unavailable.length)return 'evidence-unavailable';
 if(v?.status==='verified-completed'&&v.enduranceCompleted===true&&report.terminalObserved===true&&report.unreceiptedLogs.length===0)return 'confirmed-completed';
 if(e?.live&&e.confirmed.generationBound&&!e.confirmed.terminalCleanupRecorded)return 'active-execution';
 if(v?.status==='verified-prefix-of-failed-campaign')return 'confirmed-failed';
 if(e?.confirmed.generationBound&&e.confirmed.terminalCleanupRecorded&&
    (e.confirmed.terminalStatus==='cancelled'||['operator-stop','deadline-or-cancelled'].includes(e.confirmed.terminalReason)&&['completed','partial'].includes(e.confirmed.terminalStatus)))return 'confirmed-interrupted';
 if(e?.requests.some(r=>['recorded-completed','recorded-legacy-terminal-completed'].includes(r.state)))return 'partial-execution';
 return 'execution-unconfirmed';
}

export function planRecovery(report){
 const state=campaignState(report),e=report.evidence;
 const completed=state==='confirmed-completed';
 const missing=new Set(e?.missing??[]);
 if(report.terminalObserved===false)missing.add('campaign-terminal-receipt');
 const blockers=[...new Set([...(completed?[]:[state]),...missing,...(e?.conflicts??[]),...(e?.unavailable??[]),...(e?.corrupt??[])])];
 return {schemaVersion:1, disposition:completed?'no-recovery-needed':'manual-reconciliation-required',
 state,campaign:report.campaign??null,generation:e?.generation??null,runId:e?.runId??null,leaseId:e?.leaseId??null,
 configurationHash:e?.configurationHash??null,caseHash:e?.caseHash??null,
 verifiedJobs:report.verified?.verifiedJobs??0,unverifiedLogs:[...report.unreceiptedLogs],
 confirmed:{verifiedGenerations:report.verified?.verifiedGenerations??0,campaignTerminalObserved:report.terminalObserved??null,...e?.confirmed},
 assumptions:e?.assumptions??[],conflicts:e?.conflicts??[],missing:[...missing],
 unavailable:e?.unavailable??(report.evidenceFailure==='unavailable'?['campaign-evidence']:[]),
 corrupt:e?.corrupt??(report.evidenceFailure==='corrupt'?['campaign-evidence']:[]),blockers,
 requests:[...(report.verifiedRequests??[]),...(e?.requests??[])],
 actions:completed?[]:['preserve-evidence','reconcile-durable-journals','confirm-process-and-port-ownership','obtain-explicit-recovery-authorization'],
 operatorApprovals:completed?[]:['read-protected-evidence-if-needed','approve-run-specific-recovery-before-any-mutation'],
 retryAuthorized:false,leaseReleaseAuthorized:false};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [dir,pin,...args]=process.argv.slice(2), options={};
 const usage='Usage: inspect-w39-interruption.mjs <absolute-directory> <plan-sha256> [--run-id <UUID>] [--observe-local | --historical-copy-of <absolute-original-directory>]';
 assert.ok(dir&&pin,usage);
 for(let i=0;i<args.length;i++){
  if(args[i]==='--run-id'&&options.runId===undefined&&args[i+1])options.runId=args[++i];
  else if(args[i]==='--observe-local'&&!options.observe)options.observe=process.platform==='linux'?observeLocalLinux:observeLocalWindows;
  else if(args[i]==='--historical-copy-of'&&options.copyOf===undefined&&args[i+1])options.copyOf=args[++i];
  else assert.fail(usage);
 }
 assert.ok(options.copyOf===undefined||!options.observe,usage);
 let report;
 try{report=inspectInterruption(dir,pin,options);}
 catch(e){
  process.exitCode=2;
  report={schemaVersion:1,evidenceFailure:evidenceFailure(e),errorCode:e.code??null,unreceiptedLogs:[],retryAuthorized:false,leaseReleaseAuthorized:false};
 }
 console.log(JSON.stringify({...report,recoveryPlan:planRecovery(report)},null,2));
}
