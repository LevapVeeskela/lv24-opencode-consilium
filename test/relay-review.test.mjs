import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestRelayReview } from '../dist/application/relay-review.js';
import { createRelayStdioTransport } from '../dist/infrastructure/opencode/relay-stdio.js';
import { parseArgs } from '../dist/interfaces/cli/args.js';

function fake({pages=[],failClose=false,failPost=false}={}) {
  const calls=[];
  const transport=async(tool,args)=>{
    calls.push({tool,args});
    if(tool==='relay_create_thread') return {thread:{id:'t',status:'open'}};
    if(tool==='relay_post') {
      if(failPost) throw new Error('post failed');
      return {message:{id:'q',threadId:'t',seq:1,fromAgent:args.fromAgent,toAgent:args.toAgent}};
    }
    if(tool==='relay_read') return pages.shift()??{thread:{id:'t',status:'closed'},messages:[],nextSeq:args.afterSeq};
    if(tool==='relay_set_status') {
      if(failClose) throw new Error('close failed');
      return {thread:{id:'t',status:'closed'}};
    }
  };
  return {calls,transport};
}
const opts={body:'Review this explicit text',reviewer:'local:codex',timeoutMs:3000};
const message=(seq,overrides={})=>({id:'r'+seq,threadId:'t',seq,fromAgent:'local:codex',toAgent:'local:consilium',replyTo:'q',intent:'result',body:'review result',...overrides});
test('relay review accepts only correlated reviewer response, redacts outgoing and closes',async()=>{
  const f=fake({pages:[{thread:{id:'t',status:'open'},nextSeq:3,messages:[message(2,{replyTo:'other'}),message(3)]}]});
  const secret='sk-'+'AbC123de'.repeat(4);
  const r=await requestRelayReview(f.transport,{...opts,body:opts.body+' '+secret});
  assert.equal(r.status,'completed');
  assert.equal(r.replyId,'r3');
  assert.equal(r.cleanup,'closed');
  assert.ok(!f.calls[1].args.body.includes(secret));
  assert.equal(f.calls.at(-1).tool,'relay_set_status');
});
test('localOnly, self-review and oversized UTF8 fail before any relay operation',async()=>{
  const f=fake();
  for(const o of [{localOnly:true},{reviewer:'local:consilium'},{body:'😀'.repeat(9000)}]) {
    await assert.rejects(()=>requestRelayReview(f.transport,{...opts,...o}));
  }
  assert.equal(f.calls.length,0);
});
test('relay reports unconfirmed close; post and malformed page failures still close',async()=>{
  const f=fake({failClose:true});
  const r=await requestRelayReview(f.transport,opts);
  assert.equal(r.status,'closed');
  assert.equal(r.cleanup,'failed');
  const g=fake({failPost:true});
  await assert.rejects(()=>requestRelayReview(g.transport,opts),/post failed/);
  assert.equal(g.calls.at(-1).tool,'relay_set_status');
  const h=fake({pages:[{thread:{id:'t',status:'open'},messages:[message(1)],nextSeq:1}]});
  await assert.rejects(()=>requestRelayReview(h.transport,opts),/sequence/);
  assert.equal(h.calls.at(-1).tool,'relay_set_status');
});
test('stdio transport performs handshake and validates tool envelope',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'relay-stdio-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const script=join(dir,'server.mjs');
  writeFileSync(script,`
import readline from 'node:readline';
let initialized=false;
for await (const line of readline.createInterface({input:process.stdin})) {
  const r=JSON.parse(line);
  if(r.method==='initialize') console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:'2024-11-05'}}));
  if(r.method==='notifications/initialized') initialized=true;
  if(r.method==='tools/call') console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,result:initialized?{content:[{type:'text',text:JSON.stringify({echo:r.params})}]}:{isError:true,content:[]}}));
}
`);
  const transport=createRelayStdioTransport(process.execPath,[script]);
  assert.deepEqual(await transport('relay_list_threads',{limit:1},5000),{echo:{name:'relay_list_threads',arguments:{limit:1}}});
  assert.throws(()=>createRelayStdioTransport('relative.exe'));
});
test('relay CLI is explicit and cannot leak into ordinary run',()=>{
  const o=parseArgs(['relay-review','--relay-command','/trusted/relay','--relay-reviewer','local:codex','--task-file','review.txt']);
  assert.equal(o.command,'relay-review');
  assert.equal(o.relayReviewer,'local:codex');
  assert.throws(()=>parseArgs(['--relay-reviewer','local:codex','task']));
});

test('relay validates the whole reply page and refuses ambiguous matches',async()=>{
  const invalidCursor=fake({pages:[{thread:{id:'t',status:'open'},nextSeq:9,messages:[message(2)]}]});
  await assert.rejects(()=>requestRelayReview(invalidCursor.transport,opts),/next cursor/);
  assert.equal(invalidCursor.calls.at(-1).tool,'relay_set_status');
  const duplicate=fake({pages:[{thread:{id:'t',status:'open'},nextSeq:3,messages:[message(2),message(3)]}]});
  await assert.rejects(()=>requestRelayReview(duplicate.transport,opts),/Ambiguous/);
  assert.equal(duplicate.calls.at(-1).tool,'relay_set_status');
});
