import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,existsSync,mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {createServer,createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {inspectLaunchRecovery} from '../dist/infrastructure/managed-launch-journal.js';
import {inspectDeviceLease} from '../dist/infrastructure/device-lease.js';
import {createNativeQualification,LIVE_TASK} from '../scripts/native-qualification.mjs';

const host='127.0.0.1';
async function port(){
 const s=createServer().listen(0,host);await once(s,'listening');
 const p=s.address().port;await new Promise(r=>s.close(r));return p;
}
async function closed(p){
 const s=createConnection({host,port:p});
 try{await once(s,'connect');return false;}catch(e){if(e.code==='ECONNREFUSED')return true;throw e;}finally{s.destroy();}
}
// Never runs an actual model binary or touches a physical GPU. The private
// copy changes only the OS owner's executable selection to a Node HTTP fixture.
function fakeModel(){
 const fs=require('node:fs'),http=require('node:http');
 const get=k=>process.argv[process.argv.indexOf(k)+1],model=get('--alias');
 const key=fs.readFileSync(get('--api-key-file'),'utf8').trim();
 if(get('--gpu-layers')!=='0'||get('--device')!=='none')process.exit(21);
 const log=process.argv[2];fs.appendFileSync(log,'launch\n');
 const frame=v=>'data: '+JSON.stringify({model,...v})+'\n\n';
 http.createServer((req,res)=>{
  if(req.headers.authorization!=='Bearer '+key){res.writeHead(401);res.end();return;}
  if(req.method==='GET'&&req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:model}]}));return;}
  if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404);res.end();return;}
  let body='';req.on('data',b=>body+=b);req.on('end',()=>{
   const q=JSON.parse(body);
   if(q.model!==model){res.writeHead(400);res.end();return;}
   fs.appendFileSync(log,'request\n');
   res.writeHead(200,{'content-type':'text/event-stream'});
   res.end(frame({choices:[{index:0,delta:{role:'assistant',content:'5'},finish_reason:null}]})+
    frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+
    frame({choices:[],usage:{prompt_tokens:7,completion_tokens:1}})+'data: [DONE]\n\n');
  });
 }).listen(Number(get('--port')),'127.0.0.1');
}
async function fixture(t){
 const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'consilium-w31-cpu-'))),root=join(dir,'dist');
 t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
 cpSync(new URL('../dist/',import.meta.url),root,{recursive:true,filter:p=>!p.endsWith('.map')&&!p.endsWith('.ts')});
 writeFileSync(join(root,'package.json'),'{"type":"module"}');
 const owner=join(root,'infrastructure','managed-server-owner.js'),fake=join(dir,'fake.cjs'),log=join(dir,'calls');
 renameSync(owner,owner+'.mjs');writeFileSync(fake,'('+fakeModel+')()');
 writeFileSync(owner,"import * as real from './managed-server-owner.js.mjs';export * from './managed-server-owner.js.mjs';export function launchManagedServer(exe,args,cwd,env){if(exe!=="+JSON.stringify(join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'))+")throw Error('Non-fixture executable');return real.launchManagedServer(process.execPath,["+JSON.stringify(fake)+","+JSON.stringify(log)+",...args],cwd,env);}");
 const executable=join(dir,process.platform==='win32'?'llama-server.exe':'llama-server'),modelFile=join(dir,'fixture.gguf');
 writeFileSync(executable,'inert fixture placeholder');
 const header=Buffer.alloc(24);header.write('GGUF');header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(1n,16);writeFileSync(modelFile,header);
 const launch={executable,modelFile,profileId:'fixture',port:await port(),gpuIndex:0,gpuLayers:0,contextTokens:4096,kv:'f16',cpuMoe:false,leaseDir:dir,deviceId:'cpu-fixture',need:{ramMiB:1,vramMiB:0},reserve:{ramMiB:0,vramMiB:0},startupMs:90000,requestTimeoutMs:10000,allowLaunch:true};
 const manifest=join(dir,'manifest.json');
 writeFileSync(manifest,JSON.stringify({managedDeliberation:{launches:[launch],experts:[{name:'review',profileId:'fixture'}],chair:'fixture',task:'Template',rounds:1,findings:false,revisionRounds:0,deadlineMs:120000,perPhaseDeadlineMs:100000,maxOutputTokens:128,reuseResident:true,answerFormat:'task',allowLaunch:true}}));
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','userprofile','home'].includes(k.toLowerCase())));
 Object.assign(env,{CONSILIUM_MANAGED_MANIFEST:manifest,CONSILIUM_MANAGED_ALLOW_EXECUTION:'1'});
 const counters=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n'):[];
 return {dir,root,launch,manifest,env,counters};
}
function peer(t,root,env){
 const c=spawn(process.execPath,[join(root,'interfaces','cli','main.js'),'mcp'],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});
 const exit=once(c,'close');let stderr='',next=0;const pending=new Map();
 c.stderr.on('data',b=>{if(stderr.length<8000)stderr+=b});
 createInterface({input:c.stdout}).on('line',line=>{
  const r=JSON.parse(line),entry=pending.get(r.id);
  if(entry){clearTimeout(entry.timer);pending.delete(r.id);entry.resolve(r);}
 });
 c.once('exit',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('MCP fixture exited: '+stderr.slice(-500)));}pending.clear();});
 t.after(async()=>{if(c.exitCode===null&&c.signalCode===null){c.stdin.end();const timer=setTimeout(()=>c.kill(),15000);try{await exit;}finally{clearTimeout(timer);}}});
 const call=(method,params)=>new Promise((resolve,reject)=>{
  const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP fixture request timed out'));},135000);
  pending.set(id,{resolve,reject,timer});c.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
 });
 const tool=async(name,args)=>{const r=await call('tools/call',{name,arguments:args});assert.ok(r.result,JSON.stringify(r));return {value:JSON.parse(r.result.content[0].text),isError:r.result.isError===true};};
 return {call,tool};
}
const fn=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
const response=(call,content)=>({contentType:'application/json',body:Buffer.from(JSON.stringify({choices:[{index:0,message:call?{role:'assistant',tool_calls:[call]}:{role:'assistant',content},finish_reason:call?'tool_calls':'stop'}]}))});
test('CPU-only native qualification gate drives real MCP subprocess and Native adapter with durable single dispatch',{timeout:180000},async t=>{
 const f=await fixture(t),mcp=peer(t,f.root,f.env),id=randomUUID(),events=[];
 await mcp.call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'cpu-fixture',version:'1'}});
 const statusName='consilium_managed_status',runName='consilium_managed',tools=[statusName,runName].map(name=>({type:'function',function:{name}}));
 const statusCall=fn('status-id',statusName,{}),runCall=fn('run-id',runName,{task:LIVE_TASK,execute:true});
 const {tryDeviceLease}=await import('../dist/infrastructure/device-lease.js');
 const lease=tryDeviceLease(f.dir,f.launch.deviceId);assert.ok(lease);t.after(()=>lease.release());
 let routerLease=lease;
 const outputs=[response(statusCall),response(runCall),response(null,'5')];
 const gate=createNativeQualification({profileId:'fixture',expertName:'review',async infer(){events.push('infer');return outputs.shift();},
  async releaseRouter(){events.push('release');assert.equal(routerLease.release(),true);assert.equal(inspectDeviceLease(f.dir,f.launch.deviceId).status,'missing');},
  async verifyCouncil(runId){events.push('verify');const r=inspectLaunchRecovery({leaseDir:f.dir,runId});assert.equal(r.journalState,'terminal');assert.deepEqual(r.terminal,{exited:true,leaseStatus:'released'});assert.equal(r.correlation,'missing');assert.equal(await closed(f.launch.port),true);},
  async restartRouter(){events.push('restart');routerLease=tryDeviceLease(f.dir,f.launch.deviceId);assert.ok(routerLease);t.after(()=>routerLease.release());}
 });
 const messages=[{role:'user',content:'Synthetic arithmetic fixture'}];
 const send=()=>gate.begin().complete({messages,tools});
 await send();const s=await mcp.tool('consilium_managed_status',{});
 assert.equal(s.value.leaseState,'present');assert.equal(s.value.execution,false);
 messages.push({role:'assistant',tool_calls:[statusCall]},{role:'tool',tool_call_id:statusCall.id,content:JSON.stringify(s.value)});
 await send();const r=await mcp.tool('consilium_managed_deliberation',JSON.parse(runCall.function.arguments));
 assert.equal(r.isError,false,JSON.stringify(r));assert.equal(r.value.status,'completed');assert.equal(r.value.answer,'5');assert.equal(r.value.operationRecorded,true);
 messages.push({role:'assistant',tool_calls:[runCall]},{role:'tool',tool_call_id:runCall.id,content:JSON.stringify(r.value)});
 await send();assert.equal(gate.snapshot().terminalStop,true);
 assert.deepEqual(events,['infer','infer','release','verify','restart','infer']);assert.equal(routerLease.release(),true);
 assert.deepEqual(f.counters(),['launch','request','request']);
 const replay=await mcp.tool('consilium_managed_deliberation',{task:LIVE_TASK,execute:true,operationId:id});
 assert.equal(replay.value.status,'replayed');assert.equal(replay.value.answer,undefined);
 const prev=[process.env.CONSILIUM_MANAGED_MANIFEST,process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION];
 process.env.CONSILIUM_MANAGED_MANIFEST=f.manifest;process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION='1';
 t.after(()=>['CONSILIUM_MANAGED_MANIFEST','CONSILIUM_MANAGED_ALLOW_EXECUTION'].forEach((k,i)=>{if(prev[i]===undefined)delete process.env[k];else process.env[k]=prev[i];}));
 const {registerConsilium}=await import(pathToFileURL(join(f.root,'plugin.js')).href),registered=[];
 await registerConsilium({tool:{transform:async fn=>fn({add:tool=>registered.push(tool)})}});
 const native=registered.find(t=>t.name==='managed');assert.ok(native);
 const nativeReplay=JSON.parse((await native.execute({task:LIVE_TASK,execute:true},{})).content[0].text);
 assert.equal(nativeReplay.status,'replayed');assert.equal(nativeReplay.answer,undefined);
 await assert.rejects(native.execute({task:'Changed',execute:true,operationId:id},{}),/operation-conflict/);
 const terminal=join(f.dir,readdirSync(f.dir).find(n=>n.endsWith('.terminal.json')));
 writeFileSync(terminal,'corrupt fixture terminal');
 const refused=await mcp.tool('consilium_managed_deliberation',{task:LIVE_TASK,execute:true});
 assert.equal(refused.isError,true);assert.equal(refused.value.status,'operation-unconfirmed');
 assert.deepEqual(f.counters(),['launch','request','request']);
 assert.equal(readdirSync(f.dir).filter(n=>n.startsWith('managed-launch-')).length,1);
 assert.equal(inspectDeviceLease(f.dir,f.launch.deviceId).status,'missing');assert.equal(await closed(f.launch.port),true);
});
