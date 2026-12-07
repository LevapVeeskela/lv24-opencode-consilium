/** Explicit offline feedback and cost calibration. Never treats model votes as labels. */
import { createHash } from 'node:crypto';
import { isRecord } from '../../shared/record.js';
import { validRegistryModel, type IntelligenceArm } from './intelligence.js';
import { BUDGET_PHASES, parseReservationPolicy, type BudgetPhase, type ReservationPolicy } from '../council/budget-reservations.js';

const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const label=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
function check(ok:unknown,field:string):asserts ok {if(!ok)throw new Error('Invalid feedback input: '+field);}
type Verdict='confirmed'|'rejected'|'uncertain';
type Label={claimId:string;reviewer:string;verdict:Verdict};
export interface FeedbackInput {artifactText:string;sha256:string;annotations?:unknown}
export interface CalibrationPolicy {
  cohort:string;
  limitMicros:number;
  phaseModels:Partial<Record<BudgetPhase,string[]>>;
  protect?:('chair'|'judge')[];
  minRuns?:number;
  minAttempts?:number;
  marginPercent?:number;
}
type Counts={confirmed:number;rejected:number;uncertain:number;conflicted:number;unreviewed:number};
const counts=():Counts=>({confirmed:0,rejected:0,uncertain:0,conflicted:0,unreviewed:0});
type CostGroup={phase:BudgetPhase;model:string;runs:Set<string>;attempts:number;known:number;unknown:number;failed:number;maxMicros:number};
type Attribution={role:string;agent:string;model:string;counts:Counts;runs:Set<string>;decisiveRuns:Set<string>;rejectedRuns:Set<string>};
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const phase=(v:unknown):v is BudgetPhase=>BUDGET_PHASES.includes(v as BudgetPhase);
function rows(v:unknown,max:number,field:string):Record<string,unknown>[] {
  check(Array.isArray(v)&&v.length<=max&&v.every(isRecord),field);
  return v as Record<string,unknown>[];
}
function parseAnnotations(value:unknown):Label[]{
  if(value===undefined)return [];
  return rows(value,1600,'annotations').map(a=>{
    check(Object.keys(a).every(k=>['claimId','reviewer','verdict','origin'].includes(k))&&label(a.claimId)&&label(a.reviewer)&&a.origin==='human'&&['confirmed','rejected','uncertain'].includes(String(a.verdict)),'human annotation');
    return {claimId:a.claimId,reviewer:a.reviewer,verdict:a.verdict as Verdict};
  });
}
function parseCalibration(v:unknown):CalibrationPolicy{
  check(isRecord(v)&&Object.keys(v).every(k=>['cohort','limitMicros','phaseModels','protect','minRuns','minAttempts','marginPercent'].includes(k)),'calibration policy');
  check(label(v.cohort)&&integer(v.limitMicros,0,1e12)&&isRecord(v.phaseModels),'calibration fields');
  const phaseModels:CalibrationPolicy['phaseModels']={};
  for(const [p,models] of Object.entries(v.phaseModels)){
    check(phase(p)&&Array.isArray(models)&&models.length>=1&&models.length<=16&&models.every(validRegistryModel),'phase models');
    phaseModels[p]=[...new Set(models as string[])].sort(order);
  }
  check(Object.keys(phaseModels).length>0,'empty phase models');
  const minRuns=v.minRuns??5,minAttempts=v.minAttempts??5,marginPercent=v.marginPercent??25;
  check(integer(minRuns,2,200)&&integer(minAttempts,2,10000)&&integer(marginPercent,0,300),'calibration thresholds');
  const protect=v.protect??[];
  check(Array.isArray(protect)&&protect.length<=2&&new Set(protect).size===protect.length&&(protect as unknown[]).every(p=>(p==='chair'||p==='judge')&&phaseModels[p]!==undefined),'calibration protection');
  return {cohort:v.cohort,limitMicros:v.limitMicros,phaseModels,minRuns,minAttempts,marginPercent,protect:protect as ('chair'|'judge')[]};
}

