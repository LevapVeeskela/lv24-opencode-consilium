/** Compare repeated complete matrices, keeping repeated cases distinct from unique cases. */
import {isRecord} from '../../shared/record.js';
import {rankLocalProfiles} from './local-profile-ranking.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(v);
const median=(xs:number[])=>{const a=[...xs].sort((x,y)=>x-y);return a.length?a.length%2?a[Math.floor(a.length/2)]:(a[a.length/2-1]+a[a.length/2])/2:null;};
export function rankRepeatedLocalProfiles(input:unknown){
  if(!isRecord(input)||Object.keys(input).some(k=>!['cases','profiles','trials','minCorrect','maxVramMiB','maxRamMiB','minContextTokens'].includes(k))||!Array.isArray(input.trials)||input.trials.length<2||input.trials.length>8||!Array.isArray(input.cases)||!Array.isArray(input.profiles)||input.cases.length*input.profiles.length*input.trials.length>512||!int(input.minContextTokens,128,1048576))throw new Error('Invalid repeated profile comparison');
  const seen=new Set<string>(),matrices=input.trials.map(t=>{
    if(!isRecord(t)||Object.keys(t).length!==2||!id(t.id)||seen.has(t.id)||!Array.isArray(t.measurements))throw new Error('Invalid trial');
    seen.add(t.id);
    const report=rankLocalProfiles({cases:input.cases,profiles:input.profiles,measurements:t.measurements,minCorrect:input.minCorrect,maxVramMiB:input.maxVramMiB,maxRamMiB:input.maxRamMiB});
    return {id:t.id,report,measurements:t.measurements as {profileId:string;caseId:string;completed:boolean;correct:boolean;wallMs:number|null;ttftMs:number|null}[]};
  });
  const first=matrices[0].report;
  const results=first.results.map(p=>{
    const trials=matrices.map(t=>t.report.results.find(x=>x.id===p.id)!);
    const rows=matrices.flatMap(t=>t.measurements.filter(m=>m.profileId===p.id));
    const valid=rows.filter(r=>r.completed);
    const max=(xs:(number|null)[])=>xs.some(x=>x===null)?null:Math.max(...xs as number[]);
    const perCase=(input.cases as {id:string}[]).map(c=>({caseId:c.id,correctTrials:rows.filter(r=>r.caseId===c.id&&r.correct).length,trials:matrices.length}));
    const qualified=trials.every(t=>t.qualified)&&p.contextTokens>=Number(input.minContextTokens);
    return {...p,cases:p.cases,attempts:rows.length,correct:rows.filter(r=>r.correct).length,completed:valid.length,trialCount:matrices.length,qualifiedTrials:trials.filter(t=>t.qualified).length,qualified,medianWallMs:median(valid.flatMap(r=>r.wallMs===null?[]:[r.wallMs])),medianTtftMs:median(valid.flatMap(r=>r.ttftMs===null?[]:[r.ttftMs])),ttftSamples:valid.filter(r=>r.ttftMs!==null).length,peakRamMiB:max(trials.map(t=>t.peakRamMiB)),peakVramMiB:max(trials.map(t=>t.peakVramMiB)),perCase};
  });
  const ranked=results.filter(p=>p.qualified).sort((a,b)=>b.correct-a.correct||a.medianWallMs!-b.medianWallMs!||a.peakVramMiB!-b.peakVramMiB!||a.id.localeCompare(b.id));
  return {schemaVersion:1,status:ranked.length?'completed':'insufficient',execution:false,caseHash:first.caseHash,trialCount:matrices.length,uniqueCases:input.cases.length,recommendedProfile:ranked[0]?.id??null,ranked:ranked.map(p=>p.id),results,limitations:['operator-supplied-unverified-evidence','repeated-cases-not-independent','all-trials-must-qualify','observed-whole-host-memory','not-general-quality','no-automatic-dispatch']};
}
/** Bounded resident set assignment. Explicit incremental allocations, not inferred from host peaks. */
export function planResidentProfiles(input:unknown){
  if(!isRecord(input)||Object.keys(input).some(k=>!['comparison','roles','allocations','free','reserve','budget'].includes(k))||!Array.isArray(input.roles)||!input.roles.length||input.roles.length>8||!Array.isArray(input.allocations)||!input.allocations.length||input.allocations.length>16)throw new Error('Invalid resident profile plan');
  const compare=rankRepeatedLocalProfiles(input.comparison);
  const env=(v:unknown)=>{if(!isRecord(v)||Object.keys(v).length!==2||!int(v.ramMiB,0,1048576)||!int(v.vramMiB,0,1048576))throw new Error('Invalid resident envelope');return {ramMiB:v.ramMiB,vramMiB:v.vramMiB};};
  const free=env(input.free),reserve=env(input.reserve),budget=env(input.budget);
  const available={ramMiB:Math.max(0,Math.min(budget.ramMiB,free.ramMiB-reserve.ramMiB)),vramMiB:Math.max(0,Math.min(budget.vramMiB,free.vramMiB-reserve.vramMiB))};
  const allocations=new Map<string,ReturnType<typeof env>>();
  for(const a of input.allocations){
    if(!isRecord(a)||Object.keys(a).length!==2||!id(a.profileId)||allocations.has(a.profileId)||!compare.results.some(p=>p.id===a.profileId))throw new Error('Invalid allocation');
    const need=env(a.need);if(!need.ramMiB)throw new Error('Positive resident RAM required');
    allocations.set(a.profileId,need);
  }
  const seen=new Set<string>();
  const roles=input.roles.map(r=>{
    if(!isRecord(r)||Object.keys(r).length!==3||!id(r.id)||seen.has(r.id)||!int(r.minContextTokens,128,1048576)||!Array.isArray(r.profileIds)||!r.profileIds.length||r.profileIds.length>16||new Set(r.profileIds).size!==r.profileIds.length||r.profileIds.some(p=>!id(p)||!allocations.has(p)))throw new Error('Invalid resident role');
    seen.add(r.id);
    return {id:r.id,profiles:compare.results.filter(p=>p.qualified&&p.contextTokens>=Number(r.minContextTokens)&&(r.profileIds as string[]).includes(p.id))};
  });
  type Assignment={profileIds:string[];models:string[];ramMiB:number;vramMiB:number;correct:number;latency:number};
  let best:Assignment|undefined,states=0,exhausted=false;
  const visit=(i:number,s:Assignment)=>{
    if(++states>100000){exhausted=true;return;}
    if(i===roles.length){
      if(!best||s.correct>best.correct||s.correct===best.correct&&(s.latency<best.latency||s.latency===best.latency&&s.vramMiB<best.vramMiB))best=s;
      return;
    }
    for(const p of roles[i].profiles){
      if(exhausted)return;
      if(s.models.includes(p.model))continue;
      const need=allocations.get(p.id)!;
      if(s.ramMiB+need.ramMiB>available.ramMiB||s.vramMiB+need.vramMiB>available.vramMiB)continue;
      visit(i+1,{profileIds:[...s.profileIds,p.id],models:[...s.models,p.model],ramMiB:s.ramMiB+need.ramMiB,vramMiB:s.vramMiB+need.vramMiB,correct:s.correct+p.correct,latency:s.latency+p.medianWallMs!});
    }
  };
  visit(0,{profileIds:[],models:[],ramMiB:0,vramMiB:0,correct:0,latency:0});
  const limitations=['explicit-incremental-allocation-estimates','distinct-models','sum-of-resident-envelopes','fresh-admission-before-launch-required','no-process-start-or-eviction'];
  if(exhausted||!best)return {schemaVersion:1,status:exhausted?'search-limit':'insufficient',execution:false,available,states,limitations};
  const chosen=best as Assignment;
  return {schemaVersion:1,status:'planned',execution:false,available,states,requested:{ramMiB:chosen.ramMiB,vramMiB:chosen.vramMiB},assignments:roles.map((r,i)=>({role:r.id,profile:compare.results.find(p=>p.id===chosen.profileIds[i]),need:allocations.get(chosen.profileIds[i])})),limitations};
}
