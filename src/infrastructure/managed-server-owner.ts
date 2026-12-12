/** Windows job ownership: suspended launch, kill-on-close, EOF lifetime, no PID lookup. */
import {spawn,type ChildProcess} from 'node:child_process';
import {join,isAbsolute} from 'node:path';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {parseManagedProcessTarget,type ManagedProcessTarget} from './managed-process-identity.js';
const script=[
 "$ErrorActionPreference='Stop'",
 "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)",
 "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
 "$line=[Console]::ReadLine()",
 "if ([string]::IsNullOrWhiteSpace($line)) { exit 69 }",
 "$r=$line | ConvertFrom-Json",
 "Write-Output 'CONSILIUM_JOB_COMPILING'",
 "try { Add-Type -TypeDefinition @'",
 "using System;",
 "using System.IO;",
 "using System.Text;",
 "using System.Threading;",
 "using System.Threading.Tasks;",
 "using System.Runtime.InteropServices;",
 "public static class ConsiliumOwnedJob {",
 " [StructLayout(LayoutKind.Sequential)] struct BasicLimits {",
 "  public long PerProcessUserTimeLimit,PerJobUserTimeLimit;",
 "  public uint LimitFlags;",
 "  public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;",
 "  public uint ActiveProcessLimit;",
 "  public UIntPtr Affinity;",
 "  public uint PriorityClass,SchedulingClass;",
 " }",
 " [StructLayout(LayoutKind.Sequential)] struct IOCounters {public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount,ReadTransferCount,WriteTransferCount,OtherTransferCount;}",
 " [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {",
 "  public BasicLimits BasicLimitInformation; public IOCounters IoInfo;",
 "  public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;",
 " }",
 " [StructLayout(LayoutKind.Sequential)] struct Accounting {",
 "  public long TotalUserTime,TotalKernelTime,ThisPeriodTotalUserTime,ThisPeriodTotalKernelTime;",
 "  public uint TotalPageFaultCount,TotalProcesses,ActiveProcesses,TotalTerminatedProcesses;",
 " }",
 " [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {",
 "  public uint cb;public string lpReserved,lpDesktop,lpTitle;public uint dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;",
 "  public ushort wShowWindow,cbReserved2;public IntPtr lpReserved2,hStdInput,hStdOutput,hStdError;",
 " }",
 " [StructLayout(LayoutKind.Sequential)] struct StartupEx {public Startup StartupInfo;public IntPtr lpAttributeList;}",
 " [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr hProcess,hThread;public uint dwProcessId,dwThreadId;}",
 " [DllImport(\"kernel32.dll\",SetLastError=true,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern IntPtr CreateJobObjectW(IntPtr attrs,string name);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,ref ExtendedLimits info,uint size);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out Accounting info,uint size,IntPtr returned);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);",
 " [DllImport(\"kernel32.dll\",SetLastError=true,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern bool CreateProcessW(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx si,out ProcessInfo pi);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref UIntPtr size);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,UIntPtr attribute,IntPtr value,UIntPtr size,IntPtr previous,IntPtr returned);",
 " [DllImport(\"kernel32.dll\")] static extern void DeleteProcThreadAttributeList(IntPtr list);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long creation,out long exit,out long kernel,out long user);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);",
 " static string Quote(string arg) {",
 "  var b=new StringBuilder();b.Append('\"');int slashes=0;",
 "  foreach(char c in arg){if(c=='\\\\'){slashes++;continue;}if(c=='\"'){b.Append('\\\\',slashes*2+1);b.Append('\"');}else{b.Append('\\\\',slashes);b.Append(c);}slashes=0;}",
 "  b.Append('\\\\',slashes*2);b.Append('\"');return b.ToString();",
 " }",
 " public static int Run(string exe,string[] args,string cwd) {",
 "  IntPtr job=IntPtr.Zero,list=IntPtr.Zero,value=IntPtr.Zero;ProcessInfo pi=new ProcessInfo();bool initialized=false;",
 "  try {",
 "   // Pipe closure is the coordinator lifetime signal; no PID-based authority.",
 "   var parent=Task.Factory.StartNew(()=>Console.In.Read());",
 "   job=CreateJobObjectW(IntPtr.Zero,null);if(job==IntPtr.Zero)return 70;",
 "   var limits=new ExtendedLimits();limits.BasicLimitInformation.LimitFlags=0x2000;",
 "   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))))return 71;",
 "   UIntPtr size=UIntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);",
 "   if(size==UIntPtr.Zero)return 82;",
 "   list=Marshal.AllocHGlobal(checked((int)size.ToUInt64()));",
 "   if(!InitializeProcThreadAttributeList(list,1,0,ref size))return 83;",
 "   initialized=true;value=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(value,job);",
 "   // PROC_THREAD_ATTRIBUTE_JOB_LIST: assignment is atomic with process creation.",
 "   if(!UpdateProcThreadAttribute(list,0,new UIntPtr(0x0002000d),value,new UIntPtr((uint)IntPtr.Size),IntPtr.Zero,IntPtr.Zero))return 84;",
 "   var si=new StartupEx();si.StartupInfo.cb=(uint)Marshal.SizeOf(typeof(StartupEx));si.lpAttributeList=list;",
 "   var cmd=new StringBuilder(Quote(exe));foreach(string arg in args)cmd.Append(' ').Append(Quote(arg));",
 "   if(parent.IsCompleted){Console.WriteLine(\"CONSILIUM_JOB_NOT_STARTED\");Console.Out.Flush();return 72;}",
 "   // Create suspended, already assigned to the private job; no orphan window.",
 "   if(!CreateProcessW(exe,cmd,IntPtr.Zero,IntPtr.Zero,false,0x08080004,IntPtr.Zero,cwd,ref si,out pi))return 73;",
 "   long creation,exit,kernel,user;",
 "   if(GetProcessTimes(pi.hProcess,out creation,out exit,out kernel,out user))Console.WriteLine(\"CONSILIUM_JOB_TARGET \"+pi.dwProcessId+\" win32:\"+DateTime.FromFileTimeUtc(creation).Ticks);",
 "   if(ResumeThread(pi.hThread)==0xffffffff)return 75;",
 "   Console.WriteLine(\"CONSILIUM_JOB_READY\");Console.Out.Flush();",
 "   bool cancelled=false;uint code=1;",
 "   while(true){",
 "    uint wait=WaitForSingleObject(pi.hProcess,100);",
 "    if(wait==0){if(!GetExitCodeProcess(pi.hProcess,out code))return 76;break;}",
 "    if(wait!=258)return 77;",
 "    if(parent.IsCompleted){cancelled=true;break;}",
 "   }",
 "   if(!TerminateJobObject(job,1))return 78;",
 "   for(int i=0;i<50;i++){",
 "    Accounting a;",
 "    if(!QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))return 79;",
 "    if(a.ActiveProcesses==0){Console.WriteLine(\"CONSILIUM_JOB_CLEANED\");Console.Out.Flush();return cancelled?0:unchecked((int)code);}",
 "    Thread.Sleep(100);",
 "   }",
 "   return 80;",
 "  } finally {",
 "   // Job handle is never inherited; close kills all assigned descendants.",
 "   if(initialized)DeleteProcThreadAttributeList(list);",
 "   if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);",
 "   if(value!=IntPtr.Zero)Marshal.FreeHGlobal(value);",
 "   if(job!=IntPtr.Zero)CloseHandle(job);",
 "   if(pi.hThread!=IntPtr.Zero)CloseHandle(pi.hThread);",
 "   if(pi.hProcess!=IntPtr.Zero)CloseHandle(pi.hProcess);",
 "  }",
 " }",
 "}",
 "'@",
 "} catch { exit 85 }",
 "Write-Output 'CONSILIUM_JOB_COMPILED'",
 "$code=[ConsiliumOwnedJob]::Run([string]$r.exe,[string[]]$r.args,[string]$r.cwd)",
 "exit $code",
 ""
].join('\n');
export type ManagedServerOwner={child:ChildProcess;mode:'windows-job'|'posix-watchdog';ready:boolean;target?:ManagedProcessTarget;childExitedOk?:boolean;cleaned:boolean;closed:boolean;startupStage?:'compiling'|'compiled'|'ready'|'not-started';requestStop:()=>void};
export function launchManagedServer(exe:string,args:string[],cwd:string,env:NodeJS.ProcessEnv):ManagedServerOwner{
 if(process.platform!=='win32'){
  const child=spawn(process.execPath,[fileURLToPath(new URL('./managed-posix-watchdog.js',import.meta.url))],{cwd,env,shell:false,detached:true,stdio:['pipe','pipe','ignore']});
  const owner:ManagedServerOwner={child,mode:'posix-watchdog',ready:false,cleaned:false,closed:false,requestStop:()=>{child.stdin?.end();}};
  let pending='';
  child.stdout?.setEncoding('utf8');
  const ready='CONSILIUM_JOB_READY\n';
  child.stdout?.on('data',(s:string)=>{
   if(pending.length>256)return;
   pending+=s;
   if(pending.length>256){owner.ready=false;owner.childExitedOk=false;owner.target=undefined;return;}
   const first=pending.indexOf('\n');
   let markers=pending;
   if(first!==-1&&pending.startsWith('CONSILIUM_JOB_TARGET ')){
    const target=parseManagedProcessTarget(pending.slice(0,first));
    if(!target||!target.identity.startsWith('linux:'))return;
    owner.target=target;markers=pending.slice(first+1);
   }
   owner.childExitedOk=markers===ready+'CONSILIUM_JOB_EXIT_OK\n';
   owner.ready=markers===ready||owner.childExitedOk;
  });
  child.once('close',()=>{owner.closed=true;});
  child.stdin?.on('error',()=>{});
  child.stdin?.write(JSON.stringify({exe,args,cwd})+'\n');
  return owner;
 }
 const root=process.env.SystemRoot??process.env.WINDIR;
 if(!root||!isAbsolute(root))throw Error('Windows system root unavailable');
 const temp=realpathSync.native(tmpdir());
 const helperEnv=Object.fromEntries(Object.entries(env).filter(([k])=>!['temp','tmp','systemroot'].includes(k.toLowerCase())));
 Object.assign(helperEnv,{TEMP:temp,TMP:temp,SystemRoot:root});
 const child=spawn(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd,env:helperEnv,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const owner:ManagedServerOwner={child,mode:'windows-job',ready:false,cleaned:false,closed:false,requestStop:()=>{child.stdin?.end();}};
 let pending='';let invalid=false;
 child.stdout?.setEncoding('utf8');child.stdout?.on('data',(s:string)=>{if(invalid)return;pending+=s;if(pending.length>1024){invalid=true;owner.cleaned=false;return;}let n;while((n=pending.indexOf('\n'))!==-1){const line=pending.slice(0,n).trim();pending=pending.slice(n+1);if(line==='CONSILIUM_JOB_COMPILING'&&!owner.startupStage)owner.startupStage='compiling';else if(line==='CONSILIUM_JOB_COMPILED'&&owner.startupStage==='compiling')owner.startupStage='compiled';else if(line.startsWith('CONSILIUM_JOB_TARGET ')&&owner.startupStage==='compiled'&&!owner.target){const target=parseManagedProcessTarget(line);if(target?.identity.startsWith('win32:'))owner.target=target;else{invalid=true;owner.cleaned=false;}}else if(line==='CONSILIUM_JOB_READY'&&owner.startupStage==='compiled'){owner.startupStage='ready';owner.ready=true;}else if(line==='CONSILIUM_JOB_NOT_STARTED'&&owner.startupStage==='compiled')owner.startupStage='not-started';else if(line==='CONSILIUM_JOB_CLEANED'&&owner.ready&&!owner.cleaned)owner.cleaned=true;else if(line){invalid=true;owner.cleaned=false;}}});
 child.once('close',(code,signal)=>{owner.closed=true;if(invalid||pending.trim())owner.cleaned=false;else if(owner.startupStage==='not-started'&&code===72&&signal===null)owner.cleaned=true;});
 child.stdin?.on('error',()=>{});child.stdin?.write(JSON.stringify({exe,args,cwd})+'\n');return owner;
}
export async function awaitManagedServerCleanup(owner:ManagedServerOwner):Promise<boolean>{
 if(!owner.closed)owner.requestStop();
 for(let i=0;i<60&&!owner.closed;i++)await new Promise(r=>setTimeout(r,100));
 if(!owner.closed){
  // On POSIX killing the watchdog alone could strand its group. Retain the lease.
  if(owner.mode==='posix-watchdog')return false;
  try{owner.child.kill('SIGKILL');}catch{}
  for(let i=0;i<30&&!owner.closed;i++)await new Promise(r=>setTimeout(r,100));
 }
 if(owner.mode==='posix-watchdog'&&owner.closed){
  const pid=owner.child.pid;
  if(pid===undefined)return true;
  // Read-only observation of the original group ID; never signal it to terminate.
  for(let i=0;i<30;i++){
   try{process.kill(-pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH'){owner.cleaned=true;return true;}return false;}
   await new Promise(r=>setTimeout(r,100));
  }
 }
 return owner.closed&&owner.cleaned;
}
