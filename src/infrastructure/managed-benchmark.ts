/** Own exactly one trusted local llama-server child for a bounded benchmark.
 * No shell, downloads, persistent daemon, PID-based kill, or implicit model choice. */
import {type ChildProcess} from 'node:child_process';
import {launchManagedServer,awaitManagedServerCleanup,type ManagedServerOwner} from './managed-server-owner.js';
import {lstatSync,realpathSync,mkdtempSync,writeFileSync,rmSync,openSync,readSync,closeSync} from 'node:fs';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {isRecord} from '../shared/record.js';
import {parseGgufHeader} from './gguf-discovery.js';
import {sampleResourceFree} from './hardware.js';
import {tryDeviceLease} from './device-lease.js';
import {createLaunchJournal} from './managed-launch-journal.js';
import {confirmLoopbackClosed} from './managed-port-cleanup.js';
import {providerRequest,inspectProvider,buildProviderInference,parseProviderInference} from './provider-api.js';
import {benchmarkLocalSeries} from './local-benchmark-series.js';
import {parseLocalBenchmarkCase} from '../domain/models/local-benchmark.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const abs=(v:unknown):v is string=>typeof v==='string'&&isAbsolute(v)&&v.length<=1024&&!/[\x00-\x1f]/.test(v)&&(process.platform==='win32'?/^[A-Za-z]:[\\/]/.test(v):v.startsWith('/')&&!v.startsWith('//'));
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
const env=(v:unknown)=>{if(!isRecord(v)||Object.keys(v).length!==2||!int(v.ramMiB,0,1048576)||!int(v.vramMiB,0,1048576))throw new Error('Invalid launch envelope');return {ramMiB:v.ramMiB,vramMiB:v.vramMiB};};
export function parseManagedBenchmark(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['executable','modelFile','profileId','port','gpuIndex','gpuLayers','contextTokens','kv','cpuMoe','cpuMoeLayers','leaseDir','deviceId','need','reserve','cases','warmup','repetitions','startupMs','deadlineMs','requestTimeoutMs','maxOutputTokens','allowLaunch'].includes(k))||v.allowLaunch!==true||!abs(v.executable)||!/^llama-server(?:\.exe)?$/i.test(basename(v.executable))||!abs(v.modelFile)||!v.modelFile.toLowerCase().endsWith('.gguf')||!id(v.profileId)||!abs(v.leaseDir)||!id(v.deviceId)||!int(v.port,1024,65535)||!int(v.gpuIndex,0,63)||!int(v.gpuLayers,0,999)||!int(v.contextTokens,512,32768)||typeof v.kv!=='string'||!['f16','q8_0','q4_0'].includes(v.kv)||typeof v.cpuMoe!=='boolean'||(v.cpuMoeLayers!==undefined&&(!int(v.cpuMoeLayers,1,256)||v.cpuMoe||v.gpuLayers===0))||!int(v.startupMs,1000,120000)||!int(v.deadlineMs,1000,600000)||!int(v.requestTimeoutMs,1000,120000)||!int(v.maxOutputTokens,1,64)||!int(v.repetitions,1,8)||!Array.isArray(v.cases)||v.cases.length<3||v.cases.length>16||v.cases.length*v.repetitions>64)throw new Error('Invalid managed benchmark');
  const need=env(v.need),reserve=env(v.reserve);
  if(!need.ramMiB||(v.gpuLayers>0&&!need.vramMiB))throw new Error('Positive launch allocation required');
  const seen=new Set<string>(),cases=v.cases.map(c=>{if(!isRecord(c)||Object.keys(c).length!==3||typeof c.id!=='string'||!/^[A-Za-z0-9._-]{1,64}$/.test(c.id)||seen.has(c.id))throw new Error('Invalid managed case');seen.add(c.id);return {id:c.id,...parseLocalBenchmarkCase({task:c.task,expected:c.expected})};});
  return {...v,executable:v.executable,modelFile:v.modelFile,profileId:v.profileId,port:v.port,gpuIndex:v.gpuIndex,gpuLayers:v.gpuLayers,contextTokens:v.contextTokens,kv:v.kv,cpuMoe:v.cpuMoe,cpuMoeLayers:v.cpuMoeLayers as number|undefined,leaseDir:v.leaseDir,deviceId:v.deviceId,need,reserve,cases,warmup:v.warmup===undefined?undefined:parseLocalBenchmarkCase(v.warmup),startupMs:v.startupMs,deadlineMs:v.deadlineMs,requestTimeoutMs:v.requestTimeoutMs,maxOutputTokens:v.maxOutputTokens,repetitions:v.repetitions};
}

