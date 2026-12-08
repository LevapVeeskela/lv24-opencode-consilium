/** Explicit price-card arithmetic; no invented provider prices, quota or billing authority. */
import {isRecord} from '../../shared/record.js';
import {providerId,modelId} from './providers.js';
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function estimateProviderPrice(value:unknown){
  if(!isRecord(value)||Object.keys(value).some(k=>!['provider','model','inputTokens','outputTokens','inputMicrousdPerMillion','outputMicrousdPerMillion','priceAsOf'].includes(k))||!providerId(value.provider)||!modelId(value.model)||!integer(value.inputTokens,0,1e9)||!integer(value.outputTokens,0,1e9)||!integer(value.inputMicrousdPerMillion,0,1e12)||!integer(value.outputMicrousdPerMillion,0,1e12)||typeof value.priceAsOf!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value.priceAsOf)||!Number.isFinite(Date.parse(value.priceAsOf))||new Date(value.priceAsOf).toISOString().slice(0,10)!==value.priceAsOf)throw new Error('Invalid explicit price card and usage');
  const numerator=BigInt(value.inputTokens)*BigInt(value.inputMicrousdPerMillion)+BigInt(value.outputTokens)*BigInt(value.outputMicrousdPerMillion);
  const estimated=(numerator+999999n)/1000000n;
  return {schemaVersion:1,provider:value.provider,model:value.model,priceAsOf:value.priceAsOf,estimatedMicrousd:estimated.toString(),estimatedUsd:Number(estimated)/1e6,reportedCost:null,advisory:true,limitations:['operator-supplied-rates','not-invoice','cache-reasoning-taxes-and-tier-adjustments-not-accounted','not-budget-enforcement']};
}