/** Input text is hash-bound; output excludes task text, prompts, reasons and raw evidence. */
export function buildFeedback(inputs:readonly FeedbackInput[],calibrationInput?:unknown,routingReviewInput?:unknown){
  check(Array.isArray(inputs)&&inputs.length>=1&&inputs.length<=200,'run count');
  const runs=new Map<string,{sha256:string;artifact:Record<string,unknown>;labels:Map<string,Label>}>();
  let totalBytes=0;
  for(const input of inputs){
    check(isRecord(input),'run input');
    check(typeof input.artifactText==='string'&&Buffer.byteLength(input.artifactText,'utf8')<=16*1024*1024&&digest(input.sha256)&&hash(input.artifactText)===input.sha256,'artifact SHA-256');
    totalBytes+=Buffer.byteLength(input.artifactText,'utf8');
    check(totalBytes<=64*1024*1024,'total artifact size');
    let artifact:unknown;
    try{artifact=JSON.parse(input.artifactText.replace(/^\uFEFF/,''));}catch{throw new Error('Invalid feedback input: artifact JSON');}
    check(isRecord(artifact)&&artifact.version===1&&label(artifact.id)&&typeof artifact.success==='boolean'&&typeof artifact.task==='string'&&Array.isArray(artifact.experts),'artifact');
    let run=runs.get(artifact.id);
    check(!run||run.sha256===input.sha256,'conflicting artifact for run id');
    if(!run){run={sha256:input.sha256,artifact,labels:new Map()};runs.set(artifact.id,run);}
    for(const annotation of parseAnnotations(input.annotations)){
      const key=JSON.stringify([annotation.claimId,annotation.reviewer]);
      const old=run.labels.get(key);
      check(!old||old.verdict===annotation.verdict,'conflicting annotation by same reviewer');
      run.labels.set(key,annotation);
    }
    check(run.labels.size<=1600,'run annotation limit');
  }
  const totals=counts(),attribution=new Map<string,Attribution>(),costs=new Map<string,CostGroup>();
  const runResults:Array<{id:string;sha256:string;counts:Counts;graphIncomplete:boolean;attempts:number;missingAttemptLedger:boolean}>=[];
  let unattributedLabels=0,unusableAttempts=0,missingAttemptLedgers=0;
  for(const [id,run] of [...runs].sort(([a],[b])=>order(a,b))){
    const metadata=isRecord(run.artifact.metadata)?run.artifact.metadata:{};
    const graph=isRecord(metadata.evidenceGraph)&&metadata.evidenceGraph.schemaVersion===1?metadata.evidenceGraph:undefined;
    const claims=graph?rows(graph.claims,400,'graph claims'):[];
    const byClaim=new Map<string,Record<string,unknown>>();
    for(const c of claims){check(label(c.id)&&!byClaim.has(c.id),'claim ID');byClaim.set(c.id,c);}
    const annotations=new Map<string,Set<Verdict>>();
    for(const a of run.labels.values()){
      check(byClaim.has(a.claimId),'annotation references unknown claim');
      const set=annotations.get(a.claimId)??new Set<Verdict>();set.add(a.verdict);annotations.set(a.claimId,set);
    }
    const assertions=graph?rows(graph.assertions,400,'graph assertions'):[];
    const sources=graph?rows(graph.sources,64,'graph sources'):[];
    const bySource=new Map<string,Record<string,unknown>>();
    for(const s of sources){check(label(s.id)&&!bySource.has(s.id),'source ID');bySource.set(s.id,s);}
    const seenAssertion=new Set<string>();
    for(const a of assertions){
      check(label(a.id)&&!seenAssertion.has(a.id)&&label(a.claimId)&&byClaim.has(a.claimId)&&label(a.sourceId)&&bySource.has(a.sourceId),'assertion link');
      seenAssertion.add(a.id);
    }
    const runCounts=counts();
    for(const [cid] of byClaim){
      const verdicts=annotations.get(cid);
      const verdict:keyof Counts=!verdicts?'unreviewed':verdicts.size===1?[...verdicts][0]:'conflicted';
      totals[verdict]++;runCounts[verdict]++;
      if(verdict==='unreviewed')continue;
      const seen=new Set<string>();
      for(const a of assertions.filter(a=>a.claimId===cid)){
        const s=bySource.get(a.sourceId as string)!;
        if((s.role!=='expert'&&s.role!=='chair')||!label(s.agent)||!validRegistryModel(s.requestedModel)||!Array.isArray(s.observedModels)||!s.observedModels.length||!s.observedModels.every(m=>m===s.requestedModel))continue;
        const key=JSON.stringify([s.role,s.agent,s.requestedModel]);
        if(seen.has(key))continue;seen.add(key);
        const row=attribution.get(key)??{role:s.role,agent:s.agent,model:s.requestedModel,counts:counts(),runs:new Set<string>(),decisiveRuns:new Set<string>(),rejectedRuns:new Set<string>()};
        row.counts[verdict]++;row.runs.add(id);
        if(verdict==='confirmed'||verdict==='rejected')row.decisiveRuns.add(id);
        if(verdict==='rejected')row.rejectedRuns.add(id);
        attribution.set(key,row);
      }
      if(!seen.size)unattributedLabels++;
    }
    const missingAttemptLedger=!Array.isArray(metadata.modelAttempts)||metadata.modelAttempts.length===0;
    if(missingAttemptLedger)missingAttemptLedgers++;
    const attempts=missingAttemptLedger?[]:rows(metadata.modelAttempts,1000,'attempt ledger');
    const sequences=new Set<number>();
    for(const a of attempts){
      check(integer(a.sequence,1,1000)&&!sequences.has(a.sequence)&&phase(a.phase)&&typeof a.success==='boolean','attempt sequence/phase');
      sequences.add(a.sequence);
      if(!validRegistryModel(a.requestedModel)){unusableAttempts++;continue;}
      const key=JSON.stringify([a.phase,a.requestedModel]);
      const row=costs.get(key)??{phase:a.phase,model:a.requestedModel,runs:new Set<string>(),attempts:0,known:0,unknown:0,failed:0,maxMicros:0};
      row.runs.add(id);row.attempts++;if(!a.success)row.failed++;
      const actual=isRecord(a.usage)&&typeof a.usage.cost==='number'?Math.ceil(a.usage.cost*1e6):NaN;
      const identity=Array.isArray(a.observedModels)&&a.observedModels.length>0&&a.observedModels.every(m=>m===a.requestedModel);
      if(!identity||!integer(actual,0,1e12)||!isRecord(a.usage)||typeof a.usage.cost!=='number'||a.usage.cost<0)row.unknown++;
      else{row.known++;row.maxMicros=Math.max(row.maxMicros,actual);}
      costs.set(key,row);
    }
    check(sequences.size===0||Math.max(...sequences)===sequences.size,'noncontiguous attempt ledger');
    runResults.push({id,sha256:run.sha256,counts:runCounts,graphIncomplete:!graph||graph.truncated!==false||!Array.isArray(graph.excluded)||graph.excluded.length>0,attempts:attempts.length,missingAttemptLedger});
  }
  const byModelRole=[...attribution].sort(([a],[b])=>order(a,b)).map(([,r])=>({...r,runs:r.runs.size,decisiveRuns:r.decisiveRuns.size,rejectedRuns:r.rejectedRuns.size}));
  const costEvidence=[...costs].sort(([a],[b])=>order(a,b)).map(([,r])=>({...r,runs:r.runs.size}));
  let calibration:undefined|{cohort:string;phaseModels:CalibrationPolicy['phaseModels'];reasons:string[];policy?:ReservationPolicy;minRuns:number;minAttempts:number;marginPercent:number};
  if(calibrationInput!==undefined){
    const c=parseCalibration(calibrationInput),reasons:string[]=[],estimates:ReservationPolicy['estimates']={};
    if(missingAttemptLedgers)reasons.push('missing-attempt-ledgers');
    if(unusableAttempts)reasons.push('unattributed-attempts');
    for(const p of BUDGET_PHASES){
      const models=c.phaseModels[p];if(!models)continue;
      let max=0;
      for(const model of models){
        const e=costs.get(JSON.stringify([p,model]));
        if(!e||e.runs.size<c.minRuns!||e.attempts<c.minAttempts!||e.unknown||e.known!==e.attempts)reasons.push(p+':'+model+':insufficient-complete-identity-cost-evidence');
        else max=Math.max(max,e.maxMicros);
      }
      const estimate=Math.ceil(max*(100+c.marginPercent!)/100);
      if(!integer(estimate,0,1e12))reasons.push(p+':estimate-overflow');else estimates[p]=estimate;
    }
    calibration={cohort:c.cohort,phaseModels:c.phaseModels,reasons,minRuns:c.minRuns!,minAttempts:c.minAttempts!,marginPercent:c.marginPercent!};
    if(!reasons.length){
      try{calibration.policy=parseReservationPolicy({limitMicros:c.limitMicros,estimates,protect:c.protect,phaseModels:c.phaseModels});}
      catch{reasons.push('protected-estimates-exceed-budget');}
    }
  }
  const feedbackHash=hash(JSON.stringify([...runs].sort(([a],[b])=>order(a,b)).map(([id,r])=>({id,sha256:r.sha256,labels:[...r.labels].sort(([a],[b])=>order(a,b)).map(([,l])=>l)}))));
  const routingReview=routingReviewInput===undefined?undefined:reviewRouting(routingReviewInput,byModelRole);
  return {schemaVersion:1,feedbackHash,uniqueRuns:runs.size,duplicateInputs:inputs.length-runs.size,totals,unattributedLabels,missingAttemptLedgers,unusableAttempts,runs:runResults,byModelRole,costEvidence,...(calibration?{calibration}:{}),...(routingReview?{routingReview}:{})};
}

