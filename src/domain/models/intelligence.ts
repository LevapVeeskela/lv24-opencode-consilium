/** Evidence-backed model profiles. No brand priors, provider calls or implicit routing. */
import { createHash } from 'node:crypto';
import { isRecord } from '../../shared/record.js';

const BASE = ['single-agent','council','debate'] as const;
const EXTENDED = [...BASE,'skeptic-judge','revision-loop'] as const;
export type IntelligenceArm = typeof EXTENDED[number];
type Arm = IntelligenceArm;
type RuntimeTrust = 'injected' | 'runtime-reported' | 'unknown';
const PHASES = ['expert','debate','skeptic','chair','judge','revision'] as const;
type Phase = typeof PHASES[number];
const integer = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const nonnegative = (v:unknown):v is number => typeof v==='number' && Number.isFinite(v) && v>=0;
const hash = (v:unknown):v is string => typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
export const validRegistryModel = (v:unknown):v is string => typeof v==='string' && v.length<=256 && /^[A-Za-z0-9][A-Za-z0-9._:@-]*\/[A-Za-z0-9._:@/#+-]+$/.test(v);
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const rate=(a:number,b:number)=>b===0?null:a/b;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function insist(ok:unknown,path:string): asserts ok { if(!ok) throw new Error('Invalid model intelligence input: '+path); }

interface Observation {
  phase: Phase;
  requestedModel?: string;
  observedModels: string[];
  success: boolean;
  durationMs: number;
}
interface Cell {
  fixture: string; repeat:number; arm:Arm; status:'ok'|'error'|'skipped';
  caught:number; expected:number; findings:number; falsePositives:number; unexpected:number;
  knownCost:number; knownTokens:number; costComplete:boolean; tokensComplete:boolean; latencyMs:number;
  attempts:Observation[];
}
export interface CompetencyEvidence {
  arm:Arm;
  planned:number; completed:number; errors:number; skipped:number;
  caught:number; expected:number; findings:number; unexpected:number; falsePositives:number;
  recall:number|null; precision:number|null;
  knownCost:number; knownTokens:number; costComplete:boolean; tokensComplete:boolean;
  meanLatencyMs:number|null;
  maxLatencyMs:number|null;
  maxKnownCost:number;
  maxKnownTokens:number;
  matchingIdentityAttempts:number; mismatchingIdentityAttempts:number; unknownIdentityAttempts:number;
  cellsWithoutAttempts:number;
  missingRequestedModelAttempts:number;
  phases:Array<{phase:Phase;attempts:number;successes:number;meanLatencyMs:number|null}>;
}
export interface ModelStudy {
  evidenceId:string;
  corpusHash:string;
  planHash:string;
  runtimeHash:string|null;
  runtimeTrust:RuntimeTrust;
  /** Exact corpus, runtime and settings except requested model. */
  comparisonHash:string;
  distinctFixtures:number;
  schemaVersion:1|2;
  repeats:number;
  deadlineMs:number;
  complete:boolean;
  evidence:CompetencyEvidence[];
}
export interface ModelIntelligenceProfile {
  requestedModel:string;
  /** Separate studies; no pooling across corpora, settings or revisions. */
  studies:ModelStudy[];
}
export interface ModelIntelligenceRegistry {
  schemaVersion:1;
  profiles:ModelIntelligenceProfile[];
  uniqueReports:number;
  duplicateReports:number;
}

function readCell(value:unknown,arms:readonly Arm[],repeats:number,i:number):Cell {
  const p='rows['+i+']';
  insist(isRecord(value),p);
  const r=value;
  insist(typeof r.fixture==='string'&&r.fixture.length>0&&r.fixture.length<=512,p+'.fixture');
  insist(integer(r.repeat)&&r.repeat<repeats,p+'.repeat');
  insist(arms.includes(r.arm as Arm),p+'.arm');
  insist(r.status==='ok'||r.status==='error'||r.status==='skipped',p+'.status');
  const metrics=['caught','expected','findings','unexpected','falsePositives','knownTokens'] as const;
  const nums=Object.fromEntries(metrics.map(k=>{const n=r[k];insist(integer(n)&&n<=1e10,p+'.'+k);return [k,n];})) as Record<typeof metrics[number],number>;
  insist(nums.caught<=nums.expected&&nums.caught<=nums.findings&&nums.unexpected===nums.findings-nums.caught,p+'.counts');
  insist(nonnegative(r.knownCost)&&r.knownCost<=1e9&&nonnegative(r.latencyMs)&&r.latencyMs<=1e12&&typeof r.costComplete==='boolean'&&typeof r.tokensComplete==='boolean',p+'.telemetry');
  insist(Array.isArray(r.attempts)&&r.attempts.length<=100,p+'.attempts');
  if(r.status==='skipped')insist(r.attempts.length===0&&nums.findings===0&&nums.knownTokens===0&&r.knownCost===0,p+'.skipped');
  let knownCost=0,knownTokens=0;
  let costComplete=r.attempts.length>0,tokensComplete=r.attempts.length>0;
  const attempts=r.attempts.map((a,j):Observation=>{
    const q=p+'.attempts['+j+']';
    insist(isRecord(a)&&PHASES.includes(a.phase as Phase)&&typeof a.success==='boolean'&&nonnegative(a.durationMs)&&a.durationMs<=1e12,q);
    insist(a.requestedModel===undefined||validRegistryModel(a.requestedModel),q+'.requestedModel');
    insist(a.observedModels===undefined||(Array.isArray(a.observedModels)&&a.observedModels.length<=100&&a.observedModels.every(validRegistryModel)),q+'.observedModels');
    const usage=isRecord(a.usage)?a.usage:{};
    if(nonnegative(usage.cost))knownCost+=usage.cost;else costComplete=false;
    for(const k of ['inputTokens','outputTokens']){
      if(nonnegative(usage[k]))knownTokens+=usage[k];else tokensComplete=false;
    }
    return {phase:a.phase as Phase,requestedModel:a.requestedModel as string|undefined,observedModels:[...new Set((a.observedModels??[]) as string[])].sort(compare),success:a.success,durationMs:a.durationMs};
  });
  insist(Math.abs(knownCost-r.knownCost)<=1e-8*Math.max(1,knownCost,r.knownCost)&&knownTokens===nums.knownTokens&&costComplete===r.costComplete&&tokensComplete===r.tokensComplete,p+'.usage totals');
  return {fixture:r.fixture,repeat:r.repeat,arm:r.arm as Arm,status:r.status,...nums,knownCost:r.knownCost,knownTokens:nums.knownTokens,costComplete:r.costComplete,tokensComplete:r.tokensComplete,latencyMs:r.latencyMs,attempts};
}

function summarize(arm:Arm,cells:Cell[],model:string):CompetencyEvidence{
  const sum=(k:'caught'|'expected'|'findings'|'unexpected'|'falsePositives'|'knownCost'|'knownTokens'|'latencyMs')=>cells.reduce((s,r)=>s+r[k],0);
  const attempts=cells.flatMap(r=>r.attempts);
  // Only an exact requested/observed match is counted. Missing variant telemetry
  // is deliberately unknown, never silently attributed to another model.
  let matchingIdentityAttempts=0,mismatchingIdentityAttempts=0,unknownIdentityAttempts=0;
  for(const a of attempts){
    if(a.requestedModel!==undefined&&a.requestedModel!==model){mismatchingIdentityAttempts++;continue;}
    if(a.requestedModel===undefined||a.observedModels.length===0){unknownIdentityAttempts++;continue;}
    if(a.observedModels.every(m=>m===model))matchingIdentityAttempts++;
    else if(model.includes('#')&&a.observedModels.every(m=>m===model.split('#')[0]))unknownIdentityAttempts++;
    else mismatchingIdentityAttempts++;
  }
  const dispatched=cells.filter(r=>r.status!=='skipped');
  return {arm,planned:cells.length,completed:cells.filter(r=>r.status==='ok').length,errors:cells.filter(r=>r.status==='error').length,skipped:cells.filter(r=>r.status==='skipped').length,
    caught:sum('caught'),expected:sum('expected'),findings:sum('findings'),unexpected:sum('unexpected'),falsePositives:sum('falsePositives'),
    recall:rate(sum('caught'),sum('expected')),precision:rate(sum('caught'),sum('findings')),
    knownCost:sum('knownCost'),knownTokens:sum('knownTokens'),costComplete:cells.every(r=>r.costComplete),tokensComplete:cells.every(r=>r.tokensComplete),
    meanLatencyMs:rate(dispatched.reduce((s,r)=>s+r.latencyMs,0),dispatched.length),maxLatencyMs:dispatched.length?dispatched.reduce((m,r)=>Math.max(m,r.latencyMs),0):null,maxKnownCost:cells.reduce((m,r)=>Math.max(m,r.knownCost),0),maxKnownTokens:cells.reduce((m,r)=>Math.max(m,r.knownTokens),0),matchingIdentityAttempts,mismatchingIdentityAttempts,unknownIdentityAttempts,
    cellsWithoutAttempts:cells.filter(c=>c.attempts.length===0).length,
    missingRequestedModelAttempts:attempts.filter(a=>a.requestedModel===undefined).length,
    phases:PHASES.flatMap(phase=>{const a=attempts.filter(x=>x.phase===phase);return a.length?[{phase,attempts:a.length,successes:a.filter(x=>x.success).length,meanLatencyMs:rate(a.reduce((s,x)=>s+x.durationMs,0),a.length)}]:[];})};
}

function parseStudy(value:unknown):{model:string;study:ModelStudy}{
  insist(isRecord(value),'root');
  const v=value;
  insist(v.schemaVersion===1||v.schemaVersion===2,'schemaVersion');
  const arms:readonly Arm[]=v.schemaVersion===2?EXTENDED:BASE;
  insist(v.scoringVersion==='one-to-one-v1'&&hash(v.corpusHash)&&hash(v.planHash),'scoring/hash');
  const plan=v.plan;
  insist(isRecord(plan)&&validRegistryModel(plan.model)&&integer(plan.repeats)&&plan.repeats>=1&&plan.repeats<=100&&integer(plan.deadlineMs)&&plan.deadlineMs>=1&&plan.deadlineMs<=86400000&&integer(plan.seed),'plan');
  insist((plan.adversarial===true)===(v.schemaVersion===2),'plan.adversarial');
  insist(digest(plan)===v.planHash,'planHash mismatch');
  insist(Array.isArray(v.rows)&&v.rows.length>0&&v.rows.length<=50000,'rows');
  const cells=v.rows.map((r,i)=>readCell(r,arms,plan.repeats as number,i));
  const groups=new Map<string,Set<Arm>>(),expected=new Map<string,number>();
  for(const c of cells){
    const key=JSON.stringify([c.fixture,c.repeat]);const seen=groups.get(key)??new Set<Arm>();
    insist(!seen.has(c.arm),'duplicate cell');seen.add(c.arm);groups.set(key,seen);
    insist(!expected.has(c.fixture)||expected.get(c.fixture)===c.expected,'inconsistent expected count');
    expected.set(c.fixture,c.expected);
  }
  insist(groups.size===expected.size*plan.repeats&&[...groups.values()].every(s=>s.size===arms.length),'incomplete paired grid');
  insist(typeof v.complete==='boolean'&&v.complete===cells.every(c=>c.status==='ok'),'complete flag');
  let runtimeTrust:RuntimeTrust='unknown',runtimeHash:string|null=null;
  if(v.runtime!==undefined||v.runtimeHash!==undefined){
    insist(isRecord(v.runtime)&&hash(v.runtimeHash)&&digest(v.runtime)===v.runtimeHash,'runtime hash mismatch');
    runtimeHash=v.runtimeHash;
    runtimeTrust=v.runtime.injected===true?'injected':v.runtime.injected===false&&hash(v.runtime.engineHash)&&typeof v.runtime.opencode==='string'?'runtime-reported':'unknown';
  }
  // Sorting avoids double-counting copied/reordered reports. Identity is evidence
  // content, not a proof of an independent trial or authentic provider telemetry.
  cells.sort((a,b)=>compare(a.fixture,b.fixture)||a.repeat-b.repeat||compare(a.arm,b.arm));
  const evidenceId=digest({corpusHash:v.corpusHash,planHash:v.planHash,runtimeHash,cells});
  const comparablePlan=Object.fromEntries(Object.entries(plan).filter(([k])=>k!=='model').sort(([a],[b])=>compare(a,b)));
  const comparisonHash=digest({corpusHash:v.corpusHash,schemaVersion:v.schemaVersion,runtimeHash,plan:comparablePlan});
  return {model:plan.model,study:{evidenceId,corpusHash:v.corpusHash,planHash:v.planHash,runtimeHash,runtimeTrust,comparisonHash,distinctFixtures:expected.size,schemaVersion:v.schemaVersion,repeats:plan.repeats,deadlineMs:plan.deadlineMs,complete:v.complete,evidence:arms.map(arm=>summarize(arm,cells.filter(c=>c.arm===arm),plan.model as string))}};
}

/** Import explicitly supplied benchmark reports, no file access and no mutation. */
export function buildModelIntelligence(reports:readonly unknown[]):ModelIntelligenceRegistry{
  insist(reports.length>0&&reports.length<=16,'report count');
  const profiles=new Map<string,ModelStudy[]>(),seen=new Set<string>();
  let duplicateReports=0;
  for(const report of reports){
    const {model,study}=parseStudy(report);
    if(seen.has(study.evidenceId)){duplicateReports++;continue;}seen.add(study.evidenceId);
    const studies=profiles.get(model)??[];studies.push(study);profiles.set(model,studies);
  }
  return {schemaVersion:1,uniqueReports:seen.size,duplicateReports,profiles:[...profiles].sort(([a],[b])=>compare(a,b)).map(([requestedModel,studies])=>({requestedModel,studies:studies.sort((a,b)=>compare(a.evidenceId,b.evidenceId))}))};
}
