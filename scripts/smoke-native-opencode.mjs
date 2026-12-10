import {launchManagedServer,awaitManagedServerCleanup} from '../dist/infrastructure/managed-server-owner.js';
import {mkdtempSync,mkdirSync,writeFileSync,readdirSync,lstatSync,realpathSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';import {join,isAbsolute,dirname} from 'node:path';import {tmpdir} from 'node:os';import {randomBytes,createHash} from 'node:crypto';
import {readBoundedRegularFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseManagedBenchmark} from '../dist/infrastructure/managed-benchmark.js';
import {tryDeviceLease} from '../dist/infrastructure/device-lease.js';
import {sampleResourceFree} from '../dist/infrastructure/hardware.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
import {createLaunchJournal} from '../dist/infrastructure/managed-launch-journal.js';
// Explicit operator-only smoke. No credentials or global configuration inherited.
const [exe,manifest,...flags]=process.argv.slice(2);
const execute=flags.length===1&&flags[0]==='--execute';
const multi=flags.length===3&&flags[0]==='--router-manifest'&&flags[2]==='--multi-tool';
const routerFile=(flags.length===2||multi)&&flags[0]==='--router-manifest'?flags[1]:undefined;
if(!exe||!manifest||!isAbsolute(exe)||!isAbsolute(manifest)||flags.length&&!execute&&!routerFile||routerFile&&!isAbsolute(routerFile)||!lstatSync(exe).isFile())throw Error('Usage: node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest> [--execute | --router-manifest <absolute-router-manifest> [--multi-tool]]');
const dir=mkdtempSync(join(tmpdir(),'consilium-native-smoke-'));console.log('EVIDENCE_DIR='+dir);
const config=join(dir,'config'),data=join(dir,'data'),home=join(dir,'home'),cache=join(dir,'cache'),state=join(dir,'state'),plugin=join(dir,'.opencode','plugins','consilium');
for(const p of [home,config,data,cache,state,plugin])mkdirSync(p,{recursive:true});
writeFileSync(join(plugin,'index.js'),'export { default } from '+JSON.stringify(new URL('../dist/plugin.js',import.meta.url).href)+';\n');
writeFileSync(join(plugin,'package.json'),JSON.stringify({name:'consilium-local-smoke',type:'module',exports:{'./server':'./index.js'}}));
const {parseManagedDeliberation}=await import('../dist/application/managed-deliberation.js');
const manifestBody=JSON.parse(readBoundedRegularFile(manifest,128*1024).text);
if(Object.keys(manifestBody).length!==1)throw Error('Expected only managedDeliberation');
const plan=parseManagedDeliberation(manifestBody.managedDeliberation);
if(plan.launches.length!==1||plan.experts.length!==1||plan.rounds!==1||plan.findings||plan.revisionRounds!==0||!plan.reuseResident||plan.chair!==plan.experts[0].profileId)throw Error('Smoke requires one profile, expert + chair, one resident round');
const lease=plan.launches[0].leaseDir;
const before=new Set(execute?readdirSync(lease):[]);
let calls=0,toolName=null,toolResult=null,toolIssued=false;
// The autonomous router is strictly dry-run for the managed tool. Separate
// real inference uses the same explicit device lease and a fixed loopback API.
let router,routerKey,routerKeyPath,routerPlan,routerLease,routerJournal,routerCleaned=true;
let modelToolCalls=0,modelTerminalCalls=0,routerDeadline=0;
const emitted=new Map(),received=new Map();let sequenceInvalid=false,terminalAfterPlan=false,hostCompleted=false;
let fixtureServer,hostOwner;
const proxyKey=randomBytes(32).toString('hex');
try{
 if(routerFile){
  routerPlan=parseManagedBenchmark(JSON.parse(readBoundedRegularFile(routerFile,128*1024).text));
  if(realpathSync(routerPlan.leaseDir)!==realpathSync(lease)||routerPlan.deviceId!==plan.launches[0].deviceId||routerPlan.port===plan.launches[0].port)throw Error('Router requires the same device lease and distinct port');
  const runtime=realpathSync(routerPlan.executable),weights=realpathSync(routerPlan.modelFile);
  if(!lstatSync(routerPlan.executable).isFile()||!lstatSync(routerPlan.modelFile).isFile())throw Error('Invalid router files');
  routerDeadline=Date.now()+routerPlan.deadlineMs;
  routerLease=tryDeviceLease(lease,routerPlan.deviceId);if(!routerLease)throw Error('Router lease busy');
  const free=await sampleResourceFree(routerPlan.need.vramMiB+routerPlan.reserve.vramMiB>0?routerPlan.gpuIndex:undefined);
  if(!free||free.ramMiB<routerPlan.need.ramMiB+routerPlan.reserve.ramMiB||free.vramMiB<routerPlan.need.vramMiB+routerPlan.reserve.vramMiB)throw Error('Router reserve denied');
  const probe=createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(routerPlan.port,'127.0.0.1',()=>probe.close(resolve));});
  routerKey=randomBytes(32).toString('hex');routerKeyPath=join(dir,'router-key');writeFileSync(routerKeyPath,routerKey+'\n',{mode:0o600,flag:'wx'});
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','home','userprofile','localappdata','appdata','ld_library_path'].includes(k.toLowerCase())));
  const p=routerPlan;
  routerJournal=createLaunchJournal(lease,{deviceId:p.deviceId,leaseId:routerLease.leaseId,profileId:p.profileId,port:p.port,configurationHash:createHash('sha256').update(JSON.stringify(p)).digest('hex'),ownershipMode:process.platform==='win32'?'windows-job':'posix-watchdog'});
  router=launchManagedServer(runtime,['-m',weights,'--alias','fixture','--host','127.0.0.1','--port',String(p.port),'--ctx-size',String(p.contextTokens),'--parallel','1','--gpu-layers',String(p.gpuLayers),'--device',p.gpuLayers?'CUDA'+p.gpuIndex:'none','--fit','off','--cache-type-k',p.kv,'--cache-type-v',p.kv,'--flash-attn','on','--cache-ram','0','--jinja','--reasoning','off','--no-ui','--no-ui-mcp-proxy','--api-key-file',routerKeyPath,...(p.cpuMoe?['--cpu-moe']:p.cpuMoeLayers===undefined?[]:['--n-cpu-moe',String(p.cpuMoeLayers)])],dirname(runtime),env);
  router.child.on('error',()=>{});routerJournal.started(router.child.pid??null);
  const until=Math.min(routerDeadline,Date.now()+p.startupMs);let ready=false;
  while(Date.now()<until&&!router.closed){
   try{const r=await fetch('http://127.0.0.1:'+p.port+'/v1/models',{headers:{authorization:'Bearer '+routerKey},signal:AbortSignal.timeout(1000)});if(r.ok&&router.ready){const v=await r.json();if(v.data?.some(m=>m.id==='fixture')){ready=true;break;}}}catch{}
   await new Promise(r=>setTimeout(r,200));
  }
  if(!ready)throw Error('Router startup unconfirmed');
 }

