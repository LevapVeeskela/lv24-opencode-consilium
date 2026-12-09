/** Explicit cloud export authority for a mixed owned-server council.
 * Credentials are never accepted in manifests or returned in receipts. */
import {isRecord} from '../../shared/record.js';
import {PROVIDERS} from './providers.js';
import {parseExternalRegistry} from '../external-agent.js';
import {reservedApiMicrousd} from './api-budget.js';
export function parseManagedCloud(v:unknown){
 if(!isRecord(v)||Object.keys(v).length!==3||v.allowExport!==true||!Array.isArray(v.agents)||v.agents.length<1||v.agents.length>3||v.apiBudget===undefined)throw Error('Explicit cloud export and budget required');
 const registry=parseExternalRegistry({schemaVersion:1,allowExport:true,agents:v.agents,apiBudget:v.apiBudget,apiBudgetScope:'cloud'});
 if(registry.agents.some(a=>a.transport!=='api'||!a.api||PROVIDERS[a.api.provider].host==='127.0.0.1'||a.api.maxOutputTokens>512||!/^[a-z][a-z0-9-]{0,31}$/.test(a.id)))throw Error('Invalid managed cloud route');
 return {allowExport:true as const,agents:registry.agents,apiBudget:registry.apiBudget!};
}
export function managedCloudCredentialState(cloud:ReturnType<typeof parseManagedCloud>){
 return cloud.agents.map(a=>{const provider=a.api!.provider,env=PROVIDERS[provider].env,value=process.env[env];return {provider,env,configured:typeof value==='string'&&value.length>0&&value.length<=8192&&!/[\r\n\x00]/.test(value)};});
}

/** Conservative preflight for the complete fixed role schedule. Per-request reservations still apply. */
export function managedCloudBudgetPreflight(cloud:ReturnType<typeof parseManagedCloud>,experts:{profileId:string}[],chair:string,caseCount:number,snapshot:{blocked:boolean;requests:number;reservedTokens:number;reservedMicrousd:string;providerRequests:{provider:string;requests:number;limit:number|null}[]}){
 const plan=cloud.agents.map(a=>{
  const route=a.api!,card=cloud.apiBudget.cards.find(c=>c.provider===route.provider&&c.model===route.model)!;
  const calls=(experts.filter(e=>e.profileId===a.id).length+(chair===a.id?1:0))*caseCount;
  return {provider:route.provider,calls,tokens:(card.inputTokenCeiling+route.maxOutputTokens)*calls,microusd:BigInt(reservedApiMicrousd(card,card.inputTokenCeiling,route.maxOutputTokens))*BigInt(calls)};
 });
 const requests=plan.reduce((s,p)=>s+p.calls,0),tokens=plan.reduce((s,p)=>s+p.tokens,0),microusd=plan.reduce((s,p)=>s+p.microusd,0n);
 const providerFits=snapshot.providerRequests.every(p=>p.limit===null||p.requests+plan.filter(x=>x.provider===p.provider).reduce((s,x)=>s+x.calls,0)<=p.limit);
 return {admitted:!snapshot.blocked&&snapshot.requests+requests<=cloud.apiBudget.maxRequests&&snapshot.reservedTokens+tokens<=cloud.apiBudget.maxReservedTokens&&BigInt(snapshot.reservedMicrousd)+microusd<=BigInt(cloud.apiBudget.maxMicrousd)&&providerFits,plannedRequests:requests,plannedReservedTokens:tokens,plannedMicrousd:microusd.toString()};
}
