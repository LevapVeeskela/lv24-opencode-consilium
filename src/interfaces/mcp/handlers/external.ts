/** Operator-configured external MCP routes. Caller cannot supply executable, registry path or credentials. */
import {openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {parseExternalRegistry} from '../../../domain/external-agent.js';
import {dispatchExternalBatch,listExternalAgents} from '../../../application/external-dispatch.js';
import {summarizeExternalReviewHistory} from '../../../domain/council/external-history.js';
import {loadConfig} from '../../../infrastructure/config/load.js';
import {setActiveConsilium,clearActiveConsilium,toolText,toolError,type McpToolResult} from './shared.js';
import type {RequestId} from '../protocol.js';

function readOperatorRegistry(){
  const path=process.env.CONSILIUM_EXTERNAL_REGISTRY;
  if(!path||!isAbsolute(path))throw new Error('External MCP registry is not configured by the operator');
  const fd=openSync(path,'r');
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>128*1024)throw new Error('Invalid external MCP registry file');
    const buffer=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<buffer.length){
      const n=readSync(fd,buffer,offset,buffer.length-offset,null);
      if(!n)break;offset+=n;
    }
    if(offset!==stat.size)throw new Error('External MCP registry changed while reading');
    return parseExternalRegistry(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset))));
  }finally{closeSync(fd);}
}
function registry(){
  try{return readOperatorRegistry();}catch{throw new Error('External MCP registry is missing or invalid; configure it on the server');}
}
function exact(args:Record<string,unknown>,keys:string[]){
  if(Object.keys(args).some(k=>!keys.includes(k)))throw new Error('Unexpected external MCP argument');
}
export async function toolExternalAgents(args:Record<string,unknown>):Promise<McpToolResult>{
  exact(args,[]);
  return toolText(JSON.stringify(listExternalAgents(registry()),null,2));
}
export async function toolExternalHistory(args:Record<string,unknown>):Promise<McpToolResult>{
  exact(args,['reports']);
  return toolText(JSON.stringify(summarizeExternalReviewHistory(registry(),args.reports),null,2));
}
export async function toolExternalDispatch(args:Record<string,unknown>,requestId?:RequestId):Promise<McpToolResult>{
  exact(args,['agent_ids','task','timeout_ms','concurrency','export_consent']);
  if(process.env.CONSILIUM_EXTERNAL_MCP_EXPORT!=='1'||args.export_consent!==true)return toolError('External MCP export requires operator enablement and explicit export_consent');
  const ids=args.agent_ids,task=args.task,timeout=args.timeout_ms??120000,concurrency=args.concurrency??2;
  if(!Array.isArray(ids)||ids.length<1||ids.length>8||ids.some(x=>typeof x!=='string')||new Set(ids).size!==ids.length||typeof task!=='string'||!task.trim()||Buffer.byteLength(task)>32768||typeof timeout!=='number'||!Number.isSafeInteger(timeout)||timeout<1000||timeout>600000||typeof concurrency!=='number'||!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>4)return toolError('Invalid external dispatch arguments');
  const loaded=loadConfig();
  if(loaded.errors?.length||loaded.config.localOnly||loaded.config.maxCost!==undefined||loaded.config.budgetPolicy!==undefined||loaded.warnings.some(w=>w.includes('budgetPolicy')))return toolError('Project configuration forbids or cannot budget external export');
  const reg=registry();
  if(!reg.allowExport)return toolError('Registry forbids external export');
  const controller=new AbortController(),active={cancel:()=>controller.abort()};
  setActiveConsilium(active,requestId);
  try{
    const result=await dispatchExternalBatch(reg,{agentIds:ids,task,timeoutMs:timeout,concurrency,signal:controller.signal});
    return {...toolText(JSON.stringify(result,null,2)),...(result.successful!==result.total?{isError:true}:{})};
  }finally{clearActiveConsilium(active);}
}
