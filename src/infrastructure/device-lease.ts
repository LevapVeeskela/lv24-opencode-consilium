/** Conservative device-wide leases across cooperating coordinator processes.
 * No expiration: after an ambiguous dispatch an operator must verify the device
 * is idle before removing its lease. This is not a distributed lock service. */
import {lstatSync,realpathSync,writeFileSync,readFileSync,unlinkSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isRecord} from '../shared/record.js';
export function tryDeviceLease(dir:string,deviceId:string){
  if(!isAbsolute(dir)||!lstatSync(dir).isDirectory())throw new Error('Cluster lease directory must already exist');
  const root=realpathSync(dir);
  const filename=join(root,'device-'+createHash('sha256').update(deviceId).digest('hex')+'.lease');
  const leaseId=randomUUID();
  const owner=JSON.stringify({schemaVersion:1,leaseId,deviceId,createdAt:new Date().toISOString()})+'\n';
  let fd:number;
  try{fd=openSync(filename,'wx',0o600);}
  catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return undefined;throw e;}
  // If writing or syncing fails, retain the ambiguous lease; no launch follows.
  try{writeFileSync(fd,owner,{encoding:'utf8'});fsyncSync(fd);}finally{closeSync(fd);}
  let released=false;
  return {leaseId,release():boolean{
    if(released)return true;
    try{
      const stat=lstatSync(filename);
      if(!stat.isFile()||stat.size>4096||readFileSync(filename,'utf8')!==owner)return false;
      unlinkSync(filename);released=true;return true;
    }catch{return false;}
  }};
}
export async function acquireDeviceLease(dir:string,deviceId:string,options:{timeoutMs:number;signal?:AbortSignal}){
  if(!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<1||options.timeoutMs>600000)throw new Error('Invalid lease wait timeout');
  const started=performance.now();
  while(!options.signal?.aborted&&performance.now()-started<options.timeoutMs){
    const lease=tryDeviceLease(dir,deviceId);if(lease)return lease;
    await new Promise<void>(resolve=>setTimeout(resolve,Math.min(50,Math.max(1,options.timeoutMs-(performance.now()-started)))));
  }
  return undefined;
}

/** Bounded, read-only snapshot. An absent lease is not proof of device idleness. */
export function inspectDeviceLease(dir:string,deviceId:string){
 if(!isAbsolute(dir)||!lstatSync(dir).isDirectory()||!/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId))throw Error('Invalid lease query');
 const filename=join(realpathSync(dir),'device-'+createHash('sha256').update(deviceId).digest('hex')+'.lease');
 try{
  const stat=lstatSync(filename);if(!stat.isFile()||stat.size>4096)throw Error('Invalid lease file');
  const v:unknown=JSON.parse(readFileSync(filename,'utf8'));
  if(!isRecord(v)||Object.keys(v).length!==4||v.schemaVersion!==1||v.deviceId!==deviceId||typeof v.leaseId!=='string'||!/^[a-f0-9-]{36}$/.test(v.leaseId)||typeof v.createdAt!=='string'||!Number.isFinite(Date.parse(v.createdAt)))throw Error('Invalid lease identity');
  return {status:'present' as const,leaseId:v.leaseId,createdAt:v.createdAt};
 }catch(e){return {status:(e as NodeJS.ErrnoException).code==='ENOENT'?'missing' as const:'invalid' as const};}
}
