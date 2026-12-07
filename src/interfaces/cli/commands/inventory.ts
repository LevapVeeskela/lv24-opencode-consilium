import type {CLIOptions,ConsiliumConfig} from '../../../domain/types.js';
import {openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {isRecord} from '../../../shared/record.js';
import {inspectLocalInventory} from '../../../infrastructure/inventory.js';
import {inspectCluster} from '../../../infrastructure/cluster-inventory.js';
import {parseClusterInventory,type ClusterInventoryPolicy} from '../../../domain/models/cluster-resources.js';
import {parseClusterPlanning,recommendClusterRoutes,type ClusterPlanningPolicy} from '../../../infrastructure/cluster-planner.js';

function readConfig(path:string):unknown{
  const fd=openSync(path,'r');
  try{
    const stat=fstatSync(fd);if(!stat.isFile()||stat.size>512*1024)throw new Error('Invalid inventory file');
    const buf=Buffer.alloc(stat.size+1);let offset=0;
    while(offset<buf.length){const n=readSync(fd,buf,offset,buf.length-offset,null);if(!n)break;offset+=n;}
    if(offset!==stat.size)throw new Error('Inventory config changed');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,offset)).replace(/^\uFEFF/,''));
  }finally{closeSync(fd);}
}
export async function commandInventory(options:CLIOptions):Promise<number>{
  // Parse only numeric loopback ports from an explicit operator-selected JSON file.
  // Never run general config discovery, agent discovery or project hooks.
  const ports:Pick<ConsiliumConfig,'ollamaPort'|'lmstudioPort'>={};
  let cluster:ClusterInventoryPolicy|undefined,planning:ClusterPlanningPolicy|undefined;
  if(options.config!==undefined){
    try{
      const data=readConfig(options.config);
      if(!isRecord(data))throw new Error('Expected object');
      if(data.clusterInventory!==undefined)cluster=parseClusterInventory(data.clusterInventory);
      if(data.clusterPlanning!==undefined){if(cluster)throw new Error('Choose clusterInventory or clusterPlanning');planning=parseClusterPlanning(data.clusterPlanning);cluster=planning.resources.inventory;}
      for(const key of ['ollamaPort','lmstudioPort'] as const){
        const value=data[key];
        if(value===undefined)continue;
        if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>65535)throw new Error('Invalid port');
        ports[key]=value;
      }
    }catch{console.error('Invalid inventory config');return 2;}
  }
  if(cluster){
    const result=await inspectCluster(cluster);
    console.log(JSON.stringify(planning?{...result,plan:recommendClusterRoutes(planning,result.observations)}:result,null,2));
    return result.observations.every(o=>o.status==='ok')?0:1;
  }
  console.log(JSON.stringify(await inspectLocalInventory(ports),null,2));
  return 0;
}
