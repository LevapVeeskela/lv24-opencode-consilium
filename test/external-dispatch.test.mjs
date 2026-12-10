import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseExternalRegistry,buildExternalPacket,parseExternalPacket,parseExternalResult,listExternalAgents,prepareExternalDispatch,dispatchExternalAgent} from '../dist/index.js';
import {requestRelayReview} from '../dist/application/relay-review.js';
import {parseArgs} from '../dist/interfaces/cli/args.js';

function fixture(t,body,transport='stdio'){
  const dir=mkdtempSync(join(tmpdir(),'consilium-dispatch-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const script=join(dir,'agent.mjs');
  writeFileSync(script,body);
  const agent={id:'reviewer',kind:'custom',transport,executable:process.execPath,args:[script],...(transport==='relay'?{reviewer:'local:reviewer'}:{})};
  return {dir,script,agent,registry:{schemaVersion:1,allowExport:true,agents:[agent]}};
}
const prefix="import {existsSync} from 'node:fs';let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw);const result={schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:'Advisory: '+p.task};";
const opts=(extra={})=>({agentId:'reviewer',task:'Review synthetic example',timeoutMs:10000,...extra});
test('external registry is strict and reports unverified capabilities without starting a process',t=>{
  const {registry,agent}=fixture(t,"throw new Error('must not start')");
  const r=parseExternalRegistry(registry);assert.deepEqual(r,registry);
  r.agents[0].args.push('changed');assert.equal(agent.args.length,1);
  assert.deepEqual(listExternalAgents(registry).agents[0],{id:'reviewer',kind:'custom',transport:'stdio',executablePresent:true,health:'unverified',capabilities:{advisoryText:true,workspaceProvided:false,verifiedIsolation:false,remoteCancellation:false,reportedCost:false}});
  for(const a of [{...agent,executable:'relative'},{...agent,kind:'bad'},{...agent,extra:true},{...agent,reviewer:'unexpected'},{...agent,args:['bad\narg']},{...agent,transport:'relay',reviewer:'local:consilium'},{...agent,executable:join(tmpdir(),'unsafe.cmd')}])assert.throws(()=>parseExternalRegistry({...registry,agents:[a]}),/external|reviewer/i);
  assert.throws(()=>parseExternalRegistry({...registry,agents:[agent,agent]}),/descriptor/);
  assert.throws(()=>parseExternalRegistry({...registry,allowExport:'true'}),/registry/);
  assert.equal(listExternalAgents({...registry,agents:[{...agent,executable:join(tmpdir(),'no-such-external-exe')}]}).agents[0].executablePresent,false);
});
test('packet redacts known secrets, has unique nonce and validates complete correlation',t=>{
  const {agent,registry}=fixture(t,'');
  const a=buildExternalPacket(agent,'secret sk-1234567890123456',5000),b=buildExternalPacket(agent,'secret sk-1234567890123456',5000);
  assert.notEqual(a.requestId,b.requestId);assert.notEqual(a.packetId,b.packetId);
  assert.equal(a.task,'secret sk-***');assert.match(a.packetId,/^[a-f0-9]{64}$/);
  const response={schemaVersion:1,kind:'consilium.external-result',requestId:a.requestId,packetId:a.packetId,agentId:a.agentId,status:'completed',text:'token sk-1234567890123456'};
  assert.deepEqual(parseExternalResult(JSON.stringify(response),a),{status:'completed',text:'token sk-***',advisory:true});
  for(const x of [{requestId:b.requestId},{agentId:'other'},{packetId:b.packetId},{status:'executed'},{extra:'bad'},{text:''}])assert.throws(()=>parseExternalResult(JSON.stringify({...response,...x}),a),/external result/);
  assert.throws(()=>prepareExternalDispatch({...registry,allowExport:false},opts()),/export consent/);
  assert.throws(()=>prepareExternalDispatch(registry,opts({localOnly:true})),/localOnly/);
  assert.throws(()=>prepareExternalDispatch(registry,opts({agentId:'unknown'})),/trusted registry/);
  assert.throws(()=>buildExternalPacket(agent,'x'.repeat(32768),1000),/packet exceeds/);
});

test('real child-process dispatch uses empty cwd, reduced environment, redaction and strict response envelope',async t=>{
  const {registry}=fixture(t,prefix+"if(process.env.CONSILIUM_TEST_SECRET||existsSync('package.json'))throw new Error('unexpected inherited data');console.log(JSON.stringify(result));");
  const old=process.env.CONSILIUM_TEST_SECRET;process.env.CONSILIUM_TEST_SECRET='secret';
  t.after(()=>{if(old===undefined)delete process.env.CONSILIUM_TEST_SECRET;else process.env.CONSILIUM_TEST_SECRET=old;});
  const r=await dispatchExternalAgent(registry,opts({task:'Review sk-1234567890123456'}));
  assert.equal(r.status,'completed');assert.equal(r.cleanup,'exited');assert.equal(r.text,'Advisory: Review sk-***');
  assert.equal(r.identity,'correlated-not-authenticated');assert.equal(r.advisory,true);
});
test('invalid, oversized and failed subprocesses never supply an accepted review',async t=>{
  for(const [suffix,expected] of [
    ["console.log(JSON.stringify({...result,packetId:'bad'}));",'invalid-result'],
    ["console.log('unstructured output');",'invalid-result'],
    ["console.log('x'.repeat(40000));",'failed'],
    ["process.exitCode=9;console.log(JSON.stringify(result));",'failed']
  ]){
    const {registry}=fixture(t,prefix+suffix);
    const r=await dispatchExternalAgent(registry,opts());
    assert.equal(r.status,expected);assert.equal(r.text,undefined);
  }
});
test('cancellation before dispatch does not start agent; timeout and in-flight abort do not accept late results',async t=>{
  const {registry,dir}=fixture(t,'');
  // Use a private test marker rather than shared global state.
  writeFileSync(registry.agents[0].args[0],prefix+"const fs=await import('node:fs');fs.writeFileSync("+JSON.stringify(join(dir,'started'))+",'');await new Promise(r=>setTimeout(r,15000));console.log(JSON.stringify(result));");
  const already=new AbortController();already.abort();
  const pre=await dispatchExternalAgent(registry,opts({signal:already.signal}));
  assert.equal(pre.status,'cancelled');assert.equal(pre.cleanup,'not-started');assert.equal(existsSync(join(dir,'started')),false);
  const timeout=await dispatchExternalAgent(registry,opts({timeoutMs:1000}));
  assert.equal(timeout.status,'timeout');assert.equal(timeout.cleanup,'termination-requested');assert.equal(timeout.text,undefined);
  const c=new AbortController();const timer=setTimeout(()=>c.abort(),100);
  try{const r=await dispatchExternalAgent(registry,opts({signal:c.signal}));assert.equal(r.status,'cancelled');assert.equal(r.text,undefined);}finally{clearTimeout(timer);}
});

function relayFixture(mode='valid'){
  let packet;const calls=[];
  const relay=async(tool,args,_timeout,signal)=>{
    calls.push(tool);
    if(tool==='relay_create_thread')return {thread:{id:'thread'}};
    if(tool==='relay_post'){packet=JSON.parse(args.body);return {message:{id:'request',threadId:'thread',seq:1,fromAgent:args.fromAgent,toAgent:args.toAgent}};}
    if(tool==='relay_read'){
      if(mode==='hang')return new Promise(()=>{});
      return {thread:{id:'thread',status:'open'},nextSeq:2,messages:[{id:'reply',threadId:'thread',seq:2,fromAgent:'local:reviewer',toAgent:'local:consilium',replyTo:'request',intent:'result',body:JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:packet.requestId,packetId:mode==='bad'?'wrong':packet.packetId,agentId:packet.agentId,status:'completed',text:'advisory'})}]};
    }
    return {thread:{id:'thread',status:'closed'}};
  };
  return {relay,calls};
}
test('relay dispatch requires both message and packet correlation; closes thread on valid or invalid reply',async t=>{
  const {registry}=fixture(t,'','relay');
  for(const mode of ['valid','bad']){
    const f=relayFixture(mode);
    const r=await dispatchExternalAgent(registry,opts(),{relay:f.relay});
    assert.equal(r.status,mode==='valid'?'completed':'invalid-result');
    assert.equal(r.cleanup,'thread-closed');
    assert.deepEqual(r.relay,{threadId:'thread',requestId:'request',replyId:'reply'});
    assert.deepEqual(f.calls,['relay_create_thread','relay_post','relay_read','relay_set_status']);
  }
});
test('uncooperative relay transport is bounded by cancellation and closes known thread',async t=>{
  const {registry}=fixture(t,'','relay');
  const f=relayFixture('hang'),c=new AbortController();
  const timer=setTimeout(()=>c.abort(),100);
  try{
    const r=await dispatchExternalAgent(registry,opts({signal:c.signal}),{relay:f.relay});
    assert.equal(r.status,'cancelled');assert.equal(r.cleanup,'thread-closed');assert.equal(r.text,undefined);
    assert.deepEqual(f.calls,['relay_create_thread','relay_post','relay_read','relay_set_status']);
  }finally{clearTimeout(timer);}
});
test('uncooperative relay read hits deadline even if transport never settles',async t=>{
  const {registry}=fixture(t,'','relay');
  const f=relayFixture('hang');
  const r=await dispatchExternalAgent(registry,opts({timeoutMs:1000}),{relay:f.relay});
  assert.equal(r.status,'timeout');assert.equal(r.cleanup,'thread-closed');assert.equal(r.text,undefined);
});

