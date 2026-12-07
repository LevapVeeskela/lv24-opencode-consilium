import type {CLIOptions,ConsiliumConfig} from '../../../domain/types.js';
import {readFileSync} from 'node:fs';
import {isRecord} from '../../../shared/record.js';
import {inspectLocalInventory} from '../../../infrastructure/inventory.js';

export async function commandInventory(options:CLIOptions):Promise<number>{
  // Parse only numeric loopback ports from an explicit operator-selected JSON file.
  // Never run general config discovery, agent discovery or project hooks.
  const ports:Pick<ConsiliumConfig,'ollamaPort'|'lmstudioPort'>={};
  if(options.config!==undefined){
    try{
      const data:unknown=JSON.parse(readFileSync(options.config,'utf8').replace(/^\uFEFF/,''));
      if(!isRecord(data))throw new Error('Expected object');
      for(const key of ['ollamaPort','lmstudioPort'] as const){
        const value=data[key];
        if(value===undefined)continue;
        if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>65535)throw new Error('Invalid port');
        ports[key]=value;
      }
    }catch{console.error('Invalid inventory config');return 2;}
  }
  console.log(JSON.stringify(await inspectLocalInventory(ports),null,2));
  return 0;
}
