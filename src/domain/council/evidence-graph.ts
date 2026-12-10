/**
 * An audit graph of reported claims, not a truth oracle. Unlike legacy findings
 * merging, this graph never treats lexical similarity or a chair vote as proof.
 */
import { createHash } from 'node:crypto';
import { parseFindingsBlock, type RawFinding } from './findings.js';
import type { AgentResult } from '../agent-types.js';

export interface EvidenceClaim {
  id: string;
  claim: string;
  category: string;
  file?: string;
  assertionIds: string[];
  objectionIds: string[];
  status: 'reported' | 'contested';
  chairReported: boolean;
  /** Distinct expert roles, not statistically independent model votes. */
  expertRoles: number;
}
export interface EvidenceAssertion {
  id: string;
  claimId: string;
  sourceId: string;
  line?: number;
  severity?: RawFinding['severity'];
  confidence?: number;
  evidence?: string;
  evidenceStatus: 'absent' | 'reported' | 'literal-task-match';
}
export interface EvidenceSource {
  id: string;
  role: 'expert' | 'chair';
  agent: string;
  requestedModel?: string;
  observedModels?: string[];
}
export interface EvidenceObjection {
  id: string;
  sourceId: string;
  claim: string;
  reason?: string;
  candidateClaimIds: string[];
  link: 'exact' | 'ambiguous' | 'unresolved';
}
export interface EvidenceGraph {
  schemaVersion: 1;
  claims: EvidenceClaim[];
  assertions: EvidenceAssertion[];
  sources: EvidenceSource[];
  objections: EvidenceObjection[];
  excluded: Array<{agent:string; reason:'failed'|'parse-error'}>;
  truncated: boolean;
}

const MAX_SOURCES = 64;
const MAX_ASSERTIONS = 400;
const MAX_OBJECTIONS = 200;
const MAX_CLAIM = 500;
const MAX_EVIDENCE = 1200;
const clean = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu,' ');
const clip = (s: string, limit: number) => s.slice(0,limit);
// Preserve punctuation, negation and case of paths/identifiers. Only collapse whitespace.
const claimKey = (claim: string) => clean(claim);
const keyFor = (raw: RawFinding) => JSON.stringify([
  clean(raw.category ?? 'general') || 'general',
  (raw.file ?? '').trim().replace(/\\/g,'/'),
  claimKey(raw.claim)
]);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function buildEvidenceGraph(experts: readonly AgentResult[], chair?: AgentResult, task = ''): EvidenceGraph {
  const graph: EvidenceGraph = {schemaVersion:1,claims:[],assertions:[],sources:[],objections:[],excluded:[],truncated:false};
  const byKey = new Map<string,EvidenceClaim>();
  const byText = new Map<string,EvidenceClaim[]>();
  const rawObjections: Array<{sourceId:string;claim:string;reason?:string}> = [];
  const inputs = [...experts.map(result=>({role:'expert' as const,result})),
    ...(chair ? [{role:'chair' as const,result:chair}] : [])];
  // Retain chair even if a malformed or very large expert roster hits the cap.
  // Reserve one chair slot even before synthesis so skeptic assertion IDs stay stable.
  const selected = [...inputs.slice(0, Math.min(experts.length, MAX_SOURCES-1)), ...(chair ? inputs.slice(-1) : [])];
  graph.truncated = selected.length < inputs.length;
  const normalizedTask = clean(task);
  for(const {role,result} of selected) {
    if(!result.success) { graph.excluded.push({agent:clip(result.agent,128),reason:'failed'}); continue; }
    const parsed = parseFindingsBlock(result.text);
    if(parsed.error) { graph.excluded.push({agent:clip(result.agent,128),reason:'parse-error'}); continue; }
    const source: EvidenceSource = {
      id:'s'+(graph.sources.length+1), role, agent:clip(result.agent,128),
      requestedModel:result.model===undefined?undefined:clip(result.model,256),
      observedModels:result.observedModels?.slice(0,100).map(m=>clip(m,256))
    };
    graph.sources.push(source);
    for(const raw of parsed.findings) {
      if(graph.assertions.length>=MAX_ASSERTIONS) {graph.truncated=true;break;}
      const key=keyFor(raw);
      let claim=byKey.get(key);
      if(!claim) {
        claim={id:'c_'+digest(key),claim:clip(clean(raw.claim),MAX_CLAIM),
          category:clip(clean(raw.category??'general')||'general',60),
          file:raw.file===undefined?undefined:clip(raw.file,300),
          assertionIds:[],objectionIds:[],status:'reported',chairReported:false,expertRoles:0};
        byKey.set(key,claim);
        graph.claims.push(claim);
        const textKey=claimKey(raw.claim);
        const bucket=byText.get(textKey)??[];
        bucket.push(claim);byText.set(textKey,bucket);
      }
      const evidence=raw.evidence?.trim();
      const text=evidence?clip(evidence,MAX_EVIDENCE):undefined;
      const normalizedEvidence=evidence?clean(evidence):'';
      const assertion: EvidenceAssertion = {
        id:'a'+(graph.assertions.length+1),claimId:claim.id,sourceId:source.id,
        severity:raw.severity,line:raw.line,confidence:raw.confidence,evidence:text,
        evidenceStatus:!text?'absent':normalizedEvidence.length>=24 &&
          normalizedEvidence.length<=MAX_EVIDENCE && normalizedTask.includes(normalizedEvidence)
          ?'literal-task-match':'reported'
      };
      graph.assertions.push(assertion);
      claim.assertionIds.push(assertion.id);
      if(role==='chair') claim.chairReported=true;
    }
    for(const raw of parsed.rejected) {
      if(rawObjections.length>=MAX_OBJECTIONS) {graph.truncated=true;break;}
      rawObjections.push({sourceId:source.id,claim:raw.claim,reason:raw.reason});
    }
  }
  const sourceMap=new Map(graph.sources.map(s=>[s.id,s]));
  const assertionMap=new Map(graph.assertions.map(a=>[a.id,a]));
  for(const claim of graph.claims) {
    const roles=new Set<string>();
    for(const assertionId of claim.assertionIds) {
      const source=sourceMap.get(assertionMap.get(assertionId)!.sourceId)!;
      if(source.role==='expert') roles.add(source.agent);
    }
    claim.expertRoles=roles.size;
  }
  for(const raw of rawObjections) {
    const candidates=byText.get(claimKey(raw.claim))??[];
    const objection: EvidenceObjection = {id:'o'+(graph.objections.length+1),sourceId:raw.sourceId,
      claim:clip(clean(raw.claim),MAX_CLAIM),reason:raw.reason===undefined?undefined:clip(raw.reason,MAX_EVIDENCE),
      candidateClaimIds:candidates.map(c=>c.id),link:candidates.length===1?'exact':candidates.length>1?'ambiguous':'unresolved'};
    graph.objections.push(objection);
    if(candidates.length===1) {
      candidates[0].objectionIds.push(objection.id);
      candidates[0].status='contested';
    }
  }
  return graph;
}
