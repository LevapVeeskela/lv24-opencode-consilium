/** Validate and project only the bounded worker protocol. Never persist arbitrary worker fields. */
import {isRecord} from '../shared/record.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
const metric=(v:unknown,max:number)=>{if(v===null)return null;if(!int(v,0,max))throw Error('Invalid worker metric');return v;};
const short=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
export function projectCouncilWorkerReport(v:unknown,expected:{mode:'task'|'benchmark'|'session';caseIds:string[];expertNames:string[]}){
 if(!isRecord(v)||v.schemaVersion!==1||(v.status!=='completed'&&v.status!=='partial')||!Array.isArray(v.rows)||v.rows.length!==expected.caseIds.length||!int(v.completed,0,expected.caseIds.length)||Object.keys(v).some(k=>!['schemaVersion','status','completed','correct','rows','answer','answers'].includes(k)))throw Error('Invalid worker report');
 let halted=false;
 const rows=v.rows.map((r,i)=>{
  if(!isRecord(r)||r.caseId!==expected.caseIds[i]||(r.status!=='completed'&&r.status!=='failed'&&r.status!=='skipped')||Object.keys(r).some(k=>!['caseId','status','correct','wallMs','attempts'].includes(k))||(halted&&r.status!=='skipped')||(expected.mode==='benchmark'?typeof r.correct!=='boolean'||(r.status!=='completed'&&r.correct):r.correct!==null))throw Error('Invalid worker row');
  if(r.status!=='completed')halted=true;
  const base={caseId:expected.caseIds[i],status:r.status,correct:r.correct};
  if(r.status==='skipped'){if(r.wallMs!==undefined||r.attempts!==undefined)throw Error('Unexpected skipped metrics');return base;}
  if(!int(r.wallMs,0,600000)||!Array.isArray(r.attempts)||r.attempts.length>expected.expertNames.length+1)throw Error('Invalid worker attempts');
  const seen=new Set<string>();
  const attempts=r.attempts.map(a=>{
   if(!isRecord(a)||(a.phase!=='expert'&&a.phase!=='chair')||!short(a.agent)||typeof a.success!=='boolean'||(a.phase==='expert'&&!expected.expertNames.includes(a.agent as string))||(a.phase==='chair'&&a.agent!=='general')||seen.has(a.phase+':'+a.agent)||Object.keys(a).some(k=>!['phase','agent','success','errorCode','cleanup','inputTokens','outputTokens','ttftMs','wallMs','apiAdmission'].includes(k)))throw Error('Invalid worker role');
   seen.add(a.phase+':'+a.agent);
   if(a.errorCode!==undefined&&!short(a.errorCode))throw Error('Invalid role error code');
   if(a.cleanup!==undefined&&(typeof a.cleanup!=='string'||!['exited','termination-requested','not-started','thread-closed','unconfirmed','remote-terminal','remote-stop-confirmed'].includes(a.cleanup)))throw Error('Invalid role cleanup');
   if(a.success&&a.cleanup!=='remote-terminal')throw Error('Unconfirmed success');
   let apiAdmission;
   if(a.apiAdmission!==undefined){
    const x=a.apiAdmission;
    if(!isRecord(x)||typeof x.admitted!=='boolean')throw Error('Invalid API admission');
    if(x.admitted){if(!int(x.reservedMicrousd,0,1e12)||!int(x.reservedTokens,1,1e9))throw Error('Invalid reservation');apiAdmission={admitted:true,reservedMicrousd:x.reservedMicrousd,reservedTokens:x.reservedTokens};}
    else{if(!short(x.reason))throw Error('Invalid budget denial');apiAdmission={admitted:false,reason:x.reason};if(a.success)throw Error('Contradictory admission');}
   }
   return {phase:a.phase,agent:a.agent,success:a.success,...(a.errorCode===undefined?{}:{errorCode:a.errorCode}),...(a.cleanup===undefined?{}:{cleanup:a.cleanup}),inputTokens:metric(a.inputTokens,1048576),outputTokens:metric(a.outputTokens,1048576),ttftMs:metric(a.ttftMs,600000),wallMs:metric(a.wallMs,600000),...(apiAdmission?{apiAdmission}:{})};
  });
  if(r.status==='completed'&&(attempts.length!==expected.expertNames.length+1||attempts.some(a=>!a.success)))throw Error('Incomplete successful case');
  return {...base,wallMs:r.wallMs,attempts};
 });
 const completed=rows.filter(r=>r.status==='completed').length,correct=expected.mode==='benchmark'?rows.filter(r=>r.correct===true).length:null;
 if(v.completed!==completed||v.correct!==correct||(v.status==='completed')!==(completed===expected.caseIds.length))throw Error('Contradictory worker report');
 const report={schemaVersion:1,status:v.status,completed,correct,rows};
 if(expected.mode==='session'){
  if(v.answer!==undefined||!Array.isArray(v.answers)||v.answers.length!==rows.length)throw Error('Invalid session answers');
  const answers=v.answers.map((a,i)=>{if(!isRecord(a)||Object.keys(a).length!==2||a.caseId!==rows[i].caseId||(rows[i].status==='completed'?(typeof a.answer!=='string'||!a.answer.trim()||Buffer.byteLength(a.answer)>8000):a.answer!==null))throw Error('Invalid session answer');return {caseId:rows[i].caseId,answer:a.answer as string|null};});
  return {report,answers};
 }
 if(v.answers!==undefined)throw Error('Unexpected answers');
 if(expected.mode==='task'&&v.status==='completed'){if(typeof v.answer!=='string'||!v.answer.trim()||Buffer.byteLength(v.answer)>30000)throw Error('Invalid task answer');return {report,answer:v.answer};}
 if(v.answer!==undefined)throw Error('Unexpected task answer');
 return {report};
}