test('CLI listing and dry-run do not start a bridge; explicit dispatch works and localOnly blocks it',async t=>{
  const {dir,registry}=fixture(t,prefix+"console.log(JSON.stringify(result));");
  const registryPath=join(dir,'registry.json'),taskPath=join(dir,'task.txt');
  writeFileSync(registryPath,JSON.stringify(registry));writeFileSync(taskPath,'Review synthetic task');
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const run=args=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'agent-dispatch','--external-registry',registryPath,...args],{cwd:dir,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  const list=await run([]);
  assert.equal(list.code,0,list.stderr);assert.equal(JSON.parse(list.stdout).agents[0].health,'unverified');
  const flags=['--external-agent','reviewer','--task-file',taskPath,'--run-deadline','10000'];
  const preview=await run([...flags,'--dry-run']);
  assert.equal(preview.code,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).execution,false);
  const completed=await run(flags);
  assert.equal(completed.code,0,completed.stderr);assert.equal(JSON.parse(completed.stdout).text,'Advisory: Review synthetic task');
  const denied=await run([...flags,'--local-only']);assert.notEqual(denied.code,0);
  writeFileSync(join(dir,'consilium.config.json'),JSON.stringify({localOnly:true,autoDiscoverAgents:false}));
  const policyDenied=await run(flags);assert.notEqual(policyDenied.code,0);assert.match(policyDenied.stderr,/localOnly/);
  assert.throws(()=>parseArgs(['--external-agent','reviewer','task']),/External flags require/);
});

