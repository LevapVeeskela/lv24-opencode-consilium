import {launchManagedServer,awaitManagedServerCleanup} from '../dist/infrastructure/managed-server-owner.js';
import {mkdtempSync,mkdirSync,writeFileSync,readdirSync,lstatSync,realpathSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';import {join,dirname,basename} from 'node:path';import {tmpdir} from 'node:os';import {randomBytes,createHash} from 'node:crypto';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseManagedBenchmark} from '../dist/infrastructure/managed-benchmark.js';
import {inspectDeviceLease,tryDeviceLease} from '../dist/infrastructure/device-lease.js';
import {sampleResourceFree} from '../dist/infrastructure/hardware.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
import {createLaunchJournal,inspectLaunchRecovery} from '../dist/infrastructure/managed-launch-journal.js';
import {fileURLToPath} from 'node:url';
import {createNativeQualification,nativeCase,nativePrompt,nativeSuiteSha256,LIVE_TOOL_NAMES,parseNativeSmokeArgs,parseQualificationJson} from './native-qualification.mjs';
// Explicit operator-only smoke. No credentials or global configuration inherited.
const started=performance.now();
const {exe,manifest,routerFile,execute,multi,live,caseId}=parseNativeSmokeArgs(process.argv.slice(2));
const selectedCase=nativeCase(caseId);
const evidenceDir=mkdtempSync(join(tmpdir(),'consilium-native-smoke-'));
console.log('EVIDENCE_DIR='+evidenceDir);
// Live evidence contains metrics and states only. Host config and transcripts
// are private scratch, along with both independently generated router keys.
const dir=live?mkdtempSync(join(tmpdir(),'consilium-native-private-')):evidenceDir;
const config=join(dir,'config'),data=join(dir,'data'),home=join(dir,'home'),cache=join(dir,'cache'),state=join(dir,'state'),plugin=join(dir,'.opencode','plugins','consilium');
const {parseManagedDeliberation}=await import('../dist/application/managed-deliberation.js');
const HANDOFF_CLEANUP_MS=11000;
const startupPollMs=200;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const evidence=(filename,value)=>{
  writeFileSync(join(evidenceDir,filename),JSON.stringify(value,null,2));
  console.log(JSON.stringify(value));
};
let plan,lease,routerPlan,routerDeadline=Infinity,before,routerRun;
let gate,deadlineTimer,councilLaunchId,hostCleanup=false,councilPortClosed=false,routerPortClosed=false,deviceLeaseMissing=false;
const routerRuns=[],pendingRequests=new Set(),liveController=new AbortController();
let liveReplies=0;
let calls=0,toolName=null,toolResult=null,toolIssued=false;
let modelToolCalls=0,modelTerminalCalls=0;
const emitted=new Map(),received=new Map();let sequenceInvalid=false,terminalAfterPlan=false,hostCompleted=false;
let fixtureServer,hostOwner;
let liveStage='manifest-validation',scratchRemoved=false;
const proxyKey=randomBytes(32).toString('hex');
const envSubset=(names)=>Object.fromEntries(Object.entries(process.env).filter(([k])=>names.includes(k.toLowerCase())));
const remaining=()=>Math.floor(routerDeadline-performance.now());
function checkDeadline(minimum=1){
  if(remaining()<minimum||liveController.signal.aborted)throw Error('Insufficient smoke deadline');
}
function verifyLaunch(runId,profileId,deviceId,port){
  const report=inspectLaunchRecovery({leaseDir:lease,runId});
  return report.status==='completed'&&report.journalState==='terminal'&&report.profileId===profileId&&
    report.deviceId===deviceId&&report.port===port&&report.terminal?.exited===true&&
    report.terminal?.leaseStatus==='released'&&report.correlation==='missing';
}
const newJournals=()=>readdirSync(lease).filter(name=>name.startsWith('managed-launch-')&&!before.has(name)).sort();
const journalFilename=runId=>'managed-launch-'+runId+'.jsonl';
const journalSetMatches=(...ids)=>JSON.stringify(newJournals())===JSON.stringify(ids.map(journalFilename).sort());
async function boundedBody(body,limit){
  const chunks=[];
  let bytes=0;
  for await(const chunk of body??[]){
    const buffer=Buffer.from(chunk);
    bytes+=buffer.length;
    if(bytes>limit)throw Error('Provider body exceeds bound');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks,bytes);
}
async function routerOperation(timeoutMs,operation){
  checkDeadline();
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const timer=setTimeout(cancel,Math.min(timeoutMs,remaining()));
  liveController.signal.addEventListener('abort',cancel,{once:true});
  try{return await operation(controller.signal);}
  finally{clearTimeout(timer);liveController.signal.removeEventListener('abort',cancel);}
}
async function startRouter(){
  checkDeadline();
  const p=routerPlan;
  if(routerRun)throw Error('Router already owned');
  const runtime=realpathSync(p.executable),weights=realpathSync(p.modelFile);
  if(!lstatSync(p.executable).isFile()||!lstatSync(p.modelFile).isFile()||
      !/^llama-server(?:\.exe)?$/i.test(basename(runtime)))throw Error('Invalid router files');
  const deviceLease=tryDeviceLease(lease,p.deviceId);
  if(!deviceLease)throw Error('Router lease busy');
  const run=routerRun={deviceLease};
  routerRuns.push(run);
  const free=await sampleResourceFree(p.need.vramMiB+p.reserve.vramMiB>0?p.gpuIndex:undefined);
  if(!free||free.ramMiB<p.need.ramMiB+p.reserve.ramMiB||free.vramMiB<p.need.vramMiB+p.reserve.vramMiB)throw Error('Router reserve denied');
  const probe=createServer();
  await new Promise((resolve,reject)=>{
    probe.once('error',reject);
    probe.listen({port:p.port,host:'127.0.0.1',exclusive:true},()=>probe.close(error=>error?reject(error):resolve()));
  });
  checkDeadline();
  run.key=randomBytes(32).toString('hex');
  run.keyPath=join(dir,'router-key-'+routerRuns.length);
  writeFileSync(run.keyPath,run.key+'\n',{mode:0o600,flag:'wx'});
  const env=envSubset(['path','systemroot','windir','temp','tmp','systemdrive','ld_library_path',...(!live?['home','userprofile','localappdata','appdata']:[])]);
  if(live)Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:config,LOCALAPPDATA:data});
  run.journal=createLaunchJournal(lease,{deviceId:p.deviceId,leaseId:deviceLease.leaseId,profileId:p.profileId,port:p.port,configurationHash:createHash('sha256').update(JSON.stringify(p)).digest('hex'),ownershipMode:process.platform==='win32'?'windows-job':'posix-watchdog'});
  run.owner=launchManagedServer(runtime,['-m',weights,'--alias','fixture','--host','127.0.0.1','--port',String(p.port),'--ctx-size',String(p.contextTokens),'--parallel','1','--gpu-layers',String(p.gpuLayers),'--device',p.gpuLayers?'CUDA'+p.gpuIndex:'none','--fit','off','--cache-type-k',p.kv,'--cache-type-v',p.kv,'--flash-attn','on','--cache-ram','0','--jinja','--reasoning','off','--no-ui','--no-ui-mcp-proxy','--api-key-file',run.keyPath,...(p.cpuMoe?['--cpu-moe']:p.cpuMoeLayers===undefined?[]:['--n-cpu-moe',String(p.cpuMoeLayers)])],dirname(runtime),env);
  let launchFailed=false;
  run.owner.child.once('error',()=>{launchFailed=true;});
  run.journal.started(run.owner.child.pid??null);
  const until=Math.min(routerDeadline,performance.now()+p.startupMs);
  while(performance.now()<until&&!run.owner.closed&&!launchFailed&&!liveController.signal.aborted){
    try{
      const available=await routerOperation(Math.min(1000,Math.max(1,until-performance.now())),async signal=>{
        const response=await fetch('http://127.0.0.1:'+p.port+'/v1/models',{headers:{authorization:'Bearer '+run.key},signal,redirect:'error'});
        if(!response.ok){await response.body?.cancel();return false;}
        const value=JSON.parse((await boundedBody(response.body,65536)).toString('utf8'));
        return value.data?.some(model=>model.id==='fixture');
      });
      if(available&&run.owner.ready&&!run.owner.closed){checkDeadline();run.ready=true;return;}
    }catch{}
    await sleep(Math.min(startupPollMs,Math.max(1,until-performance.now())));
  }
  throw Error('Router startup unconfirmed');
}
async function stopRouter(run){
  return run.cleanup??=(async()=>{
    const ownerExited=run.owner?await awaitManagedServerCleanup(run.owner):true;
    const portClosed=run.owner?await confirmLoopbackClosed(routerPlan.port):true;
    const released=ownerExited&&portClosed&&run.deviceLease.release();
    let recorded=!run.journal;
    if(run.journal){
      try{run.journal.terminal(ownerExited,released?'released':'retained');recorded=true;}catch{}
    }
    if(released&&run.keyPath)rmSync(run.keyPath,{force:true});
    if(routerRun===run)routerRun=undefined;
    run.terminal={routerCleanup:ownerExited,portClosed,leaseReleased:released,evidenceRecorded:recorded,runId:run.journal?.runId,...(live?{ownerReady:!!run.ready}:{})};
    if(live&&run.journal&&recorded){
      run.terminal.evidenceRecorded=verifyLaunch(run.journal.runId,routerPlan.profileId,routerPlan.deviceId,routerPlan.port);
    }
    return run.terminal;
  })();
}
async function queryRouter(request){
  const p=routerPlan,run=routerRun;
  if(!run?.ready||!run.owner.ready||run.owner.closed)throw Error('Router owner unavailable');
  checkDeadline();
  const free=await sampleResourceFree(p.reserve.vramMiB>0?p.gpuIndex:undefined);
  if(!free||free.ramMiB<p.reserve.ramMiB||free.vramMiB<p.reserve.vramMiB||run.owner.closed)throw Error('Router reserve unavailable');
  const selected=live?{messages:request.messages,tools:request.tools,stream:request.stream===true}:request;
  const bodyInput=JSON.stringify({...selected,model:'fixture',temperature:0,max_tokens:512});
  return routerOperation(Math.min(p.requestTimeoutMs,60000),async signal=>{
    const upstream=await fetch('http://127.0.0.1:'+p.port+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+run.key},body:bodyInput,redirect:'error',signal});
    const body=await boundedBody(upstream.body,2097152);
    if(live&&(!upstream.ok||run.owner.closed))throw Error('Router inference unconfirmed');
    return {status:upstream.status,contentType:upstream.headers.get('content-type')??'application/json',body};
  });
}
async function liveRequest(req,res){
  try{
    const transaction=gate.begin();
    if(req.method!=='POST'||req.url!=='/v1/chat/completions')throw Error('Unknown provider route');
    res.once('close',()=>{if(!res.writableEnded)gate.fail('host-disconnected');});
    const source=await boundedBody(req,1048576);
    const reply=await transaction.complete(parseQualificationJson(new TextDecoder('utf-8',{fatal:true}).decode(source)));
    checkDeadline();
    gate.assertHealthy();
    res.writeHead(reply.status,{'Content-Type':reply.contentType});
    res.end(reply.body);
    liveReplies++;
  }catch{
    gate.fail('host-provider-request');
    if(!res.headersSent)res.writeHead(400);
    res.end('qualification failed');
  }
}
async function closeProxy(server){
  if(!server?.listening)return;
  const closed=new Promise(resolve=>server.close(resolve));
  server.closeAllConnections();
  await closed;
}
try{
 if(!lstatSync(exe).isFile())throw Error('Invalid OpenCode executable');
 for(const p of [home,config,data,cache,state,plugin])mkdirSync(p,{recursive:true});
 writeFileSync(join(plugin,'index.js'),'export { default } from '+JSON.stringify(new URL('../dist/plugin.js',import.meta.url).href)+';\n');
 writeFileSync(join(plugin,'package.json'),JSON.stringify({name:'consilium-local-smoke',type:'module',exports:{'./server':'./index.js'}}));
 const manifestText=readBoundedRegularFile(manifest,128*1024).text;
 const manifestBody=JSON.parse(manifestText);
 if(Object.keys(manifestBody).length!==1)throw Error('Expected only managedDeliberation');
 plan=parseManagedDeliberation(manifestBody.managedDeliberation);
 if(plan.launches.length!==1||plan.experts.length!==1||plan.rounds!==1||plan.findings||plan.revisionRounds!==0||!plan.reuseResident||plan.chair!==plan.experts[0].profileId)throw Error('Smoke requires one profile, expert + chair, one resident round');
 const council=plan.launches[0];
 lease=council.leaseDir;
 const hostManifest=live?join(dir,'managed.json'):manifest;
 if(live)writeFileSync(hostManifest,manifestText,{mode:0o600,flag:'wx'});
 before=new Set(execute||live?readdirSync(lease):[]);
 if(routerFile){
   routerPlan=parseManagedBenchmark(JSON.parse(readBoundedRegularFile(routerFile,128*1024).text));
   if(realpathSync(routerPlan.leaseDir)!==realpathSync(lease)||routerPlan.deviceId!==council.deviceId||routerPlan.port===council.port||
      (live&&(!lstatSync(lease).isDirectory()||!lstatSync(routerPlan.leaseDir).isDirectory()||routerPlan.gpuIndex!==council.gpuIndex)))throw Error('Router requires the same device lease and distinct port');
   routerDeadline=(live?started:performance.now())+routerPlan.deadlineMs;
   if(live){
     checkDeadline(plan.deadlineMs+HANDOFF_CLEANUP_MS);
     gate=createNativeQualification({caseId:selectedCase.id,profileId:council.profileId,expertName:plan.experts[0].name,infer:queryRouter,
       async releaseRouter(){
         const first=routerRun;
         checkDeadline(plan.deadlineMs+HANDOFF_CLEANUP_MS);
         if(!first?.ready||first.owner.closed)throw Error('Original router owner unavailable');
         const terminal=await stopRouter(first);
         if(!terminal.routerCleanup||!terminal.portClosed||!terminal.leaseReleased||!terminal.evidenceRecorded||
             !journalSetMatches(terminal.runId))throw Error('Router handoff unconfirmed');
         checkDeadline(plan.deadlineMs+HANDOFF_CLEANUP_MS);
       },
       async verifyCouncil(runId){
         checkDeadline();
         const first=routerRuns[0].journal.runId;
         if(runId===first||!journalSetMatches(first,runId)||!verifyLaunch(runId,council.profileId,council.deviceId,council.port)||
             !await confirmLoopbackClosed(council.port))throw Error('Council handoff unconfirmed');
         councilLaunchId=runId;
         checkDeadline();
       },
       restartRouter:startRouter,
     });
     deadlineTimer=setTimeout(()=>{gate.fail('shared-deadline');liveController.abort();},remaining());
   }
   liveStage='router-startup';
   await startRouter();
 }

const server=fixtureServer=createServer(async(req,res)=>{
 if(req.headers.authorization!=='Bearer '+proxyKey){res.writeHead(401);res.end();return;}
 if(live){
  const pending=liveRequest(req,res);
  pendingRequests.add(pending);
  void pending.finally(()=>pendingRequests.delete(pending));
  return;
 }
 try{
 if(req.method!=='POST'||!req.url.endsWith('/chat/completions')){res.writeHead(404);res.end();return}
 let raw='';for await(const b of req){raw+=b;if(raw.length>1024*1024)throw Error('oversize')}
 const v=JSON.parse(raw);calls++;
 const tools=(v.tools??[]).map(t=>t.function?.name??t.name).filter(Boolean);
 const result=(v.messages??[]).findLast(m=>m.role==='tool');
 if(result&&!multi)toolResult=String(typeof result.content==='string'?result.content:JSON.stringify(result.content));
 const match=tools.find(n=>/^(?:consilium[_ .-])?managed$/i.test(n));
 const statusName=tools.find(n=>/^(?:consilium[_ .-])?managed_status$/i.test(n));
 if(multi){
  for(const m of v.messages??[]){
   if(m.role!=='tool'||received.has(m.tool_call_id))continue;
   const call=emitted.get(m.tool_call_id);
   let r;try{r=JSON.parse(typeof m.content==='string'?m.content:JSON.stringify(m.content));}catch{}
   if(!call||!r||r.execution!==false){sequenceInvalid=true;continue;}
   if(call.name===statusName&&r.status==='completed'&&r.advisory===true&&r.network===false&&r.leaseState==='present')received.set(m.tool_call_id,'status');
   else if(call.name===match&&r.status==='planned'&&[...received.values()].includes('status')){received.set(m.tool_call_id,'plan');toolResult=JSON.stringify(r);}
   else sequenceInvalid=true;
  }
 }

 console.log(JSON.stringify({call:calls,tool:match??null,toolResult:!!result,stream:v.stream,tools:tools.filter(n=>/consilium|managed/i.test(n))}));
 if(routerPlan){
  if(calls>8||remaining()<1){res.writeHead(429);res.end();return;}
  const upstream=await queryRouter(v);
  const body=upstream.body.toString('utf8');
  // Count structured tool deltas and terminal tool-call finishes, not arbitrary text.
  const pending=new Map();let terminalTool=false,terminalStop=false;
  for(const line of body.split(/\r?\n/)){
   if(!line.startsWith('data: ')||line==='data: [DONE]')continue;
   try{const j=JSON.parse(line.slice(6));for(const choice of j.choices??[]){
    for(const t of choice.delta?.tool_calls??[]){
     if(t.function?.name===match)modelToolCalls++;
     const key=choice.index+':'+t.index,old=pending.get(key)??{id:'',name:'',args:''};
     old.id+=t.id??'';old.name+=t.function?.name??'';old.args+=t.function?.arguments??'';pending.set(key,old);
    }
    if(choice.finish_reason==='tool_calls'){modelTerminalCalls++;terminalTool=true;}
    if(choice.finish_reason==='stop')terminalStop=true;
   }}catch{if(multi)sequenceInvalid=true;}
  }
  if(multi&&terminalStop&&pending.size===0&&[...received.values()].includes('plan'))terminalAfterPlan=true;
  if(multi&&pending.size){
   if(!terminalTool||pending.size!==1)sequenceInvalid=true;
   for(const c of pending.values()){
    let args;try{args=JSON.parse(c.args);}catch{}
    const status=c.name===statusName,planCall=c.name===match;
    if(!c.id||emitted.has(c.id)||!args||typeof args!=='object'||Array.isArray(args)||status&&Object.keys(args).length||planCall&&(Object.keys(args).some(k=>!['task','execute'].includes(k))||args.execute!==false||typeof args.task!=='string'||!args.task.trim())||!status&&!planCall||status&&emitted.size!==0||planCall&&(![...received.values()].includes('status')||emitted.size!==1))sequenceInvalid=true;
    emitted.set(c.id,c);
   }
  }
  if(modelToolCalls&&modelTerminalCalls){toolIssued=true;toolName=match??toolName;}
  res.writeHead(upstream.status,{'Content-Type':upstream.contentType});res.end(body);return;
 }
 const select=match&&!toolIssued&&!result;
 if(select){toolIssued=true;toolName=match}
 const action={id:'call_w27_native',type:'function',function:{name:match,arguments:JSON.stringify({task:'Return the result of 2 + 3. Be concise.',execute})}};
 const base={id:'chatcmpl-w27-'+calls,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'fixture'};
 const emit=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+'\n\n');
 if(v.stream){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});emit({role:'assistant'});if(select){emit({tool_calls:[{index:0,...action}]});emit({},'tool_calls')}else{emit({content:'W27_SMOKE_DONE'});emit({},'stop')}res.end('data: [DONE]\n\n');}
 else {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:select?{role:'assistant',content:null,tool_calls:[action]}:{role:'assistant',content:'W27_SMOKE_DONE'},finish_reason:select?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));}
 }catch(e){res.writeHead(400);res.end('fixture error');console.log('FIXTURE_ERROR '+e.name)}
});
liveStage='native-host-startup';
await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',resolve);
});
const port=server.address().port;
const permissions=[{action:'*',resource:'*',effect:'deny'},...(live?LIVE_TOOL_NAMES:['consilium*','managed','managed_status']).map(action=>({action,resource:'*',effect:'allow'}))];
const conf={update:'disable',model:'fixture/fixture',providers:{fixture:{name:routerPlan?'Local real router':'Local deterministic tool fixture',package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:proxyKey,timeout:live?Math.min(600000,Math.max(1000,remaining())):60000},models:{fixture:{name:'Fixture',capabilities:{tools:true,input:['text'],output:['text']},limit:{context:routerPlan?.contextTokens??32768,output:routerPlan?512:4096}}}}},plugins:['./.opencode/plugins/consilium'],permissions,policies:[{action:'provider.use',resource:'*',effect:'deny'},{action:'provider.use',resource:'fixture',effect:'allow'}]};
const file=join(dir,'opencode.json');writeFileSync(file,JSON.stringify(conf));writeFileSync(join(config,'opencode.json'),JSON.stringify({...conf,plugins:[]}));
const env=envSubset(['path','systemroot','windir','temp','tmp','systemdrive','programfiles','programdata','comspec','pathext']);
Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:config,LOCALAPPDATA:data,XDG_CONFIG_HOME:config,XDG_DATA_HOME:data,XDG_CACHE_HOME:cache,XDG_STATE_HOME:state,OPENCODE_CONFIG_DIR:config,OPENCODE_CONFIG:file,OPENCODE_CONFIG_CONTENT:JSON.stringify(conf),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_PASSWORD:randomBytes(32).toString('hex'),CONSILIUM_MANAGED_MANIFEST:hostManifest,CONSILIUM_MANAGED_ALLOW_EXECUTION:execute||live?'1':'0'});
const prompt=live?nativePrompt(selectedCase.id):multi?'First call managed_status with an empty object to inspect the local council. After receiving its result, call managed with task Compute 2 + 3 and execute false. Make two separate sequential tool calls; do not solve the math yourself. Report the plan status.':routerPlan?'Use the managed tool once to plan a council for task: Compute 2 + 3. Set execute to false. Do not solve directly; use the actual tool call. After the tool response, briefly report the status.':'Run the managed consilium tool for a local test.';
const hostArgs=['run','--standalone','--model','fixture/fixture','--agent','general','--format','json','--archived',...(live?['--title','Consilium native qualification']:[]),prompt];
const hostMarker=join(dir,'native-exit');
if(live)checkDeadline();
const posixMarker=live&&process.platform!=='win32';
const x=hostOwner=posixMarker
  ?launchManagedServer(process.execPath,[fileURLToPath(new URL('./native-qualification.mjs',import.meta.url)),hostMarker,exe,...hostArgs],dir,env)
  :launchManagedServer(exe,hostArgs,dir,env);
