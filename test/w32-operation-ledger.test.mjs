import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {executeManagedOperation} from '../dist/infrastructure/managed-operation-ledger.js';
const module=new URL('../dist/infrastructure/managed-operation-ledger.js',import.meta.url).href;
function fixture(t){
 const leaseDir=mkdtempSync(join(tmpdir(),'consilium-w32-'));
 t.after(()=>rmSync(leaseDir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 return {leaseDir,deviceId:'dev',task:'private synthetic task',configurationHash:'a'.repeat(64),operationId:'one'};
}
test('same id is durable; replay returns only receipt, no answer, no dispatch; changed payload conflicts',async t=>{
 const scope=fixture(t);let calls=0;
 const run=async()=>{calls++;return {status:'completed',execution:true,answer:'private answer'}};
 const a=await executeManagedOperation(scope,run);
 assert.equal(a.operationRecorded,true);assert.equal(a.answer,'private answer');
 const b=await executeManagedOperation(scope,run);
 assert.equal(b.status,'replayed');assert.equal(b.execution,false);assert.equal(b.previousExecution,true);assert.equal(b.answer,undefined);
 assert.equal((await executeManagedOperation({...scope,task:'changed'},run)).status,'operation-conflict');
 assert.equal((await executeManagedOperation({...scope,configurationHash:'b'.repeat(64)},run)).status,'operation-conflict');
 assert.equal((await executeManagedOperation({...scope,operationId:'different'},run)).status,'replayed');
 assert.equal((await executeManagedOperation({...scope,operationId:undefined},run)).status,'replayed');
 assert.equal(calls,1);
 for(const f of readdirSync(scope.leaseDir))assert.doesNotMatch(readFileSync(join(scope.leaseDir,f),'utf8'),/private synthetic task|private answer/);
});
test('implicit identity deduplicates exact task and concurrent callers cannot dispatch',async t=>{
 const scope={...fixture(t),operationId:undefined};let release,entered,calls=0;
 const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
 const first=executeManagedOperation(scope,async()=>{calls++;entered();await gate;return {status:'completed',execution:true}});
 await ready;
 const second=await executeManagedOperation(scope,async()=>{calls++;return {}});
 assert.equal(second.status,'operation-unconfirmed');release();await first;
 assert.equal((await executeManagedOperation(scope,async()=>{calls++;return {}})).status,'replayed');assert.equal(calls,1);
});
test('missing or contradictory evidence and partial execution fail closed',async t=>{
 const scope=fixture(t);let calls=0;
 const run=async()=>{calls++;return {status:'partial',execution:true}};
 const a=await executeManagedOperation(scope,run);assert.equal(a.status,'partial');
 assert.equal((await executeManagedOperation(scope,run)).status,'operation-unconfirmed');
 const terminal=join(scope.leaseDir,readdirSync(scope.leaseDir).find(f=>f.endsWith('.terminal.json')));
 writeFileSync(terminal,'not JSON');
 assert.equal((await executeManagedOperation(scope,run)).status,'operation-unconfirmed');assert.equal(calls,1);
 const changed={...scope,operationId:'other',task:'new synthetic task'};
 const r=await executeManagedOperation(changed,async()=>{const f=join(scope.leaseDir,readdirSync(scope.leaseDir).find(f=>f.endsWith('.intent.json')&&JSON.parse(readFileSync(join(scope.leaseDir,f),'utf8')).operationKey!==a.operationKey));const bytes=readFileSync(f);renameSync(f,f+'.old');writeFileSync(f,bytes);return {status:'completed',execution:true};});
 assert.equal(r.status,'operation-unconfirmed');assert.equal(r.operationRecorded,undefined);
});
test('cross-process crash retains intent and prevents re-dispatch',{timeout:15000},async t=>{
 const scope=fixture(t),marker=join(scope.leaseDir,'entered');
 const code='import {executeManagedOperation} from '+JSON.stringify(module)+';import {writeFileSync} from "node:fs";await executeManagedOperation('+JSON.stringify(scope)+',async()=>{writeFileSync('+JSON.stringify(marker)+',"1");await new Promise(()=>setInterval(()=>{},1000));});';
 const c=spawn(process.execPath,['--input-type=module','-e',code],{stdio:'ignore',windowsHide:true});
 const exit=once(c,'exit');try{for(let i=0;i<100&&!existsSync(marker);i++)await pause(50);assert.ok(existsSync(marker));}finally{c.kill();await exit;}
 let calls=0;const r=await executeManagedOperation(scope,async()=>{calls++;return {status:'completed',execution:true}});
 assert.equal(r.status,'operation-unconfirmed');assert.equal(calls,0);
 assert.equal(readdirSync(scope.leaseDir).filter(f=>f.endsWith('.terminal.json')).length,0);
});

test('missing intent with surviving terminal never fabricates replay or dispatch',async t=>{
 const scope=fixture(t);let calls=0;
 const run=async()=>{calls++;return {status:'completed',execution:true,answer:'synthetic'}};
 await executeManagedOperation(scope,run);
 const intent=join(scope.leaseDir,readdirSync(scope.leaseDir).find(f=>f.endsWith('.intent.json')));
 rmSync(intent);
 for(let i=0;i<2;i++)assert.equal((await executeManagedOperation(scope,run)).status,'operation-unconfirmed');
 assert.equal(calls,1);assert.equal(existsSync(intent),false);
});
test('contradictory completed result without execution proof is not returned as success',async t=>{
 const scope=fixture(t);let calls=0;
 const r=await executeManagedOperation(scope,async()=>{calls++;return {status:'completed',execution:false,answer:'unconfirmed answer'}});
 assert.equal(r.status,'operation-unconfirmed');assert.equal(r.answer,undefined);
 assert.equal((await executeManagedOperation(scope,async()=>{calls++;return {status:'completed',execution:true}})).status,'operation-unconfirmed');assert.equal(calls,1);
});

test('duplicate decoded keys cannot turn an uncertain terminal into a replay',async t=>{
 const scope=fixture(t);let calls=0;
 const run=async()=>{calls++;return {status:'partial',execution:true};};
 await executeManagedOperation(scope,run);
 const file=join(scope.leaseDir,readdirSync(scope.leaseDir).find(f=>f.endsWith('.terminal.json')));
 const raw=readFileSync(file,'utf8').replace('"previousStatus":"partial"','"previousStatus":"partial","previousStatus":"completed"');
 writeFileSync(file,raw);
 assert.equal((await executeManagedOperation(scope,run)).status,'operation-unconfirmed');assert.equal(calls,1);
});
