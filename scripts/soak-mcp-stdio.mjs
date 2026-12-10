/** CPU-only MCP subprocess endurance. Explicit execution, fresh private cwd,
 * no model dispatch, cloud keys or persistent production configuration. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {readLines,parseMcpLine} from '../dist/interfaces/mcp/protocol.js';
const plan=Object.freeze({generations:4,wavesPerGeneration:16,callsPerWave:16,deadlineMs:90000,modelInference:false,externalNetwork:false});
const flags=process.argv.slice(2);
if(!flags.length){console.log(JSON.stringify({status:'planned',...plan}));process.exit(0);}
if(flags.length!==1||flags[0]!=='--execute')throw Error('Usage: soak-mcp-stdio.mjs [--execute]');
const dir=mkdtempSync(join(tmpdir(),'consilium-mcp-soak-'));
const entry=fileURLToPath(new URL('../bin/cli.js',import.meta.url));
const start=performance.now(),rows=[];
const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),plan.deadlineMs);
let failure;
const cancel=()=>ctl.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
console.log('EVIDENCE_DIR='+dir);
const q=(xs,f)=>xs.length?[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1]:null;
async function generation(g){
 const cwd=join(dir,'workspace-'+g),home=join(cwd,'home');mkdirSync(home,{recursive:true});
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive'].includes(k.toLowerCase())));
 Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,XDG_DATA_HOME:home});
 const c=spawn(process.execPath,[entry,'mcp'],{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
 const exit=once(c,'close');exit.catch(()=>{});
 const pending=new Map(),records=[];let next=0,stderrBytes=0,protocolFailure;
 const fail=reason=>{
  protocolFailure??=reason;
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(reason));}pending.clear();
  if(c.exitCode===null&&c.signalCode===null)c.kill();
 };
 const abort=()=>fail('MCP soak cancelled');
 ctl.signal.addEventListener('abort',abort,{once:true});if(ctl.signal.aborted)abort();
 c.once('error',()=>fail('MCP spawn failed'));c.stdin.on('error',()=>fail('MCP stdin failed'));
 c.stderr.on('data',b=>{stderrBytes+=b.length;if(stderrBytes>1024*1024)fail('MCP stderr limit');});
 const reading=readLines(c.stdout,line=>{
  try{
   const r=parseMcpLine(line);
   assert.equal(r.jsonrpc,'2.0');assert.ok(pending.has(r.id),'Unknown response identity');
   if(r.error===undefined)assert.ok(r.result&&typeof r.result==='object','Invalid response');
   const p=pending.get(r.id);pending.delete(r.id);clearTimeout(p.timer);
   if(r.error!==undefined){p.reject(Error('MCP request rejected'));return;}
   p.resolve({result:r.result,wallMs:Math.round(performance.now()-p.start)});
  }catch{fail('MCP response correlation failed');}
 },()=>fail('MCP response size limit'),()=>fail('MCP malformed frame'));
 c.once('exit',()=>{if(pending.size)fail('MCP exited with pending requests');});
 const request=(method,params)=>{
  if(protocolFailure||ctl.signal.aborted)return Promise.reject(Error(protocolFailure??'MCP soak cancelled'));
  const id=++next;
  return new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>fail('MCP request deadline'),5000);
   pending.set(id,{resolve,reject,timer:timeout,start:performance.now()});
   c.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,...(params?{params}:{})})+'\n');
  });
 };
 let clean=false;
 try{
  const hello=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'cpu-soak',version:'1'}});
  assert.equal(hello.result.serverInfo.name,'lv24-opencode-consilium');
  c.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  for(let w=0;w<plan.wavesPerGeneration;w++){
   const tasks=Array.from({length:plan.callsPerWave},(_,i)=>i<8?'ping':i<12?'tools/list':'tools/call');
   const responses=await Promise.all(tasks.map(method=>request(method,method==='tools/call'?{name:'consilium_list_agents',arguments:{}}:undefined)));
   for(const [i,r] of responses.entries()){
    if(tasks[i]==='ping')assert.deepEqual(r.result,{});
    else if(tasks[i]==='tools/list')assert.ok(r.result.tools.some(t=>t.name==='consilium_managed_deliberation'));
    else assert.ok(r.result.isError!==true&&Array.isArray(r.result.content)&&r.result.content[0]?.type==='text');
    records.push({wave:w+1,slot:i+1,method:tasks[i],wallMs:r.wallMs});
   }
  }
  c.stdin.end();const [code,signal]=await exit;await reading;
  assert.equal(code,0);assert.equal(signal,null);assert.equal(protocolFailure,undefined);assert.equal(pending.size,0);
  clean=true;return {generation:g,requests:records.length,exitCode:code,stderrBytes,records};
 }finally{
  ctl.signal.removeEventListener('abort',abort);
  if(!clean){fail('MCP soak failed');await exit.catch(()=>{});await reading.catch(()=>{});}
 }
}
try{
 for(let g=1;g<=plan.generations;g++){
  rows.push(await generation(g));
  console.log(JSON.stringify({generation:g,completed:rows.reduce((n,x)=>n+x.requests,0)}));
 }
}catch(e){failure=e instanceof Error?e.message:'Unknown failure';process.exitCode=1;ctl.abort();}
finally{
 clearTimeout(timer);process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
 const records=rows.flatMap(r=>r.records),times=records.map(r=>r.wallMs);
 const result={schemaVersion:1,...plan,status:failure?'failed':'completed',failure,wallMs:Math.round(performance.now()-start),completed:records.length,p50Ms:q(times,.5),p95Ms:q(times,.95),runs:rows};
 writeFileSync(join(dir,'result.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
 for(let g=1;g<=plan.generations;g++)rmSync(join(dir,'workspace-'+g),{recursive:true,force:true,maxRetries:5,retryDelay:100});
 console.log(JSON.stringify({...result,runs:rows.length,evidenceDir:dir}));
}
