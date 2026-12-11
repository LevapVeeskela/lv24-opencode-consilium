import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function windowsPowerShell(){
  return join(process.env.SystemRoot ?? 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
}

/** Creation identity from the operating system. Unknown platforms and denied
 * telemetry leave recovery evidence unresolved without blocking normal work. */
export function processCreationIdentity(pid:number):string|undefined {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) return undefined;
  try {
    if (process.platform === 'win32') {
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
      const stamp = processStat.slice(processStat.lastIndexOf(')') + 1).trim().split(/\s+/)[19];
      return /^[a-f0-9-]{36}$/.test(bootId) && /^\d+$/.test(stamp) ? `linux:${bootId}:${stamp}` : undefined;
    }
  } catch { return undefined; }
  return undefined;
}
