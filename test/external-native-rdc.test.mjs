import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseExternalRegistry,buildExternalPacket,parseExternalPacket,dispatchExternalAgent,dispatchExternalBatch,probeExternalAgents,runExternalRelayWorker} from '../dist/index.js';
import {parseNativeOutput} from '../dist/infrastructure/external-native.js';
const options=(id='a',extra={})=>({agentId:id,task:'Synthetic review only',timeoutMs:15000,...extra});
const registry=(agents)=>({schemaVersion:1,allowExport:true,agents});
function fixture(t,body,extra={}){
  const dir=mkdtempSync(join(tmpdir(),'consilium-native-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const script=join(dir,'agent.mjs');writeFileSync(script,body);
  return {id:'a',kind:'codex',transport:'native',executable:process.execPath,args:[script],model:'test-model',authEnv:[],...extra};
}
const codex=[{type:'thread.started'},{type:'turn.started'},{type:'item.completed',item:{type:'agent_message',text:'Advisory text'}},{type:'turn.completed'}].map(JSON.stringify).join('\n');
const oc=[{type:'text',part:{type:'text',text:'Advisory text'}},{type:'step_finish',part:{}}].map(JSON.stringify).join('\n');
test('native adapters dispatch real synthetic children with fixed policy flags, isolated home and parsed final text',async t=>{
  const cases=[
    ['codex','test-model',['-a','never','--sandbox','read-only','--ignore-user-config','--json'],codex],
    ['claude-code','test-model',['--bare','--restricted','--tools','','--strict-mcp-config','plan'],JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Advisory text'})],
    ['gemini','test-model',['--approval-mode','plan','--output-format','json'],JSON.stringify({response:'Advisory text',stats:{tools:{totalCalls:0}}})],
    ['opencode','provider/model',['--standalone','--format','json','--agent','general','--file'],oc]
  ];
  for(const [kind,model,flags,out] of cases){
    const body="import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';const args=process.argv.slice(2);for(const flag of "+JSON.stringify(flags)+")assert.ok(args.includes(flag),flag);assert.ok(process.env.HOME.startsWith(process.cwd()));assert.ok(!process.env.CONSILIUM_TEST_SECRET);let task='';for await(const chunk of process.stdin)task+=chunk;if(args.includes('--file'))task=readFileSync(args[args.indexOf('--file')+1],'utf8');assert.ok(task.includes('Synthetic review only'));assert.ok(!args.some(a=>a.includes('Synthetic review only')));console.log("+JSON.stringify(out)+");";
    const a=fixture(t,body,{kind,model});
    const result=await dispatchExternalAgent(registry([a]),options());
    assert.equal(result.status,'completed',kind+' '+JSON.stringify(result));assert.equal(result.text,'Advisory text');
    assert.equal(result.identity,'execution-bound-not-model-authenticated');
  }
});
test('native registry forbids arbitrary flags, shell, unknown auth env and malformed models',t=>{
  const a=fixture(t,'');
  for(const bad of [{...a,args:[...a.args,'--auto']},{...a,authEnv:['PATH']},{...a,model:'--bad'},{...a,kind:'custom'},{...a,kind:'opencode',model:'missing-provider'}])assert.throws(()=>parseExternalRegistry(registry([bad])),/native|Native|OpenCode/);
  assert.throws(()=>parseNativeOutput(a,JSON.stringify({type:'item.completed',item:{type:'command_execution'}})+'\n'+codex),/tool activity/);
  assert.throws(()=>parseNativeOutput(a,JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'incomplete'}})),/completion missing/);
  assert.throws(()=>parseNativeOutput({...a,kind:'gemini'},JSON.stringify({response:'x',stats:{tools:{totalCalls:1}}})),/tool activity/);
});
test('explicit version probe does not pass authentication secrets or infer inference readiness',async t=>{
  const a=fixture(t,"if(process.argv[2]!=='--version'||process.env.OPENAI_API_KEY)process.exit(1);console.log('codex-cli 0.172.0');",{authEnv:['OPENAI_API_KEY']});
  const result=await probeExternalAgents(registry([a]));
  assert.deepEqual(result.results,[{id:'a',status:'version-reported',version:'codex-cli 0.172.0',authentication:'unverified',inference:'unverified'}]);
});
const remote=(t)=>fixture(t,'',{kind:'lv24-rdc',transport:'rdc',model:'test-model',authEnv:undefined,deviceId:'dev-test',remoteAgent:'codex',remoteCwd:'C:\\isolated'});
function rdcFixture(mode='ok'){
  const calls=[];
  const ev=(seq,event,payload)=>({v:1,run_id:'r1',seq,ts:'2026-12-07T10:00:00Z',agent:'codex',event,payload});
  const rdc=async(tool,args)=>{
    calls.push({tool,args});
    if(tool==='start_agent_run')return {runId:'r1',agent:'codex',status:'running',events:[ev(1,'status',{status:'running'})],nextCursor:1,totalEvents:1};
    if(tool==='stop_agent_run')return {runId:'r1',status:'cancelled',stopped:true};
    if(mode==='hang')return new Promise(()=>{});
    if(mode==='tool')return {runId:'r1',agent:'codex',status:'running',events:[ev(2,'tool_call',{name:'shell'})],nextCursor:2,totalEvents:2,hasMore:false};
    if(mode==='bad')return {runId:'wrong',agent:'codex',status:'completed',events:[],nextCursor:1,totalEvents:1,hasMore:false,exitCode:0};
    return {runId:'r1',agent:'codex',status:'completed',events:[ev(2,'text',{text:'Remote review'})],nextCursor:2,totalEvents:2,hasMore:false,exitCode:0};
  };
  return {rdc,calls};
}
test('RDC executes explicit read_only route and validates normalized event stream',async t=>{
  const a=remote(t),f=rdcFixture();
  const r=await dispatchExternalAgent(registry([a]),options(),{rdc:f.rdc});
  assert.equal(r.status,'completed');assert.equal(r.text,'Remote review');assert.equal(r.remoteRunId,'r1');assert.equal(r.cleanup,'remote-terminal');
  assert.equal(f.calls[0].args.permissionMode,'read_only');assert.equal(f.calls[0].args.cwd,'C:\\isolated');assert.equal(f.calls[0].args.model,'test-model');
  assert.equal(f.calls[0].args.extraArgs,undefined);assert.equal(f.calls[0].args.env,undefined);
  assert.equal(f.calls[1].args.cursor,1);assert.equal(f.calls[1].args.includeThinking,true);
});
test('RDC refuses tool activity and bad correlation, requests stop, and distinguishes confirmed cancellation',async t=>{
  const a=remote(t);
  for(const mode of ['tool','bad','hang']){
    const f=rdcFixture(mode),controller=new AbortController();
    const timer=mode==='hang'?setTimeout(()=>controller.abort(),100):undefined;
    try{
      const r=await dispatchExternalAgent(registry([a]),options('a',{signal:controller.signal}),{rdc:f.rdc});
      assert.equal(r.status,mode==='tool'?'invalid-result':mode==='bad'?'failed':'cancelled');
      assert.equal(r.cleanup,'remote-stop-confirmed');assert.equal(r.text,undefined);
      assert.equal(f.calls.at(-1).tool,'stop_agent_run');assert.equal(f.calls.at(-1).args.runId,'r1');
    }finally{clearTimeout(timer);}
  }
});
const bridge="let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw);console.log(JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:'Advisory'}));";
test('batch validates every route before dispatch and preserves result order under concurrency',async t=>{
  const a=fixture(t,bridge,{kind:'custom',transport:'stdio',model:undefined,authEnv:undefined});
  const b={...a,id:'b'},c={...a,id:'c'};
  const r=await dispatchExternalBatch(registry([a,b,c]),{agentIds:['c','a','b'],task:'test',timeoutMs:10000,concurrency:2});
  assert.equal(r.successful,3);assert.deepEqual(r.results.map(x=>x.agentId),['c','a','b']);
  await assert.rejects(()=>dispatchExternalBatch(registry([a]),{agentIds:['a','unknown'],task:'test',timeoutMs:10000,concurrency:2}),/trusted registry/);
  const controller=new AbortController();controller.abort();
  const stopped=await dispatchExternalBatch(registry([a,b]),{agentIds:['a','b'],task:'test',timeoutMs:10000,concurrency:1,signal:controller.signal});
  assert.equal(stopped.successful,0);assert.ok(stopped.results.every(x=>x.skipped==='cancelled'));
});
test('inbound packet canonical hash rejects tampering before worker execution',t=>{
  const a=fixture(t,'');
  const p=buildExternalPacket(a,'synthetic',10000);
  assert.deepEqual(parseExternalPacket(JSON.stringify(p)),p);
  assert.throws(()=>parseExternalPacket(JSON.stringify({...p,task:'tampered'})),/hash mismatch/);
});
function workerFixture(t){
  const executor=fixture(t,bridge,{id:'exec',kind:'custom',transport:'stdio',model:undefined,authEnv:undefined});
  const route=fixture(t,'',{id:'remote',kind:'agent-bus',transport:'relay',model:undefined,authEnv:undefined,reviewer:'local:reviewer'});
  const packet=buildExternalPacket(route,'synthetic',10000);
  const messages=[{id:'q',threadId:'thread',seq:1,fromAgent:'local:consilium',toAgent:'local:reviewer',intent:'review',body:JSON.stringify(packet)}];
  const calls=[];
  const relay=async(tool,args)=>{
    calls.push(tool);
    if(tool==='relay_read')return {thread:{id:'thread',status:'open',participants:['local:consilium','local:reviewer'],turnCount:messages.length},messages:[...messages],nextSeq:messages.length};
    const m={id:'reply',seq:2,...args};messages.push(m);return {message:m};
  };
  return {reg:registry([executor,route]),packet,messages,calls,relay,opts:{relayAgentId:'remote',executorId:'exec',threadId:'thread',packetId:packet.packetId,timeoutMs:10000}};
}
test('one-shot worker verifies explicit packet, posts correlated advisory and refuses duplicate result',async t=>{
  const f=workerFixture(t);
  const result=await runExternalRelayWorker(f.reg,f.opts,{relay:f.relay});
  assert.equal(result.status,'posted');assert.deepEqual(f.calls,['relay_read','relay_read','relay_post']);
  const reply=JSON.parse(f.messages[1].body);
  assert.equal(reply.packetId,f.packet.packetId);assert.equal(reply.agentId,'remote');assert.equal(reply.requestId,f.packet.requestId);assert.equal(reply.text,'Advisory');
  const again=await runExternalRelayWorker(f.reg,f.opts,{relay:f.relay});
  assert.equal(again.status,'already-replied');assert.equal(f.calls.filter(c=>c==='relay_post').length,1);
});
test('worker rejects tampered packet, wrong route and recursive relay executor',async t=>{
  const f=workerFixture(t);
  await assert.rejects(()=>runExternalRelayWorker(f.reg,{...f.opts,executorId:'remote'},{relay:f.relay}),/non-relay executor/);
  await assert.rejects(()=>runExternalRelayWorker(f.reg,{...f.opts,packetId:'a'.repeat(64)},{relay:f.relay}),/identity mismatch/);
  f.messages[0].body=JSON.stringify({...f.packet,task:'tampered'});
  await assert.rejects(()=>runExternalRelayWorker(f.reg,f.opts,{relay:f.relay}),/hash mismatch/);
  assert.equal(f.calls.includes('relay_post'),false);
});

