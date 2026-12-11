import {execFileSync} from 'node:child_process';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {processCreationIdentity,windowsPowerShell} from '../dist/infrastructure/managed-process-identity.js';

const options={encoding:'utf8',timeout:8000,maxBuffer:1024*1024,windowsHide:true,stdio:['ignore','pipe','pipe']};

function bracket(pids,before,listeners,after){
 const first=new Map(before.map(row=>[row.pid,row])),last=new Map(after.map(row=>[row.pid,row]));
 const unstablePids=[...new Set(pids)].filter(pid=>{
  const a=first.get(pid),b=last.get(pid);
  return Boolean(a)!==Boolean(b)||a&&(a.identity!==b?.identity||a.startedAt!==b?.startedAt);
 });
 return {status:'observed',processes:after.filter(row=>!unstablePids.includes(row.pid)),listeners,unstablePids};
}

// Windows exposes both process creation times and TCP owner PIDs without
// connecting to the service. Unsupported hosts must supply separate evidence.
export function observeLocalWindows(ports,pids){
 if(process.platform!=='win32')return {status:'unavailable'};
 const portList=ports.filter(x=>Number.isSafeInteger(x)&&x>=1024&&x<=65535);
 const pidList=pids.filter(x=>Number.isSafeInteger(x)&&x>0&&x<=2147483647);
 if(portList.length!==ports.length||pidList.length!==pids.length||!ports.length||!pids.length)return {status:'unavailable'};
 // Only validated decimal integers interpolate into the fixed query.
 const query=`$ErrorActionPreference='Stop'
 function Read-Processes { Get-Process -Id @(${[...new Set(pidList)].join(',')}) -ErrorAction SilentlyContinue | ForEach-Object {
   $started=$_.StartTime
   if ($null -eq $started) { @{pid=[int]$_.Id; startedAt=$null; identity=$null} }
   else {
     $utc=$started.ToUniversalTime()
     @{pid=[int]$_.Id; startedAt=$utc.ToString('o'); identity=('win32:' + $utc.Ticks.ToString())}
   }
 } }
 $before=@(Read-Processes)
 $ports=@(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in @(${portList.join(',')}) } | ForEach-Object {
   @{port=[int]$_.LocalPort; pid=[int]$_.OwningProcess}
 })
 $after=@(Read-Processes)
 @{before=$before;after=$after;listeners=$ports} | ConvertTo-Json -Compress -Depth 4`;
 try{
  const result=parseStrictJson(execFileSync(windowsPowerShell(),['-NoProfile','-NonInteractive','-Command',query],options).trim());
  return bracket(pidList,result.before,result.listeners,result.after);
 }catch{return {status:'unavailable'};}
}

export function observeLocalLinux(ports,pids){
 if(process.platform!=='linux'||!ports.length||!pids.length||ports.some(x=>!Number.isSafeInteger(x)||x<1024||x>65535)||
    pids.some(x=>!Number.isSafeInteger(x)||x<1||x>2147483647))return {status:'unavailable'};
 const env={...process.env,LC_ALL:'C',TZ:'UTC'};
 try{
  const sample=()=>execFileSync('/usr/bin/ps',['-eo','pid=,lstart='],{...options,env}).trim().split('\n').flatMap(row=>{
   const match=/^\s*(\d+)\s+(.+)$/.exec(row);
   if(!match||!pids.includes(Number(match[1])))return [];
   const started=Date.parse(match[2]+' UTC');
   return [{pid:Number(match[1]),startedAt:Number.isFinite(started)?new Date(started).toISOString():null,identity:processCreationIdentity(Number(match[1]))}];
  });
  const before=sample();
  const sockets=execFileSync('/usr/bin/ss',['-H','-ltnp'],{...options,env}).trim().split('\n');
  const listeners=sockets.flatMap(row=>{
   const port=Number(row.trim().split(/\s+/)[3]?.split(':').at(-1));
   if(!ports.includes(port))return [];
   const owners=[...row.matchAll(/\bpid=(\d+)\b/g)];
   return owners.length?owners.map(m=>({port,pid:Number(m[1])})):[{port,pid:null}];
  });
  return bracket(pids,before,listeners,sample());
 }catch{return {status:'unavailable'};}
}
