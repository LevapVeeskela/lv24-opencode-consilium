/** Conservative, offline routing recommendation from explicitly selected evidence. */
import { isRecord } from '../../shared/record.js';
import { validRegistryModel, type IntelligenceArm, type ModelIntelligenceRegistry, type CompetencyEvidence } from './intelligence.js';

const ARMS=['single-agent','council','debate','skeptic-judge','revision-loop'] as const;
const OBJECTIVES=['quality','cost','latency','tokens'] as const;
type Objective=typeof OBJECTIVES[number];
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const fraction=(v:unknown):v is number=>finite(v)&&v<=1;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const fail=(field:string):never=>{throw new Error('Invalid routing policy: '+field);};
export interface RoutingPolicy {
  corpusHash:string;
  arm:IntelligenceArm;
  allowedModels:string[];
  objective:Objective;
  comparisonHash?:string;
  minFixtures?:number;
  minRecall?:number;
  minPrecision?:number;
  maxCostPerCell?:number;
  maxTokensPerCell?:number;
  maxLatencyMs?:number;
  localOnly?:boolean;
  allowUnknownIdentity?:boolean;
}
export interface RoutingCandidate {
  model:string;
  evidenceIds:string[];
  reasons:string[];
  metrics?:{
    distinctFixtures:number;
    studies:number;
    recall:number;
    precision:number;
    /** Worst observed F1 across the comparable studies, not a population estimate. */
    f1:number;
    maxKnownCost:number|null;
    maxKnownTokens:number|null;
    maxLatencyMs:number;
    unknownIdentityAttempts:number;
  };
}
export interface RoutingDecision {
  schemaVersion:1;
  status:'recommended'|'no-eligible-model'|'ambiguous-evidence';
  policy:RoutingPolicy;
  comparisonHashes:string[];
  comparisonHash?:string;
  candidates:RoutingCandidate[];
  selectedModel?:string;
  explanation:string;
}
export function parseRoutingPolicy(value:unknown):RoutingPolicy {
  if(!isRecord(value))return fail('root');
  const keys=['corpusHash','arm','allowedModels','objective','comparisonHash','minFixtures','minRecall','minPrecision','maxCostPerCell','maxTokensPerCell','maxLatencyMs','localOnly','allowUnknownIdentity'];
  if(Object.keys(value).some(k=>!keys.includes(k)))return fail('unknown field');
  if(!hash(value.corpusHash))return fail('corpusHash');
  if(!ARMS.includes(value.arm as IntelligenceArm))return fail('arm');
  if(!Array.isArray(value.allowedModels)||value.allowedModels.length<1||value.allowedModels.length>100||!value.allowedModels.every(validRegistryModel))return fail('allowedModels');
  if(!OBJECTIVES.includes(value.objective as Objective))return fail('objective');
  if(value.comparisonHash!==undefined&&!hash(value.comparisonHash))return fail('comparisonHash');
  const minFixtures=value.minFixtures??4;
  if(!Number.isSafeInteger(minFixtures)||typeof minFixtures!=='number'||minFixtures<1||minFixtures>50000)return fail('minFixtures');
  for(const k of ['minRecall','minPrecision'] as const)if(value[k]!==undefined&&!fraction(value[k]))return fail(k);
  if(value.objective!=='quality'&&(value.minRecall===undefined||value.minPrecision===undefined))return fail('resource objectives require minRecall and minPrecision');
  for(const k of ['maxCostPerCell','maxTokensPerCell','maxLatencyMs'] as const)if(value[k]!==undefined&&!finite(value[k]))return fail(k);
  for(const k of ['localOnly','allowUnknownIdentity'] as const)if(value[k]!==undefined&&typeof value[k]!=='boolean')return fail(k);
  return {...value,allowedModels:[...new Set(value.allowedModels as string[])].sort(compare),minFixtures,minRecall:value.minRecall??0,minPrecision:value.minPrecision??0,localOnly:value.localOnly===true,allowUnknownIdentity:value.allowUnknownIdentity===true} as RoutingPolicy;
}
function f1(e:CompetencyEvidence):number {
  const r=e.recall??0,p=e.precision??0;return r+p===0?0:2*r*p/(r+p);
}

/**
 * Pass only a registry produced by buildModelIntelligence; persisted snapshots
 * are not automatically trusted. No model invocation, config write, or implicit fallback.
 * A local predicate is required for localOnly (absence denies all models).
 */
