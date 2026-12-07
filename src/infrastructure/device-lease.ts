/** Conservative device-wide leases across cooperating coordinator processes.
 * No expiration: after an ambiguous dispatch an operator must verify the device
 * is idle before removing its lease. This is not a distributed lock service. */
import {lstatSync,realpathSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
export function tryDeviceLease(dir:string,deviceId:string){
  if(!isAbsolute(dir)||!lstatSync(dir).isDirectory())throw new Error('Cluster lease directory must already exist');
  const root=realpathSync(dir);
  const filename=join(root,'device-'+createHash('sha256').update(deviceId).digest('hex')+'.lease');
  const owner=JSON.stringify({schemaVersion:1,leaseId:randomUUID(),deviceId,createdAt:new Date().toISOString()})+'\n';
  try{writeFileSync(filename,owner,{flag:'wx',mode:0o600,encoding:'utf8'});}
  catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return undefined;throw e;}
  let released=false;
  return {release():boolean{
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