test('real relay stdio subprocess traverses MCP initialize, post, read and cleanup',async t=>{
  const {dir,registry,script}=fixture(t,'','relay');
  const state=join(dir,'packet.json'),log=join(dir,'calls.log');
  const body="import {createInterface} from 'node:readline';import {writeFileSync,readFileSync,appendFileSync} from 'node:fs';const state="+JSON.stringify(state)+",log="+JSON.stringify(log)+";for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));continue;}if(m.method!=='tools/call')continue;const {name,arguments:a}=m.params;appendFileSync(log,name+'\\n');let r;if(name==='relay_create_thread')r={thread:{id:'thread'}};else if(name==='relay_post'){writeFileSync(state,a.body);r={message:{id:'request',threadId:'thread',seq:1,fromAgent:a.fromAgent,toAgent:a.toAgent}};}else if(name==='relay_read'){const p=JSON.parse(readFileSync(state,'utf8'));r={thread:{id:'thread',status:'open'},nextSeq:2,messages:[{id:'reply',threadId:'thread',seq:2,fromAgent:'local:reviewer',toAgent:'local:consilium',replyTo:'request',intent:'result',body:JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:'MCP advisory'})}]};}else r={thread:{id:'thread',status:'closed'}};console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(r)}]}}));}";
  writeFileSync(script,body);
  const r=await dispatchExternalAgent(registry,opts({timeoutMs:20000}));
  assert.equal(r.status,'completed');assert.equal(r.cleanup,'thread-closed');assert.equal(r.text,'MCP advisory');
  assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),['relay_create_thread','relay_post','relay_read','relay_set_status']);
});
test('relay cleanup failure is distinguishable from a correlated result',async t=>{
  const {registry}=fixture(t,'','relay');
  const f=relayFixture();
  const r=await dispatchExternalAgent(registry,opts(),{relay:(tool,args,ms,signal)=>tool==='relay_set_status'?Promise.reject(new Error('offline')):f.relay(tool,args,ms,signal)});
  assert.equal(r.status,'completed');assert.equal(r.cleanup,'unconfirmed');assert.equal(r.text,'advisory');
});

