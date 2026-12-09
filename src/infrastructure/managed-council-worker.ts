/** Private subprocess entrypoint. Accept only a bounded loopback-only council contract. */
import {Consilium} from '../application/consilium.js';
import {mergeWithDefaults} from '../config.js';
import {parseExternalRegistry} from '../domain/external-agent.js';
import {parseLocalBenchmarkCase,scoreLocalBenchmark} from '../domain/models/local-benchmark.js';
import type {ConsiliumConfig} from '../domain/types.js';
import {isRecord} from '../shared/record.js';
import {parseManagedCloud,managedCloudCredentialState} from '../domain/models/managed-cloud.js';
async function main(){
 const chunks:Buffer[]=[];let bytes=0;
 for await(const b of process.stdin){bytes+=b.length;if(bytes>512*1024)throw Error('Input limit');chunks.push(b);}
 const p:unknown=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
 if(!isRecord(p)||(p.mode!=='task'&&p.mode!=='benchmark'&&p.mode!=='session')||!Array.isArray(p.agents)||p.agents.length<1||p.agents.length>4||!Array.isArray(p.experts)||p.experts.length<1||p.experts.length>4||!Array.isArray(p.cases)||p.cases.length<1||p.cases.length>8||typeof p.chair!=='string'||typeof p.deadlineMs!=='number'||!Number.isSafeInteger(p.deadlineMs)||p.deadlineMs<1000||p.deadlineMs>600000||typeof p.requestTimeoutMs!=='number'||!Number.isSafeInteger(p.requestTimeoutMs)||p.requestTimeoutMs<1000||p.requestTimeoutMs>120000||! /^[a-f0-9]{64}$/.test(process.env.CONSILIUM_LOCAL_API_TOKEN??''))throw Error('Invalid worker manifest');
 const local=parseExternalRegistry({schemaVersion:1,allowExport:true,agents:p.agents});
 if(local.agents.some(a=>a.transport!=='api'||a.api?.provider!=='local-compatible'||!a.api.model.startsWith('owned-')||a.api.maxOutputTokens!==512||a.api.stream!==true))throw Error('Only owned loopback routes allowed');
 const cloud=p.cloud===undefined?undefined:parseManagedCloud(p.cloud);
 if(cloud&&managedCloudCredentialState(cloud).some(c=>!c.configured))throw Error('Missing cloud credentials');
 const registry=parseExternalRegistry({schemaVersion:1,allowExport:true,agents:[...local.agents,...(cloud?.agents??[])],...(cloud?{apiBudget:cloud.apiBudget,apiBudgetScope:'cloud'}:{})});
 if(registry.agents.length>4)throw Error('Too many mixed routes');
 const ids=registry.agents.map(a=>a.id),chair=p.chair,roles=new Set<string>();
 if(!ids.includes(chair))throw Error('Missing chair');
 const experts=p.experts.map(e=>{if(!isRecord(e)||typeof e.name!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(e.name)||roles.has(e.name)||typeof e.profileId!=='string'||!ids.includes(e.profileId))throw Error('Invalid expert');roles.add(e.name);return {name:e.name,model:'external/'+e.profileId};});
 const mode=p.mode;
 if(mode==='task'&&p.cases.length!==1||mode==='session'&&p.cases.length<2)throw Error('Invalid task count');
 const cases=p.cases.map(c=>{if(!isRecord(c)||typeof c.id!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(c.id)||(mode!=='benchmark'&&c.expected!==null))throw Error('Invalid case');const x=parseLocalBenchmarkCase({task:c.task,expected:mode!=='benchmark'?'_':c.expected});if(Buffer.byteLength(x.task)>8192)throw Error('Task limit');return {id:c.id,task:x.task,expected:mode!=='benchmark'?null:x.expected};});
 const start=performance.now(),rows:Record<string,unknown>[]=[];
 let halted=false,answer:string|undefined;
 const answers:{caseId:string;answer:string|null}[]=[];
 for(const c of cases){
  const remaining=Math.floor(p.deadlineMs-(performance.now()-start));
  if(halted||remaining<1000){rows.push({caseId:c.id,status:'skipped',correct:mode==='benchmark'?false:null});if(mode==='session')answers.push({caseId:c.id,answer:null});continue;}
  const timeout=Math.min(p.requestTimeoutMs,remaining);
  const cfg=mergeWithDefaults({cwd:process.cwd(),runtime:'hybrid',hybridAllowCloud:true,localOnly:false,readOnly:true,autoDiscoverAgents:false,standalone:true,rounds:1,experts,chair:{agent:'general',model:'external/'+chair,timeout,promptTemplate:(task:string,answers:import('../domain/types.js').AgentResult[])=>'Answer the original task using the expert advice below. '+(mode==='benchmark'?'Return only the requested final answer, with no explanation.':'Give a concise final answer in at most 120 words. Do not reproduce the expert discussion.')+'\nTask: '+task+'\nAdvice:\n'+answers.map(a=>a.text.slice(0,2000)).join('\n')},hybridRoutes:ids.map(id=>({model:'external/'+id,runtime:'external-agent'})),externalRolePolicy:{registry,roles:ids.map(id=>({agentId:id,phases:[...(experts.some(e=>e.model==='external/'+id)?['expert' as const]:[]),...(id===chair?['chair' as const]:[])]})),allowFullPrompt:true,concurrency:1,perDeviceConcurrency:1},timeouts:{expert:timeout,chair:timeout,shutdown:1000},runDeadlineMs:remaining} as Partial<ConsiliumConfig>);
  const t=performance.now(),r=await new Consilium(cfg).run(c.task);
  const attempts=(r.metadata?.modelAttempts??[]).map(a=>({phase:a.phase,agent:a.agent,success:a.success,errorCode:a.errorCode,cleanup:a.externalReceipt?.cleanup,inputTokens:a.externalReceipt?.providerUsage?.inputTokens??null,outputTokens:a.externalReceipt?.providerUsage?.outputTokens??null,ttftMs:a.externalReceipt?.providerUsage?.ttftMs??null,wallMs:a.externalReceipt?.providerUsage?.wallMs??null,...(a.externalReceipt?.apiAdmission?{apiAdmission:a.externalReceipt.apiAdmission.admitted?{admitted:true,reservedMicrousd:a.externalReceipt.apiAdmission.reservedMicrousd,reservedTokens:a.externalReceipt.apiAdmission.reservedTokens}:{admitted:false,reason:a.externalReceipt.apiAdmission.reason}}:{})}));
  const completed=r.success&&attempts.length===experts.length+1&&attempts.every(a=>a.success&&a.cleanup==='remote-terminal')&&(mode!=='session'||(!!r.chair.text.trim()&&Buffer.byteLength(r.chair.text)<=8000));
  if(mode==='task'&&completed)answer=r.chair.text;
  if(mode==='session')answers.push({caseId:c.id,answer:completed?r.chair.text:null});
  rows.push({caseId:c.id,status:completed?'completed':'failed',correct:c.expected===null?null:completed&&scoreLocalBenchmark(r.chair.text,c.expected).exactMatch,wallMs:Math.round(performance.now()-t),attempts});
  if(!completed)halted=true;
 }
 const completed=rows.filter(r=>r.status==='completed').length;
 process.stdout.write(JSON.stringify({schemaVersion:1,status:completed===cases.length?'completed':'partial',completed,correct:mode!=='benchmark'?null:rows.filter(r=>r.correct===true).length,rows,...(answer===undefined?{}:{answer}),...(mode==='session'?{answers}:{})}));
}
main().catch(()=>{process.exitCode=1;});
