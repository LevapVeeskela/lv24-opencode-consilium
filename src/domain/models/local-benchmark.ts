/** Explicit bounded local benchmark case. No generated code execution. */
import {isRecord} from '../../shared/record.js';
import {stripControlSequences,redactSecrets} from '../../shared/redact.js';
export interface LocalBenchmarkCase {task:string;expected:string}
export const DEFAULT_LOCAL_BENCHMARK:Readonly<LocalBenchmarkCase>=Object.freeze({task:'Answer with exactly one word: what is 2 + 2 in English?',expected:'four'});
export function parseLocalBenchmarkCase(v:unknown):LocalBenchmarkCase{
  if(!isRecord(v)||Object.keys(v).length!==2||typeof v.task!=='string'||typeof v.expected!=='string'||!v.task.trim()||!v.expected.trim()||Buffer.byteLength(v.task)>32768||Buffer.byteLength(v.expected)>512||stripControlSequences(redactSecrets(v.task)).trim()!==v.task||stripControlSequences(redactSecrets(v.expected)).trim()!==v.expected)throw new Error('Invalid explicit local benchmark case');
  return {task:v.task,expected:v.expected};
}
export function scoreLocalBenchmark(actual:string,expected:string){
  // Exact case-insensitive match retains the historical smoke behavior.
  // Formatting-tolerant is a separate metric, not an inferred semantic verdict.
  const canonical=(s:string)=>s.trim().toLowerCase();
  const normalized=(s:string)=>canonical(s).replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ');
  const a=canonical(actual),b=canonical(expected);
  return {exactMatch:a===b,formatTolerantMatch:!!normalized(b)&&normalized(a)===normalized(b)};
}
