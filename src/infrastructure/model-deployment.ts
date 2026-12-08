/** Remote execution only on an explicit target, with an explicit bounded operation. */
import {isAbsolute} from 'node:path';
import {isRecord} from '../shared/record.js';
import {parseClusterInventory} from '../domain/models/cluster-resources.js';
import {parseModelOperation} from './model-lifecycle.js';
import {parseLocalProviderOperation} from './local-provider-management.js';
import {createClusterStdioTransport,type ClusterTransport} from './opencode/relay-stdio.js';
import {tryDeviceLease} from './device-lease.js';
export async function deployModel(value:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={},transport?:ClusterTransport){
  if(!isRecord(value)||Object.keys(value).some(k=>!['inventory','operation','coordinatorLeaseDir'].includes(k))||typeof value.coordinatorLeaseDir!=='string'||!isAbsolute(value.coordinatorLeaseDir))throw new Error('Invalid deployment manifest');
  const inventory=parseClusterInventory(value.inventory),op=isRecord(value.operation)&&value.operation.provider!==undefined?parseLocalProviderOperation(value.operation):parseModelOperation(value.operation);
  const target=inventory.targets.find(t=>t.deviceId===op.deviceId);
  if(!target||op.timeoutMs>100000)throw new Error('Remote operation requires configured target and at most 100000 ms (gateway deadline)');
  const base={schemaVersion:1,deviceId:op.deviceId,action:op.action,model:op.model};
  if(options.dryRun)return {...base,status:'planned',execution:false,network:false};
  if(options.signal?.aborted)return {...base,status:'cancelled',execution:false};
  const lease=tryDeviceLease(value.coordinatorLeaseDir,op.deviceId);
  if(!lease)return {...base,status:'busy',execution:false};
  const result:Record<string,unknown>={...base,status:'unconfirmed',execution:false};
  let release=true;
  try{
    const gateway=transport??createClusterStdioTransport(inventory.gateway.executable,inventory.gateway.args);
    const devices=await gateway('list_devices',{},3000,options.signal);
    if(!isRecord(devices)||!Array.isArray(devices.devices)||devices.devices.filter(d=>isRecord(d)&&d.deviceId===op.deviceId).length!==1||!devices.devices.some(d=>isRecord(d)&&d.deviceId===op.deviceId&&d.online===true)){result.status='offline-or-unlisted';return result;}
    if(options.signal?.aborted){result.status='cancelled';return result;}
    const serialized=JSON.stringify(op);
    if(serialized.length>3500)throw new Error('Remote operation too large');
    release=false;result.execution=true;
    const r=await gateway('execute_command',{deviceId:op.deviceId,command:target.nodePath,args:[target.cliPath,'model-manage','--model-spec',serialized],shell:false,timeoutMs:op.timeoutMs+7000},op.timeoutMs+8000,options.signal);
    if(!isRecord(r)||typeof r.exitCode!=='number'||!Number.isSafeInteger(r.exitCode)||r.timedOut!==false||r.truncated!==false||typeof r.stdout!=='string'||Buffer.byteLength(r.stdout)>32768)throw new Error('Remote execution unconfirmed');
    const receipt:unknown=JSON.parse(r.stdout);
    if(!isRecord(receipt)||receipt.schemaVersion!==1||receipt.action!==op.action||receipt.model!==op.model||('provider'in op&&receipt.provider!==op.provider)||typeof receipt.status!=='string'||typeof receipt.execution!=='boolean')throw new Error('Remote receipt mismatch');
    release=receipt.leaseStatus==='released'||(receipt.execution===false&&['busy','cancelled','inventory-unavailable','not-installed','already-installed','already-loaded','already-unloaded','resource-denied','cancelled-or-deadline'].includes(receipt.status)&&receipt.leaseStatus===undefined);
    result.status=release?(r.exitCode===0?receipt.status:receipt.status==='completed'?'remote-exit-mismatch':receipt.status):'unconfirmed';result.remoteReceipt={status:receipt.status,execution:receipt.execution,leaseStatus:receipt.leaseStatus};
    return result;
  }catch{return result;}
  finally{result.coordinatorLeaseStatus=release?(lease.release()?'released':'release-unconfirmed'):'retained';}
}
