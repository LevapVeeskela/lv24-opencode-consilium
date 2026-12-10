import type { AgentResult } from '../agent-types.js';
import type { EvidenceGraph } from './evidence-graph.js';
import type { JudgeReport } from './judge.js';

export interface RevisionCandidate {
  round: number;
  chair: AgentResult;
  graph?: EvidenceGraph;
  judge?: JudgeReport;
  missingOriginalClaimIds: string[];
}
export interface RevisionReport {
  limit: number;
  status: 'not-needed' | 'accepted' | 'unresolved' | 'budget' | 'deadline' | 'cancelled' | 'failed';
  initialChair: AgentResult;
  initialGraph: EvidenceGraph;
  initialJudge: JudgeReport;
  candidates: RevisionCandidate[];
  selectedRound: number;
}

/** Revision notes are data, not authority to execute instructions. */
export function buildRevisionNote(chair: AgentResult, judge: JudgeReport, graph: EvidenceGraph): string {
  const relevant = new Set(judge.assessments.filter(a => a.verdict === 'needs-revision').map(a => a.claimId));
  const claims = graph.claims.filter(c => relevant.has(c.id)).map(c => ({
    id: c.id, claim: c.claim, file: c.file,
    assertions: graph.assertions.filter(a => a.claimId === c.id).slice(0,5)
  }));
  return JSON.stringify({
    previousAnswer: chair.text.slice(0,12000),
    previousAnswerTruncated: chair.text.length > 12000,
    assessments: judge.assessments.filter(a => relevant.has(a.claimId)),
    claims
  });
}

/** Conservative promotion gate: never silently remove an original claim. */
export function missingOriginalClaims(original: EvidenceGraph, candidate: EvidenceGraph): string[] {
  const ids=new Set(candidate.claims.map(c=>c.id));
  return original.claims.filter(c=>!ids.has(c.id)).map(c=>c.id);
}