test('native authentication is opt-in and missing declared credentials prevent spawn',async t=>{
  const a=fixture(t,'console.log("unexpected");',{authEnv:['OPENAI_API_KEY']});
  const old=process.env.OPENAI_API_KEY;delete process.env.OPENAI_API_KEY;
  try{const r=await dispatchExternalAgent(registry([a]),options());assert.equal(r.status,'failed');assert.equal(r.cleanup,'not-started');}finally{if(old!==undefined)process.env.OPENAI_API_KEY=old;}
});
test('batch enforces active concurrency and independent remote receipts',async t=>{
  const a=remote(t),agents=['a','b','c','d'].map(id=>({...a,id,model:'model-'+id}));
  let active=0,peak=0;const runs=new Set();
  const rdc=async(tool,args)=>{
    if(tool==='start_agent_run'){
      const runId='r-'+args.model;active++;peak=Math.max(active,peak);runs.add(runId);
      return {runId,agent:'codex',status:'running',events:[],nextCursor:0,totalEvents:0};
    }
    assert.equal(tool,'read_agent_stream');assert.ok(runs.has(args.runId));
    await new Promise(resolve=>setTimeout(resolve,80));active--;runs.delete(args.runId);
    return {runId:args.runId,agent:'codex',status:'completed',events:[{v:1,run_id:args.runId,seq:1,ts:'2026-12-07T10:00:00Z',agent:'codex',event:'text',payload:{text:'Remote review'}}],nextCursor:1,totalEvents:1,hasMore:false,exitCode:0};
  };
  const r=await dispatchExternalBatch(registry(agents),{agentIds:['d','c','b','a'],task:'test',timeoutMs:15000,concurrency:2},{rdc});
  assert.equal(peak,2);assert.equal(r.successful,4);assert.deepEqual(r.results.map(x=>x.receipt.remoteRunId),['r-model-d','r-model-c','r-model-b','r-model-a']);
});
test('worker does not execute or report success for an invalid prior correlated reply',async t=>{
  const f=workerFixture(t);
  f.messages.push({id:'bad',threadId:'thread',seq:2,fromAgent:'local:reviewer',toAgent:'local:consilium',replyTo:'q',intent:'result',body:'invalid'});
  const r=await runExternalRelayWorker(f.reg,f.opts,{relay:f.relay});
  assert.equal(r.status,'prior-reply-unverified');assert.deepEqual(f.calls,['relay_read']);
});