function childEnv(){
  // Preserve only basic OS/library lookup variables, not credentials or arbitrary runtime overrides.
  const names=new Set(['path','systemroot','windir','systemdrive','temp','tmp','home','userprofile','localappdata','appdata','ld_library_path','lang','lc_all']);
  return Object.fromEntries(Object.entries(process.env).filter(([k])=>names.has(k.toLowerCase())));
}
async function portAvailable(port:number){
  const server=createServer();
  return new Promise<boolean>(resolve=>{server.once('error',()=>resolve(false));server.listen({host:'127.0.0.1',port,exclusive:true},()=>server.close(err=>resolve(!err)));});
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
type SessionInference=(prompt:string,timeoutMs:number,signal:AbortSignal)=>Promise<{answer:string;metrics:{inputTokens:number|null;outputTokens:number|null;ttftMs:number|null;wallMs:number}}>;
async function executeManaged(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal},phasePrompt?:string,phaseOutputTokens=256,serve?:(invoke:SessionInference,signal:AbortSignal)=>Promise<void>,sessionCallLimit=16){
  const p=parseManagedBenchmark(input),hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),base={schemaVersion:1,profileId:p.profileId,caseHash:hash(p.cases),configurationHash:hash([p.executable,p.modelFile,p.gpuIndex,p.gpuLayers,p.contextTokens,p.kv,p.cpuMoe,...(p.cpuMoeLayers===undefined?[]:['partial-moe',p.cpuMoeLayers]),p.maxOutputTokens,p.repetitions,p.warmup??null,...(serve?['resident-session-v1',phaseOutputTokens,...(sessionCallLimit===16?[]:['call-limit',sessionCallLimit]),p.profileId,p.port,p.deviceId,p.leaseDir,p.need,p.reserve,p.startupMs,p.requestTimeoutMs,p.deadlineMs]:[]),...(phasePrompt===undefined?[]:['text-phase-v2',hash(phasePrompt),phaseOutputTokens,p.profileId,p.port,p.deviceId,p.leaseDir,p.need,p.reserve,p.startupMs,p.requestTimeoutMs,p.deadlineMs])]),contextTokens:p.contextTokens,gpuLayers:p.gpuLayers,kv:p.kv,cpuMoe:p.cpuMoe,...(p.cpuMoeLayers===undefined?{}:{cpuMoeLayers:p.cpuMoeLayers})};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
  if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
  const exe=realpathSync(p.executable),model=realpathSync(p.modelFile);
  if(!abs(exe)||!abs(model)||!lstatSync(p.executable).isFile()||!lstatSync(p.modelFile).isFile()||!/^llama-server(?:\.exe)?$/i.test(basename(exe)))throw new Error('Invalid managed files');
  const fd=openSync(model,'r');try{const header=Buffer.alloc(24);if(readSync(fd,header,0,24,0)!==24)throw new Error('Invalid model header');parseGgufHeader(header);}finally{closeSync(fd);}
  const lease=tryDeviceLease(p.leaseDir,p.deviceId);
  if(!lease)return {...base,status:'busy',execution:false};
  const result:Record<string,unknown>={...base,status:'unconfirmed',execution:false};
  let owner:ManagedServerOwner|undefined,child:ChildProcess|undefined,exited=false,dir:string|undefined,launchError=false,cleanupStarted=false,unexpectedExit=false,journal:ReturnType<typeof createLaunchJournal>|undefined;
  const start=performance.now(),remaining=()=>Math.floor(p.deadlineMs-(performance.now()-start));
  const ctl=new AbortController(),cancel=()=>ctl.abort();
  options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
  const timer=setTimeout(cancel,p.deadlineMs);
  try{
    const free=await sampleResourceFree(p.need.vramMiB+p.reserve.vramMiB>0?p.gpuIndex:undefined);
    if(!free||free.ramMiB<p.need.ramMiB+p.reserve.ramMiB||free.vramMiB<p.need.vramMiB+p.reserve.vramMiB){result.status='resource-denied';return result;}
    if(!await portAvailable(p.port)){result.status='port-busy';return result;}
    if(ctl.signal.aborted){result.status='cancelled';return result;}
    dir=mkdtempSync(join(tmpdir(),'consilium-owned-'));
    const key=randomBytes(32).toString('hex'),alias='owned-'+randomUUID(),keyPath=join(dir,'key');
    writeFileSync(keyPath,key+'\n',{mode:0o600,flag:'wx'});
    const args=['-m',model,'--alias',alias,'--host','127.0.0.1','--port',String(p.port),'--ctx-size',String(p.contextTokens),'--parallel','1','--gpu-layers',String(p.gpuLayers),'--device',p.gpuLayers?'CUDA'+p.gpuIndex:'none','--fit','off','--cache-type-k',p.kv,'--cache-type-v',p.kv,'--flash-attn','on','--cache-ram','0','--reasoning','off','--no-ui','--no-ui-mcp-proxy','--api-key-file',keyPath,...(p.cpuMoe?['--cpu-moe']:p.cpuMoeLayers===undefined?[]:['--n-cpu-moe',String(p.cpuMoeLayers)])];
    journal=createLaunchJournal(p.leaseDir,{deviceId:p.deviceId,leaseId:lease.leaseId,profileId:p.profileId,port:p.port,configurationHash:base.configurationHash,ownershipMode:process.platform==='win32'?'windows-job':'posix-watchdog'});result.launchRunId=journal.runId;
    owner=launchManagedServer(exe,args,dirname(exe),childEnv());child=owner.child;result.ownershipMode=owner.mode;
    child.once('exit',(code,signal)=>{exited=true;result.childExit={code,signal,unexpected:!cleanupStarted};if(!cleanupStarted){unexpectedExit=true;ctl.abort();}});child.once('error',()=>{launchError=true;if(!cleanupStarted)ctl.abort();});
    result.execution=true;journal.started(child.pid??null);
    const until=performance.now()+p.startupMs;
    let ready=false;
    const transport:import('./provider-api.js').ProviderTransport=(s,t,signal)=>providerRequest(s,Math.max(1,Math.min(t,remaining(),ready?t:Math.floor(until-performance.now()))),signal,key);
    const route={provider:'local-compatible',model:alias,port:p.port,maxOutputTokens:phasePrompt===undefined&&!serve?p.maxOutputTokens:phaseOutputTokens,stream:true};
    while(!exited&&!launchError&&!ctl.signal.aborted&&performance.now()<until){
      const r=await inspectProvider(route,{signal:ctl.signal},transport);
      if(owner.ready&&'modelAdvertised'in r&&r.modelAdvertised===true){ready=true;break;}
      await sleep(200);
    }
    if(!ready||remaining()<1000){result.status=ctl.signal.aborted?'cancelled':'startup-unconfirmed';return result;}
    if(serve){
      let calls=0;
      await serve(async(prompt,ms,signal)=>{
        result.failureStage='resident-admission';
        if(++calls>sessionCallLimit||signal.aborted||ctl.signal.aborted||exited||remaining()<1000)throw Error('Resident inference unavailable');
        const clean=parseLocalBenchmarkCase({task:prompt,expected:'_'}).task;
        const free=await sampleResourceFree(p.reserve.vramMiB>0?p.gpuIndex:undefined);
        if(!free||free.ramMiB<p.reserve.ramMiB||free.vramMiB<p.reserve.vramMiB||signal.aborted||ctl.signal.aborted)throw Error('Resident reserve unavailable');
        result.failureStage='resident-inference';
        const req=new AbortController(),abort=()=>req.abort();signal.addEventListener('abort',abort,{once:true});ctl.signal.addEventListener('abort',abort,{once:true});
        try{if(signal.aborted||ctl.signal.aborted)abort();const reply=await transport(buildProviderInference(route,clean),Math.min(p.requestTimeoutMs,ms,remaining()),req.signal);if(reply.status!==200||req.signal.aborted||exited)throw Error('Unconfirmed resident response');result.failureStage='resident-response-validation';const parsed=parseProviderInference(route,reply.value);delete result.failureStage;return {answer:parsed.text,metrics:{inputTokens:parsed.inputTokens,outputTokens:parsed.outputTokens,ttftMs:reply.ttftMs??null,wallMs:reply.wallMs}};}finally{signal.removeEventListener('abort',abort);ctl.signal.removeEventListener('abort',abort);}
      },ctl.signal);
      if(!ctl.signal.aborted&&!exited)result.status='completed';return result;
    }
    if(phasePrompt!==undefined){const reply=await transport(buildProviderInference(route,phasePrompt),Math.min(p.requestTimeoutMs,remaining()),ctl.signal);if(reply.status!==200||ctl.signal.aborted)return result;const parsed=parseProviderInference(route,reply.value);result.answer=parsed.text;result.metrics={inputTokens:parsed.inputTokens,outputTokens:parsed.outputTokens,ttftMs:reply.ttftMs??null,wallMs:reply.wallMs};result.status='completed';return result;}
    const report=await benchmarkLocalSeries({operation:{...route,action:'benchmark',allowMutation:true,timeoutMs:p.requestTimeoutMs,leaseDir:dir,deviceId:p.deviceId,gpuIndex:p.gpuIndex,need:{ramMiB:1,vramMiB:0},reserve:p.reserve,sampleIntervalMs:200},cases:p.cases,...(p.warmup?{warmup:p.warmup}:{}),repetitions:p.repetitions,deadlineMs:Math.min(600000,remaining())},{signal:ctl.signal},transport);
    result.status=report.status;result.report=report;return result;
  }catch{result.status='unconfirmed';return result;}
  finally{
    cleanupStarted=true;
    clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);
    const stopped=owner?await awaitManagedServerCleanup(owner):true;
    if(owner){result.containmentConfirmed=owner.mode==='windows-job'&&owner.ready;result.cleanupConfirmed=stopped;result.ownerStartupStage=owner.startupStage;}
    result.ownedProcessExited=stopped;
    // No lease release after unknown child state; retain key file for operator cleanup.
    const portClosed=child&&child.pid!==undefined?stopped&&await confirmLoopbackClosed(p.port):true;
    if(child&&child.pid!==undefined)result.portClosed=portClosed;
    result.leaseStatus=stopped&&portClosed&&lease.release()?'released':'retained';
    if(stopped&&dir){try{rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});result.tempCleanup='completed';}catch{result.tempCleanup='unconfirmed';}}
    if(journal){try{journal.terminal(stopped,String(result.leaseStatus));result.evidenceRecorded=true;}catch{result.evidenceRecorded=false;result.status='unconfirmed';delete result.answer;}}
    if(unexpectedExit||!stopped||result.leaseStatus!=='released'){result.status='unconfirmed';delete result.answer;}
  }
}

