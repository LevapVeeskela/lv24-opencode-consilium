/** Conservative evidence signals; never infer correctness from agreement. */
import { buildEvidenceGraph, type EvidenceGraph } from './evidence-graph.js';
import { parseFindingsBlock } from './findings.js';
import { isRecord } from '../../shared/record.js';
import type { AgentResult, ModelAttempt } from '../agent-types.js';
import type { CostReport } from './fallback.js';

export interface DeliberationSignals {
  claims:number;
  sources:number;
  highRiskClaims:number;
  weakClaims:number;
  objections:number;
  incomplete:boolean;
  reasons:string[];
}
export interface DeliberationReport {
  mode:'adaptive';
  maxRounds:1|2;
  rounds:1|2;
  initial:DeliberationSignals;
  final:DeliberationSignals;
  debate:'skipped'|'performed'|'blocked';
  debateReason:string;
  progress?:'improved'|'unchanged'|'changed'|'regressed';
  retainedInitial?:boolean;
  missingOriginalClaimIds?:string[];
  initialGraph?:EvidenceGraph;
  candidateGraph?:EvidenceGraph;
  skeptic:'not-configured'|'requested'|'skipped';
  judge:'not-configured'|'requested'|'skipped';
  skepticReason?:string;
  judgeReason?:string;
}
// The legacy parser tolerates malformed individual rows and one missing array.
// Do not use that tolerance as a reason to stop reviewing early.
function explicitCompleteBlock(text:string):boolean{
  const blocks=[...text.matchAll(/\x60\x60\x60json\s*([\s\S]*?)\x60\x60\x60/gi)];
  for(const block of blocks.reverse()){
    let value:unknown;
    try{value=JSON.parse(block[1]);}catch{continue;}
    if(!isRecord(value)||(!Array.isArray(value.findings)&&!Array.isArray(value.rejected)))continue;
    return Array.isArray(value.findings)&&Array.isArray(value.rejected)&&value.findings.length<50&&value.rejected.length<50
      &&value.findings.every(f=>isRecord(f)&&typeof f.claim==='string'&&f.claim.trim().length>0&&['critical','high','medium','low','info'].includes(String(f.severity)))
      &&value.rejected.every(o=>isRecord(o)&&typeof o.claim==='string'&&o.claim.trim().length>0);
  }
  return false;
}
export function assessDeliberation(results:readonly AgentResult[],task:string,chair?:AgentResult):{graph:EvidenceGraph;signals:DeliberationSignals}{
  const graph=buildEvidenceGraph(results,chair,task);
  const sources=new Map(graph.sources.map(s=>[s.id,s]));
  const assertions=new Map(graph.assertions.map(a=>[a.id,a]));
  let highRiskClaims=0,weakClaims=0;
  for(const claim of graph.claims){
    const support=claim.assertionIds.flatMap(id=>{const a=assertions.get(id);return a?[a]:[];});
    if(support.some(a=>a.severity!=='low'&&a.severity!=='info'))highRiskClaims++;
    const roles=new Set(support.filter(a=>a.evidenceStatus==='literal-task-match'&&sources.get(a.sourceId)?.role==='expert').map(a=>sources.get(a.sourceId)?.agent));
    if(roles.size<2||claim.status==='contested')weakClaims++;
  }
  const all=[...results,...(chair?[chair]:[])];
  const incomplete=graph.truncated||graph.excluded.length>0||new Set(results.map(r=>r.agent)).size<2||all.some(r=>{
    const parsed=parseFindingsBlock(r.text);
    return !r.success||!!parsed.error||!explicitCompleteBlock(r.text);
  });
  const reasons:string[]=[];
  if(incomplete)reasons.push('incomplete-expert-evidence');
  if(!graph.claims.length)reasons.push('no-claims-is-not-proof');
  if(highRiskClaims)reasons.push('medium-high-or-unknown-severity');
  if(weakClaims)reasons.push('weak-or-single-role-evidence');
  if(graph.objections.length)reasons.push('reported-objections');
  if(chair&&graph.claims.some(c=>!c.chairReported))reasons.push('chair-exact-coverage-gap');
  return {graph,signals:{claims:graph.claims.length,sources:graph.sources.length,highRiskClaims,weakClaims,objections:graph.objections.length,incomplete,reasons}};
}
export function optionalPhaseBlock(cost:CostReport,attempts:readonly ModelAttempt[],cancelled:boolean):string|undefined{
  if(cancelled)return 'cancelled-or-deadline';
  if(cost.limit!==undefined){
    if(cost.spent>=cost.limit)return 'budget-exhausted';
    if(attempts.some(a=>typeof a.usage?.cost!=='number'||!Number.isFinite(a.usage.cost)||a.usage.cost<0))return 'unknown-cost';
  }
  return undefined;
}
export function compareDeliberation(initial:ReturnType<typeof assessDeliberation>,candidate:ReturnType<typeof assessDeliberation>){
  const ids=new Set(candidate.graph.claims.map(c=>c.id));
  const missingOriginalClaimIds=initial.graph.claims.filter(c=>!ids.has(c.id)).map(c=>c.id);
  const a=initial.signals,b=candidate.signals;
  const risk=(s:DeliberationSignals)=>[Number(s.incomplete),s.highRiskClaims,s.weakClaims,s.objections,Number(s.claims===0)];
  const oldRisk=risk(a),newRisk=risk(b);
  const worse=newRisk.some((x,i)=>x>oldRisk[i]);
  const better=newRisk.some((x,i)=>x<oldRisk[i]);
  const sameClaims=a.claims===b.claims&&!missingOriginalClaimIds.length;
  const progress=missingOriginalClaimIds.length||(!a.incomplete&&b.incomplete)?'regressed':!worse&&better?'improved':!worse&&!better&&sameClaims?'unchanged':'changed';
  return {progress:progress as NonNullable<DeliberationReport['progress']>,missingOriginalClaimIds};
}
