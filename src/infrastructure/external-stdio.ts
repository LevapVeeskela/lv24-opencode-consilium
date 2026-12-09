/** Explicit bridge processes. This is not an OS sandbox. */
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,statSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ExternalAgent,ExternalPacket} from '../domain/external-agent.js';
import {killProcessTree,killTimers} from './opencode/controller.js';

export interface StdioReply {status:'completed'|'timeout'|'cancelled'|'failed';raw?:string;cleanup:'exited'|'termination-requested'|'not-started'}
export interface ExternalProcessSpec {args:string[];input:string;env?:NodeJS.ProcessEnv;maxBytes?:number}
export function invokeExternalProcess(agent:ExternalAgent,signal:AbortSignal,timeoutMs:number,prepare:(cwd:string)=>ExternalProcessSpec):Promise<StdioReply>{
  if(signal.aborted)return Promise.resolve({status:'cancelled',cleanup:'not-started'});
  try{if(!statSync(agent.executable).isFile())throw new Error();}catch{return Promise.resolve({status:'failed',cleanup:'not-started'});}
  let cwd:string;
  try{cwd=mkdtempSync(join(realpathSync.native(tmpdir()),'consilium-external-'));}catch{return Promise.resolve({status:'failed',cleanup:'not-started'});}
  let spec:ExternalProcessSpec;
  try{spec=prepare(cwd);}catch{try{rmSync(cwd,{recursive:true,force:true});}catch{}return Promise.resolve({status:'failed',cleanup:'not-started'});}
  // Do not inherit provider tokens or project-specific environment variables.
  const env:NodeJS.ProcessEnv={};
  for(const name of ['PATH','Path','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL'])if(process.env[name]!==undefined)env[name]=process.env[name];
  Object.assign(env,spec.env);
  return new Promise(resolve=>{
    let child:ReturnType<typeof spawn>;
    try{child=spawn(agent.executable,spec.args,{cwd,env,stdio:['pipe','pipe','ignore'],shell:false,windowsHide:true,detached:process.platform!=='win32'});}
    catch{try{rmSync(cwd,{recursive:true,force:true});}catch{}resolve({status:'failed',cleanup:'not-started'});return;}
    let done=false,bytes=0;const chunks:Buffer[]=[];
    const cleanupDir=()=>{try{rmSync(cwd,{recursive:true,force:true});}catch{}};
    const finish=(status:StdioReply['status'],exited=false,raw?:string)=>{
      if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);
      child.stdin?.destroy();child.stdout?.destroy();
      if(!exited)killProcessTree(child);
      resolve({status,cleanup:exited?'exited':'termination-requested',...(raw!==undefined?{raw}:{})});
    };
    const cancel=()=>finish('cancelled');
    const timer=setTimeout(()=>finish('timeout'),Math.max(1,timeoutMs));
    child.on('error',()=>{finish('failed',true);cleanupDir();});
    child.stdin?.on('error',()=>finish('failed'));
    child.stdout?.on('error',()=>finish('failed'));
    child.stdout?.on('data',(chunk:Buffer)=>{if(done)return;bytes+=chunk.length;if(bytes>(spec.maxBytes??32768)){finish('failed');return;}chunks.push(chunk);});
    child.on('close',code=>{
      const killer=killTimers.get(child);if(killer){clearTimeout(killer);killTimers.delete(child);}
      if(!done){
        if(code!==0)finish('failed',true);
        else{try{finish('completed',true,new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{finish('failed',true);}}
      }
      cleanupDir();
    });
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted){cancel();return;}
    child.stdin?.end(spec.input);
  });
}
export function invokeExternalStdio(agent:ExternalAgent,packet:ExternalPacket,signal:AbortSignal,timeoutMs:number):Promise<StdioReply>{
  if(agent.transport!=='stdio')throw new Error('Invalid stdio agent');
  return invokeExternalProcess(agent,signal,timeoutMs,()=>({args:agent.args,input:JSON.stringify(packet)+'\n'}));
}