test('external CLI refuses ambiguous registry consent and benchmark data before dispatch',async t=>{
 const {dir,registry}=fixture(t,'');
 const marker=join(dir,'started'),script=registry.agents[0].args[0];
 writeFileSync(script,prefix+"(await import('node:fs')).writeFileSync("+JSON.stringify(marker)+",'');console.log(JSON.stringify(result));");
 const file=join(dir,'registry.json'),task=join(dir,'task.txt'),bench=join(dir,'bench.json');
 writeFileSync(task,'synthetic task');
 const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
 const run=args=>new Promise((resolve,reject)=>{
  const c=spawn(process.execPath,[cli,'agent-dispatch','--external-registry',file,'--external-agent','reviewer',...args],{cwd:dir,stdio:'ignore'});
  c.once('error',reject);c.once('close',resolve);
 });
 const valid=JSON.stringify(registry);
 for(const raw of [valid.replace('"allowExport":true','"allowExport":false,"allowExport":true'),valid.replace('"allowExport":true','"allowExport":false,"allow\\u0045xport":true')]){
  writeFileSync(file,raw);assert.notEqual(await run(['--task-file',task]),0);assert.equal(existsSync(marker),false);
 }
 writeFileSync(file,valid);
 writeFileSync(bench,'{"schemaVersion":1,"caseTimeoutMs":1000,"cases":[{"id":"fixture","task":"first","task":"second","expected":"ok"}]}');
 assert.notEqual(await run(['--external-benchmark',bench]),0);assert.equal(existsSync(marker),false);
});
test('external packets and receipts reject duplicate decoded correlation keys',t=>{
 const {agent}=fixture(t,'');
 const packet=buildExternalPacket(agent,'synthetic',1000);
 const raw=JSON.stringify(packet).replace('"task":"synthetic"','"task":"other","ta\\u0073k":"synthetic"');
 assert.throws(()=>parseExternalPacket(raw),/Invalid external packet JSON/);
 const receipt=JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:packet.requestId,packetId:packet.packetId,agentId:packet.agentId,status:'completed',text:'ok'});
 assert.throws(()=>parseExternalResult(receipt.replace('"status":"completed"','"status":"declined","status":"completed"'),packet),/Invalid external result JSON/);
});
