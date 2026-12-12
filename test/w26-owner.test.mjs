import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createServer,createConnection} from 'node:net';
import {launchManagedServer,awaitManagedServerCleanup} from '../dist/infrastructure/managed-server-owner.js';
import {observeProcessRss,observeProcessRssAsync,parseManagedProcessTarget,processCreationIdentity} from '../dist/infrastructure/managed-process-identity.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
const STARTUP_MS=process.platform==='win32'?90000:30000;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const env=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','userprofile','home'].includes(k.toLowerCase())));
async function freePort(){
 const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
const accepting=port=>new Promise(r=>{
 const s=createConnection({host:'127.0.0.1',port});const done=v=>{s.destroy();r(v);};s.once('connect',()=>done(true));s.once('error',()=>done(false));s.setTimeout(300,()=>done(false));
});
async function until(fn,ms){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await pause(100);}return false;}
test('target parser rejects malformed identity and PID',()=>{
 assert.deepEqual(parseManagedProcessTarget('CONSILIUM_JOB_TARGET 123 win32:638000000000000000'),{pid:123,identity:'win32:638000000000000000'});
 for(const line of ['CONSILIUM_JOB_TARGET 0 win32:638000000000000000','CONSILIUM_JOB_TARGET 2147483648 win32:638000000000000000','CONSILIUM_JOB_TARGET 123 invalid','CONSILIUM_JOB_TARGET 123 win32:638000000000000000\n'])assert.equal(parseManagedProcessTarget(line),undefined);
});
test('owned target reports actual child identity and RSS, rejects stale identity and never treats exit as zero',{skip:!['win32','linux'].includes(process.platform),timeout:130000},async t=>{
 const x=launchManagedServer(process.execPath,['-e','const b=Buffer.alloc(8*1024*1024,1);setInterval(()=>{if(b[0]!==1)process.exit(1)},1000)'],process.cwd(),env());
 x.child.on('error',()=>{});t.after(()=>awaitManagedServerCleanup(x));
 assert.ok(await until(()=>x.ready||x.closed,STARTUP_MS)&&x.ready);
 assert.ok(x.target,'actual target identity missing');
 const target=x.target;
 assert.notEqual(target.pid,x.child.pid,'wrapper is not target');
 assert.equal(processCreationIdentity(target.pid),target.identity);
 if(process.platform==='linux'){
  assert.equal(processCreationIdentity(target.pid,x.child.pid),target.identity);
  assert.equal(processCreationIdentity(target.pid,process.pid),undefined);
 }
 const sample=observeProcessRss(target);
 assert.equal(sample.status,'observed',JSON.stringify(sample));
 assert.ok(Number.isSafeInteger(sample.rssBytes)&&sample.rssBytes>0);
 assert.equal((await observeProcessRssAsync(target)).status,'observed');
 const wrong=target.identity.replace(/\d$/,d=>d==='0'?'1':'0');
 assert.deepEqual(observeProcessRss({...target,identity:wrong}),{status:'identity-mismatch'});
 assert.deepEqual(await observeProcessRssAsync({...target,identity:wrong}),{status:'identity-mismatch'});
 assert.equal(await awaitManagedServerCleanup(x),true);
 assert.notEqual(observeProcessRss(target).status,'observed');
 assert.notEqual((await observeProcessRssAsync(target)).status,'observed');
});
test('managed Windows Job confirms assigned process and explicit cleanup',{skip:process.platform!=='win32'},async t=>{
 const x=launchManagedServer(process.execPath,['-e','setInterval(()=>{},1000)'],process.cwd(),env());
 x.child.on('error',()=>{});t.after(()=>awaitManagedServerCleanup(x));
 assert.equal(x.mode,'windows-job');assert.ok(await until(()=>x.ready||x.closed,STARTUP_MS)&&x.ready,JSON.stringify({error:'job not ready',exitCode:x.child.exitCode,signal:x.child.signalCode,closed:x.closed,stage:x.startupStage}));
 assert.equal(await awaitManagedServerCleanup(x),true);
 assert.equal(x.closed,true);assert.equal(x.cleaned,true);
});
test('coordinator crash closes owned Windows Job or POSIX group and kills its listening grandchild',{timeout:130000},async t=>{
 const port=await freePort(),module=new URL('../dist/infrastructure/managed-server-owner.js',import.meta.url).href;
 const grand='require("node:net").createServer().listen('+port+',"127.0.0.1");';
 const server='require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(grand)+'],{stdio:"ignore",windowsHide:true});setInterval(()=>{},1000);';
 const code='import {launchManagedServer} from '+JSON.stringify(module)+';const x=launchManagedServer(process.execPath,["-e",'+JSON.stringify(server)+'],process.cwd(),process.env);x.child.on("error",()=>{});x.child.on("close",(c,s)=>{console.log("OWNER_EXIT "+c+" "+s);process.exit(3)});const t=setInterval(()=>{if(x.ready){console.log("JOB_READY");clearInterval(t)}},50);';
 const coordinator=spawn(process.execPath,['--input-type=module','-e',code],{env:env(),cwd:process.cwd(),stdio:['ignore','pipe','ignore'],windowsHide:true});
 let out='';coordinator.stdout.on('data',b=>out+=b);coordinator.on('error',()=>{});
 t.after(async()=>{if(coordinator.exitCode===null&&coordinator.signalCode===null)coordinator.kill();await until(()=>confirmLoopbackClosed(port),8000);});
 assert.ok(await until(async()=>out.includes('JOB_READY')&&await accepting(port),STARTUP_MS),'owned grandchild never listened: '+out.slice(0,200));
 const exited=new Promise(r=>coordinator.once('exit',r));
 assert.equal(coordinator.kill(),true);await exited;
 assert.ok(await until(()=>confirmLoopbackClosed(port),10000),'job grandchild still listening');
});

