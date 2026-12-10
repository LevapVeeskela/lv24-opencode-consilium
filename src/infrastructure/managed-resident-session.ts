/** One sequential session bound to its owning coordinator and overall deadline. */
import {randomUUID} from 'node:crypto';
import {runManagedTextSession} from './managed-benchmark.js';
type Infer=Parameters<Parameters<typeof runManagedTextSession>[1]>[0];
type Reply=Awaited<ReturnType<Infer>>;
type Job={prompt:string;ms:number;signal:AbortSignal;resolve:(r:Reply)=>void;reject:(e:Error)=>void};
export function openResidentSession(spec:unknown,maxOutputTokens:number,run:typeof runManagedTextSession=runManagedTextSession){
 const id=randomUUID(),ctl=new AbortController();
 let job:Job|undefined,active=false,closed=false,failed=false,ready=false,calls=0,wake:()=>void=()=>{};
 const notify=()=>wake();
 const terminal=run(spec,async(infer,signal)=>{
  ready=true;
  const abort=()=>notify();signal.addEventListener('abort',abort,{once:true});
  try{
   while(!signal.aborted&&!closed){
    if(!job){await new Promise<void>(r=>{wake=r;if(signal.aborted||closed||job)r();});continue;}
    const j=job;job=undefined;active=true;
    try{if(j.signal.aborted||signal.aborted||closed)throw Error('Resident job cancelled');const r=await infer(j.prompt,j.ms,j.signal);if(j.signal.aborted||signal.aborted||closed)throw Error('Resident job cancelled');calls++;j.resolve(r);}
    catch{failed=true;j.reject(Error('Resident inference unconfirmed'));throw Error('Resident inference failed');}
    finally{active=false;}
   }
   if(signal.aborted||failed||ctl.signal.aborted)throw Error('Resident session cancelled');
  }finally{signal.removeEventListener('abort',abort);}
 },{signal:ctl.signal,maxOutputTokens}).then(r=>r,()=>({status:'unconfirmed',execution:false} as Record<string,unknown>)).finally(()=>{
  closed=true;job?.reject(Error('Resident startup or session failed'));job=undefined;notify();
 });
 return {id,async submit(prompt:string,ms:number,signal:AbortSignal){
  if(closed||failed||active||job||signal.aborted)throw Error('Resident session unavailable');
  const req=new AbortController(),abort=()=>{req.abort();ctl.abort();notify();};
  signal.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,ms);
  const reused=ready&&calls>0;
  try{
   const r=await new Promise<Reply>((resolve,reject)=>{job={prompt,ms,signal:req.signal,resolve,reject};notify();if(signal.aborted)abort();});
   if(req.signal.aborted)throw Error('Resident job deadline');
   return {...r,reused,sessionId:id};
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 },async close(){closed=true;if(active||job){ctl.abort();job?.reject(Error('Resident session closed before dispatch'));job=undefined;}notify();const r=await terminal;return {sessionId:id,status:r.status,execution:r.execution,launchRunId:r.launchRunId,ownedProcessExited:r.ownedProcessExited,leaseStatus:r.leaseStatus,evidenceRecorded:r.evidenceRecorded,failureStage:r.failureStage,calls};}};
}
