import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {parseClusterInventory,parseClusterSnapshot,parseClusterResources,inspectCluster,clusterAdmission,tryDeviceLease,acquireDeviceLease,parseClusterPlanning,recommendClusterRoutes,externalRouteKey} from '../dist/index.js';
const MiB=1048576;
const inv=(free=12000,ram=32000,loaded=['ollama/a:latest'])=>({schemaVersion:1,sampledAt:new Date().toISOString(),hardware:{host:{platform:'win32',arch:'x64',logicalCpus:22,availableParallelism:22,ramTotalBytes:96000*MiB,ramFreeBytes:ram*MiB},nvidia:{status:'ok',gpus:[{index:0,name:'Synthetic GPU',totalMiB:16303,freeMiB:free,usedMiB:16303-free,utilizationPercent:5}]}},providers:{ollama:{loaded:{status:'ok',truncated:false,rejected:0,count:loaded.length,models:loaded.map(id=>({id}))}},lmstudio:{advertised:{status:'ok',truncated:false,rejected:0,count:1,models:[{id:'lmstudio/model'}]}}}});
const targets=['d1','d2','d3'].map(deviceId=>({deviceId,nodePath:'C:\\node.exe',cliPath:'C:\\consilium\\dist\\interfaces\\cli\\main.js'}));
const inventory={gateway:{executable:process.execPath,args:[]},targets};
const device=deviceId=>({deviceId,gpuIndex:0,budget:{vramMiB:14000,ramMiB:30000},reserve:{vramMiB:1000,ramMiB:2000}});
const agent=(id,deviceId,model)=>({id,kind:'lv24-rdc',transport:'rdc',...inventory.gateway,deviceId,remoteAgent:'opencode',remoteCwd:'C:\\isolated',model});
const agents=[agent('a','d1','ollama/a:latest'),agent('b','d2','ollama/b:latest'),agent('c','d3','ollama/c:latest')];
const registry={schemaVersion:1,allowExport:false,agents};
function resources(dir){return {inventory,leaseDir:dir,devices:targets.map(t=>device(t.deviceId)),profiles:agents.map(a=>({agentId:a.id,vramMiB:8000,ramMiB:10000}))};}
function temp(t){const d=mkdtempSync(join(tmpdir(),'consilium-cluster-'));t.after(()=>rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
test('cluster inventory uses only explicit online targets and fixed read-only command',async()=>{
  const calls=[];
  const gateway=async(tool,args)=>{calls.push({tool,args});return tool==='list_devices'?{devices:[{deviceId:'d1',online:true},{deviceId:'d2',online:false},{deviceId:'other',online:true}]}:{exitCode:0,timedOut:false,truncated:false,stdout:JSON.stringify(inv())};};
  const r=await inspectCluster(inventory,{},gateway);
  assert.deepEqual(r.observations.map(o=>[o.deviceId,o.status]),[['d1','ok'],['d2','offline'],['d3','not-listed']]);
  assert.deepEqual(calls.map(x=>x.tool),['list_devices','execute_command']);
  assert.deepEqual(calls[1].args.args,[targets[0].cliPath,'inventory','--json']);assert.equal(calls[1].args.shell,false);
  assert.deepEqual(r.observations[0].snapshot.residency.ollamaLoaded,['ollama/a:latest']);
  assert.deepEqual(r.observations[0].snapshot.residency.lmstudioAdvertised,['lmstudio/model']);
  assert.throws(()=>parseClusterInventory({...inventory,targets:[{...targets[0],nodePath:'C:\\powershell.exe'}]}),/target/);
});
test('cluster snapshots fail closed on invalid hardware, unavailable GPU and malformed residency',()=>{
  const x=inv();x.hardware.host.ramFreeBytes=x.hardware.host.ramTotalBytes+1;
  assert.throws(()=>parseClusterSnapshot(x),/hardware/);
  const y=inv();y.hardware.nvidia.gpus[0].freeMiB=17000;
  assert.throws(()=>parseClusterSnapshot(y),/GPU/);
  const z=inv();z.providers.ollama.loaded.truncated=true;
  const snapshot=parseClusterSnapshot(z);
  assert.equal(snapshot.residency.ollamaStatus,'unknown');
  assert.equal(clusterAdmission(device('d1'),{vramMiB:8000,ramMiB:10000},snapshot).decision,'admitted');
  assert.equal(clusterAdmission(device('d1'),{vramMiB:12000,ramMiB:10000},snapshot).decision,'insufficient-live-memory');
  const noGpu=inv();noGpu.hardware.nvidia={status:'unavailable',gpus:[]};
  assert.equal(clusterAdmission(device('d1'),{vramMiB:8000,ramMiB:10000},parseClusterSnapshot(noGpu)).decision,'telemetry-unavailable');
});
test('device lease is exclusive across processes, persistent without expiry, and owner release is checked',async t=>{
  const dir=temp(t),first=tryDeviceLease(dir,'d1');assert.ok(first);
  assert.equal(tryDeviceLease(dir,'d1'),undefined);
  const other=tryDeviceLease(dir,'d2');assert.ok(other);assert.equal(other.release(),true);
  const mod=new URL('../dist/index.js',import.meta.url).href;
  const run=()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',"import {tryDeviceLease} from "+JSON.stringify(mod)+";const l=tryDeviceLease("+JSON.stringify(dir)+",'d1');console.log(l?'acquired':'busy');l?.release();"],{stdio:['ignore','pipe','pipe']});
    let stdout='';child.stdout.on('data',d=>stdout+=d);child.once('error',reject);child.once('close',code=>resolve({code,stdout:stdout.trim()}));
  });
  assert.deepEqual(await run(),{code:0,stdout:'busy'});
  assert.equal(await acquireDeviceLease(dir,'d1',{timeoutMs:100}),undefined);
  assert.equal(first.release(),true);
  assert.deepEqual(await run(),{code:0,stdout:'acquired'});
  const replacement=tryDeviceLease(dir,'d1');const name=readdirSync(dir)[0];
  writeFileSync(join(dir,name),'changed owner');assert.equal(replacement.release(),false);assert.equal(readdirSync(dir).length,1);
});
test('task-aware planner filters unavailable or unsuitable routes and uses comparable benchmark evidence',t=>{
  const dir=temp(t),base={resources:resources(dir),registry,workload:'coding',complexity:2,candidates:[{agentId:'a',workloads:['coding'],maxComplexity:3},{agentId:'b',workloads:['coding'],maxComplexity:3},{agentId:'c',workloads:['writing'],maxComplexity:3}]};
  const obs=agents.map(a=>({deviceId:a.deviceId,status:'ok',sampledAt:new Date().toISOString(),snapshot:parseClusterSnapshot(inv(12000,32000,a.id==='a'?['ollama/a:latest']:[]))}));
  const policy=parseClusterPlanning(base);
  const r=recommendClusterRoutes(policy,obs);
  assert.deepEqual(r.recommended,['a','b']);assert.equal(r.qualityComparable,false);
  assert.equal(r.candidates[0].residency,'reported-loaded');
  assert.equal(r.candidates[2].eligible,false);
  const hash='f'.repeat(64),results=[];
  for(const a of agents.slice(0,2))for(let i=0;i<6;i++)results.push({agentId:a.id,routeKey:externalRouteKey(a),caseId:'case-'+i,correct:a.id==='b'||i===0,status:'completed'});
  const quality={manifestHash:hash,report:{schemaVersion:1,manifestHash:hash,scoring:'exact-match-including-failures',results}};
  const scored=recommendClusterRoutes(parseClusterPlanning({...base,quality}),obs);
  assert.equal(scored.qualityComparable,true);assert.deepEqual(scored.recommended,['b','a']);
  assert.equal(scored.execution,false);
  const stale=recommendClusterRoutes(policy,obs,Date.now()+31000);assert.deepEqual(stale.recommended,[]);
  const contradictory=[...obs,{...obs[0],status:'offline'}];assert.deepEqual(recommendClusterRoutes(policy,contradictory).recommended,['b']);
  const low=[...obs];low[0]={...low[0],snapshot:parseClusterSnapshot(inv(7000))};
  assert.deepEqual(recommendClusterRoutes(policy,low).recommended,['b']);
  const partial={...quality,report:{...quality.report,results:results.filter(x=>x.agentId!=='b'||x.caseId==='case-0')}};
  assert.equal(recommendClusterRoutes(parseClusterPlanning({...base,quality:partial}),obs).qualityComparable,false);
  assert.throws(()=>parseClusterPlanning({...base,quality:{...quality,report:{...quality.report,results:[...results,results[0]]}}}),/Duplicate benchmark/);
});