test('abrupt Windows launcher death kills its assigned listener without a false cleanup receipt',{skip:process.platform!=='win32',timeout:130000},async t=>{
 const port=await freePort();
 const x=launchManagedServer(process.execPath,['-e','require("node:net").createServer().listen('+port+',"127.0.0.1")'],process.cwd(),env());
 x.child.on('error',()=>{});
 t.after(async()=>{if(!x.closed)await awaitManagedServerCleanup(x);});
 assert.ok(await until(async()=>x.ready&&await accepting(port),STARTUP_MS),'assigned child never listened');
 assert.equal(x.child.kill(),true);
 assert.ok(await until(()=>x.closed,10000),'wrapper did not exit');
 assert.ok(await until(()=>confirmLoopbackClosed(port),10000),'owned job still listening');
 assert.equal(await awaitManagedServerCleanup(x),false,'missing terminal proof must not be accepted');
});
test('POSIX watchdog rejects invocation in caller process group',{skip:process.platform==='win32'},async()=>{
 const p=spawn(process.execPath,[fileURLToPath(new URL('../dist/infrastructure/managed-posix-watchdog.js',import.meta.url))],{stdio:['ignore','ignore','ignore']});
 const code=await new Promise(r=>p.once('close',r));
 assert.equal(code,92);
});

test('closing Windows launcher input before startup yields owned cleanup or a no-launch receipt',{skip:process.platform!=='win32',timeout:130000},async t=>{
 const x=launchManagedServer(process.execPath,['-e','setInterval(()=>{},1000)'],process.cwd(),env());
 x.child.on('error',()=>{});t.after(()=>awaitManagedServerCleanup(x));
 x.requestStop();
 assert.ok(await until(()=>x.closed,STARTUP_MS+10000),'wrapper did not exit after EOF');
 assert.equal(await awaitManagedServerCleanup(x),true,JSON.stringify({stage:x.startupStage,code:x.child.exitCode}));
 assert.ok(x.ready||x.startupStage==='not-started');
});
