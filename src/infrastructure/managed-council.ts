import {parseStrictJson} from '../shared/strict-json.js';
/** Bounded multi-server council: approved launches only, one cooperating device lease. */
import {lstatSync,realpathSync,mkdtempSync,writeFileSync,rmSync,openSync,readSync,closeSync,fsyncSync,opendirSync,fstatSync,constants} from 'node:fs';
import {basename,dirname,join,isAbsolute} from 'node:path';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isRecord} from '../shared/record.js';
import {parseManagedBenchmark} from './managed-benchmark.js';
import {parseGgufHeader} from './gguf-discovery.js';
import {sampleResourceFree} from './hardware.js';
import {tryDeviceLease} from './device-lease.js';
import {openCheckedFile,readBoundedRegularFile,type FileIdentity} from './bounded-regular-file.js';
import {confirmLoopbackClosed} from './managed-port-cleanup.js';
import {launchManagedServer,awaitManagedServerCleanup} from './managed-server-owner.js';
import {inspectProvider,providerRequest} from './provider-api.js';
import {rankRepeatedLocalProfiles} from '../domain/models/repeated-local-profiles.js';
import {parseLocalBenchmarkCase} from '../domain/models/local-benchmark.js';
import {createServer} from 'node:net';
import {openWorkerChannel} from './managed-worker-channel.js';
import {projectCouncilWorkerReport} from './managed-worker-report.js';
import {parseManagedCloud,managedCloudCredentialState,managedCloudBudgetPreflight} from '../domain/models/managed-cloud.js';
import {readApiBudget} from './api-budget-ledger.js';
import {parseServicePolicy,checkServiceCredential,serveCouncilQueue} from './managed-service-queue.js';
import {createServiceRequestLedger} from './managed-service-ledger.js';
import {processCreationIdentity,type ManagedProcessTarget} from './managed-process-identity.js';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const label=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v);
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const synthetic=['a','b','c'].map(id=>({id,task:id,expected:id}));
export function parseManagedCouncil(v:unknown){
 if(!isRecord(v)||Object.keys(v).some(k=>!['launches','experts','chair','cases','task','tasks','service','deadlineMs','comparison','cloud','allowLaunch'].includes(k))||v.allowLaunch!==true||!Array.isArray(v.launches)||v.launches.length<1||v.launches.length>4||!Array.isArray(v.experts)||v.experts.length<1||v.experts.length>4||[v.task,v.tasks,v.cases,v.service].filter(x=>x!==undefined).length!==1||(v.tasks!==undefined&&(!Array.isArray(v.tasks)||v.tasks.length<2||v.tasks.length>8))||(v.cases!==undefined&&(!Array.isArray(v.cases)||v.cases.length<1||v.cases.length>8))||!int(v.deadlineMs,1000,600000)||!label(v.chair))throw new Error('Invalid managed council');
 const launches=v.launches.map(x=>{if(!isRecord(x)||Object.keys(x).some(k=>['cases','warmup','repetitions','deadlineMs','maxOutputTokens'].includes(k)))throw new Error('Invalid council launch');return parseManagedBenchmark({...x,cases:synthetic,repetitions:1,deadlineMs:v.deadlineMs,maxOutputTokens:64});});
 const ids=launches.map(p=>p.profileId),first=launches[0];
 if(ids.some(x=>!label(x))||new Set(ids).size!==ids.length||new Set(launches.map(x=>x.port)).size!==ids.length||launches.some(p=>p.deviceId!==first.deviceId||p.leaseDir!==first.leaseDir||p.gpuIndex!==first.gpuIndex||JSON.stringify(p.reserve)!==JSON.stringify(first.reserve)))throw new Error('Shared device, lease and reserve required');
 const cloud=v.cloud===undefined?undefined:parseManagedCloud(v.cloud),allIds=[...ids,...(cloud?.agents.map(a=>a.id)??[])];
 if(allIds.length>4||new Set(allIds).size!==allIds.length)throw Error('Duplicate or excessive mixed profiles');
 const roles=new Set<string>(),experts=v.experts.map(e=>{if(!isRecord(e)||Object.keys(e).length!==2||!label(e.name)||e.name==='chair'||roles.has(e.name)||!label(e.profileId)||!allIds.includes(e.profileId))throw new Error('Invalid expert');roles.add(e.name);return {name:e.name,profileId:e.profileId};});
 if(!allIds.includes(v.chair)||allIds.some(x=>x!==v.chair&&!experts.some(e=>e.profileId===x)))throw new Error('Unused or unknown council profile');
 const service=v.service===undefined?undefined:parseServicePolicy(v.service);
 if(service&&(cloud||launches.some(l=>l.port===service.port)||service.jobTimeoutMs>v.deadlineMs))throw Error('Service requires distinct port, local-only routes and bounded job timeout');
 const mode=v.task!==undefined||service?'task' as const:v.tasks!==undefined?'session' as const:'benchmark' as const;
 const seen=new Set<string>(),cases=mode==='task'?[{id:'task',task:parseLocalBenchmarkCase({task:service?'Service placeholder':v.task,expected:'_'}).task,expected:null}]:mode==='session'?(v.tasks as unknown[]).map(c=>{if(!isRecord(c)||Object.keys(c).length!==2||!label(c.id)||seen.has(c.id))throw Error('Invalid session task');seen.add(c.id);return {id:c.id,task:parseLocalBenchmarkCase({task:c.task,expected:'_'}).task,expected:null};}):(v.cases as unknown[]).map(c=>{if(!isRecord(c)||Object.keys(c).length!==3||!label(c.id)||seen.has(c.id))throw new Error('Invalid council case');seen.add(c.id);return {id:c.id,...parseLocalBenchmarkCase({task:c.task,expected:c.expected})};});
 if(cases.some(c=>Buffer.byteLength(c.task)>8192))throw new Error('Managed council task limit');
 if(cloud&&v.comparison!==undefined)throw Error('Mixed cloud council is not covered by local profile qualification');
 const comparison=v.comparison===undefined?undefined:rankRepeatedLocalProfiles(v.comparison);
 if(comparison&&launches.some(p=>{const x=comparison.results.find(r=>r.id===p.profileId);return !x?.qualified||x.gpuLayers!==p.gpuLayers||x.contextTokens!==p.contextTokens||x.kv!==p.kv||p.cpuMoe||p.cpuMoeLayers!==undefined||basename(p.modelFile).toLowerCase()!==x.model.toLowerCase()+'.gguf';}))throw new Error('Unqualified council launch');
 const need=launches.reduce((s,p)=>({ramMiB:s.ramMiB+p.need.ramMiB,vramMiB:s.vramMiB+p.need.vramMiB}),{ramMiB:0,vramMiB:0});
 return {launches,experts,chair:v.chair,cases,mode,deadlineMs:v.deadlineMs,need,reserve:first.reserve,qualified:!!comparison,cloud,service};
}
/** Pure identity of the exact approved parsed invocation. */
export function managedCouncilIdentity(p:ReturnType<typeof parseManagedCouncil>){return {caseHash:hash(p.cases),configurationHash:hash([p.launches.map(l=>[l.profileId,l.executable,l.modelFile,l.port,l.gpuIndex,l.gpuLayers,l.contextTokens,l.kv,l.cpuMoe,...(l.cpuMoeLayers===undefined?[]:['partial-moe',l.cpuMoeLayers]),l.need,l.reserve,l.startupMs,l.requestTimeoutMs]),p.deadlineMs,p.experts,p.chair,p.mode,p.mode==='session'?'w18-session-concise-v1':p.mode==='task'?'w16-chair-concise-v2':'w16-chair-exact-v1',...(p.cloud?[p.cloud]:[]),...(p.service?[p.service]:[])])};}
function childEnv(){const allowed=new Set(['path','systemroot','windir','systemdrive','temp','tmp','home','userprofile','localappdata','appdata','ld_library_path','lang','lc_all']);return Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.has(k.toLowerCase())));}
async function available(port:number){const s=createServer();return new Promise<boolean>(r=>{s.once('error',()=>r(false));s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(e=>r(!e)));});}
function own(exe:string,args:string[],cwd:string,env:NodeJS.ProcessEnv){
 const owner=launchManagedServer(exe,args,cwd,env),c=owner.child;
 const state={c,owner,exited:false,failed:false};
 c.once('exit',()=>state.exited=true);c.once('error',()=>state.failed=true);return state;
}
type Owned=ReturnType<typeof own>;
export type OwnedProcessSource={runId:string;role:'model'|'worker';wrapperPid:number|null;profileId:string|null;requestId:string|null;
 target:()=>ManagedProcessTarget|null;active:()=>boolean;closed:()=>boolean};