test('cluster inventory CLI calls explicit gateway and projects remote catalog without task dispatch',async t=>{
  const dir=temp(t),script=join(dir,'gateway.mjs'),file=join(dir,'cluster.json'),log=join(dir,'calls.txt');
  writeFileSync(script,"import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));continue;}if(m.method!=='tools/call')continue;const {name,arguments:a}=m.params;appendFileSync("+JSON.stringify(log)+",name+'\\n');let r;if(name==='list_devices')r={devices:[{deviceId:'d1',online:true}]};else if(name==='execute_command'){if(a.shell!==false||a.args[1]!=='inventory'||a.args[2]!=='--json')process.exit(2);r={exitCode:0,timedOut:false,truncated:false,stdout:"+JSON.stringify(JSON.stringify(inv()))+"};}else process.exit(3);console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(r)}]}}));}");
  const policy={gateway:{executable:process.execPath,args:[script]},targets:[targets[0]]};
  writeFileSync(file,JSON.stringify({clusterInventory:policy}));
  const cli=new URL('../dist/interfaces/cli/main.js',import.meta.url);
  const {fileURLToPath}=await import('node:url');
  const run=()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(cli),'inventory','-c',file,'--json'],{cwd:dir,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  const result=await run();assert.equal(result.code,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).observations[0].status,'ok');
  assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),['list_devices','execute_command']);
  const a={...agents[0],args:[script]};
  writeFileSync(file,JSON.stringify({clusterPlanning:{resources:{inventory:policy,leaseDir:dir,devices:[device('d1')],profiles:[{agentId:'a',vramMiB:8000,ramMiB:10000}]},registry:{schemaVersion:1,allowExport:false,agents:[a]},workload:'coding',complexity:2,candidates:[{agentId:'a',workloads:['coding'],maxComplexity:3}]}}));
  const planned=await run();assert.equal(planned.code,0,planned.stderr);
  assert.deepEqual(JSON.parse(planned.stdout).plan.recommended,['a']);
  assert.ok(!readdirSync(dir).some(f=>f.endsWith('.lease')));
});

