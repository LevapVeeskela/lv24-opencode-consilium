/** Bounded host telemetry; a snapshot, not an allocation or capacity guarantee. */
import * as os from 'node:os';
import {execFile} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {existsSync} from 'node:fs';

export interface NvidiaGpu {
  index:number;
  name:string;
  totalMiB:number;
  freeMiB:number;
  usedMiB:number;
  utilizationPercent:number|null;
}
export function parseNvidiaSnapshot(stdout:string):NvidiaGpu[]{
  const rows=stdout.trim().split(/\r?\n/).filter(Boolean);
  if(!rows.length||rows.length>64)throw new Error('Invalid GPU row count');
  const seen=new Set<number>();
  const integer=(s:string)=>/^\d+$/.test(s)&&Number.isSafeInteger(Number(s))?Number(s):NaN;
  return rows.map(row=>{
    const f=row.split(',').map(s=>s.trim());
    if(f.length!==6)throw new Error('Invalid GPU row');
    const [index,name,total,free,used,util]=f;
    const i=integer(index),t=integer(total),a=integer(free),u=integer(used);
    const p=util==='[N/A]'||util==='N/A'||util==='[Not Supported]'?null:integer(util);
    if(!Number.isSafeInteger(i)||seen.has(i)||!name||name.length>200||/[\x00-\x1f\x7f]/.test(name)||!Number.isSafeInteger(t)||t<=0||!Number.isSafeInteger(a)||a>t||!Number.isSafeInteger(u)||u>t||(p!==null&&(!Number.isSafeInteger(p)||p>100)))throw new Error('Invalid GPU values');
    seen.add(i);
    return {index:i,name,totalMiB:t,freeMiB:a,usedMiB:u,utilizationPercent:p};
  });
}
function nvidiaBinary():string|undefined{
  const root=process.env.SystemRoot??'C:\\Windows';
  const candidates=process.platform==='win32'&&isAbsolute(root)?[join(root,'System32','nvidia-smi.exe')]:process.platform==='linux'?['/usr/bin/nvidia-smi','/usr/lib/wsl/lib/nvidia-smi']:[];
  return candidates.find(p=>existsSync(p));
}
export async function inspectHardware(){
  const logicalCpus=os.cpus().length;
  const host={platform:os.platform(),arch:os.arch(),logicalCpus,availableParallelism:os.availableParallelism?.()??logicalCpus,ramTotalBytes:os.totalmem(),ramFreeBytes:os.freemem()};
  const executable=nvidiaBinary();
  if(!executable)return {host,nvidia:{status:'not-detected' as const,gpus:[] as NvidiaGpu[]}};
  try{
    const stdout=await new Promise<string>((resolve,reject)=>execFile(executable,['--query-gpu=index,name,memory.total,memory.free,memory.used,utilization.gpu','--format=csv,noheader,nounits'],{shell:false,cwd:join(executable,'..'),timeout:2500,maxBuffer:64*1024,windowsHide:true,encoding:'utf8'},(error,out)=>error?reject(error):resolve(out)));
    return {host,nvidia:{status:'ok' as const,gpus:parseNvidiaSnapshot(stdout)}};
  }catch{return {host,nvidia:{status:'unavailable' as const,gpus:[] as NvidiaGpu[]}};}
}

/** Fresh free-memory sample for one explicitly selected GPU, or RAM-only.
 * No summation across GPUs and no assumption that a daemon obeys placement. */
export async function sampleResourceFree(gpuIndex?:number){
  if(gpuIndex===undefined)return {vramMiB:0,ramMiB:Math.floor(os.freemem()/1048576)};
  const hardware=await inspectHardware();
  const gpu=hardware.nvidia.status==='ok'?hardware.nvidia.gpus.find(g=>g.index===gpuIndex):undefined;
  return gpu?{vramMiB:gpu.freeMiB,ramMiB:Math.floor(os.freemem()/1048576)}:undefined;
}
