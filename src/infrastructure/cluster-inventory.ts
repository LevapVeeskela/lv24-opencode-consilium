/** Bounded discovery through an explicitly configured gateway; no downloaded code. */
import {parseStrictJson} from '../shared/strict-json.js';
import {isRecord} from '../shared/record.js';
import {parseClusterInventory,parseClusterSnapshot,type ClusterInventoryPolicy,type ClusterSnapshot} from '../domain/models/cluster-resources.js';
import {createClusterStdioTransport,type ClusterTransport,type ClusterTool} from './opencode/relay-stdio.js';
export type ClusterObservation={deviceId:string;status:'ok'|'offline'|'not-listed'|'unavailable'|'invalid'|'cancelled';sampledAt?:string;snapshot?:ClusterSnapshot};
async function call(t:ClusterTransport,tool:ClusterTool,args:Record<string,unknown>,ms:number,signal?:AbortSignal):Promise<unknown>{
  if(signal?.aborted)throw new Error('cancelled');
  const controller=new AbortController();
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(err:Error|undefined,v?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(err)reject(err);else resolve(v);};
    const cancel=()=>{controller.abort();finish(new Error('cancelled'));};
    const timer=setTimeout(()=>{controller.abort();finish(new Error('timeout'));},ms);
    signal?.addEventListener('abort',cancel,{once:true});
    Promise.resolve().then(()=>{if(controller.signal.aborted)throw new Error('cancelled');return t(tool,args,ms,controller.signal);}).then(v=>finish(undefined,v),()=>finish(new Error('gateway unavailable')));
    if(signal?.aborted)cancel();
  });
}
export async function inspectCluster(policyInput:unknown,options:{deviceId?:string;timeoutMs?:number;signal?:AbortSignal}={},transport?:ClusterTransport){
  const policy=parseClusterInventory(policyInput);
  const timeout=options.timeoutMs??15000;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>60000)throw new Error('Invalid cluster inventory timeout');
  const targets=policy.targets.filter(t=>options.deviceId===undefined||t.deviceId===options.deviceId);
  if(!targets.length)throw new Error('Unknown cluster target');
  const gateway=transport??createClusterStdioTransport(policy.gateway.executable,policy.gateway.args);
  const started=performance.now(),remaining=()=>Math.max(1,Math.floor(timeout-(performance.now()-started)));
  const failed=(status:ClusterObservation['status']):ClusterObservation[]=>targets.map(t=>({deviceId:t.deviceId,status}));
  let listed:unknown;
  try{listed=await call(gateway,'list_devices',{},remaining(),options.signal);}catch{return {schemaVersion:1,observations:failed(options.signal?.aborted?'cancelled':'unavailable')};}
  if(!isRecord(listed)||!Array.isArray(listed.devices)||listed.devices.length>256)return {schemaVersion:1,observations:failed('invalid')};
  const devices=new Map<string,boolean>();
  for(const d of listed.devices){
    if(!isRecord(d)||typeof d.deviceId!=='string'||!d.deviceId||d.deviceId.length>128||typeof d.online!=='boolean'||devices.has(d.deviceId))return {schemaVersion:1,observations:failed('invalid')};
    devices.set(d.deviceId,d.online);
  }
  const observations:ClusterObservation[]=[];
  // Sequential, bounded, and only operator-listed targets.
  for(const target of targets){
    const base={deviceId:target.deviceId};
    if(options.signal?.aborted){observations.push({...base,status:'cancelled'});continue;}
    if(!devices.has(target.deviceId)){observations.push({...base,status:'not-listed'});continue;}
    if(!devices.get(target.deviceId)){observations.push({...base,status:'offline'});continue;}
    if(timeout-(performance.now()-started)<1000){observations.push({...base,status:'unavailable'});continue;}
    try{
      const commandBudget=Math.min(10000,remaining());
      if(commandBudget<1000){observations.push({...base,status:'unavailable'});continue;}
      const requestedAt=Date.now();
      const response=await call(gateway,'execute_command',{deviceId:target.deviceId,command:target.nodePath,args:[target.cliPath,'inventory','--json'],shell:false,timeoutMs:commandBudget},remaining(),options.signal);
      if(options.signal?.aborted){observations.push({...base,status:'cancelled'});continue;}
      if(!isRecord(response)||response.exitCode!==0||response.timedOut!==false||response.truncated!==false||typeof response.stdout!=='string'||Buffer.byteLength(response.stdout)>262144){observations.push({...base,status:'invalid'});continue;}
      try{
        const value=parseStrictJson(response.stdout);
        const receivedAt=Date.now();
        const remoteTime=isRecord(value)&&typeof value.sampledAt==='string'?Date.parse(value.sampledAt):NaN;
        // Reject cached or implausibly future observations. A five-second
        // clock-skew allowance is deliberately not a freshness extension.
        if(!Number.isFinite(remoteTime)||remoteTime<requestedAt-5000||remoteTime>receivedAt+5000||receivedAt-requestedAt>30000)throw Error('Stale remote sample');
        const snapshot=parseClusterSnapshot(value);
        observations.push({...base,status:'ok',sampledAt:new Date(Math.min(requestedAt,remoteTime)).toISOString(),snapshot});
      }catch{observations.push({...base,status:'invalid'});}
    }catch{observations.push({...base,status:options.signal?.aborted?'cancelled':'unavailable'});}
  }
  return {schemaVersion:1,observations};
}
