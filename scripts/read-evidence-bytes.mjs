import assert from 'node:assert/strict';
import {constants,closeSync,readSync,fstatSync,lstatSync} from 'node:fs';
import {openCheckedFile,sameFile} from '../dist/infrastructure/bounded-regular-file.js';

const equalStat=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;

/** Read the exact bytes of a bounded regular file in a trusted directory. */
export function readEvidenceBytes(path,limit=16*1024*1024){
 assert.ok(Number.isSafeInteger(limit)&&limit>=1&&limit<=16*1024*1024,'Invalid evidence bound');
 const {fd,stat}=openCheckedFile(path,constants.O_RDONLY,limit);
 try{
  const b=Buffer.alloc(Number(stat.size)+1);let n=0;
  while(n<b.length){const got=readSync(fd,b,n,b.length-n,null);if(!got)break;n+=got;}
  const end=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});
  assert.ok(n===Number(stat.size)&&named.isFile()&&equalStat(stat,end)&&equalStat(end,named),'Evidence changed');
  return b.subarray(0,n);
 }finally{closeSync(fd);}
}