test('cluster refuses contradictory GPU accounting and clamps one-MiB rounding conservatively',()=>{
 const x=inv();x.hardware.nvidia.gpus[0].usedMiB+=100;
 assert.throws(()=>parseClusterSnapshot(x),/GPU/);
 const rounded=inv();rounded.hardware.nvidia.gpus[0].usedMiB+=1;
 const snapshot=parseClusterSnapshot(rounded);
 assert.equal(snapshot.hardware.nvidia.gpus[0].freeMiB,11999);
 const noGpu=inv();noGpu.hardware.nvidia={status:'unavailable',gpus:[]};
 const cpu={...device('d1'),budget:{ramMiB:30000,vramMiB:0},reserve:{ramMiB:2000,vramMiB:0}};
 assert.equal(clusterAdmission(cpu,{vramMiB:1,ramMiB:1},parseClusterSnapshot(noGpu)).decision,'telemetry-unavailable');
});
test('cluster never dispatches remote command below gateway minimum deadline',async()=>{
 const calls=[];const gateway=async(tool)=>{calls.push(tool);return {devices:[{deviceId:'d1',online:true}]};};
 const r=await inspectCluster(inventory,{timeoutMs:500},gateway);
 assert.deepEqual(calls,['list_devices']);assert.equal(r.observations[0].status,'unavailable');
});

