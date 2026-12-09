/** Windows job ownership: suspended launch, kill-on-close, EOF lifetime, no PID lookup. */
import {spawn,type ChildProcess} from 'node:child_process';
import {join} from 'node:path';
const script=[
 "$ErrorActionPreference='Stop'",
 "$line=[Console]::ReadLine()",
 "if ([string]::IsNullOrWhiteSpace($line)) { exit 69 }",
 "$r=$line | ConvertFrom-Json",
 "Add-Type -TypeDefinition @'",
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
 " [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr hProcess,hThread;public uint dwProcessId,dwThreadId;}",
 " [DllImport(\"kernel32.dll\",SetLastError=true,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern IntPtr CreateJobObjectW(IntPtr attrs,string name);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,ref ExtendedLimits info,uint size);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out Accounting info,uint size,IntPtr returned);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);",
 " [DllImport(\"kernel32.dll\",SetLastError=true,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern bool CreateProcessW(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup si,out ProcessInfo pi);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);",
 " [DllImport(\"kernel32.dll\",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);",
 " static string Quote(string arg) {",
 "  var b=new StringBuilder();b.Append('\"');int slashes=0;",
 "  foreach(char c in arg){if(c=='\\\\'){slashes++;continue;}if(c=='\"'){b.Append('\\\\',slashes*2+1);b.Append('\"');}else{b.Append('\\\\',slashes);b.Append(c);}slashes=0;}",
 "  b.Append('\\\\',slashes*2);b.Append('\"');return b.ToString();",
 " }",
 " public static int Run(string exe,string[] args,string cwd) {",
 "  IntPtr job=IntPtr.Zero;ProcessInfo pi=new ProcessInfo();bool assigned=false;",
 "  try {",
 "   // Pipe closure is the coordinator lifetime signal; no PID-based authority.",
 "   var parent=Task.Factory.StartNew(()=>Console.In.Read());",
 "   job=CreateJobObjectW(IntPtr.Zero,null);if(job==IntPtr.Zero)return 70;",
 "   var limits=new ExtendedLimits();limits.BasicLimitInformation.LimitFlags=0x2000;",
 "   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))))return 71;",
 "   var si=new Startup();si.cb=(uint)Marshal.SizeOf(typeof(Startup));",
 "   var cmd=new StringBuilder(Quote(exe));foreach(string arg in args)cmd.Append(' ').Append(Quote(arg));",
 "   if(parent.IsCompleted)return 72;",
 "   // Create suspended: the trusted server cannot execute before job assignment.",
 "   if(!CreateProcessW(exe,cmd,IntPtr.Zero,IntPtr.Zero,false,0x08000004,IntPtr.Zero,cwd,ref si,out pi))return 73;",
 "   if(!AssignProcessToJobObject(job,pi.hProcess)){TerminateProcess(pi.hProcess,74);WaitForSingleObject(pi.hProcess,5000);return 74;}",
 "   assigned=true;",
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
 "   if(pi.hProcess!=IntPtr.Zero&&!assigned){TerminateProcess(pi.hProcess,81);WaitForSingleObject(pi.hProcess,5000);}",
 "   if(job!=IntPtr.Zero)CloseHandle(job);",
 "   if(pi.hThread!=IntPtr.Zero)CloseHandle(pi.hThread);",
 "   if(pi.hProcess!=IntPtr.Zero)CloseHandle(pi.hProcess);",
 "  }",
 " }",
 "}",
 "'@",
 "$code=[ConsiliumOwnedJob]::Run([string]$r.exe,[string[]]$r.args,[string]$r.cwd)",
 "exit $code",
 ""
].join('\n');
export type ManagedServerOwner={child:ChildProcess;mode:'windows-job'|'direct-child';ready:boolean;cleaned:boolean;closed:boolean;requestStop:()=>void};
export function launchManagedServer(exe:string,args:string[],cwd:string,env:NodeJS.ProcessEnv):ManagedServerOwner{
 if(process.platform!=='win32'){
  const child=spawn(exe,args,{cwd,env,shell:false,windowsHide:true,stdio:'ignore'});
  const owner:ManagedServerOwner={child,mode:'direct-child',ready:true,cleaned:false,closed:false,requestStop:()=>{try{child.kill('SIGTERM');}catch{}}};
  child.once('close',()=>{owner.closed=true;owner.cleaned=true;});return owner;
 }
 const root=process.env.SystemRoot??process.env.WINDIR;
 if(!root)throw Error('Windows system root unavailable');
 const child=spawn(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const owner:ManagedServerOwner={child,mode:'windows-job',ready:false,cleaned:false,closed:false,requestStop:()=>{child.stdin?.end();}};
 let pending='';let invalid=false;
 child.stdout?.setEncoding('utf8');child.stdout?.on('data',(s:string)=>{if(invalid)return;pending+=s;if(pending.length>1024){invalid=true;owner.cleaned=false;return;}let n;while((n=pending.indexOf('\n'))!==-1){const line=pending.slice(0,n).trim();pending=pending.slice(n+1);if(line==='CONSILIUM_JOB_READY'&&!owner.ready)owner.ready=true;else if(line==='CONSILIUM_JOB_CLEANED'&&owner.ready&&!owner.cleaned)owner.cleaned=true;else if(line){invalid=true;owner.cleaned=false;}}});
 child.once('close',()=>{owner.closed=true;if(invalid||pending.trim())owner.cleaned=false;});
 child.stdin?.on('error',()=>{});child.stdin?.write(JSON.stringify({exe,args,cwd})+'\n');return owner;
}
export async function awaitManagedServerCleanup(owner:ManagedServerOwner):Promise<boolean>{
 if(!owner.closed)owner.requestStop();
 for(let i=0;i<60&&!owner.closed;i++)await new Promise(r=>setTimeout(r,100));
 if(!owner.closed){try{owner.child.kill('SIGKILL');}catch{}for(let i=0;i<30&&!owner.closed;i++)await new Promise(r=>setTimeout(r,100));}
 return owner.closed&&owner.cleaned;
}
