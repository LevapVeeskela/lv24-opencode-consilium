/** Run-scoped, synchronous admission ledger for estimated model-call costs.
 * All policy amounts are integer micro-US dollars. Actual provider usage may
 * exceed estimates or be unavailable; this is NOT a hard provider spend cap.
 */
import { validRegistryModel } from '../models/intelligence.js';

export const BUDGET_PHASES = ['expert','debate','skeptic','chair','judge','revision'] as const;
export type BudgetPhase = typeof BUDGET_PHASES[number];
export type ProtectedPhase = 'chair' | 'judge';
export interface ReservationPolicy {
  limitMicros: number;
  estimates: Partial<Record<BudgetPhase, number>>;
  /** Optional exact model allowlists per estimated phase, e.g. from calibration. */
  phaseModels?: Partial<Record<BudgetPhase, string[]>>;
  /** Protect one initial invocation of each listed phase. */
  protect?: readonly ProtectedPhase[];
}
export type Admission =
  | { admitted: true; id: number; phase: BudgetPhase; estimateMicros: number }
  | { admitted: false; reason: 'missing-estimate'|'model-not-calibrated'|'unknown-spend'|'budget-exhausted'|'protected-or-pending'|'admission-limit' };
export interface ReservationSnapshot {
  limitMicros: number;
  knownSpentMicros: number;
  pendingMicros: number;
  pendingCalls: number;
  unknownEstimateMicros: number;
  unknownCalls: number;
  protectedMicros: number;
  protectedPhases: ProtectedPhase[];
  availableMicros: number;
  overLimit: boolean;
  admissions: number;
  denied: number;
  estimateOverruns: number;
}
export interface BudgetReservations {
  admit(phase: BudgetPhase, model?: string): Admission;
  /** Settle exactly once, with the actual reported USD or undefined if unknown. */
  settle(id: number, actualUsd?: number): ReservationSnapshot;
  /** Release an unused protected slot only when the caller has skipped that phase. */
  releaseProtection(phase: ProtectedPhase): ReservationSnapshot;
  report(): ReservationSnapshot;
}
const MAX_MICROS = 1_000_000_000_000;
const MAX_ADMISSIONS = 1000;
const validMicros = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_MICROS;
const isRecord = (v: unknown): v is Record<string,unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const invalid = (field: string): never => { throw new Error('Invalid budget reservation policy: '+field); };

export function parseReservationPolicy(input: unknown): ReservationPolicy {
  if (!isRecord(input)) return invalid('root');
  if (Object.keys(input).some(k=>!['limitMicros','estimates','protect','phaseModels'].includes(k))) return invalid('unknown field');
  if (!validMicros(input.limitMicros)) return invalid('limitMicros');
  if (!isRecord(input.estimates)) return invalid('estimates');
  const estimates: Partial<Record<BudgetPhase,number>> = {};
  for (const [phase,amount] of Object.entries(input.estimates)) {
    if (!BUDGET_PHASES.includes(phase as BudgetPhase)||!validMicros(amount)) return invalid('estimates.'+phase);
    estimates[phase as BudgetPhase]=amount;
  }
  if (!Object.keys(estimates).length) return invalid('empty estimates');
  const protect: ProtectedPhase[]=[];
  if (input.protect!==undefined) {
    if (!Array.isArray(input.protect)||input.protect.length>2) return invalid('protect');
    for (const phase of input.protect as unknown[]) {
      if ((phase!=='chair'&&phase!=='judge')||protect.includes(phase)||estimates[phase]===undefined) return invalid('protected phase requires unique estimate');
      protect.push(phase);
    }
  }
  if (protect.reduce((sum,p)=>sum+estimates[p]!,0)>input.limitMicros) return invalid('protected reservations exceed limit');
  let phaseModels: ReservationPolicy['phaseModels'];
  if(input.phaseModels!==undefined){
    if(!isRecord(input.phaseModels))return invalid('phaseModels');
    phaseModels={};
    for(const [p,models] of Object.entries(input.phaseModels)){
      const phase=p as BudgetPhase;
      if(!BUDGET_PHASES.includes(phase)||estimates[phase]===undefined||!Array.isArray(models)||models.length<1||models.length>16||!models.every(validRegistryModel))return invalid('phaseModels.'+p);
      phaseModels[phase]=[...new Set(models as string[])].sort();
    }
    if(Object.keys(estimates).some(p=>!phaseModels![p as BudgetPhase]))return invalid('missing model allowlist for estimated phase');
  }
  return {limitMicros:input.limitMicros,estimates,protect,...(phaseModels?{phaseModels}:{})};
}

