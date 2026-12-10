/** Operator-defined cumulative API envelope. This is not provider billing enforcement. */
import {isAbsolute} from 'node:path';
import {isRecord} from '../../shared/record.js';
import {providerId,modelId,type ProviderId} from './providers.js';
export interface ApiBudgetCard {provider:ProviderId;model:string;inputTokenCeiling:number;inputMicrousdPerMillion:number;outputMicrousdPerMillion:number;priceAsOf:string}
export interface ApiBudget {ledgerDir:string;budgetId:string;maxMicrousd:number;maxRequests:number;maxReservedTokens:number;cards:ApiBudgetCard[];providerRequests?:{provider:ProviderId;maxRequests:number}[]}
const int=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function parseApiBudget(v:unknown):ApiBudget{
  if(!isRecord(v)||Object.keys(v).some(k=>!['ledgerDir','budgetId','maxMicrousd','maxRequests','maxReservedTokens','cards','providerRequests'].includes(k))||typeof v.ledgerDir!=='string'||!isAbsolute(v.ledgerDir)||v.ledgerDir.length>1024||/[\x00-\x1f]/.test(v.ledgerDir)||typeof v.budgetId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(v.budgetId)||!int(v.maxMicrousd,0,1e12)||!int(v.maxRequests,1,10000)||!int(v.maxReservedTokens,1,1e9)||!Array.isArray(v.cards)||!v.cards.length||v.cards.length>32)throw new Error('Invalid API budget');
  const seen=new Set<string>();
  const cards=v.cards.map(c=>{
    if(!isRecord(c)||Object.keys(c).some(k=>!['provider','model','inputTokenCeiling','inputMicrousdPerMillion','outputMicrousdPerMillion','priceAsOf'].includes(k))||!providerId(c.provider)||!modelId(c.model)||seen.has(c.provider+'\0'+c.model)||!int(c.inputTokenCeiling,1,1048576)||!int(c.inputMicrousdPerMillion,0,1e12)||!int(c.outputMicrousdPerMillion,0,1e12)||typeof c.priceAsOf!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(c.priceAsOf)||!Number.isFinite(Date.parse(c.priceAsOf))||new Date(c.priceAsOf).toISOString().slice(0,10)!==c.priceAsOf)throw new Error('Invalid API budget card');
    seen.add(c.provider+'\0'+c.model);return {provider:c.provider,model:c.model,inputTokenCeiling:c.inputTokenCeiling,inputMicrousdPerMillion:c.inputMicrousdPerMillion,outputMicrousdPerMillion:c.outputMicrousdPerMillion,priceAsOf:c.priceAsOf};
  });
  let providerRequests:ApiBudget['providerRequests'];
  if(v.providerRequests!==undefined){
    if(!Array.isArray(v.providerRequests)||v.providerRequests.length>32)throw new Error('Invalid provider request limits');
    const ids=new Set<string>();providerRequests=v.providerRequests.map(p=>{
      if(!isRecord(p)||Object.keys(p).length!==2||!providerId(p.provider)||ids.has(p.provider)||!int(p.maxRequests,1,10000))throw new Error('Invalid provider request limit');
      ids.add(p.provider);return {provider:p.provider,maxRequests:p.maxRequests};
    });
  }
  return {ledgerDir:v.ledgerDir,budgetId:v.budgetId,maxMicrousd:v.maxMicrousd,maxRequests:v.maxRequests,maxReservedTokens:v.maxReservedTokens,cards,...(providerRequests?{providerRequests}:{})};
}
export function reservedApiMicrousd(card:ApiBudgetCard,input:number,output:number):number{
  const sum=(BigInt(input)*BigInt(card.inputMicrousdPerMillion)+BigInt(output)*BigInt(card.outputMicrousdPerMillion)+999999n)/1000000n;
  if(sum>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('API reservation overflow');
  return Number(sum);
}

/** Durable admission contract; a declined request grants no dispatch authority. */
export type ApiAdmission={admitted:false;reason:string}|{admitted:true;budgetId:string;reservedMicrousd:number;reservedTokens:number;remainingRequests:number;remainingReservedTokens:number;remainingMicrousd:number;inputTokenCeiling:number;outputTokenCeiling:number};
