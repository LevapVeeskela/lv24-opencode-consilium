import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer,createConnection} from 'node:net';
import {fileURLToPath} from 'node:url';
import {launchManagedServer,awaitManagedServerCleanup} from '../dist/infrastructure/managed-server-owner.js';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const env=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','userprofile','home'].includes(k.toLowerCase())));
async function freePort(){
 const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
const accepting=port=>new Promise(r=>{
 const s=createConnection({host:'127.0.0.1',port});const done=v=>{s.destroy();r(v);};s.once('connect',()=>done(true));s.once('error',()=>done(false));s.setTimeout(300,()=>done(false));
});
async function until(fn,ms){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await pause(100);}return false;}
test('managed Windows Job confirms assigned process and explicit cleanup',{skip:process.platform!=='win32'},async t=>{
 const x=launchManagedServer(process.execPath,['-e','setInterval(()=>{},1000)'],process.cwd(),env());
 x.child.on('error',()=>{});t.after(()=>awaitManagedServerCleanup(x));
 assert.equal(x.mode,'windows-job');assert.ok(await until(()=>x.ready,12000),'job not ready');
 assert.equal(await awaitManagedServerCleanup(x),true);
 assert.equal(x.closed,true);assert.equal(x.cleaned,true);
});
test('coordinator crash closes Windows Job and kills its listening grandchild',{skip:process.platform!=='win32',timeout:30000},async t=>{
 const port=await freePort(),module=new URL('../dist/infrastructure/managed-server-owner.js',import.meta.url).href;
 const grand='require("node:net").createServer().listen('+port+',"127.0.0.1");';
 const server='require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(grand)+'],{stdio:"ignore",windowsHide:true});setInterval(()=>{},1000);';
 const code='import {launchManagedServer} from '+JSON.stringify(module)+';const x=launchManagedServer(process.execPath,["-e",'+JSON.stringify(server)+'],process.cwd(),process.env);x.child.on("error",()=>{});const t=setInterval(()=>{if(x.ready){console.log("JOB_READY");clearInterval(t)}},50);';
 const coordinator=spawn(process.execPath,['--input-type=module','-e',code],{env:env(),cwd:process.cwd(),stdio:['ignore','pipe','ignore'],windowsHide:true});
 let out='';coordinator.stdout.on('data',b=>out+=b);coordinator.on('error',()=>{});
 t.after(async()=>{if(coordinator.exitCode===null&&coordinator.signalCode===null)coordinator.kill();await until(()=>confirmLoopbackClosed(port),8000);});
 assert.ok(await until(async()=>out.includes('JOB_READY')&&await accepting(port),12000),'owned grandchild never listened');
 const exited=new Promise(r=>coordinator.once('exit',r));
 assert.equal(coordinator.kill(),true);await exited;
 assert.ok(await until(()=>confirmLoopbackClosed(port),10000),'job grandchild still listening');
});
