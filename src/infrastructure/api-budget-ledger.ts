/** Persistent prepaid admission ledger shared by cooperating processes.
 * Full reservations are never refunded. Uncertain requests count in full.
 * An operator-owned directory and stable budget ID are required. */
import {createHash} from 'node:crypto';
import {openSync,closeSync,readSync,writeSync,fsyncSync,lstatSync,realpathSync,fstatSync,constants} from 'node:fs';
import {join} from 'node:path';
import {parseApiBudget,reservedApiMicrousd,type ApiBudget,type ApiAdmission} from '../domain/models/api-budget.js';
import {parseProviderRoute,type ProviderRoute} from '../domain/models/providers.js';
import {isRecord} from '../shared/record.js';
import {tryDeviceLease} from './device-lease.js';
import {openCheckedFile,sameFile,readBoundedRegularFile} from './bounded-regular-file.js';
import {readApiAccounting} from './api-accounting.js';
const maxBytes=4*1024*1024;
type Row={requestId:string;provider:string;model:string;tokens:number;microusd:number};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function key(p:ApiBudget){return createHash('sha256').update(JSON.stringify({...p,ledgerDir:undefined})).digest('hex');}
// Durable initialization witness: loss/truncation of an initialized ledger
// is never silently interpreted as a fresh budget. This is not a rollback
// defence against an actor who can rewrite the entire private directory.
function initialized(path:string,p:ApiBudget){
  let present=false;
  try{lstatSync(path);present=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  if(!present)return false;
  const v:unknown=JSON.parse(readBoundedRegularFile(path,1024).text);
  if(!isRecord(v)||Object.keys(v).length!==2||v.schemaVersion!==1||v.policyHash!==key(p))throw Error('Budget policy or ledger mismatch');
  return true;
}
function markInitialized(path:string,p:ApiBudget){
  if(initialized(path,p))return;
  const fd=openSync(path,'wx',0o600);
  try{
    const b=Buffer.from(JSON.stringify({schemaVersion:1,policyHash:key(p)})+'\n');
    let offset=0;while(offset<b.length){const n=writeSync(fd,b,offset,b.length-offset);if(n<1)throw Error('Ledger witness write failed');offset+=n;}
    fsyncSync(fd);
  }finally{closeSync(fd);}
  if(!initialized(path,p))throw Error('Ledger initialization witness unconfirmed');
}
function load(fd:number,p:ApiBudget){
  const stat=fstatSync(fd,{bigint:true});
  if(!stat.isFile()||stat.size>BigInt(maxBytes))throw new Error('Ledger invalid or full');
  const buf=Buffer.alloc(Number(stat.size)+1);let offset=0;
  while(offset<buf.length){const n=readSync(fd,buf,offset,buf.length-offset,offset);if(!n)break;offset+=n;}
  const after=fstatSync(fd,{bigint:true});
  if(offset!==Number(stat.size)||stat.size!==after.size||stat.mtimeNs!==after.mtimeNs||stat.ctimeNs!==after.ctimeNs)throw new Error('Ledger changed');
  if(!offset)return {empty:true,rows:[] as Row[]};
  const text=new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,offset));
  if(!text.endsWith('\n'))throw new Error('Incomplete ledger write');
  const lines=text.slice(0,-1).split('\n'),header=JSON.parse(lines.shift()!);
  if(!isRecord(header)||header.schemaVersion!==1||header.policyHash!==key(p)||Object.keys(header).length!==2||lines.length>10000)throw new Error('Budget policy or ledger mismatch');
  const seen=new Set<string>(),rows:Row[]=[];
  for(const line of lines){
    const row:unknown=JSON.parse(line);
    if(!isRecord(row)||Object.keys(row).length!==5||!uuid(row.requestId)||seen.has(row.requestId)||typeof row.provider!=='string'||typeof row.model!=='string'||!Number.isSafeInteger(row.tokens)||typeof row.tokens!=='number'||row.tokens<1||!Number.isSafeInteger(row.microusd)||typeof row.microusd!=='number'||row.microusd<0)throw new Error('Invalid ledger row');
    const card=p.cards.find(c=>c.provider===row.provider&&c.model===row.model);
    if(!card||row.tokens<=card.inputTokenCeiling||row.tokens>card.inputTokenCeiling+8192||row.microusd!==reservedApiMicrousd(card,card.inputTokenCeiling,row.tokens-card.inputTokenCeiling))throw new Error('Ledger reservation mismatch');
    seen.add(row.requestId);rows.push(row as Row);
  }
  return {empty:false,rows};
}
function totals(rows:Row[]){
  return {requests:rows.length,reservedTokens:rows.reduce((s,r)=>s+r.tokens,0),reservedMicrousd:rows.reduce((s,r)=>s+BigInt(r.microusd),0n)};
}
export function reserveApiRequest(input:unknown,routeInput:unknown,requestId:string,promptBytes:number):ApiAdmission{
  const p=parseApiBudget(input),route=parseProviderRoute(routeInput);
  const card=p.cards.find(c=>c.provider===route.provider&&c.model===route.model);
  if(!uuid(requestId)||!Number.isSafeInteger(promptBytes)||promptBytes<1||!card||promptBytes+256>card.inputTokenCeiling)return {admitted:false as const,reason:'missing-card-or-input-envelope'};
  const row:Row={requestId,provider:route.provider,model:route.model,tokens:card.inputTokenCeiling+route.maxOutputTokens,microusd:reservedApiMicrousd(card,card.inputTokenCeiling,route.maxOutputTokens)};
  if(!lstatSync(p.ledgerDir).isDirectory())throw new Error('Budget directory must exist');
  const dir=realpathSync(p.ledgerDir),lease=tryDeviceLease(dir,'api-budget:'+p.budgetId);
  if(!lease)return {admitted:false as const,reason:'ledger-busy'};
  let fd:number|undefined;
  try{
    const path=join(dir,'api-budget-'+p.budgetId+'.jsonl');
    try{lstatSync(path+'.blocked');return {admitted:false as const,reason:'budget-blocked'};}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    const witness=path+'.initialized',known=initialized(witness,p);
    if(known){
      // An already-initialized budget is never recreated by this operation.
      fd=openCheckedFile(path,constants.O_RDWR,maxBytes).fd;
    }else{
      try{fd=openSync(path,'wx+',0o600);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;fd=openCheckedFile(path,constants.O_RDWR,maxBytes).fd;}
    }
    const {empty,rows}=load(fd,p),t=totals(rows);
    if(known&&(empty||!rows.length))throw Error('Initialized budget ledger is empty or lost');
    // Upgrade an existing nonempty legacy ledger before duplicate/quota returns.
    if(!known&&rows.length)markInitialized(witness,p);
    if(rows.some(r=>r.requestId===requestId))return {admitted:false as const,reason:'duplicate-request'};
    const providerLimit=p.providerRequests?.find(r=>r.provider===route.provider)?.maxRequests;
    if(t.requests>=p.maxRequests||t.reservedTokens+row.tokens>p.maxReservedTokens||t.reservedMicrousd+BigInt(row.microusd)>BigInt(p.maxMicrousd)||(providerLimit!==undefined&&rows.filter(r=>r.provider===route.provider).length>=providerLimit))return {admitted:false as const,reason:'budget-or-quota-exhausted'};
    const data=Buffer.from((empty?JSON.stringify({schemaVersion:1,policyHash:key(p)})+'\n':'')+JSON.stringify(row)+'\n');
    const size=fstatSync(fd).size;
    if(size+data.length>maxBytes)throw new Error('Ledger full');
    let offset=0;while(offset<data.length){const n=writeSync(fd,data,offset,data.length-offset,size+offset);if(n<1)throw new Error('Ledger write failed');offset+=n;}fsyncSync(fd);
    // The witness must be durable before a reservation becomes dispatch authority.
    markInitialized(witness,p);
    const named=lstatSync(path,{bigint:true}),written=fstatSync(fd,{bigint:true});
    if(!named.isFile()||!sameFile(named,written)||named.size!==written.size||named.size!==BigInt(size+data.length))throw new Error('Ledger reservation identity unconfirmed');
    return {admitted:true as const,budgetId:p.budgetId,reservedMicrousd:row.microusd,reservedTokens:row.tokens,remainingRequests:p.maxRequests-t.requests-1,remainingReservedTokens:p.maxReservedTokens-t.reservedTokens-row.tokens,remainingMicrousd:Number(BigInt(p.maxMicrousd)-t.reservedMicrousd-BigInt(row.microusd)),inputTokenCeiling:card.inputTokenCeiling,outputTokenCeiling:route.maxOutputTokens};
  }finally{if(fd!==undefined)closeSync(fd);if(!lease.release())throw new Error('Ledger lease release unconfirmed');}
}
export type {ApiAdmission} from '../domain/models/api-budget.js';
/** Persist a stop marker before the next admission after a reported envelope violation. */
export function blockApiBudget(input:unknown):void{
  const p=parseApiBudget(input);
  if(!lstatSync(p.ledgerDir).isDirectory())throw new Error('Invalid budget directory');
  const path=join(realpathSync(p.ledgerDir),'api-budget-'+p.budgetId+'.jsonl.blocked');
  let fd:number;try{fd=openSync(path,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return;throw e;}
  try{writeSync(fd,'usage-envelope-violation\n');fsyncSync(fd);}finally{closeSync(fd);}
}
export function readApiBudget(input:unknown){
  const p=parseApiBudget(input);
  if(!lstatSync(p.ledgerDir).isDirectory())throw new Error('Budget directory must exist');
  const dir=realpathSync(p.ledgerDir),lease=tryDeviceLease(dir,'api-budget:'+p.budgetId);
  if(!lease)throw new Error('Ledger busy');
  let fd:number|undefined;
  try{
    const path=join(dir,'api-budget-'+p.budgetId+'.jsonl');
    let rows:Row[]=[];
    const known=initialized(path+'.initialized',p);
    let exists=false;
    try{lstatSync(path);exists=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    if(exists||known){
      // ENOENT after the initial existence check is evidence loss, not an empty budget.
      fd=openCheckedFile(path,constants.O_RDONLY,maxBytes).fd;rows=load(fd,p).rows;
      if(!sameFile(lstatSync(path,{bigint:true}),fstatSync(fd,{bigint:true})))throw new Error('Ledger identity changed');
      if(known&&!rows.length)throw Error('Initialized budget ledger is empty or lost');
    }
    const t=totals(rows);
    let blocked=false;try{lstatSync(path+'.blocked');blocked=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    return {schemaVersion:1,blocked,budgetId:p.budgetId,requests:t.requests,reservedTokens:t.reservedTokens,reservedMicrousd:t.reservedMicrousd.toString(),remainingRequests:Math.max(0,p.maxRequests-t.requests),remainingMicrousd:(BigInt(p.maxMicrousd)-t.reservedMicrousd).toString(),providerRequests:p.cards.map(c=>c.provider).filter((v,i,a)=>a.indexOf(v)===i).map(provider=>({provider,requests:rows.filter(r=>r.provider===provider).length,limit:p.providerRequests?.find(r=>r.provider===provider)?.maxRequests??null})),reportedCost:null,accounting:readApiAccounting(dir,p.budgetId,rows.map(r=>r.requestId)),quotaSource:'operator-defined-cumulative-envelope'};
  }finally{if(fd!==undefined)closeSync(fd);if(!lease.release())throw new Error('Ledger lease release unconfirmed');}
}