/** A user-declared scope and explicit exclusion threshold, not a learned quality score. */
function reviewRouting(input:unknown,attribution:Array<Omit<Attribution,'runs'|'decisiveRuns'|'rejectedRuns'>&{runs:number;decisiveRuns:number;rejectedRuns:number}>){
  check(isRecord(input)&&Object.keys(input).every(k=>['corpusHash','arm','role','agent','minReviewedRuns','minReviewedClaims','minRejectedRuns','maxRejectedFraction'].includes(k)),'routing review');
  check(digest(input.corpusHash)&&['single-agent','council','debate','skeptic-judge','revision-loop'].includes(String(input.arm))&&(input.role==='expert'||input.role==='chair')&&label(input.agent),'routing review scope');
  const minReviewedRuns=input.minReviewedRuns,minReviewedClaims=input.minReviewedClaims,minRejectedRuns=input.minRejectedRuns,maxRejectedFraction=input.maxRejectedFraction;
  check(integer(minReviewedRuns,2,200)&&integer(minReviewedClaims,2,80000)&&integer(minRejectedRuns,2,200)&&typeof maxRejectedFraction==='number'&&Number.isFinite(maxRejectedFraction)&&maxRejectedFraction>=0&&maxRejectedFraction<=1,'routing review thresholds');
  const candidates=attribution.filter(r=>r.role===input.role&&r.agent===input.agent).map(r=>{
    const reviewed=r.counts.confirmed+r.counts.rejected;
    const rejectedFraction=reviewed?r.counts.rejected/reviewed:null;
    const sufficient=r.decisiveRuns>=minReviewedRuns&&reviewed>=minReviewedClaims;
    const excluded=sufficient&&r.rejectedRuns>=minRejectedRuns&&rejectedFraction!==null&&rejectedFraction>maxRejectedFraction;
    return {model:r.model,reviewed,rejected:r.counts.rejected,decisiveRuns:r.decisiveRuns,rejectedRuns:r.rejectedRuns,rejectedFraction,status:excluded?'excluded':sufficient?'not-excluded':'insufficient-feedback'};
  });
  return {corpusHash:input.corpusHash as string,arm:input.arm as IntelligenceArm,role:input.role,agent:input.agent,minReviewedRuns,minReviewedClaims,minRejectedRuns,maxRejectedFraction,candidates,excludedModels:candidates.filter(c=>c.status==='excluded').map(c=>c.model).sort(order)};
}
