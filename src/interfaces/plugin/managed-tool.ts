/** Operator-owned managed topology for MCP and native plugin; tool callers only supply text. */
import {openSync,fstatSync,readSync,closeSync,lstatSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {isRecord} from '../../shared/record.js';
import {parseManagedDeliberation,runManagedDeliberation} from '../../application/managed-deliberation.js';
export const MANAGED_TOOL_SCHEMA={type:'object' as const,additionalProperties:false,properties:{task:{type:'string',minLength:1,maxLength:8192},execute:{type:'boolean',default:false,description:'Requires operator enablement; otherwise dry-run only.'}},required:['task']};
export function managedToolConfigured(){return !!process.env.CONSILIUM_MANAGED_MANIFEST;}
export async function runManagedTool(input:unknown,options:{signal?:AbortSignal}={}){
 if(!isRecord(input)||Object.keys(input).some(k=>!['task','execute'].includes(k))||typeof input.task!=='string'||!input.task.trim()||Buffer.byteLength(input.task)>8192||(input.execute!==undefined&&typeof input.execute!=='boolean'))throw Error('Invalid managed tool input');
 if(input.execute===true&&process.env.CONSILIUM_MANAGED_ALLOW_EXECUTION!=='1')throw Error('Managed execution is disabled by the operator');
 const file=process.env.CONSILIUM_MANAGED_MANIFEST;
 let manifest:unknown;
 try{
  if(!file||!isAbsolute(file)||!lstatSync(file).isFile())throw Error('Invalid file');
  const fd=openSync(file,'r');
  try{const s=fstatSync(fd);if(!s.isFile()||s.size>128*1024)throw Error('Invalid file');const buf=Buffer.alloc(s.size+1);let n=0;while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,null);if(!got)break;n+=got;}if(n!==s.size)throw Error('File changed');manifest=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(buf.subarray(0,n)));}finally{closeSync(fd);}
  if(!isRecord(manifest)||Object.keys(manifest).length!==1||!isRecord(manifest.managedDeliberation))throw Error('Invalid manifest');
  parseManagedDeliberation(manifest.managedDeliberation);
 }catch{throw Error('Managed topology must be configured by the operator');}
 return runManagedDeliberation({...manifest.managedDeliberation,task:input.task},{dryRun:input.execute!==true,signal:options.signal});
}

// Project only bounded, non-content diagnostics; never disclose task/answer or manifest paths.
export function managedFailureSummary(result:Record<string,unknown>):string{
 const status=typeof result.status==='string'&&['partial','cancelled','unconfirmed','busy'].includes(result.status)?result.status:'unknown';
 const receipts=Array.isArray(result.receipts)?result.receipts:[];
 const completed=receipts.filter(r=>isRecord(r)&&r.status==='completed').length;
 const sessions=Array.isArray(result.sessions)?result.sessions:[];
 const allowed=new Set(['resident-admission','resident-inference','resident-response-validation']);
 const stages=sessions.flatMap(r=>isRecord(r)&&typeof r.failureStage==='string'&&allowed.has(r.failureStage)?[r.failureStage]:[]);
 return 'Managed deliberation did not complete (status='+status+', phases='+completed+'/'+receipts.length+(stages.length?', stages='+[...new Set(stages)].join(','):'')+')';
}