export type ManagedCouncilOptions={dryRun?:boolean;signal?:AbortSignal;onOwnedProcess?:(source:OwnedProcessSource)=>void};
export async function runManagedCouncil(input:unknown,options:ManagedCouncilOptions={}){
 const p=parseManagedCouncil(input),base={schemaVersion:1,runId:randomUUID(),mode:p.service?'service':p.mode,scoring:p.mode==='benchmark'?'chair-exact-match-v1':'not-scored',...managedCouncilIdentity(p),...(p.service?{requestLedgerVersion:1}:{}),...(p.cloud?{cloudExport:true,cloudProfiles:p.cloud.agents.map(a=>({id:a.id,provider:a.api!.provider}))}:{}),profiles:p.launches.map(l=>l.profileId),qualified:p.qualified,need:p.need};
 if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
 if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
 if(p.service){try{checkServiceCredential();}catch{return {...base,status:'credential-missing',execution:false};}}
 const credentials=p.cloud?managedCloudCredentialState(p.cloud):[];
 if(credentials.some(c=>!c.configured))return {...base,status:'credential-missing',execution:false,credentialState:credentials};
 if(p.cloud){try{const admission=managedCloudBudgetPreflight(p.cloud,p.experts,p.chair,p.cases.length,readApiBudget(p.cloud.apiBudget));if(!admission.admitted)return {...base,status:'budget-denied',execution:false,cloudAdmission:admission};}catch{return {...base,status:'budget-unavailable',execution:false};}}
 const files=p.launches.map(l=>{if(!lstatSync(l.executable).isFile()||!lstatSync(l.modelFile).isFile())throw new Error('Invalid launch files');const exe=realpathSync(l.executable),model=realpathSync(l.modelFile);if(!/^llama-server(?:\.exe)?$/i.test(basename(exe)))throw new Error('Invalid binary');const fd=openSync(model,'r');try{const b=Buffer.alloc(24);if(readSync(fd,b,0,24,0)!==24)throw new Error('Invalid header');parseGgufHeader(b);}finally{closeSync(fd);}return {exe,model};});
 const first=p.launches[0],lease=tryDeviceLease(first.leaseDir,first.deviceId);
 if(!lease)return {...base,status:'busy',execution:false};
 const result:Record<string,unknown>={...base,leaseId:lease.leaseId,status:'unconfirmed',execution:false};
 const children:Owned[]=[],start=performance.now(),remaining=()=>Math.floor(p.deadlineMs-(performance.now()-start));
 const processSources:OwnedProcessSource[]=[];
 const registerProcess=(owned:Owned,role:'model'|'worker',profileId:string|null,requestId:string|null)=>{
  if(!options.onOwnedProcess)return;
  const source:OwnedProcessSource=Object.freeze({runId:base.runId,role,wrapperPid:owned.c.pid??null,profileId,requestId,
   target:()=>owned.owner.target?{...owned.owner.target}:null,active:()=>owned.owner.ready&&!owned.owner.closed&&!owned.failed,closed:()=>owned.owner.closed||owned.failed});
  processSources.push(source);options.onOwnedProcess(source);
 };
 const ctl=new AbortController(),cancel=()=>ctl.abort();options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
 const timer=setTimeout(cancel,p.deadlineMs);
 let dir:string|undefined,workersCleaned=true,journalCreated=false,serviceAttempted=false;
 const launchedPorts:number[]=[];
 const journal=join(realpathSync(first.leaseDir),'managed-council-'+base.runId+'.json');
 let eventIdentity:FileIdentity|undefined;
 const event=(kind:string,pid:number|undefined,profileId?:string,requestId?:string)=>{
  const path=journal+'.events',line=JSON.stringify({kind,pid:pid??null,profileId,requestId,at:new Date().toISOString()})+'\n';
  const fd=eventIdentity?openCheckedFile(path,constants.O_WRONLY|constants.O_APPEND,8192-Buffer.byteLength(line),eventIdentity).fd:openSync(path,'wx',0o600);
  try{writeFileSync(fd,line);fsyncSync(fd);const st=fstatSync(fd,{bigint:true});eventIdentity={dev:st.dev,ino:st.ino};}finally{closeSync(fd);}
 };
 try{
  const fits=async(need:typeof p.need)=>{const f=await sampleResourceFree(need.vramMiB+p.reserve.vramMiB>0?first.gpuIndex:undefined);return !!f&&f.ramMiB>=need.ramMiB+p.reserve.ramMiB&&f.vramMiB>=need.vramMiB+p.reserve.vramMiB;};
  if(!await fits(p.need)){result.status='resource-denied';return result;}
  for(const l of p.launches)if(!await available(l.port)){result.status='port-busy';return result;}
  if(p.service&&!await available(p.service.port)){result.status='port-busy';return result;}
  if(ctl.signal.aborted){result.status='cancelled';return result;}
  // Journal is a prelaunch recovery hint, never an authorization to kill a PID.
  const coordinatorIdentity=p.service?processCreationIdentity(process.pid):undefined;
  if(ctl.signal.aborted){result.status='cancelled';return result;}
  const fd=openSync(journal,'wx',0o600);try{writeFileSync(fd,JSON.stringify({...base,deviceId:first.deviceId,leaseId:lease.leaseId,ports:p.launches.map(l=>l.port),...(p.service?{servicePort:p.service.port}:{}),coordinatorPid:process.pid,coordinatorIdentity,createdAt:new Date().toISOString()})+'\n');fsyncSync(fd);journalCreated=true;}finally{closeSync(fd);}
  dir=mkdtempSync(join(realpathSync(first.leaseDir),'council-owned-'));
  const key=randomBytes(32).toString('hex'),keyPath=join(dir,'key');writeFileSync(keyPath,key+'\n',{flag:'wx',mode:0o600});
  const agents:{id:string;kind:string;transport:string;api:{provider:string;model:string;port:number;maxOutputTokens:number;stream:boolean}}[]=[];
  for(const [i,l] of p.launches.entries()){
   const {exe,model}=files[i];if(ctl.signal.aborted||remaining()<1000){result.status='cancelled';return result;}
   const pending=p.launches.slice(i).reduce((s,x)=>({ramMiB:s.ramMiB+x.need.ramMiB,vramMiB:s.vramMiB+x.need.vramMiB}),{ramMiB:0,vramMiB:0});
   if(!await fits(pending)){result.status='resource-denied';return result;}
   if(!await available(l.port)){result.status='port-busy';return result;}
   const alias='owned-'+randomUUID(),args=['-m',model,'--alias',alias,'--host','127.0.0.1','--port',String(l.port),'--ctx-size',String(l.contextTokens),'--parallel','1','--gpu-layers',String(l.gpuLayers),'--device',l.gpuLayers?'CUDA'+l.gpuIndex:'none','--fit','off','--cache-type-k',l.kv,'--cache-type-v',l.kv,'--flash-attn','on','--cache-ram','0','--reasoning','off','--no-ui','--no-ui-mcp-proxy','--api-key-file',keyPath,...(l.cpuMoe?['--cpu-moe']:l.cpuMoeLayers===undefined?[]:['--n-cpu-moe',String(l.cpuMoeLayers)])];
   const o=own(exe,args,dirname(exe),childEnv());children.push(o);if(o.c.pid!==undefined)launchedPorts.push(l.port);result.execution=true;event('server-start',o.c.pid,l.profileId);registerProcess(o,'model',l.profileId,null);
   const until=performance.now()+l.startupMs,route={provider:'local-compatible',model:alias,port:l.port,maxOutputTokens:512,stream:true};
   let ready=false;while(!o.exited&&!o.failed&&!ctl.signal.aborted&&performance.now()<until){const r=await inspectProvider(route,{signal:ctl.signal},(s,t,signal)=>providerRequest(s,Math.max(1,Math.min(t,remaining(),Math.floor(until-performance.now()))),signal,key));if(o.owner.ready&&'modelAdvertised'in r&&r.modelAdvertised===true){ready=true;break;}await pause(200);}
   if(!ready){result.status='startup-unconfirmed';return result;}
   agents.push({id:l.profileId,kind:'custom',transport:'api',api:route});
  }
  if(ctl.signal.aborted||remaining()<1000){result.status='cancelled';return result;}
  result.startupWallMs=Math.round(performance.now()-start);result.serverLaunches=children.length;
  const invoke=async(cases:typeof p.cases,timeoutMs:number,requestId?:string)=>{
   const deadline=Math.min(remaining(),timeoutMs);
   if(deadline<1000||ctl.signal.aborted||children.some(c=>c.exited||c.failed))return {status:'unconfirmed'};
   const started=performance.now();
   const stopping=()=>ctl.signal.aborted||remaining()<=0||children.some(c=>c.exited||c.failed);
   const expired=()=>stopping()||performance.now()-started>=deadline;
   const channel=await openWorkerChannel({mode:p.mode,agents,...(p.cloud?{cloud:p.cloud}:{}),experts:p.experts,chair:p.chair,cases,deadlineMs:deadline,requestTimeoutMs:Math.min(...p.launches.map(l=>l.requestTimeoutMs))});
   let w:Owned|undefined,finished=false;
   try{
    if(expired())return {status:'unconfirmed'};
    w=own(process.execPath,[fileURLToPath(new URL('../interfaces/worker/managed-council-worker.js',import.meta.url))],dir!,{...childEnv(),...Object.fromEntries(credentials.map(c=>[c.env,process.env[c.env]])),CONSILIUM_LOCAL_API_TOKEN:key,...channel.env});
    event('worker-start',w.c.pid,undefined,requestId);registerProcess(w,'worker',null,requestId??null);
    while(!w.owner.closed&&!w.failed&&!channel.failed&&!expired())await pause(50);
    // POSIX watchdog terminates its own private group on child exit.
    finished=w.owner.closed&&w.owner.ready&&!w.failed&&!expired()&&(w.owner.mode==='posix-watchdog'?w.owner.childExitedOk===true&&w.c.signalCode==='SIGKILL':w.c.exitCode===0);
   }finally{
    if(w)workersCleaned=false;
    try{await channel.close();}finally{
     if(w)workersCleaned=await awaitManagedServerCleanup(w.owner);
     if(!workersCleaned)ctl.abort();
    }
   }
   if(!workersCleaned||stopping())return {status:'unconfirmed'};
   // A per-job timeout or unusable report may fail this job alone, only after
   // independent cleanup proof and while the service itself remains healthy.
   const confirmed=p.service?{cleanupConfirmed:true}:{};
   if(!finished||expired()||channel.report===undefined)return {status:'unconfirmed',...confirmed};
   try{
    const projected=projectCouncilWorkerReport(channel.report,{mode:p.mode,caseIds:cases.map(c=>c.id),expertNames:p.experts.map(e=>e.name)});
    return {...projected,status:projected.report.status,...confirmed};
   }catch{return {status:'unconfirmed',...confirmed};}
  };
  if(p.service){
   let serverLost=false;
   const watch=setInterval(()=>{if(children.some(c=>c.exited||c.failed)){serverLost=true;ctl.abort();}},200);
   try{
    const admit=createServiceRequestLedger(first.leaseDir,{runId:base.runId,leaseId:lease.leaseId,deviceId:first.deviceId,caseHash:base.caseHash,configurationHash:base.configurationHash});
    serviceAttempted=true;
    const service=await serveCouncilQueue(p.service,(task,ms,requestId)=>invoke([{id:'task',task,expected:null}],ms,requestId),ctl.signal,admit);
    result.service=service;result.status=serverLost?'unconfirmed':service.status;
   }finally{clearInterval(watch);}
  }else Object.assign(result,await invoke(p.cases,remaining()));
  return result;
 }catch{return result;}
 finally{
  clearTimeout(timer);options.signal?.removeEventListener('abort',cancel);
  const unexpectedServerExit=children.some(c=>c.exited||c.failed);
  if(unexpectedServerExit){result.unexpectedServerExit=true;result.status='unconfirmed';delete result.answer;delete result.answers;}
  const states=[workersCleaned];for(const c of children.reverse())states.push(await awaitManagedServerCleanup(c.owner));
  const stopped=states.every(Boolean);result.ownedProcessesExited=stopped;
  if(children.length)result.serverOwnership=children.map(c=>({mode:c.owner.mode,containmentConfirmed:c.owner.mode==='windows-job'&&c.owner.ready,cleanupConfirmed:c.owner.cleaned===true&&c.owner.closed}));
  const ports=[...launchedPorts,...(serviceAttempted&&p.service?[p.service.port]:[])];
  const portsClosed=stopped&&(await Promise.all(ports.map(confirmLoopbackClosed))).every(Boolean);
  if(ports.length)result.portsClosed=portsClosed;
  result.leaseStatus=stopped&&portsClosed&&lease.release()?'released':'retained';
  if(stopped&&dir){try{rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch{result.tempCleanup='unconfirmed';}}
  if(options.onOwnedProcess)result.processTargets=processSources.map(({runId,role,wrapperPid,profileId,requestId,target})=>({runId,role,wrapperPid,profileId,requestId,target:target()}));
  // Durable terminal evidence contains no prompts, answers, paths to weights or secrets.
  if(journalCreated&&stopped&&result.leaseStatus==='released'){try{const fd=openSync(journal+'.result','wx',0o600);try{const {answer:ignored,answers:ignoredAnswers,...evidence}=result;writeFileSync(fd,JSON.stringify(evidence)+'\n');fsyncSync(fd);}finally{closeSync(fd);}result.evidenceRecorded=true;}catch{result.evidenceRecorded=false;}}
  if(unexpectedServerExit||!stopped||result.leaseStatus!=='released'||journalCreated&&result.evidenceRecorded!==true){result.status='unconfirmed';delete result.answer;delete result.answers;}
 }
}

/** Read bounded recovery/evidence metadata; never authorize a kill from a recorded PID. */
export function parseManagedCouncilHistory(input:unknown){
 if(!isRecord(input)||Object.keys(input).length!==2||typeof input.leaseDir!=='string'||!isAbsolute(input.leaseDir)||input.leaseDir.length>1024||/[\x00-\x1f]/.test(input.leaseDir)||!int(input.limit,1,1000))throw new Error('Invalid history query');
 return {leaseDir:input.leaseDir,limit:input.limit};
}
export function inspectManagedCouncilHistory(value:unknown){
 const input=parseManagedCouncilHistory(value);
 const root=realpathSync(input.leaseDir);
 if(!lstatSync(input.leaseDir).isDirectory())throw new Error('Invalid history directory');
 const d=opendirSync(root),rows:Record<string,unknown>[]=[];let visited=0,invalid=0,truncated=false;
 const read=(path:string,max:number)=>parseStrictJson(readBoundedRegularFile(path,max).text);
 const hex=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 try{for(;;){
  if(visited>=5000||rows.length>=input.limit){truncated=true;break;}
  const e=d.readSync();if(!e)break;visited++;
  if(!/^managed-council-[a-f0-9-]{36}\.json$/.test(e.name))continue;
  try{
   const path=join(root,e.name),j:unknown=read(path,8192);
   if(!isRecord(j)||j.schemaVersion!==1||typeof j.runId!=='string'||e.name!=='managed-council-'+j.runId+'.json'||!hex(j.caseHash)||!hex(j.configurationHash)||!Array.isArray(j.profiles)||j.profiles.length<1||j.profiles.length>4||j.profiles.some(x=>!label(x))||typeof j.deviceId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(j.deviceId)||!Array.isArray(j.ports)||j.ports.length!==j.profiles.length||j.ports.some(x=>!int(x,1024,65535))||!int(j.coordinatorPid,1,2147483647)||typeof j.createdAt!=='string'||!Number.isFinite(Date.parse(j.createdAt)))throw new Error('Invalid journal');
   if(j.servicePort!==undefined&&(!int(j.servicePort,1024,65535)||j.ports.includes(j.servicePort)))throw Error('Invalid service port');
   let terminal:Record<string,unknown>|undefined;
   try{
    const r:unknown=read(path+'.result',131072);
    if(!isRecord(r)||r.runId!==j.runId||r.caseHash!==j.caseHash||r.configurationHash!==j.configurationHash||r.ownedProcessesExited!==true||r.leaseStatus!=='released'||typeof r.status!=='string'||!['completed','partial','unconfirmed','cancelled','startup-unconfirmed','resource-denied','port-busy'].includes(r.status))throw new Error('Invalid terminal evidence');
    const report=isRecord(r.report)?r.report:undefined;
    terminal={status:r.status,scoring:r.scoring==='chair-exact-match-v1'?'chair-exact-match-v1':r.scoring==='not-scored'?'not-scored':'legacy-unverified',...(report&&int(report.completed,0,8)?{completed:report.completed,...(r.scoring==='chair-exact-match-v1'&&int(report.correct,0,report.completed)?{correct:report.correct}:{})}:{})};
   }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')invalid++;}
   let processHints:Record<string,unknown>[]=[];
   try{const eventPath=path+'.events';const lines=readBoundedRegularFile(eventPath,8192).text.trim().split('\n');if(lines.length>20)throw Error('Too many process hints');processHints=lines.map(line=>{const x:unknown=parseStrictJson(line);if(!isRecord(x)||(x.kind!=='server-start'&&x.kind!=='worker-start')||(x.pid!==null&&!int(x.pid,1,2147483647))||typeof x.at!=='string'||!Number.isFinite(Date.parse(x.at))||(x.kind==='server-start'&&!(j.profiles as unknown[]).includes(x.profileId)))throw Error('Invalid process hint');return {kind:x.kind,pid:x.pid,at:x.at,...(x.kind==='server-start'?{profileId:x.profileId}:{})};});}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')invalid++;}
   rows.push({runId:j.runId,caseHash:j.caseHash,configurationHash:j.configurationHash,profiles:j.profiles,deviceId:j.deviceId,leaseId:typeof j.leaseId==='string'&&/^[a-f0-9-]{36}$/.test(j.leaseId)?j.leaseId:null,ports:j.ports,...(j.servicePort===undefined?{}:{servicePort:j.servicePort}),coordinatorPid:j.coordinatorPid,createdAt:j.createdAt,processHints,recovery:terminal?'terminal-evidence':'manual-verification-required',...(terminal?{terminal}:{})});
  }catch{invalid++;}
 }}finally{d.closeSync();}
 return {schemaVersion:1,status:'completed',execution:false,visited,invalid,truncated,rows,limitations:['operator-owned-unverified-evidence','no-live-process-attestation','never-kill-recorded-pids','missing-terminal-requires-manual-verification']};
}

/** Apply the resident planner to explicit approved candidate launches, then execute the chosen council. */
export async function runQualifiedManagedCouncil(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
 if(!isRecord(input)||Object.keys(input).some(k=>!['comparison','candidates','roles','free','budget','reserve','cases','task','deadlineMs','allowLaunch'].includes(k))||input.allowLaunch!==true||!Array.isArray(input.candidates)||!input.candidates.length||input.candidates.length>16||!Array.isArray(input.roles)||input.roles.length<2||input.roles.length>4||((input.task===undefined)===(input.cases===undefined)))throw new Error('Invalid qualified council');
 const comparison=input.comparison,verified=rankRepeatedLocalProfiles(comparison);
 const launches=input.candidates.map(x=>{
  if(!isRecord(x))throw new Error('Invalid candidate');
  return parseManagedCouncil({launches:[x],experts:[{name:'review',profileId:x.profileId}],chair:x.profileId,...(input.task===undefined?{cases:input.cases}:{task:input.task}),deadlineMs:input.deadlineMs,allowLaunch:true}).launches[0];
 });
 const first=launches[0],ids=launches.map(l=>l.profileId);
 if(new Set(ids).size!==ids.length||new Set(launches.map(l=>l.port)).size!==ids.length||launches.some(l=>l.deviceId!==first.deviceId||l.leaseDir!==first.leaseDir||l.gpuIndex!==first.gpuIndex||JSON.stringify(l.reserve)!==JSON.stringify(first.reserve)))throw new Error('Candidates require shared device, reserve and distinct ports');
 for(const l of launches){const p=verified.results.find(x=>x.id===l.profileId);if(!p||l.gpuLayers!==p.gpuLayers||l.contextTokens!==p.contextTokens||l.kv!==p.kv||l.cpuMoe||l.cpuMoeLayers!==undefined||basename(l.modelFile).toLowerCase()!==p.model.toLowerCase()+'.gguf')throw new Error('Candidate differs from evidence');}
 if(!isRecord(input.reserve)||Object.keys(input.reserve).length!==2||input.reserve.ramMiB!==first.reserve.ramMiB||input.reserve.vramMiB!==first.reserve.vramMiB)throw new Error('Reserve differs from launch policy');
 const roles=input.roles.map(r=>{if(!isRecord(r)||!label(r.id))throw new Error('Invalid role');return r;});
 if(roles.filter(r=>r.id==='chair').length!==1)throw new Error('Exactly one chair required');
 const {planResidentProfiles}=await import('../domain/models/repeated-local-profiles.js');
 const plan=planResidentProfiles({comparison,roles,allocations:launches.map(l=>({profileId:l.profileId,need:l.need})),free:input.free,reserve:input.reserve,budget:input.budget});
 if(plan.status!=='planned'||!plan.assignments)return {schemaVersion:1,status:plan.status,execution:false,plan};
 const selected=plan.assignments.map(a=>({role:a.role,profileId:a.profile!.id}));
 const picked=input.candidates.filter(x=>isRecord(x)&&selected.some(a=>a.profileId===x.profileId));
 const receipt=await runManagedCouncil({launches:picked,experts:selected.filter(a=>a.role!=='chair').map(a=>({name:a.role,profileId:a.profileId})),chair:selected.find(a=>a.role==='chair')!.profileId,comparison,...(input.task===undefined?{cases:input.cases}:{task:input.task}),deadlineMs:input.deadlineMs,allowLaunch:true},options);
 return {schemaVersion:1,status:receipt.status,execution:receipt.execution,selected,receipt,limitations:['operator-declared-incremental-memory','fresh-admission-before-launch','no-unqualified-fallback','no-runtime-or-weight-attestation']};
}
