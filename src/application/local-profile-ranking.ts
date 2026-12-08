/** Rank explicitly approved profiles on a complete matched-case measurement matrix.
 * Observational evidence only: no automatic model load, dispatch or route changes. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {parseLocalBenchmarkCase} from '../domain/models/local-benchmark.js';
const int=(x:unknown,a:number,b:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=a&&x<=b;
const id=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,64}$/.test(x);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const median=(xs:number[])=>{const a=[...xs].sort((x,y)=>x-y);return a.length?a.length%2?a[Math.floor(a.length/2)]:(a[a.length/2-1]+a[a.length/2])/2:null;};
export function rankLocalProfiles(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['cases','profiles','measurements','minCorrect','maxVramMiB','maxRamMiB'].includes(k))||!Array.isArray(v.cases)||v.cases.length<3||v.cases.length>16||!Array.isArray(v.profiles)||v.profiles.length<1||v.profiles.length>16||!Array.isArray(v.measurements)||v.measurements.length!==v.cases.length*v.profiles.length||!int(v.minCorrect,1,v.cases.length)||!int(v.maxVramMiB,0,1048576)||!int(v.maxRamMiB,1,1048576))throw new Error('Invalid local profile comparison');
  const cases=v.cases.map(c=>{if(!isRecord(c)||!id(c.id)||Object.keys(c).length!==3)throw new Error('Invalid case');return {id:c.id,...parseLocalBenchmarkCase({task:c.task,expected:c.expected})};});
  if(new Set(cases.map(c=>c.id)).size!==cases.length)throw new Error('Duplicate case');
  const caseHash=hash(cases);
  const profiles=v.profiles.map(p=>{
    if(!isRecord(p)||Object.keys(p).length!==6||!id(p.id)||!id(p.model)||!id(p.runtime)||!int(p.gpuLayers,0,999)||!int(p.contextTokens,128,1048576)||typeof p.kv!=='string'||!['f16','q8_0','q4_0'].includes(p.kv))throw new Error('Invalid profile');
    return {id:p.id,model:p.model,runtime:p.runtime,gpuLayers:p.gpuLayers,contextTokens:p.contextTokens,kv:p.kv};
  });
  if(new Set(profiles.map(p=>p.id)).size!==profiles.length)throw new Error('Duplicate profile');
  const rows=new Map<string,{correct:boolean;wallMs:number|null;ttftMs:number|null;peakRamMiB:number|null;peakVramMiB:number|null}>();
  const metric=(x:unknown,max:number)=>{if(x===null)return null;if(!int(x,0,max))throw new Error('Invalid metric');return x;};
  for(const m of v.measurements){
    if(!isRecord(m)||Object.keys(m).length!==10||!id(m.profileId)||!profiles.some(p=>p.id===m.profileId)||!id(m.caseId)||!cases.some(c=>c.id===m.caseId)||m.caseHash!==caseHash||m.profileHash!==hash(profiles.find(p=>p.id===m.profileId))||typeof m.completed!=='boolean'||typeof m.correct!=='boolean'||m.correct&&!m.completed)throw new Error('Invalid observation');
    const key=m.profileId+'\0'+m.caseId;if(rows.has(key))throw new Error('Duplicate observation');
    const wallMs=metric(m.wallMs,600000),ttftMs=metric(m.ttftMs,600000),peakRamMiB=metric(m.peakRamMiB,1048576),peakVramMiB=metric(m.peakVramMiB,1048576);
    if(m.completed&&(wallMs===null||wallMs<1||ttftMs!==null&&ttftMs>wallMs))throw new Error('Invalid completed timing');
    rows.set(key,{correct:m.correct,wallMs:m.completed?wallMs:null,ttftMs:m.completed?ttftMs:null,peakRamMiB,peakVramMiB});
  }
  const results=profiles.map(p=>{
    const rs=cases.map(c=>rows.get(p.id+'\0'+c.id)!);
    const correct=rs.filter(r=>r.correct).length,completed=rs.filter(r=>r.wallMs!==null).length;
    const max=(a:(number|null)[])=>a.some(x=>x===null)?null:Math.max(...a as number[]);
    const peakRamMiB=max(rs.map(r=>r.peakRamMiB)),peakVramMiB=max(rs.map(r=>r.peakVramMiB));
    const qualified=completed===cases.length&&correct>=Number(v.minCorrect)&&peakRamMiB!==null&&peakRamMiB<=Number(v.maxRamMiB)&&peakVramMiB!==null&&peakVramMiB<=Number(v.maxVramMiB);
    return {...p,profileHash:hash(p),correct,completed,cases:cases.length,medianWallMs:median(rs.flatMap(r=>r.wallMs===null?[]:[r.wallMs])),medianTtftMs:median(rs.flatMap(r=>r.ttftMs===null?[]:[r.ttftMs])),ttftSamples:rs.filter(r=>r.ttftMs!==null).length,peakRamMiB,peakVramMiB,qualified};
  });
  const ranked=results.filter(r=>r.qualified).sort((a,b)=>b.correct-a.correct||a.medianWallMs!-b.medianWallMs!||a.peakVramMiB!-b.peakVramMiB!||a.id.localeCompare(b.id));
  return {schemaVersion:1,status:ranked.length?'completed':'insufficient',caseHash,execution:false,recommendedProfile:ranked[0]?.id??null,ranked:ranked.map(r=>r.id),results,limitations:['operator-supplied-unverified-evidence','matched-short-cases-only','whole-host-sampled-peaks','no-general-quality-or-future-capacity-guarantee','no-automatic-route-change']};
}