test('RDC stdio gateway performs real subprocess handshake and normalized start/read operations',async t=>{
  const a=remote(t),script=a.args[0];
  const body="import {createInterface} from 'node:readline';for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize'){console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}}));continue;}if(m.method!=='tools/call')continue;const {name,arguments:a}=m.params;let r;if(name==='start_agent_run'){if(a.permissionMode!=='read_only')process.exit(2);r={runId:'rdc-test',agent:a.agent,status:'running',events:[],nextCursor:0,totalEvents:0};}else if(name==='read_agent_stream'){r={runId:a.runId,agent:'codex',status:'completed',events:[{v:1,run_id:a.runId,seq:1,ts:'2026-12-07T10:00:00Z',agent:'codex',event:'text',payload:{text:'MCP remote review'}}],nextCursor:1,totalEvents:1,hasMore:false,exitCode:0};}else process.exit(3);console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:JSON.stringify(r)}]}}));}";
  writeFileSync(script,body);
  const r=await dispatchExternalAgent(registry([a]),options());
  assert.equal(r.status,'completed');assert.equal(r.cleanup,'remote-terminal');assert.equal(r.text,'MCP remote review');
});

test('RDC requires complete cursor coverage and immutable terminal state; no answer on gaps or contradictory continuation',async t=>{
 const a=remote(t),ev=(seq,event='text',payload={text:'Synthetic review'})=>({v:1,run_id:'r1',seq,ts:'2026-12-07T10:00:00Z',agent:'codex',event,payload});
 const base={runId:'r1',agent:'codex',status:'completed',exitCode:0};
 const first={...base,events:[ev(1)],nextCursor:1,totalEvents:2};
 for(const [name,next] of [
  ['gap',{...base,events:[],nextCursor:2,totalEvents:2,hasMore:false}],
  ['duplicate',{...base,events:[ev(1)],nextCursor:2,totalEvents:2,hasMore:false}],
  ['resurrected',{...base,status:'running',exitCode:undefined,events:[ev(2)],nextCursor:2,totalEvents:2,hasMore:false}],
  ['changed total',{...base,events:[ev(2)],nextCursor:2,totalEvents:3,hasMore:true}],
  ['changed exit',{...base,exitCode:1,events:[ev(2)],nextCursor:2,totalEvents:2,hasMore:false}],
  ['bad pagination',{...base,events:[ev(2)],nextCursor:2,totalEvents:2,hasMore:true}]
 ]){
  const calls=[];
  const r=await dispatchExternalAgent(registry([a]),options(),{rdc:async(tool,args)=>{
   calls.push(tool);
   if(tool==='start_agent_run')return first;
   if(tool==='read_agent_stream'){assert.equal(args.cursor,1);assert.equal(args.includeThinking,true);return next;}
   return {runId:'wrong',status:'cancelled',stopped:true};
  }});
  assert.equal(r.status,'failed',name);assert.equal(r.cleanup,'unconfirmed',name);assert.equal(r.text,undefined);
  assert.deepEqual(calls,['start_agent_run','read_agent_stream','stop_agent_run']);
 }
 const valid=await dispatchExternalAgent(registry([a]),options(),{rdc:async tool=>tool==='start_agent_run'?{...first,events:[ev(1,'thinking',{text:'private fixture'})]}:{...base,events:[ev(2)],nextCursor:2,totalEvents:2,hasMore:false}});
 assert.equal(valid.status,'completed');assert.equal(valid.text,'Synthetic review');assert.ok(!JSON.stringify(valid).includes('private fixture'));
});
test('RDC cannot conceal a tool event in a terminal paginated response',async t=>{
 const a=remote(t),ev=(seq,event,payload)=>({v:1,run_id:'r1',seq,ts:'2026-12-07T10:00:00Z',agent:'codex',event,payload});
 const base={runId:'r1',agent:'codex',status:'completed',exitCode:0,totalEvents:2};
 const r=await dispatchExternalAgent(registry([a]),options(),{rdc:async tool=>tool==='start_agent_run'?{...base,events:[ev(1,'text',{text:'Synthetic'})],nextCursor:1}:{...base,events:[ev(2,'tool_call',{name:'fixture'})],nextCursor:2,hasMore:false}});
 assert.equal(r.status,'invalid-result');assert.equal(r.cleanup,'remote-terminal');assert.equal(r.text,undefined);
});
