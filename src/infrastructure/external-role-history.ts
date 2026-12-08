/** Minimal append-only per-request receipts; no task, response, credentials or command line. */
import {lstatSync,realpathSync,writeFileSync,openSync,fstatSync,readSync,closeSync,opendirSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {isRecord} from '../shared/record.js';
import {EXTERNAL_PHASES,type ExternalPhase,type ExternalRoleReceipt} from '../domain/council/external-roles.js';
import {summarizeExternalReviewHistory} from '../domain/council/external-history.js';
import {parseExternalRegistry} from '../domain/external-agent.js';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function directory(path:string){
  if(!isAbsolute(path)||!lstatSync(path).isDirectory())throw new Error('External history requires an existing absolute directory');
  return realpathSync(path);
}
type HistoryRow={schemaVersion:1;requestId:string;agentId:string;routeKey:string;phase:ExternalPhase;status:'valid'|'invalid'|'unavailable';durationMs:number;recordedAt:string};
function parseRow(v:unknown):HistoryRow{
  if(!isRecord(v)||Object.keys(v).some(k=>!['schemaVersion','requestId','agentId','routeKey','phase','status','durationMs','recordedAt'].includes(k))||v.schemaVersion!==1||!uuid(v.requestId)||typeof v.agentId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(v.agentId)||!hash(v.routeKey)||!EXTERNAL_PHASES.includes(v.phase as ExternalPhase)||(typeof v.status!=='string'||!['valid','invalid','unavailable'].includes(v.status))||typeof v.durationMs!=='number'||!Number.isSafeInteger(v.durationMs)||v.durationMs<0||v.durationMs>610000||typeof v.recordedAt!=='string'||!Number.isFinite(Date.parse(v.recordedAt)))throw new Error('Invalid external history record');
  return v as unknown as HistoryRow;
}
export function recordExternalRoleReceipt(path:string,r:ExternalRoleReceipt,success:boolean):boolean{
  try{
    const row=parseRow({schemaVersion:1,requestId:r.requestId,agentId:r.agentId,routeKey:r.routeKey,phase:r.phase,status:success?'valid':r.status==='invalid-result'?'invalid':'unavailable',durationMs:r.durationMs,recordedAt:new Date().toISOString()});
    const dir=directory(path);
    // Exclusive create: never overwrite existing records. No shared read/modify/write state.
    writeFileSync(join(dir,row.requestId+'.json'),JSON.stringify(row)+'\n',{flag:'wx',mode:0o600,encoding:'utf8'});
    return true;
  }catch{return false;}
}
function readRow(path:string):HistoryRow{
  if(!lstatSync(path).isFile())throw new Error('Not a regular receipt');
  const fd=openSync(path,'r');
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>4096)throw new Error('Invalid receipt size');
    const buf=Buffer.alloc(stat.size+1);
    let offset=0;while(offset<buf.length){const n=readSync(fd,buf,offset,buf.length-offset,null);if(!n)break;offset+=n;}
    if(offset!==stat.size)throw new Error('Receipt changed');
    return parseRow(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,offset))));
  }finally{closeSync(fd);}
}
export function readExternalRoleHistory(path:string,registryInput:unknown,phase:ExternalPhase){
  if(!EXTERNAL_PHASES.includes(phase))throw new Error('Invalid role phase');
  const registry=parseExternalRegistry(registryInput),dir=directory(path);
  const handle=opendirSync(dir),rows:HistoryRow[]=[];
  let scanned=0,ignored=0,truncated=false;
  try{
    for(;;){
      const entry=handle.readSync();if(!entry)break;
      if(++scanned>2000){truncated=true;break;}
      if(!uuid(entry.name.replace(/\.json$/,''))||!entry.name.endsWith('.json'))continue;
      if(!entry.isFile()){ignored++;continue;}
      try{
        const r=readRow(join(dir,entry.name));
        if(entry.name!==r.requestId+'.json')throw new Error('Receipt filename mismatch');
        if(r.phase===phase)rows.push(r);
      }catch{ignored++;}
    }
  }finally{handle.closeSync();}
  rows.sort((a,b)=>Date.parse(b.recordedAt)-Date.parse(a.recordedAt)||a.requestId.localeCompare(b.requestId));
  const recent=rows.slice(0,800);
  const reports=[];
  for(let i=0;i<recent.length;i+=8)reports.push({schemaVersion:1,advisory:true,observations:recent.slice(i,i+8)});
  return {...summarizeExternalReviewHistory(registry,reports),phase,metric:'successful-correlated-role-response-rate',historyTrust:'operator-owned-local-unverified',source:'operator-owned-local-receipts',scanTruncated:truncated,recordsOmitted:Math.max(0,rows.length-800),malformed:ignored};
}