/**
 * Admission and settlement never await: parallel async workers in one JS
 * runtime share a single atomic ledger. No cross-process synchronization.
 * Unknown usage freezes further admissions, rather than assuming zero.
 */
export function createBudgetReservations(input: unknown): BudgetReservations {
  const policy=parseReservationPolicy(input);
  const protectedSlots=new Set(policy.protect??[]);
  const pending=new Map<number,{phase:BudgetPhase; estimateMicros:number}>();
  let knownSpentMicros=0, pendingMicros=0, unknownEstimateMicros=0, unknownCalls=0;
  let admissions=0, denied=0, estimateOverruns=0;
  const protectedAmount=()=>[...protectedSlots].reduce((s,p)=>s+policy.estimates[p]!,0);
  const snapshot=():ReservationSnapshot=>{
    const protectedMicros=protectedAmount();
    return {limitMicros:policy.limitMicros,knownSpentMicros,pendingMicros,pendingCalls:pending.size,unknownEstimateMicros,unknownCalls,
      protectedMicros,protectedPhases:[...protectedSlots],
      availableMicros:unknownCalls>0?0:Math.max(0,policy.limitMicros-knownSpentMicros-pendingMicros-protectedMicros),
      overLimit:knownSpentMicros>policy.limitMicros,admissions,denied,estimateOverruns};
  };
  const reject=(reason:Extract<Admission,{admitted:false}>['reason']):Admission=>{denied++;return {admitted:false,reason};};
  return {
    admit(phase,model){
      if(!BUDGET_PHASES.includes(phase))throw new Error('Unknown budget phase');
      const estimateMicros=policy.estimates[phase];
      if(estimateMicros===undefined)return reject('missing-estimate');
      if(policy.phaseModels!==undefined&&(model===undefined||!policy.phaseModels[phase]?.includes(model)))return reject('model-not-calibrated');
      if(unknownCalls>0)return reject('unknown-spend');
      if(admissions>=MAX_ADMISSIONS)return reject('admission-limit');
      if(knownSpentMicros>policy.limitMicros||estimateMicros>policy.limitMicros-knownSpentMicros)return reject('budget-exhausted');
      const ownsSlot=(phase==='chair'||phase==='judge')&&protectedSlots.has(phase);
      const otherProtection=protectedAmount()-(ownsSlot?estimateMicros:0);
      if(knownSpentMicros+pendingMicros+otherProtection+estimateMicros>policy.limitMicros)return reject('protected-or-pending');
      // Atomically convert the protected slot (if any) into an in-flight reservation.
      if(ownsSlot)protectedSlots.delete(phase as ProtectedPhase);
      const id=++admissions;
      pending.set(id,{phase,estimateMicros});
      pendingMicros+=estimateMicros;
      return {admitted:true,id,phase,estimateMicros};
    },
    settle(id,actualUsd){
      const call=pending.get(id);
      if(!call)throw new Error('Unknown or already settled budget reservation');
      pending.delete(id);
      pendingMicros-=call.estimateMicros;
      // Round reported USD upward; never undercharge due to micro-dollar conversion.
      const actual=typeof actualUsd==='number'&&Number.isFinite(actualUsd)&&actualUsd>=0?Math.ceil(actualUsd*1_000_000):NaN;
      if(!validMicros(actual)){
        unknownCalls++;
        unknownEstimateMicros+=call.estimateMicros;
      }else{
        knownSpentMicros+=actual;
        if(actual>call.estimateMicros)estimateOverruns++;
      }
      return snapshot();
    },
    releaseProtection(phase){
      if(phase!=='chair'&&phase!=='judge')throw new Error('Unknown protected phase');
      protectedSlots.delete(phase);
      return snapshot();
    },
    report:snapshot
  };
}