test('cluster refuses stale, future, missing and ambiguous remote sample timestamps',async()=>{
 const gateway=raw=>async tool=>tool==='list_devices'?{devices:[{deviceId:'d1',online:true}]}:{exitCode:0,timedOut:false,truncated:false,stdout:raw};
 const policy={...inventory,targets:[targets[0]]};
 const bad=[{...inv(),sampledAt:new Date(Date.now()-60000).toISOString()},{...inv(),sampledAt:new Date(Date.now()+60000).toISOString()},{...inv(),sampledAt:undefined}];
 for(const v of bad)assert.equal((await inspectCluster(policy,{},gateway(JSON.stringify(v)))).observations[0].status,'invalid');
 const raw=JSON.stringify(inv()).replace('"schemaVersion":1','"schemaVersion":2,"schemaVersion":1');
 assert.equal((await inspectCluster(policy,{},gateway(raw))).observations[0].status,'invalid');
 const stamp=new Date(Date.now()-2000).toISOString(),valid=await inspectCluster(policy,{},gateway(JSON.stringify({...inv(),sampledAt:stamp})));
 assert.equal(valid.observations[0].status,'ok');assert.equal(valid.observations[0].sampledAt,stamp);
});
test('cluster hardware rejects coerced status and impossible CPU parallelism',()=>{
 const x=inv();x.hardware.host.availableParallelism=23;assert.throws(()=>parseClusterSnapshot(x),/hardware/);
 const y=inv();y.hardware.nvidia.status=['ok'];assert.throws(()=>parseClusterSnapshot(y),/hardware/);
});

test('gateway stdio waits for its owned subprocess close before resolving a receipt',async t=>{
 const dir=temp(t),script=join(dir,'gateway-close.mjs');
 writeFileSync(script,"import {createInterface} from 'node:readline';setInterval(()=>{},1000);for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));else if(m.method==='tools/call')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify({pid:process.pid})}]}}));}");
 const {createClusterStdioTransport}=await import('../dist/infrastructure/opencode/relay-stdio.js');
 const r=await createClusterStdioTransport(process.execPath,[script])('list_devices',{},10000);
 assert.ok(Number.isSafeInteger(r.pid)&&r.pid>0);
 assert.throws(()=>process.kill(r.pid,0),e=>e.code==='ESRCH');
});

test('real gateway rejects malformed UTF-8, non-JSON whitespace, ambiguous envelopes and wrong content type',async t=>{
 const dir=temp(t),script=join(dir,'gateway-framing.mjs');
 writeFileSync(script,[
 "import {createInterface} from 'node:readline';",
 "const mode=process.argv[2];",
 "for await(const line of createInterface({input:process.stdin})){",
 " const m=JSON.parse(line);",
 " if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:1,result:{protocolVersion:'2024-11-05'}}));continue;}",
 " if(m.method!=='tools/call')continue;",
 " const valid=JSON.stringify({jsonrpc:'2.0',id:2,result:{content:[{type:'text',text:'{\"ok\":true}'}]}});",
 " if(mode==='bom')process.stdout.write('\\uFEFF'+valid+'\\n');",
 " else if(mode==='nbsp')process.stdout.write('\\u00a0'+valid+'\\n');",
 " else if(mode==='utf8')process.stdout.write(Buffer.concat([Buffer.from([255]),Buffer.from(valid+'\\n')]));",
 " else if(mode==='duplicate')console.log(valid.replace('\"id\":2','\"id\":1,\"id\":2'));",
 " else if(mode==='body-duplicate')console.log(JSON.stringify({jsonrpc:'2.0',id:2,result:{content:[{type:'text',text:'{\"ok\":false,\"ok\":true}'}]}}));",
 " else if(mode==='wrong-type')console.log(valid.replace('\"type\":\"text\"','\"type\":\"image\"'));",
 " else if(mode==='empty-notification')console.log('{\"jsonrpc\":\"2.0\",\"method\":\"\"}\\n'+valid);",
 " else if(mode==='crlf')process.stdout.write(' \\t'+valid+'\\r\\n');",
 " else process.stdout.write(valid);",
 "}"
 ].join('\n'));
 const {createClusterStdioTransport}=await import('../dist/infrastructure/opencode/relay-stdio.js');
 const call=mode=>createClusterStdioTransport(process.execPath,[script,mode])('list_devices',{},1500);
 assert.deepEqual(await call('crlf'),{ok:true});
 for(const mode of ['bom','nbsp','utf8','duplicate','body-duplicate','wrong-type','empty-notification','incomplete']){
  await assert.rejects(call(mode),undefined,mode);
 }
});
