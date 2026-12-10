/** Bounded stable read of an operator-owned regular file.
 * No-follow where supported; identity checks also detect ordinary replacement.
 * Parent directories must be trusted; not a sandbox against hostile filesystem races. */
import {constants,openSync,closeSync,lstatSync,fstatSync,readSync,type BigIntStats} from 'node:fs';
export type FileIdentity={dev:bigint;ino:bigint};
export const sameFile=(a:FileIdentity,b:FileIdentity)=>a.dev===b.dev&&a.ino===b.ino;
const unchanged=(a:BigIntStats,b:BigIntStats)=>sameFile(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export function openCheckedFile(path:string,flags:number,maxBytes:number,identity?:FileIdentity){
 const before=lstatSync(path,{bigint:true});
 if(!before.isFile()||before.size>BigInt(maxBytes)||identity&&!sameFile(before,identity))throw Error('Invalid regular file');
 const fd=openSync(path,flags|(process.platform==='win32'?0:constants.O_NOFOLLOW|constants.O_NONBLOCK));
 try{
  const stat=fstatSync(fd,{bigint:true});
  if(!stat.isFile()||!unchanged(before,stat)||stat.size>BigInt(maxBytes))throw Error('File changed');
  return {fd,stat};
 }catch(e){closeSync(fd);throw e;}
}
export function readBoundedRegularFile(path:string,maxBytes:number,identity?:FileIdentity){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1048576)throw Error('Invalid file limit');
 const {fd,stat}=openCheckedFile(path,constants.O_RDONLY,maxBytes,identity);
 try{
  const bytes=Buffer.alloc(Number(stat.size)+1);let n=0;
  while(n<bytes.length){const got=readSync(fd,bytes,n,bytes.length-n,null);if(!got)break;n+=got;}
  const after=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});
  if(n!==Number(stat.size)||!named.isFile()||!unchanged(stat,after)||!unchanged(after,named))throw Error('File changed');
  return {text:new TextDecoder('utf8',{fatal:true}).decode(bytes.subarray(0,n)),identity:{dev:stat.dev,ino:stat.ino}};
 }finally{closeSync(fd);}
}
