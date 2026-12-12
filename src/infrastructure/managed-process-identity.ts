import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function windowsPowerShell(){
  return join(process.env.SystemRoot ?? 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
}

/** Creation identity from the operating system. Unknown platforms and denied
 * telemetry leave recovery evidence unresolved without blocking normal work. */
export function processCreationIdentity(pid:number,expectedParentPid?:number):string|undefined {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) return undefined;
  try {
    if (process.platform === 'win32') {
      if(expectedParentPid!==undefined)return undefined;
      const command = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`;
      const stamp = execFileSync(windowsPowerShell(), ['-NoProfile','-NonInteractive','-Command',command], {
        timeout:3000, maxBuffer:4096, encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','pipe'],
      }).trim();
      return /^\d{17,19}$/.test(stamp) ? `win32:${stamp}` : undefined;
    }
    if (process.platform === 'linux') {
      const bootId = readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
      const processStat = readFileSync(`/proc/${pid}/stat`,'utf8');
      // The command name may contain spaces and closing parentheses. Field 3
      // follows the last parenthesis, and field 22 is the creation tick.
      const fields=processStat.slice(processStat.lastIndexOf(')') + 1).trim().split(/\s+/);
      if(expectedParentPid!==undefined&&Number(fields[1])!==expectedParentPid)return undefined;
      const stamp=fields[19];
      return /^[a-f0-9-]{36}$/.test(bootId) && /^\d+$/.test(stamp) ? `linux:${bootId}:${stamp}` : undefined;
    }
  } catch { return undefined; }
  return undefined;
}

export type ManagedProcessTarget={pid:number;identity:string};
export type ProcessRssObservation={status:'observed';rssBytes:number}|{status:'unavailable'|'identity-mismatch'};

const validPid=(pid:number)=>Number.isSafeInteger(pid)&&pid>=1&&pid<=2147483647;
const validIdentity=(identity:string)=>typeof identity==='string'&&/^(?:win32:\d{17,19}|linux:[a-f0-9-]{36}:\d+)$/.test(identity);
export function parseManagedProcessTarget(line:string):ManagedProcessTarget|undefined {
  const match=/^CONSILIUM_JOB_TARGET ([1-9]\d*) ((?:win32:\d{17,19}|linux:[a-f0-9-]{36}:\d+))$/.exec(line);
  if(!match||match[0]!==line||!validPid(Number(match[1])))return undefined;
  return {pid:Number(match[1]),identity:match[2]};
}

/** Read-only measurement, never process ownership or termination authority.
 * Identity must match on both sides of a memory observation. Unknown values
 * and process disappearance never become zero RSS. */
const windowsRssQuery=(pid:number)=>`$ErrorActionPreference='Stop'; $p=Get-Process -Id ${pid}; $a=$p.StartTime.ToUniversalTime().Ticks; $rss=$p.WorkingSet64; $b=(Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks; "$a,$rss,$b"`;
function windowsRss(raw:string,identity:string):ProcessRssObservation {
  const match=/^(\d{17,19}),(\d+),(\d{17,19})$/.exec(raw.trim());
  if(!match)return {status:'unavailable'};
  if(`win32:${match[1]}`!==identity||`win32:${match[3]}`!==identity)return {status:'identity-mismatch'};
  return rssValue(Number(match[2]));
}
function rssValue(rssBytes:number):ProcessRssObservation {
  return Number.isSafeInteger(rssBytes)&&rssBytes>0?{status:'observed',rssBytes}:{status:'unavailable'};
}
function linuxRss(status:string):ProcessRssObservation {
  const match=/^VmRSS:[ \t]+(\d+)[ \t]+kB[ \t]*$/m.exec(status);
  return rssValue(match?Number(match[1])*1024:0);
}
export function observeProcessRss(target:ManagedProcessTarget):ProcessRssObservation {
  if(!validPid(target.pid)||!validIdentity(target.identity))return {status:'unavailable'};
  const {pid,identity}=target;
  try {
    if(process.platform==='win32'&&identity.startsWith('win32:')){
      const raw=execFileSync(windowsPowerShell(),['-NoProfile','-NonInteractive','-Command',windowsRssQuery(pid)],{timeout:3000,maxBuffer:4096,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
      return windowsRss(raw,identity);
    }
    if(process.platform==='linux'&&identity.startsWith('linux:')){
      const before=processCreationIdentity(pid);
      if(!before)return {status:'unavailable'};
      if(before!==identity)return {status:'identity-mismatch'};
      const status=readFileSync(`/proc/${pid}/status`,'utf8'),after=processCreationIdentity(pid);
      if(!after)return {status:'unavailable'};
      if(after!==identity)return {status:'identity-mismatch'};
      return linuxRss(status);
    }
  }catch{}
  return {status:'unavailable'};
}

/** Asynchronous sampler for live orchestration; does not block the Node event loop. */
export async function observeProcessRssAsync(target:ManagedProcessTarget):Promise<ProcessRssObservation> {
  if(!validPid(target.pid)||!validIdentity(target.identity))return {status:'unavailable'};
  const {pid,identity}=target;
  try {
    if(process.platform==='win32'&&identity.startsWith('win32:')){
      const {stdout}=await promisify(execFile)(windowsPowerShell(),['-NoProfile','-NonInteractive','-Command',windowsRssQuery(pid)],
        {timeout:3000,maxBuffer:4096,encoding:'utf8',windowsHide:true});
      return windowsRss(stdout,identity);
    }
    if(process.platform==='linux'&&identity.startsWith('linux:')){
      const bootId=(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim();
      const stamp=async()=>{
        const raw=await readFile(`/proc/${pid}/stat`,'utf8');
        return raw.slice(raw.lastIndexOf(')')+1).trim().split(/\s+/)[19];
      };
      if(!/^[a-f0-9-]{36}$/.test(bootId))return {status:'unavailable'};
      const before=await stamp();
      if(!/^\d+$/.test(before))return {status:'unavailable'};
      if(`linux:${bootId}:${before}`!==identity)return {status:'identity-mismatch'};
      const status=await readFile(`/proc/${pid}/status`,'utf8'),after=await stamp();
      if(!/^\d+$/.test(after))return {status:'unavailable'};
      if(after!==before)return {status:'identity-mismatch'};
      return linuxRss(status);
    }
  }catch{}
  return {status:'unavailable'};
}
