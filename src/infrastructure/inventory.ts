/** Local-only model inventory; never treats catalog presence as proven inference. */
import type {ConsiliumConfig} from '../domain/types.js';
import {isOllamaTextModel,isLmStudioTextModel} from '../domain/runtime.js';
import {isRecord} from '../shared/record.js';
import {createRunController} from './opencode/controller.js';
import {readLocalInventoryEndpoint} from './runtime.js';
import {inspectHardware} from './hardware.js';

type Endpoint='ollama-tags'|'ollama-ps'|'lmstudio-models';
type Probe=Awaited<ReturnType<typeof readLocalInventoryEndpoint>>;
export interface InventoryModel {
  id:string;
  diskBytes?:number;
  loadedBytes?:number;
  loadedVramBytes?:number;
}
const MAX_MODELS=200;
const bytes=(v:unknown):number|undefined=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:undefined;
export function parseInventory(endpoint:Endpoint,probe:Probe){
  const models:InventoryModel[]=[];
  const empty={models,count:null,rejected:null,truncated:false};
  if(probe.status!=='ok')return {status:probe.status,...empty};
  const lm=endpoint==='lmstudio-models';
  const entries=isRecord(probe.value)?probe.value[lm?'data':'models']:undefined;
  if(!Array.isArray(entries))return {status:'invalid' as const,...empty};
  const seen=new Set<string>();
  let rejected=0,truncated=false;
  for(const entry of entries){
    const raw=isRecord(entry)?entry[lm?'id':'name']:undefined;
    const id=typeof raw==='string'?(lm?'lmstudio/':'ollama/')+raw:'';
    if(!(lm?isLmStudioTextModel(id):isOllamaTextModel(id))||seen.has(id)){rejected++;continue;}
    seen.add(id);
    if(models.length>=MAX_MODELS){truncated=true;continue;}
    const model:InventoryModel={id};
    if(isRecord(entry)&&endpoint==='ollama-tags')model.diskBytes=bytes(entry.size);
    if(isRecord(entry)&&endpoint==='ollama-ps'){
      model.loadedBytes=bytes(entry.size);model.loadedVramBytes=bytes(entry.size_vram);
      if(model.loadedBytes!==undefined&&model.loadedVramBytes!==undefined&&model.loadedVramBytes>model.loadedBytes)delete model.loadedVramBytes;
    }
    models.push(model);
  }
  return {status:'ok' as const,models,count:seen.size,rejected,truncated};
}
export async function inspectLocalInventory(ports:Pick<ConsiliumConfig,'ollamaPort'|'lmstudioPort'>={}){
  const ollamaPort=ports.ollamaPort===undefined?11434:ports.ollamaPort;
  const lmstudioPort=ports.lmstudioPort===undefined?1234:ports.lmstudioPort;
  for(const port of [ollamaPort,lmstudioPort])if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid inventory TCP port');
  const controller=createRunController();
  const inspect=async(endpoint:Endpoint)=>parseInventory(endpoint,await readLocalInventoryEndpoint(endpoint,{ollamaPort,lmstudioPort},controller));
  const sampledAt=new Date().toISOString();
  const [hardware,installed,loaded,advertised]=await Promise.all([inspectHardware(),inspect('ollama-tags'),inspect('ollama-ps'),inspect('lmstudio-models')]);
  return {schemaVersion:1,sampledAt,hardware,providers:{
    ollama:{port:ollamaPort,installed,loaded},
    lmstudio:{port:lmstudioPort,advertised}
  },limitations:['snapshot-only','model-availability-not-verified','lmstudio-residency-unknown','nvidia-only-gpu-telemetry','no-resource-reservation']};
}
