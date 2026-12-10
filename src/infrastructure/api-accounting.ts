import {readBoundedRegularFile} from './bounded-regular-file.js';
import {parseStrictJson} from '../shared/strict-json.js';
import {isRecord} from '../shared/record.js';
/** Persist only structured accounting evidence, separately from immutable reservations. */
import {openSync,closeSync,writeSync,fsyncSync,lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {parseApiBudget} from '../domain/models/api-budget.js';
import type {ProviderUsageReceipt} from '../domain/models/provider-telemetry.js';
const validId=(x:string)=>/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
export function recordApiAccounting(input:unknown,requestId:string,usage:ProviderUsageReceipt):boolean{
  const p=parseApiBudget(input);
  if(!validId(requestId)||!lstatSync(p.ledgerDir).isDirectory())return false;
  const path=join(realpathSync(p.ledgerDir),'api-budget-'+p.budgetId+'-'+requestId+'.result.json');
  const row={schemaVersion:1,requestId,inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,reportedProviderUsd:usage.reportedProviderUsd??null};
  let fd:number|undefined;
  try{
    fd=openSync(path,'wx',0o600);const data=Buffer.from(JSON.stringify(row)+'\n');let n=0;
    while(n<data.length){const count=writeSync(fd,data,n,data.length-n);if(count<1)throw new Error('Write failed');n+=count;}fsyncSync(fd);return true;
  }catch{return false;}finally{if(fd!==undefined)closeSync(fd);}
}
export function readApiAccounting(dir:string,budgetId:string,requestIds:readonly string[]){
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(budgetId)||requestIds.length>10000||new Set(requestIds).size!==requestIds.length)throw new Error('Invalid accounting projection');
  let observed=0,knownCost=0,usd=0,inputTokens=0,outputTokens=0,knownUsage=0;
  const int=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=1e9;
  for(const id of requestIds){
    if(!validId(id))continue;
    try{
      const path=join(dir,'api-budget-'+budgetId+'-'+id+'.result.json');
      const r=parseStrictJson(readBoundedRegularFile(path,4096).text);
      if(!isRecord(r)||r.schemaVersion!==1||r.requestId!==id||Object.keys(r).length!==5||(r.inputTokens!==null&&!int(r.inputTokens))||(r.outputTokens!==null&&!int(r.outputTokens))||(r.reportedProviderUsd!==null&&(typeof r.reportedProviderUsd!=='number'||!Number.isFinite(r.reportedProviderUsd)||r.reportedProviderUsd<0||r.reportedProviderUsd>1e6)))continue;
      observed++;
      if(r.inputTokens!==null&&r.outputTokens!==null){knownUsage++;inputTokens+=r.inputTokens;outputTokens+=r.outputTokens;}
      if(r.reportedProviderUsd!==null){knownCost++;usd+=r.reportedProviderUsd;}
    }catch{}
  }
  return {observedReceipts:observed,usageSamples:knownUsage,costSamples:knownCost,reportedProviderUsdSubtotal:knownCost?usd:null,inputTokensSubtotal:inputTokens,outputTokensSubtotal:outputTokens,missingReceipts:requestIds.length-observed,trust:'operator-owned-unverified-accounting'};
}
