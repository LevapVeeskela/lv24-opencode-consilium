/** Private POSIX watchdog. Its own detached session is the signal target.
 * Never signal a recorded process ID. This is not a sandbox: a trusted child
 * that creates a new session can escape. On watchdog SIGKILL no cleanup claim. */
import {spawn,execFileSync,type ChildProcess} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {processCreationIdentity} from './managed-process-identity.js';

// Refuse direct invocation in a shared process group. ps is a fixed OS binary.
try{
 const pgid=execFileSync('/bin/ps',['-o','pgid=','-p',String(process.pid)],{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}).trim();
 if(pgid!==String(process.pid))process.exit(92);
}catch{process.exit(92);}
let pending='',started=false,stopping=false,child:ChildProcess|undefined;
const marker=(s:string)=>process.stdout.write(s+'\n');
function terminateGroup(){
 // This process is itself a live member of the private session/group.
 // Signal zero denotes our group, not a stored PID or foreign group.
 try{process.kill(0,'SIGKILL');}catch{process.exit(91);}
}
function stop(){
 if(stopping)return;stopping=true;
 if(!child){terminateGroup();return;}
 // Allow the direct child to be reaped before escalating the whole group.
 try{process.kill(0,'SIGTERM');}catch{terminateGroup();return;}
 setTimeout(terminateGroup,2000);
}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
process.stdin.setEncoding('utf8');
process.stdin.on('error',stop);
process.stdin.on('end',stop);
process.stdout.on('error',stop);
process.stdin.on('data',(s:string)=>{
 if(started){stop();return;}
 pending+=s;
 if(pending.length>65536){stop();return;}
 const n=pending.indexOf('\n');if(n===-1)return;
 if(pending.slice(n+1).length){stop();return;}
 started=true;
 try{
  const req=JSON.parse(pending.slice(0,n)) as {exe:string;args:string[];cwd:string};
  pending='';
  if(!isAbsolute(req.exe)||!isAbsolute(req.cwd)||!Array.isArray(req.args)||req.args.some(x=>typeof x!=='string'))throw Error('Invalid request');
  child=spawn(req.exe,req.args,{cwd:req.cwd,env:process.env,shell:false,stdio:'ignore',detached:false});
  child.once('spawn',()=>{
   const pid=child?.pid,identity=pid===undefined?undefined:processCreationIdentity(pid,process.pid);
   if(pid!==undefined&&identity)marker(`CONSILIUM_JOB_TARGET ${pid} ${identity}`);
   marker('CONSILIUM_JOB_READY');
  });
  child.once('error',terminateGroup);
  child.once('exit',code=>{
   // A group kill alone cannot distinguish a successful worker from a crash.
   if(!stopping&&code===0)process.stdout.write('CONSILIUM_JOB_EXIT_OK\n',terminateGroup);
   else terminateGroup();
  });
 }catch{stop();}
});