export function recommendModel(registry:ModelIntelligenceRegistry,input:unknown,isLocal?:(model:string)=>boolean,feedbackExclusions:ReadonlySet<string>=new Set()):RoutingDecision {
  const policy=parseRoutingPolicy(input);
  const profiles=new Map(registry.profiles.map(p=>[p.requestedModel,p]));
  const relevant=(model:string)=> (profiles.get(model)?.studies??[]).filter(s=>s.corpusHash===policy.corpusHash&&s.evidence.some(e=>e.arm===policy.arm));
  const local=(model:string)=>!policy.localOnly||isLocal?.(model)===true;
  const comparisonHashes=[...new Set(policy.allowedModels.filter(local).flatMap(model=>relevant(model).filter(s=>s.runtimeTrust==='runtime-reported').map(s=>s.comparisonHash)))].sort(compare);
  const comparisonHash=policy.comparisonHash??(comparisonHashes.length===1?comparisonHashes[0]:undefined);
  const result:RoutingDecision={schemaVersion:1,status:'no-eligible-model',policy,comparisonHashes,comparisonHash,candidates:[],explanation:''};
  if(comparisonHash===undefined&&comparisonHashes.length>1){
    result.status='ambiguous-evidence';
    result.explanation='Multiple incomparable experiment cohorts; explicitly select a comparisonHash. No cross-cohort ranking.';
    return result;
  }
  for(const model of policy.allowedModels){
    const row:RoutingCandidate={model,evidenceIds:[],reasons:[]};
    result.candidates.push(row);
    if(!local(model)){row.reasons.push('local-only-provider-policy');continue;}
    if(feedbackExclusions.has(model)){row.reasons.push('human-feedback-review-exclusion');continue;}
    const studies=relevant(model);
    if(!studies.length){row.reasons.push('no-matching-corpus-and-arm');continue;}
    const trusted=studies.filter(s=>s.runtimeTrust==='runtime-reported');
    if(!trusted.length){row.reasons.push('no-runtime-reported-evidence');continue;}
    const cohort=trusted.filter(s=>s.comparisonHash===comparisonHash);
    if(!cohort.length){row.reasons.push('different-experiment-cohort');continue;}
    row.evidenceIds=cohort.map(s=>s.evidenceId);
    const evidence=cohort.map(s=>s.evidence.find(e=>e.arm===policy.arm)!);
    const reasons=new Set<string>();
    for(const [i,e] of evidence.entries()){
      if(cohort[i].distinctFixtures<policy.minFixtures!)reasons.add('insufficient-distinct-fixtures');
      if(e.completed!==e.planned||e.errors||e.skipped)reasons.add('incomplete-arm');
      if(e.mismatchingIdentityAttempts>0)reasons.add('model-identity-mismatch');
      if(e.cellsWithoutAttempts>0||e.missingRequestedModelAttempts>0)reasons.add('missing-attempt-telemetry');
      if(e.unknownIdentityAttempts>0&&!policy.allowUnknownIdentity)reasons.add('unknown-model-identity');
      if(e.recall===null||e.precision===null)reasons.add('undefined-quality');
      else{
        if(e.recall<policy.minRecall!)reasons.add('recall-below-minimum');
        if(e.precision<policy.minPrecision!)reasons.add('precision-below-minimum');
      }
      if(policy.maxCostPerCell!==undefined||policy.objective==='cost'){
        if(!e.costComplete)reasons.add('incomplete-cost-telemetry');
        else if(policy.maxCostPerCell!==undefined&&e.maxKnownCost>policy.maxCostPerCell)reasons.add('observed-cost-over-limit');
      }
      if(policy.maxTokensPerCell!==undefined||policy.objective==='tokens'){
        if(!e.tokensComplete)reasons.add('incomplete-token-telemetry');
        else if(policy.maxTokensPerCell!==undefined&&e.maxKnownTokens>policy.maxTokensPerCell)reasons.add('observed-tokens-over-limit');
      }
      if(e.maxLatencyMs===null)reasons.add('missing-latency');
      else if(policy.maxLatencyMs!==undefined&&e.maxLatencyMs>policy.maxLatencyMs)reasons.add('observed-latency-over-limit');
    }
    row.reasons=[...reasons].sort(compare);
    if(row.reasons.length)continue;
    row.metrics={
      distinctFixtures:Math.min(...cohort.map(s=>s.distinctFixtures)),
      studies:cohort.length,
      recall:Math.min(...evidence.map(e=>e.recall!)),precision:Math.min(...evidence.map(e=>e.precision!)),
      f1:Math.min(...evidence.map(f1)),
      maxKnownCost:evidence.every(e=>e.costComplete)?Math.max(...evidence.map(e=>e.maxKnownCost)):null,
      maxKnownTokens:evidence.every(e=>e.tokensComplete)?Math.max(...evidence.map(e=>e.maxKnownTokens)):null,
      maxLatencyMs:Math.max(...evidence.map(e=>e.maxLatencyMs!)),
      unknownIdentityAttempts:evidence.reduce((s,e)=>s+e.unknownIdentityAttempts,0)
    };
  }
  const eligible=result.candidates.filter(c=>c.metrics!==undefined);
  const resource=(c:RoutingCandidate)=>policy.objective==='cost'?c.metrics!.maxKnownCost!:policy.objective==='tokens'?c.metrics!.maxKnownTokens!:policy.objective==='latency'?c.metrics!.maxLatencyMs:0;
  eligible.sort((a,b)=>resource(a)-resource(b)||b.metrics!.f1-a.metrics!.f1||b.metrics!.recall-a.metrics!.recall||a.metrics!.unknownIdentityAttempts-b.metrics!.unknownIdentityAttempts||compare(a.model,b.model));
  if(!eligible.length){
    result.explanation='No candidate meets the explicit policy on comparable evidence. No automatic fallback.';
    return result;
  }
  result.status='recommended';result.selectedModel=eligible[0].model;
  result.explanation='Selected by '+policy.objective+' objective; all comparable studies must pass constraints, with worst observed resource use and quality. Advisory only; no guarantee of future performance or availability.';
  return result;
}