const server=fixtureServer=createServer(async(req,res)=>{
 try{
 if(req.headers.authorization!=='Bearer '+proxyKey){res.writeHead(401);res.end();return;}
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
  if(calls>8||Date.now()>=routerDeadline){res.writeHead(429);res.end();return;}
  const free=await sampleResourceFree(routerPlan.reserve.vramMiB>0?routerPlan.gpuIndex:undefined);
  if(!free||free.ramMiB<routerPlan.reserve.ramMiB||free.vramMiB<routerPlan.reserve.vramMiB)throw Error('Router reserve unavailable');
  const upstream=await fetch('http://127.0.0.1:'+routerPlan.port+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+routerKey},body:JSON.stringify({...v,model:'fixture',temperature:0,max_tokens:512}),redirect:'error',signal:AbortSignal.timeout(Math.max(1,Math.min(routerPlan.requestTimeoutMs,60000,routerDeadline-Date.now())))});
  const chunks=[];let n=0;
  for await(const chunk of upstream.body??[]){n+=chunk.byteLength;if(n>2097152)throw Error('Router response exceeds bound');chunks.push(Buffer.from(chunk));}
  const body=Buffer.concat(chunks).toString('utf8');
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
  res.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')??'application/json'});res.end(body);return;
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
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const conf={update:'disable',model:'fixture/fixture',providers:{fixture:{name:routerPlan?'Local real router':'Local deterministic tool fixture',package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:proxyKey,timeout:60000},models:{fixture:{name:'Fixture',capabilities:{tools:true,input:['text'],output:['text']},limit:{context:routerPlan?.contextTokens??32768,output:routerPlan?512:4096}}}}},plugins:['./.opencode/plugins/consilium'],permissions:[{action:'*',resource:'*',effect:'deny'},{action:'consilium*',resource:'*',effect:'allow'},{action:'managed',resource:'*',effect:'allow'},{action:'managed_status',resource:'*',effect:'allow'}],policies:[{action:'provider.use',resource:'*',effect:'deny'},{action:'provider.use',resource:'fixture',effect:'allow'}]};
const file=join(dir,'opencode.json');writeFileSync(file,JSON.stringify(conf));writeFileSync(join(config,'opencode.json'),JSON.stringify({...conf,plugins:[]}));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','programfiles','programdata','comspec','pathext'].includes(k.toLowerCase())));
Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:config,LOCALAPPDATA:data,XDG_CONFIG_HOME:config,XDG_DATA_HOME:data,XDG_CACHE_HOME:cache,XDG_STATE_HOME:state,OPENCODE_CONFIG_DIR:config,OPENCODE_CONFIG:file,OPENCODE_CONFIG_CONTENT:JSON.stringify(conf),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_PASSWORD:randomBytes(32).toString('hex'),CONSILIUM_MANAGED_MANIFEST:manifest,CONSILIUM_MANAGED_ALLOW_EXECUTION:execute?'1':'0'});
const x=hostOwner=launchManagedServer(exe,['run','--standalone','--model','fixture/fixture','--agent','general','--format','json','--archived',multi?'First call managed_status with an empty object to inspect the local council. After receiving its result, call managed with task Compute 2 + 3 and execute false. Make two separate sequential tool calls; do not solve the math yourself. Report the plan status.':routerPlan?'Use the managed tool once to plan a council for task: Compute 2 + 3. Set execute to false. Do not solve directly; use the actual tool call. After the tool response, briefly report the status.':'Run the managed consilium tool for a local test.'],dir,env);x.child.on('error',()=>{});
let cleanup=false;
try{const deadline=Math.min(routerPlan?routerDeadline:Infinity,Date.now()+Math.min(630000,plan.deadlineMs+30000));while(!x.closed&&Date.now()<deadline&&(multi||!toolResult))await new Promise(r=>setTimeout(r,200));hostCompleted=x.closed&&x.child.exitCode===0;if(toolResult&&!multi)await new Promise(r=>setTimeout(r,800));}
finally{cleanup=await awaitManagedServerCleanup(x);server.closeAllConnections();await new Promise(r=>server.close(r))}
const logs=execute?readdirSync(lease).filter(f=>f.startsWith('managed-launch-')&&!before.has(f)):[];
let receipt;try{receipt=JSON.parse(toolResult)}catch{}
const evidence={calls,toolName,multiTool:multi,...(multi?{emitted: [...emitted.values()].map(x=>x.name),received:[...received.values()],sequenceInvalid,terminalAfterPlan,hostCompleted}:{}),autonomous:!!routerPlan,modelToolCalls,modelTerminalCalls,toolResultPresent:!!toolResult,resultStatus:receipt?.status,execution:receipt?.execution,receipts:receipt?.receipts?.length,serverLaunches:receipt?.serverLaunches,journals:logs,cleanup,ownerReady:x.ready,wrapperExit:x.child.exitCode};
writeFileSync(join(dir,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
if(multi&&(sequenceInvalid||!terminalAfterPlan||!hostCompleted||emitted.size!==2||received.size!==2||![...received.values()].includes('plan')))process.exitCode=1;
if(routerPlan&&(!modelToolCalls||!modelTerminalCalls))process.exitCode=1;
if(!cleanup||receipt?.status!==(execute?'completed':'planned')||receipt?.execution!==execute||(execute&&(logs.length!==1||receipt.serverLaunches!==1||receipt.receipts?.length!==2||receipt.sessions?.[0]?.leaseStatus!=='released'||receipt.sessions?.[0]?.evidenceRecorded!==true)))process.exitCode=1;

}finally{
 if(hostOwner&&!hostOwner.closed&&!await awaitManagedServerCleanup(hostOwner))process.exitCode=1;
 if(fixtureServer?.listening){fixtureServer.closeAllConnections();await new Promise(r=>fixtureServer.close(r));}
 if(routerLease){
  routerCleaned=router?await awaitManagedServerCleanup(router):true;
  const portClosed=router?await confirmLoopbackClosed(routerPlan.port):true;
  const released=routerCleaned&&portClosed&&routerLease.release();
  let recorded=!routerJournal;try{if(routerJournal){routerJournal.terminal(routerCleaned,released?'released':'retained');recorded=true;}}catch{}
  const evidence={routerCleanup:routerCleaned,portClosed,leaseReleased:released,evidenceRecorded:recorded,runId:routerJournal?.runId};
  writeFileSync(join(dir,'router-cleanup.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
  if(released&&routerKeyPath)rmSync(routerKeyPath,{force:true});
  if(!released||!recorded)process.exitCode=1;
 }
}
