import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Consilium,buildEvidenceGraph,parseExternalReviewPolicy,reviewExternalClaims,selectExternalClaims,externalRouteKey,summarizeExternalReviewHistory} from '../dist/index.js';
import {loadConfig,cloneConfig,mergeWithDefaults} from '../dist/config.js';
import {applyReplayPlan} from '../dist/application/replay.js';
import {createBenchmarkRunner} from '../dist/interfaces/cli/commands/eval.js';
import {handleMcpRequest} from '../dist/mcp.js';
import {createFakeConfig,createFakeOpenCode,cleanupDir} from './helpers/fake-opencode.mjs';

const block=(findings,rejected=[])=>'\x60\x60\x60json\n'+JSON.stringify({findings,rejected})+'\n\x60\x60\x60';
const high={claim:'missing authorization',severity:'high',category:'security',evidence:'missing ownership check',file:'auth.ts'};
const low={claim:'rename variable',severity:'low',category:'style',evidence:'local naming'};
const graph=()=>buildEvidenceGraph([{agent:'build',success:true,text:block([high,low])},{agent:'plan',success:true,text:block([], [{claim:high.claim,reason:'needs context'}])}],undefined,'private unselected task sentinel');
function bridge(t,id,verdict,extra=''){
  const dir=mkdtempSync(join(tmpdir(),'consilium-claim-review-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const script=join(dir,'agent.mjs');
  writeFileSync(script,"let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw);"+extra+"const c=JSON.parse(p.task);if(c.kind!=='consilium.claim-review'||p.task.includes('private unselected task sentinel'))process.exit(3);const v={schemaVersion:1,kind:'consilium.claim-verdicts',packetId:c.packetId,verdicts:c.claims.map(x=>({claimId:x.id,verdict:"+JSON.stringify(verdict)+",reason:'advisory evidence assessment'}))};console.log(JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:JSON.stringify(v)}));");
  return {id,kind:'custom',transport:'stdio',executable:process.execPath,args:[script]};
}
function policy(agents){return {registry:{schemaVersion:1,allowExport:true,agents},agentIds:agents.map(a=>a.id),maxClaims:1,timeoutMs:10000,concurrency:2};}
test('external review selects contested/high-severity claims deterministically and rejects alias routes',t=>{
  const g=graph(),ids=selectExternalClaims(g,1);
  assert.equal(g.claims.find(c=>c.id===ids[0]).claim,high.claim);
  const a=bridge(t,'a','supported');
  assert.throws(()=>parseExternalReviewPolicy(policy([a,{...a,id:'alias'}])),/duplicate execution route/);
  const p=policy([a]);assert.throws(()=>parseExternalReviewPolicy({...p,registry:{...p.registry,allowExport:false}}),/export consent/);
  assert.throws(()=>parseExternalReviewPolicy({...p,maxClaims:6}),/externalReviewPolicy/);
});
test('bounded independent claim review preserves contradictions, never changes original evidence graph',async t=>{
  const g=graph(),before=JSON.stringify(g);
  const p=policy([bridge(t,'a','supported'),bridge(t,'b','unsupported')]);
  const r=await reviewExternalClaims(g,p);
  assert.equal(r.status,'completed',JSON.stringify(r));assert.equal(r.advisory,true);
  assert.equal(r.claimIds.length,1);assert.equal(r.omittedClaims,1);
  assert.deepEqual(r.claims.map(c=>[c.supported,c.unsupported,c.uncertain,c.pattern]),[[1,1,0,'contradictory']]);
  assert.ok(r.observations.every(o=>o.status==='valid'&&o.requestId&&o.routeKey));
  assert.equal(JSON.stringify(g),before);
});
test('invalid reviewer verdict is not a vote; cancelled review never dispatches',async t=>{
  const g=graph(),p=policy([bridge(t,'a','supported'),bridge(t,'b','bad')]);
  const r=await reviewExternalClaims(g,p);
  assert.equal(r.status,'partial');assert.equal(r.claims[0].supported,1);assert.equal(r.observations[1].status,'invalid');
  const controller=new AbortController();controller.abort();
  const stopped=await reviewExternalClaims(g,p,{signal:controller.signal});
  assert.equal(stopped.status,'skipped');assert.equal(stopped.reason,'cancelled');assert.equal(stopped.observations.length,0);
  await assert.rejects(()=>reviewExternalClaims(g,p,{localOnly:true}),/localOnly/);
});
test('real council runs external claims after chair, keeps findings and reports unknown total cost',async t=>{
  const f=createFakeOpenCode("emit("+JSON.stringify(block([high,low]))+");console.log(JSON.stringify({type:'step_finish',part:{cost:0.01,tokens:{input:10,output:5}}}));");
  t.after(()=>cleanupDir(f.dir));
  const p=policy([bridge(t,'a','unsupported')]);
  const c=createFakeConfig(f.opencodePath,f.dir,{readOnly:true,findings:true,externalReviewPolicy:p});
  const r=await new Consilium(c).run('private unselected task sentinel');
  assert.equal(r.success,true,JSON.stringify(r.metadata));assert.equal(r.metadata.externalReview.status,'completed');
  assert.equal(r.metadata.externalReview.claims[0].pattern,'objection-reported');
  assert.ok(r.metadata.evidenceGraph.claims.some(c=>c.claim===high.claim));
  assert.match(r.chair.text,/missing authorization/);
  assert.equal(r.metadata.costTelemetry,'missing');assert.equal(r.metadata.cost,undefined);assert.equal(r.usage.cost,undefined);
  assert.ok(r.metadata.reportedCostSubtotal>0);
});
test('external policy trust, replay and monetary safety preflight',async t=>{
  const f=createFakeOpenCode("throw new Error('must not dispatch');");t.after(()=>cleanupDir(f.dir));
  const p=policy([bridge(t,'a','supported')]);
  const c=createFakeConfig(f.opencodePath,f.dir,{readOnly:true,findings:true,externalReviewPolicy:p});
  for(const override of [{localOnly:true},{readOnly:false},{findings:false},{maxCost:0},{isolate:true},{session:'bad'},{autoApprove:true}])await assert.rejects(()=>new Consilium({...c,...override}).run('synthetic'),/externalReviewPolicy/);
  const conf=mergeWithDefaults(c),clone=cloneConfig(conf);clone.externalReviewPolicy.agentIds[0]='changed';assert.equal(conf.externalReviewPolicy.agentIds[0],'a');
  const path=join(f.dir,'consilium.config.json');writeFileSync(path,JSON.stringify(c));
  assert.equal(loadConfig(path,{trustProjectConfig:false}).config.externalReviewPolicy,undefined);
  assert.deepEqual(loadConfig(path,{trustProjectConfig:true}).config.externalReviewPolicy,p);
  assert.throws(()=>applyReplayPlan(conf,{metadata:{runtime:'opencode'}}),/External review replay/);
  assert.throws(()=>createBenchmarkRunner(conf),/forbids external review/);
});
test('offline route ranking deduplicates receipts, excludes conflicting and stale routes, has sample floor',t=>{
  const a=bridge(t,'a','supported'),b=bridge(t,'b','supported'),c=bridge(t,'c','supported'),reg=policy([a,b,c]).registry;
  const row=(agent,status,durationMs=10)=>({agentId:agent.id,routeKey:externalRouteKey(agent),requestId:randomUUID(),status,durationMs});
  const obs=[...Array.from({length:5},()=>row(a,'valid')),...Array.from({length:4},()=>row(b,'valid')),row(b,'invalid'),row(c,'valid')];
  const reports=obs.map(o=>({schemaVersion:1,advisory:true,observations:[o]}));
  const duplicate=reports[0];
  const conflict=row(c,'valid');
  reports.push(duplicate,{schemaVersion:1,advisory:true,observations:[conflict]},{schemaVersion:1,advisory:true,observations:[{...conflict,status:'invalid'}]},{schemaVersion:1,advisory:true,observations:[{...row(a,'valid'),routeKey:'stale'}]});
  const result=summarizeExternalReviewHistory(reg,reports);
  assert.deepEqual(result.recommended,['a','b']);
  assert.equal(result.metrics[0].samples,5);assert.equal(result.metrics[1].validRate,.8);assert.equal(result.metrics[2].samples,1);
  assert.equal(result.conflictingRequestIds,1);assert.equal(result.historyTrust,'caller-supplied-unverified');
});
test('MCP external API defaults denied, uses server-owned registry and explicit export consent',async t=>{
  const a=bridge(t,'a','supported');
  const dir=mkdtempSync(join(tmpdir(),'consilium-external-mcp-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  // Generic stdio reply for direct MCP dispatch, not claim-review packet.
  writeFileSync(a.args[0],"let raw='';for await(const chunk of process.stdin)raw+=chunk;const p=JSON.parse(raw);console.log(JSON.stringify({schemaVersion:1,kind:'consilium.external-result',requestId:p.requestId,packetId:p.packetId,agentId:p.agentId,status:'completed',text:'Advisory'}));");
  const path=join(dir,'registry.json');writeFileSync(path,JSON.stringify(policy([a]).registry));
  const old=Object.fromEntries(['CONSILIUM_EXTERNAL_REGISTRY','CONSILIUM_EXTERNAL_MCP_EXPORT'].map(k=>[k,process.env[k]]));
  t.after(()=>{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const call=async(name,args)=>(await handleMcpRequest({jsonrpc:'2.0',id:10,method:'tools/call',params:{name,arguments:args}})).result;
  delete process.env.CONSILIUM_EXTERNAL_REGISTRY;delete process.env.CONSILIUM_EXTERNAL_MCP_EXPORT;
  assert.equal((await call('consilium_external_agents',{})).isError,true);
  process.env.CONSILIUM_EXTERNAL_REGISTRY=path;
  const listed=await call('consilium_external_agents',{});assert.equal(JSON.parse(listed.content[0].text).agents[0].id,'a');assert.ok(!listed.content[0].text.includes(a.executable));
  assert.equal((await call('consilium_external_agents',{registry:path})).isError,true);
  const args={agent_ids:['a'],task:'synthetic',export_consent:true,timeout_ms:10000};
  assert.equal((await call('consilium_external_dispatch',args)).isError,true);
  process.env.CONSILIUM_EXTERNAL_MCP_EXPORT='1';
  assert.equal((await call('consilium_external_dispatch',{...args,export_consent:false})).isError,true);
  assert.equal((await call('consilium_external_dispatch',{...args,executable:a.executable})).isError,true);
  const history=await call('consilium_external_history',{reports:[]});assert.equal(JSON.parse(history.content[0].text).recommended.length,0);
  const result=await call('consilium_external_dispatch',args);
  assert.equal(result.isError,undefined,JSON.stringify(result));assert.equal(JSON.parse(result.content[0].text).successful,1);
});

test('cancel during external phase terminates advisory dispatch and preserves completed evidence',async t=>{
  const f=createFakeOpenCode("emit("+JSON.stringify(block([high]))+");");t.after(()=>cleanupDir(f.dir));
  const marker=join(f.dir,'external-started');
  const p=policy([bridge(t,'a','supported',"const fs=await import('node:fs');fs.writeFileSync("+JSON.stringify(marker)+",'started');await new Promise(r=>setTimeout(r,15000));")]);
  const c=createFakeConfig(f.opencodePath,f.dir,{readOnly:true,findings:true,externalReviewPolicy:p});
  const council=new Consilium(c);
  const pending=council.run('private unselected task sentinel');
  const deadline=Date.now()+10000;
  while(!existsSync(marker)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
  try{assert.ok(existsSync(marker),'external phase did not start');}finally{council.cancel();}
  const r=await pending;
  assert.equal(r.success,false);assert.equal(r.metadata.cancelled,true);
  assert.ok(r.metadata.evidenceGraph.claims.some(c=>c.claim===high.claim));
  assert.equal(r.metadata.externalReview.observations[0].receiptStatus,'cancelled');
  assert.equal(r.metadata.externalReview.observations[0].verdicts,undefined);
});
test('MCP cancellation reaches active external subprocess and no late advisory is accepted',async t=>{
  const a=bridge(t,'a','supported');
  const dir=mkdtempSync(join(tmpdir(),'consilium-external-cancel-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const marker=join(dir,'started');
  writeFileSync(a.args[0],"import {writeFileSync} from 'node:fs';let raw='';for await(const chunk of process.stdin)raw+=chunk;writeFileSync("+JSON.stringify(marker)+",'started');await new Promise(r=>setTimeout(r,15000));");
  const path=join(dir,'registry.json');writeFileSync(path,JSON.stringify(policy([a]).registry));
  const old=Object.fromEntries(['CONSILIUM_EXTERNAL_REGISTRY','CONSILIUM_EXTERNAL_MCP_EXPORT'].map(k=>[k,process.env[k]]));
  t.after(()=>{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  process.env.CONSILIUM_EXTERNAL_REGISTRY=path;process.env.CONSILIUM_EXTERNAL_MCP_EXPORT='1';
  const {cancelActiveConsilium,getActiveRunRequestId}=await import('../dist/interfaces/mcp/handlers/shared.js');
  const pending=handleMcpRequest({jsonrpc:'2.0',id:123,method:'tools/call',params:{name:'consilium_external_dispatch',arguments:{agent_ids:['a'],task:'synthetic',export_consent:true,timeout_ms:10000}}});
  const deadline=Date.now()+5000;
  while(!existsSync(marker)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
  try{assert.ok(existsSync(marker));assert.equal(getActiveRunRequestId(),123);}finally{cancelActiveConsilium();}
  const r=(await pending).result;
  assert.equal(r.isError,true);const batch=JSON.parse(r.content[0].text);assert.equal(batch.cancelled,true);
  assert.equal(batch.results[0].receipt.status,'cancelled');assert.equal(getActiveRunRequestId(),undefined);
});

test('external review HTML projection escapes untrusted reviewer text and distinguishes advice from evidence',async()=>{
  const {renderEvidenceReport}=await import('../dist/domain/artifacts/evidence-report.js');
  const html=renderEvidenceReport({externalReview:{schemaVersion:1,advisory:true,status:'partial',omittedClaims:1,graphIncomplete:true,claims:[{claimId:'c_test',pattern:'contradictory',supported:1,unsupported:1,uncertain:0}],observations:[{agentId:'<script>bad</script>',status:'valid',verdicts:[{claimId:'c_test',verdict:'supported',reason:'<img src=x onerror=alert(1)>'}]}]}});
  assert.match(html,/External advisory review/);assert.match(html,/not verified findings/);assert.match(html,/contradictory/);assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<script>|<img/);
});
