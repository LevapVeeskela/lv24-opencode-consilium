/** Offline read-only manifest import. No model calls, no implicit history scan. */
import { readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import type { CLIOptions } from '../../../domain/types.js';
import { buildFeedback, type FeedbackInput } from '../../../domain/models/feedback.js';
import { isRecord } from '../../../shared/record.js';
import { resolveInside } from '../../../shared/paths.js';
import { UsageError } from '../args.js';

export function loadFeedbackManifest(file:string,cwd=process.cwd()){
  const path=resolve(cwd,file);
  const info=statSync(path);
  if(!info.isFile()||info.size>1024*1024)throw new UsageError('Feedback manifest must be a regular JSON file up to 1 MiB');
  let manifest:unknown;
  try{manifest=JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));}catch{throw new UsageError('Invalid feedback manifest JSON');}
  if(!isRecord(manifest)||manifest.schemaVersion!==1||!Array.isArray(manifest.runs)||!manifest.runs.length||manifest.runs.length>200||Object.keys(manifest).some(k=>!['schemaVersion','runs','calibration','routingReview'].includes(k)))throw new UsageError('Invalid feedback manifest');
  let total=0;
  const inputs:FeedbackInput[]=manifest.runs.map(r=>{
    if(!isRecord(r)||typeof r.artifact!=='string'||typeof r.sha256!=='string'||Object.keys(r).some(k=>!['artifact','sha256','annotations'].includes(k)))throw new UsageError('Invalid feedback manifest run');
    const file=resolveInside(dirname(path),r.artifact,'feedback artifact');
    const info=statSync(file);
    total+=info.size;
    if(!info.isFile()||info.size>16*1024*1024||total>64*1024*1024)throw new UsageError('Feedback artifacts must be regular files; max 16 MiB each, 64 MiB total');
    const bytes=readFileSync(file);
    if(bytes.length!==info.size)throw new UsageError('Feedback artifact changed while reading');
    const artifactText=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return {artifactText,sha256:r.sha256,annotations:r.annotations};
  });
  return buildFeedback(inputs,manifest.calibration,manifest.routingReview);
}

export function commandFeedback(options:CLIOptions,cwd=process.cwd()):number{
  if(!options.feedbackFile||options.task.trim())throw new UsageError('feedback requires --feedback-file <manifest.json>, no positional task');
  const result=loadFeedbackManifest(options.feedbackFile,cwd);
  if(options.json)console.log(JSON.stringify(result,null,2));
  else{
    console.log('Offline feedback: '+result.uniqueRuns+' unique runs; '+result.duplicateInputs+' duplicate inputs');
    console.log('Human-declared claim verdicts: '+JSON.stringify(result.totals));
    console.log('Unattributed reviewed claims: '+result.unattributedLabels);
    for(const r of result.byModelRole)console.log(r.role+' '+r.agent+' | '+r.model+' | '+JSON.stringify(r.counts));
    for(const r of result.costEvidence)console.log(r.phase+' | '+r.model+' | '+r.known+'/'+r.attempts+' known | max micro-USD '+r.maxMicros);
    if(result.routingReview)console.log('Human-feedback exclusions: '+(result.routingReview.excludedModels.join(', ')||'none'));
    if(result.calibration)console.log(result.calibration.policy?'Suggested budget policy: '+JSON.stringify(result.calibration.policy):'Calibration abstained: '+result.calibration.reasons.join('; '));
  }
  return result.calibration&&!result.calibration.policy?1:0;
}
