/** Offline matched-case comparison of bounded external benchmark reports.
 * Repeated trials share cases, so no independence or confidence claim. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {parseExternalBenchmarkManifest} from './external-benchmark.js';
import {parseExternalRegistry} from '../domain/external-agent.js';
import {externalRouteKey,externalAliasKey} from '../domain/council/external-review.js';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export function compareExternalBenchmarks(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['registry','manifest','agentIds','reports'].includes(k))||!Array.isArray(v.agentIds)||v.agentIds.length<2||v.agentIds.length>8||new Set(v.agentIds).size!==v.agentIds.length||!Array.isArray(v.reports)||!v.reports.length||v.reports.length>16)throw new Error('Invalid matched benchmark analysis');
  const registry=parseExternalRegistry(v.registry),manifest=parseExternalBenchmarkManifest(v.manifest);
  const manifestHash=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const agents=v.agentIds.map(id=>{const a=registry.agents.find(a=>a.id===id);if(!a)throw new Error('Unknown benchmark agent');return a;});
  if(new Set(agents.map(externalAliasKey)).size!==agents.length||agents.length*manifest.cases.length>32)throw new Error('Benchmark comparison requires distinct routes and bounded matrix');
  const caseIds=manifest.cases.map(c=>c.id),expected=new Map(agents.map(a=>[a.id,externalRouteKey(a)]));
  const attempts=new Set<string>(),reportKeys=new Set<string>(),trials:Map<string,boolean>[]=[];
  for(const report of v.reports){
    if(!isRecord(report)||report.schemaVersion!==1||report.manifestHash!==manifestHash||report.scoring!=='exact-match-including-failures'||!Array.isArray(report.results)||report.results.length!==agents.length*caseIds.length)throw new Error('Incomparable report');
    const matrix=new Map<string,boolean>();
    for(const row of report.results){
      if(!isRecord(row)||typeof row.agentId!=='string'||typeof row.caseId!=='string'||!caseIds.includes(row.caseId)||!expected.has(row.agentId)||row.routeKey!==expected.get(row.agentId)||typeof row.correct!=='boolean'||typeof row.status!=='string'||!['completed','failed','skipped','declined','timeout','cancelled','invalid-result','closed','unconfirmed'].includes(row.status)||row.correct&&row.status!=='completed')throw new Error('Invalid comparison cell');
      const key=row.agentId+'\0'+row.caseId;
      if(matrix.has(key))throw new Error('Duplicate comparison cell');
      if(row.requestId!==undefined){if(!uuid(row.requestId)||attempts.has(row.requestId))throw new Error('Duplicate or invalid attempt ID');attempts.add(row.requestId);}
      else if(row.status==='completed'||row.correct)throw new Error('Missing completed attempt ID');
      if(row.status==='completed'&&(typeof row.cleanup!=='string'||!['exited','thread-closed','remote-terminal'].includes(row.cleanup)))throw new Error('Missing confirmed completion');
      matrix.set(key,row.correct);
    }
    const fingerprint=createHash('sha256').update(JSON.stringify(report.results.map(r=>[r.agentId,r.caseId,r.requestId??null,r.status,r.correct]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest('hex');
    if(reportKeys.has(fingerprint))throw new Error('Duplicate benchmark report');
    reportKeys.add(fingerprint);trials.push(matrix);
  }
  const scores=agents.map(a=>{
    const cases=caseIds.map(caseId=>({caseId,correctTrials:trials.filter(t=>t.get(a.id+'\0'+caseId)).length,trials:trials.length}));
    return {agentId:a.id,routeKey:expected.get(a.id),correct:cases.reduce((sum,c)=>sum+c.correctTrials,0),attempts:caseIds.length*trials.length,exactMatchRate:cases.reduce((sum,c)=>sum+c.correctTrials,0)/(caseIds.length*trials.length),cases};
  });
  const pairs=[];
  for(let i=0;i<scores.length;i++)for(let j=i+1;j<scores.length;j++){
    const a=scores[i],b=scores[j];let wins=0,losses=0,ties=0,both=0,neither=0;
    for(const t of trials)for(const id of caseIds){
      const x=t.get(a.agentId+'\0'+id)===true,y=t.get(b.agentId+'\0'+id)===true;
      if(x&&y)both++;else if(x)wins++;else if(y)losses++;else neither++;
    }
    for(const [k,c] of a.cases.entries()){const delta=c.correctTrials-b.cases[k].correctTrials;if(delta===0)ties++;}
    const caseWins=a.cases.filter((c,k)=>c.correctTrials>b.cases[k].correctTrials).length,caseLosses=a.cases.filter((c,k)=>c.correctTrials<b.cases[k].correctTrials).length;
    pairs.push({agentA:a.agentId,agentB:b.agentId,caseWins,caseLosses,caseTies:ties,matchedTrials:{aOnly:wins,bOnly:losses,bothCorrect:both,neitherCorrect:neither},accuracyDelta:a.exactMatchRate-b.exactMatchRate});
  }
  return {schemaVersion:1,manifestHash,trials:trials.length,uniqueCases:caseIds.length,attempts:trials.length*caseIds.length*agents.length,scores,pairs,statisticalInference:'none-repeated-cases-not-independent',evidenceTrust:'operator-supplied-unverified',limitations:['exact-match-only','not-representative-of-general-quality','no-model-attestation','no-automatic-route-change']};
}
