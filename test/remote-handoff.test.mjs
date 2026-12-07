import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fetchRemoteChange,parseRemoteChangeRef,getRemoteText} from '../dist/infrastructure/remote-changeset.js';
import {loadImportedChangeSet} from '../dist/infrastructure/changeset.js';
import {commandFetchChange} from '../dist/interfaces/cli/commands/fetch-change.js';
import {commandRelayReview} from '../dist/interfaces/cli/commands/relay-review.js';
import {parseArgs} from '../dist/interfaces/cli/args.js';
import {buildRelayHandoff,requestRelayHandoff,parseHandoffVerdicts} from '../dist/index.js';

const patch='diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n';
const base='a'.repeat(40),head='b'.repeat(40);
const gh={number:1,base:{sha:base,repo:{full_name:'owner/repo'}},head:{sha:head},changed_files:1,additions:1,deletions:1};
const gl={iid:1,references:{full:'group/project!1'},diff_refs:{base_sha:base,head_sha:head},changes_count:'1'};
function transport(before,after=before,body=patch){
 const calls=[];
 return {calls,get:async(url,headers,timeoutMs,maxBytes)=>{calls.push({url,headers,timeoutMs,maxBytes});return calls.length===2?body:JSON.stringify(calls.length===1?before:after);}};
}
test('remote GitHub import uses fixed HTTPS endpoint and stable metadata around diff',async t=>{
 const f=transport(gh);const r=await fetchRemoteChange('github:owner/repo#1',{get:f.get,token:'synthetic-test-secret'});
 assert.equal(r.manifest.complete,true);assert.equal(r.patch,patch);assert.equal(r.manifest.headSha,head);
 assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.url==='https://api.github.com/repos/owner/repo/pulls/1'&&c.headers.Authorization==='Bearer synthetic-test-secret'));
 assert.equal(f.calls[1].headers.Accept,'application/vnd.github.diff');
 assert.ok(!JSON.stringify(r).includes('synthetic-test-secret'));
 const dir=mkdtempSync(join(tmpdir(),'remote-bundle-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'bundle.json');writeFileSync(file,JSON.stringify(r));
 assert.equal(loadImportedChangeSet(file).provenance.complete,true);
 writeFileSync(file,JSON.stringify({...r,patch:patch+'tampered'}));
 assert.throws(()=>loadImportedChangeSet(file),/SHA-256/);
});
test('remote GitLab import stays conservative about completeness, checks encoded project and auth',async()=>{
 const f=transport(gl);const r=await fetchRemoteChange('gitlab:group/project#1',{get:f.get,token:'synthetic-gl'});
 assert.equal(r.manifest.complete,false);
 assert.equal(f.calls[1].url,'https://gitlab.com/api/v4/projects/group%2Fproject/merge_requests/1/raw_diffs');
 assert.ok(f.calls.every(c=>c.headers['PRIVATE-TOKEN']==='synthetic-gl'));
});
test('remote fetch rejects moved refs, invalid identity and malformed reference; count mismatch incomplete',async()=>{
 await assert.rejects(()=>fetchRemoteChange('github:owner/repo#1',{get:transport(gh,{...gh,head:{sha:'c'.repeat(40)}}).get}),/moved/);
 await assert.rejects(()=>fetchRemoteChange('github:owner/repo#1',{get:transport({...gh,number:2}).get}),/identity/);
 assert.equal((await fetchRemoteChange('github:owner/repo#1',{get:transport({...gh,changed_files:2}).get})).manifest.complete,false);
 for(const r of ['https://example.com','github:owner/repo/extra#1','github:owner/../repo#1','gitlab:group/project#0'])assert.throws(()=>parseRemoteChangeRef(r));
 await assert.rejects(()=>getRemoteText('https://example.com/a',{},1000,100),/Unsupported remote origin/);
});
test('GitHub completeness requires stable and matching line totals, not only file count',async()=>{
 const fetchWith=(metadata,body=patch)=>fetchRemoteChange('github:owner/repo#1',{get:transport(metadata,metadata,body).get});
 assert.equal((await fetchWith({...gh,additions:2,deletions:2})).manifest.complete,false);
 assert.equal((await fetchWith({...gh,additions:undefined})).manifest.complete,false);
 assert.equal((await fetchWith({...gh,deletions:-1})).manifest.complete,false);
 await assert.rejects(()=>fetchRemoteChange('github:owner/repo#1',{get:transport(gh,{...gh,additions:2}).get}),/moved/);
 const twoHunks=patch+'@@ -5 +5 @@\n---old\n+++new\n';
 assert.equal((await fetchWith({...gh,additions:2,deletions:2},twoHunks)).manifest.complete,true);
});
test('fetch-change dry-run performs no network, localOnly rejects explicit fetch',async t=>{
 const logs=[];t.mock.method(console,'log',(...a)=>logs.push(a.join(' ')));
 const args=parseArgs(['fetch-change','--remote-change','github:owner/repo#1','--dry-run']);
 assert.equal(await commandFetchChange(args,{get:()=>{throw Error('must not fetch');}}),0);
 assert.equal(JSON.parse(logs.join('')).network,false);
 await assert.rejects(()=>commandFetchChange({...args,localOnly:true}),/localOnly/);
 assert.throws(()=>parseArgs(['--remote-change','github:owner/repo#1','task']));
});
const c1='c_'+'1'.repeat(64),c2='c_'+'2'.repeat(64);
const artifact=JSON.stringify({version:1,task:'PRIVATE_TASK',metadata:{evidenceGraph:{schemaVersion:1,claims:[{id:c1,claim:'Review authorization',category:'security',status:'reported'},{id:c2,claim:'PRIVATE_OTHER',status:'reported'}],assertions:[{claimId:c1,evidence:'sk-'+'secret1234'.repeat(3),evidenceStatus:'reported'}],objections:[],excluded:[],truncated:false}}});
test('structured handoff sends only selected claims, redacts known secrets and binds packet',()=>{
 const b=buildRelayHandoff(artifact,[c1]);
 assert.equal(b.packet.claims.length,1);assert.equal(b.packet.claims[0].id,c1);
 assert.ok(!b.body.includes('PRIVATE_'));assert.ok(!b.body.includes('secret1234'));
 assert.match(b.packet.packetId,/^[a-f0-9]{64}$/);assert.equal(buildRelayHandoff(artifact,[c1]).packet.packetId,b.packet.packetId);
 assert.throws(()=>buildRelayHandoff(artifact,[c1,c1]),/unique/);
 assert.throws(()=>buildRelayHandoff(artifact,['c_'+'3'.repeat(64)]),/unknown/);
});
test('handoff accepts only complete correlated advisory verdicts and closes relay',async()=>{
 let packet;const calls=[];
 const transport=async(tool,args)=>{
  calls.push(tool);
  if(tool==='relay_create_thread')return {thread:{id:'t'}};
  if(tool==='relay_post'){packet=JSON.parse(args.body);return {message:{id:'q',threadId:'t',seq:1,fromAgent:args.fromAgent,toAgent:args.toAgent}};}
  if(tool==='relay_read')return {thread:{id:'t',status:'open'},nextSeq:2,messages:[{id:'r',threadId:'t',seq:2,fromAgent:'local:reviewer',toAgent:'local:consilium',replyTo:'q',intent:'result',body:JSON.stringify({schemaVersion:1,kind:'consilium.claim-verdicts',packetId:packet.packetId,verdicts:[{claimId:c1,verdict:'uncertain',reason:'Need more evidence'}]})}]};
  return {thread:{id:'t',status:'closed'}};
 };
 const r=await requestRelayHandoff(transport,{artifactText:artifact,claimIds:[c1],reviewer:'local:reviewer',timeoutMs:3000});
 assert.equal(r.assessment.status,'advisory');assert.equal(r.assessment.verdicts[0].verdict,'uncertain');assert.equal(r.receipt.cleanup,'closed');assert.equal(calls.at(-1),'relay_set_status');
 const invalid={schemaVersion:1,kind:'consilium.claim-verdicts',packetId:packet.packetId,verdicts:[{claimId:c2,verdict:'supported',reason:'wrong claim'}]};
 assert.equal(parseHandoffVerdicts(JSON.stringify(invalid),packet.packetId,[c1]).status,'invalid');
 assert.equal(parseHandoffVerdicts(JSON.stringify({...invalid,packetId:'bad'}),packet.packetId,[c1]).status,'invalid');
 await assert.rejects(()=>requestRelayHandoff(()=>{throw Error('must not export');},{artifactText:artifact,claimIds:[c1],reviewer:'local:reviewer',timeoutMs:3000,localOnly:true}),/localOnly/);
});
test('relay CLI structured dry-run previews without spawning; explicit localOnly denies export',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'handoff-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,'run.json');writeFileSync(file,artifact);
 const logs=[];t.mock.method(console,'log',(...a)=>logs.push(a.join(' ')));
 const args=parseArgs(['relay-review','--relay-command','never-spawn-this','--relay-reviewer','local:reviewer','--relay-artifact',file,'--relay-claim',c1,'--dry-run']);
 assert.equal(await commandRelayReview(args),0);assert.equal(JSON.parse(logs.join('')).claims[0].id,c1);
 await assert.rejects(()=>commandRelayReview({...args,localOnly:true}),/localOnly/);
 assert.throws(()=>parseArgs(['--relay-claim',c1,'task']));
});