export async function runManagedBenchmark(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){return executeManaged(input,options);}
/** Internal text-only phase, with the same owned-server lifecycle and resource admission. */
export async function runManagedTextPhase(input:unknown,prompt:string,options:{dryRun?:boolean;signal?:AbortSignal;maxOutputTokens?:number}={}){
 if(options.maxOutputTokens!==undefined&&!int(options.maxOutputTokens,1,2048))throw Error('Invalid phase output limit');
 const clean=parseLocalBenchmarkCase({task:prompt,expected:'_'}).task;
 return executeManaged(input,options,clean,options.maxOutputTokens??256);
}

/** Private resident session; caller must await terminal cleanup before accepting final results. */
export async function runManagedTextSession(input:unknown,serve:(invoke:SessionInference,signal:AbortSignal)=>Promise<void>,options:{signal?:AbortSignal;maxOutputTokens:number;maxCalls?:number}){
 if(!int(options.maxOutputTokens,1,2048)||!int(options.maxCalls??16,1,128))throw Error('Invalid resident session limits');
 return executeManaged(input,options,undefined,options.maxOutputTokens,serve,options.maxCalls??16);
}

/** Apply an explicitly approved qualified profile to one new bounded local benchmark. */
export async function runQualifiedManagedBenchmark(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
  if(!isRecord(input)||Object.keys(input).length!==2||!Array.isArray(input.launches)||!input.launches.length||input.launches.length>16)throw new Error('Invalid qualified launch manifest');
  const {rankRepeatedLocalProfiles}=await import('../domain/models/repeated-local-profiles.js');
  const comparison=rankRepeatedLocalProfiles(input.comparison),seen=new Set<string>();
  const launches=input.launches.map(v=>{
    const p=parseManagedBenchmark(v),profile=comparison.results.find(r=>r.id===p.profileId);
    if(!profile||seen.has(p.profileId)||p.gpuLayers!==profile.gpuLayers||p.contextTokens!==profile.contextTokens||p.kv!==profile.kv||basename(p.modelFile).toLowerCase()!==(profile.model+'.gguf').toLowerCase()||p.cpuMoe||p.cpuMoeLayers!==undefined)throw new Error('Launch differs from qualified profile');
    seen.add(p.profileId);return p;
  });
  const selected=comparison.ranked.find(id=>seen.has(id));
  if(!selected)return {schemaVersion:1,status:'insufficient',execution:false,reason:'no-qualified-approved-launch'};
  const chosen=launches.find(p=>p.profileId===selected)!;
  const receipt=await runManagedBenchmark(chosen,options);
  return {schemaVersion:1,selectedProfile:selected,caseHash:comparison.caseHash,status:receipt.status,execution:receipt.execution,receipt,limitations:['operator-supplied-evidence','declared-runtime-not-binary-attested','no-implicit-fallback','benchmark-only-not-general-council-routing']};
}
