/** Report only numeric provider headers; never infer account quotas from catalog or limits. */
import type {IncomingHttpHeaders} from 'node:http';
export interface ProviderQuota {remainingRequests:number|null;remainingTokens:number|null;limitRequests:number|null;limitTokens:number|null;retryAfterSeconds:number|null;source:'response-headers'}
export interface ProviderUsageReceipt {reportedModel:string;inputTokens:number|null;outputTokens:number|null;reportedCost:null;reportedProviderUsd?:number;accountingRecorded?:boolean;ttftMs?:number|null;wallMs?:number;quota?:ProviderQuota}
export function readProviderQuota(headers:IncomingHttpHeaders):ProviderQuota|undefined{
  const read=(...names:string[])=>{
    for(const n of names){const v=headers[n];if(typeof v==='string'&&/^\d{1,15}$/.test(v)&&Number.isSafeInteger(Number(v)))return Number(v);}
    return null;
  };
  const q={remainingRequests:read('x-ratelimit-remaining-requests','anthropic-ratelimit-requests-remaining'),remainingTokens:read('x-ratelimit-remaining-tokens','anthropic-ratelimit-tokens-remaining'),limitRequests:read('x-ratelimit-limit-requests','anthropic-ratelimit-requests-limit'),limitTokens:read('x-ratelimit-limit-tokens','anthropic-ratelimit-tokens-limit'),retryAfterSeconds:read('retry-after'),source:'response-headers' as const};
  return Object.entries(q).some(([k,v])=>k!=='source'&&v!==null)?q:undefined;
}