x.child.on('error',()=>{});
liveStage='native-host-workflow';
if(live){
  while(!x.closed&&!liveController.signal.aborted)await sleep(Math.min(100,Math.max(1,remaining())));
  if(x.closed&&x.ready&&!liveController.signal.aborted){
    if(posixMarker){
      try{hostCompleted=readBoundedRegularFile(hostMarker,32).text==='completed\n';}catch{}
    }else hostCompleted=x.child.exitCode===0&&x.child.signalCode===null;
  }
  if(!hostCompleted)gate.fail('native-host-exit');
  if(!gate.snapshot().terminalStop)gate.fail('missing-final-stop');
}else {
  const deadline=Math.min(routerDeadline,performance.now()+Math.min(630000,plan.deadlineMs+30000));
  while(!x.closed&&performance.now()<deadline&&(multi||!toolResult))await sleep(200);
  hostCompleted=x.closed&&x.child.exitCode===0;
  if(toolResult&&!multi)await sleep(800);
  hostCleanup=await awaitManagedServerCleanup(x);
  await closeProxy(server);
  const logs=execute?newJournals():[];
  let receipt;try{receipt=JSON.parse(toolResult)}catch{}
  evidence('evidence.json',{calls,toolName,multiTool:multi,...(multi?{emitted: [...emitted.values()].map(x=>x.name),received:[...received.values()],sequenceInvalid,terminalAfterPlan,hostCompleted}:{}),autonomous:!!routerPlan,...(routerPlan?{qualification:'dry-plan'}:{}),modelToolCalls,modelTerminalCalls,toolResultPresent:!!toolResult,resultStatus:receipt?.status,execution:receipt?.execution,receipts:receipt?.receipts?.length,serverLaunches:receipt?.serverLaunches,journals:logs,cleanup:hostCleanup,ownerReady:x.ready,wrapperExit:x.child.exitCode});
  if(multi&&(sequenceInvalid||!terminalAfterPlan||!hostCompleted||emitted.size!==2||received.size!==2||![...received.values()].includes('plan')))process.exitCode=1;
  if(routerPlan&&(!modelToolCalls||!modelTerminalCalls))process.exitCode=1;
  if(!hostCleanup||receipt?.status!==(execute?'completed':'planned')||receipt?.execution!==execute||(execute&&(logs.length!==1||receipt.serverLaunches!==1||receipt.receipts?.length!==2||receipt.sessions?.[0]?.leaseStatus!=='released'||receipt.sessions?.[0]?.evidenceRecorded!==true)))process.exitCode=1;
}
}catch(error){
 if(!live)throw error;
 gate?.fail(liveStage);
 process.exitCode=1;
}finally{
 if(live){
   clearTimeout(deadlineTimer);
   liveController.abort();
   await closeProxy(fixtureServer);
   const cleanupHost=hostOwner?awaitManagedServerCleanup(hostOwner):Promise.resolve(true);
   await Promise.allSettled(pendingRequests);
   const teardown=await Promise.allSettled([cleanupHost,...routerRuns.map(stopRouter)]);
   hostCleanup=teardown[0].status==='fulfilled'&&teardown[0].value;
   const routers=routerRuns.map(run=>run.terminal);
   const routersClean=teardown.slice(1).every(result=>result.status==='fulfilled'&&result.value.routerCleanup&&result.value.portClosed&&result.value.leaseReleased&&result.value.evidenceRecorded);
   const state=gate?.snapshot();
   let journalsMatch=false,rejectedCouncilJournalCorrelation=false;
   if(routerPlan&&plan&&lease){
     try{
       const council=plan.launches[0];
       [councilPortClosed,routerPortClosed]=await Promise.all([confirmLoopbackClosed(council.port),confirmLoopbackClosed(routerPlan.port)]);
       deviceLeaseMissing=inspectDeviceLease(lease,council.deviceId).status==='missing';
       journalsMatch=!!councilLaunchId&&routers.length===2&&routers.every(run=>run?.runId)&&
         new Set([routers[0].runId,councilLaunchId,routers[1].runId]).size===3&&
         journalSetMatches(routers[0].runId,councilLaunchId,routers[1].runId);
       const observed=state?.observedCouncilLaunchId,first=routers[0]?.runId;
       // A rejected answer must never authorize router readmission. Verify
       // its terminal launch separately, without promoting the run to PASS.
       if(state?.failureDetail==='invalid-council-result'&&state.councilChecks?.answerCorrect===false&&
          routers.length===1&&routersClean&&councilPortClosed&&routerPortClosed&&deviceLeaseMissing&&
          observed&&first&&observed!==first&&journalSetMatches(first,observed))
         rejectedCouncilJournalCorrelation=verifyLaunch(observed,council.profileId,council.deviceId,council.port);
     }catch{}
   }
   // Scratch can be removed once the native host and router owners are reaped.
   if(hostCleanup&&routersClean){try{rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});scratchRemoved=true;}catch{}}
   const passed=!process.exitCode&&!state?.failure&&state?.requests===3&&liveReplies===3&&state.terminalStop&&hostCompleted&&
     hostCleanup&&routersClean&&councilPortClosed&&routerPortClosed&&deviceLeaseMissing&&journalsMatch&&scratchRemoved;
   if(!passed)process.exitCode=1;
   evidence('evidence.json',{qualification:passed?'autonomous-live-pass':'autonomous-live-failure',
     caseId:selectedCase.id,taskHash:selectedCase.taskHash,caseSuiteSha256:nativeSuiteSha256(selectedCase.id),...state,...(!state?.failure&&!passed?{failure:gate?'final-cleanup':liveStage}:{}),
     providerSource:'local-router',liveReplies,statusForwarded:liveReplies>=1,executionForwarded:liveReplies>=2,
     hostCompleted,hostCleanup,routers,councilLaunchId,councilPortClosed,routerPortClosed,deviceLeaseMissing,journalsMatch,rejectedCouncilJournalCorrelation,scratchRemoved,
     ...(councilLaunchId?{councilServerLaunches:1,councilPhasesCompleted:2}:{})});
 }else{
   if(hostOwner&&!hostOwner.closed&&!await awaitManagedServerCleanup(hostOwner))process.exitCode=1;
   await closeProxy(fixtureServer);
   if(routerRun){
     const cleanup=await stopRouter(routerRun);
     evidence('router-cleanup.json',cleanup);
     if(!cleanup.leaseReleased||!cleanup.evidenceRecorded)process.exitCode=1;
   }
 }
}
