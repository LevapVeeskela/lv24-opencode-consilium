/** Read-only reconstruction of local gate evidence. No process launches,
 * network requests or release authority; trusted evidence directory required. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants,closeSync,readSync,fstatSync,lstatSync,realpathSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCheckedFile,sameFile} from '../dist/infrastructure/bounded-regular-file.js';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {parseTapSummary,EXTERNAL_GATES} from './release-readiness.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const int=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(v,ks)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const stages=['build','javascript','python','architecture','package','mcp-stdio'];
const equalStat=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export function readEvidenceBytes(path,limit=16*1024*1024){
 assert.ok(int(limit,1,16*1024*1024),'Invalid evidence bound');
 const {fd,stat}=openCheckedFile(path,constants.O_RDONLY,limit);
 try{
  const b=Buffer.alloc(Number(stat.size)+1);let n=0;
  while(n<b.length){const got=readSync(fd,b,n,b.length-n,null);if(!got)break;n+=got;}
  const end=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});
  assert.ok(n===Number(stat.size)&&named.isFile()&&equalStat(stat,end)&&equalStat(end,named),'Evidence changed');
  return b.subarray(0,n);
 }finally{closeSync(fd);}
}
const decode=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
const lastJson=s=>parseStrictJson(s.trim().split(/\r?\n/).at(-1));
const quantile=(a,f)=>[...a].sort((x,y)=>x-y)[Math.ceil(a.length*f)-1];
export function verifyMcpSoak(raw){
 const r=parseStrictJson(decode(raw));
 assert.ok(exact(r,['schemaVersion','generations','wavesPerGeneration','callsPerWave','deadlineMs','modelInference','externalNetwork','status','wallMs','completed','p50Ms','p95Ms','runs']));
 for(const [k,v] of Object.entries({schemaVersion:1,generations:4,wavesPerGeneration:16,callsPerWave:16,deadlineMs:90000,modelInference:false,externalNetwork:false,status:'completed',completed:1024}))assert.equal(r[k],v);
 assert.ok(int(r.wallMs,1,90000));assert.ok(Array.isArray(r.runs)&&r.runs.length===4);
 const times=[];
 for(const [g,run] of r.runs.entries()){
  assert.ok(exact(run,['generation','requests','exitCode','stderrBytes','records']));
  assert.equal(run.generation,g+1);assert.equal(run.requests,256);assert.equal(run.exitCode,0);assert.ok(int(run.stderrBytes,0,1048576));
  assert.ok(Array.isArray(run.records)&&run.records.length===256);
  for(const [i,row] of run.records.entries()){
   assert.ok(exact(row,['wave','slot','method','wallMs']));
   const slot=i%16;assert.equal(row.wave,Math.floor(i/16)+1);assert.equal(row.slot,slot+1);assert.equal(row.method,slot<8?'ping':slot<12?'tools/list':'tools/call');
   assert.ok(int(row.wallMs,0,5000));times.push(row.wallMs);
  }
 }
 assert.equal(r.p50Ms,quantile(times,.5));assert.equal(r.p95Ms,quantile(times,.95));
 return {completed:times.length,generations:r.runs.length,p50Ms:r.p50Ms,p95Ms:r.p95Ms,evidenceSha256:sha(raw)};
}
export function verifyReadiness(dir,expectedHead){
 assert.ok(isAbsolute(dir)&&typeof expectedHead==='string'&&/^[a-f0-9]{40,64}$/.test(expectedHead),'Absolute directory and pinned expected HEAD required');
 assert.ok(lstatSync(dir).isDirectory(),'Invalid evidence root');
 const root=realpathSync(dir),raw=readEvidenceBytes(join(root,'report.json'),1048576),r=parseStrictJson(decode(raw));
 assert.ok(exact(r,['schemaVersion','head','localGates','status','releaseReady','releaseAuthorized','externalGates','stages','tree','node','platform','arch','limitations','evidenceDir']));
 assert.equal(r.schemaVersion,1);assert.equal(r.head,expectedHead);assert.match(r.tree,/^[a-f0-9]{40,64}$/);
 assert.equal(r.localGates,'passed');assert.equal(r.status,'local-gates-pass-external-gates-open');assert.equal(r.releaseReady,false);assert.equal(r.releaseAuthorized,false);
 assert.deepEqual(r.externalGates,EXTERNAL_GATES.map(id=>({id,status:'unverified'})));
 assert.ok(exact(r.stages,stages));
 const logs={};
 for(const n of stages){
  const s=r.stages[n];assert.ok(exact(s,['status','exitCode','wallMs','stdout','stderr','metrics']));assert.equal(s.status,'passed');assert.equal(s.exitCode,0);assert.ok(int(s.wallMs,0,300000));
  logs[n]={};
  for(const kind of ['stdout','stderr']){
   const l=s[kind],name=n+'.'+kind+'.log';assert.ok(exact(l,['file','sha256'])&&l.file===name&&hex(l.sha256),'Unexpected stage log reference');
   const b=readEvidenceBytes(join(root,name));assert.equal(sha(b),l.sha256,'Log digest mismatch: '+name);
   logs[n][kind]=decode(b);
  }
 }
 const m=n=>r.stages[n].metrics;
 assert.deepEqual(m('build'),{compiled:true});
 assert.deepEqual(m('javascript'),parseTapSummary(logs.javascript.stdout,r.platform));
 const py=logs.python.stdout+'\n'+logs.python.stderr,pm=py.match(/Ran (\d+) tests? in/);
 assert.ok(pm&&Number(pm[1])>=16&&/\bOK\s*$/.test(py));assert.deepEqual(m('python'),{tests:Number(pm[1]),failures:0});
 const a=parseStrictJson(logs.architecture.stdout);
 for(const k of ['runtimeCycles','allCycles','violations','unresolved','computed'])assert.deepEqual(a[k],[]);
 assert.ok(int(a.files,1,100000)&&int(a.edges,0,1000000));
 assert.deepEqual(m('architecture'),{modules:a.files,edges:a.edges,cycles:0,violations:0});
 const pkg=lastJson(logs.package.stdout);
 assert.ok(exact(pkg,['status','version','archive','sha256','files','importedSubpaths','offlineInstall','reproducible']));
 assert.equal(pkg.status,'passed');assert.equal(pkg.offlineInstall,true);assert.equal(pkg.reproducible,true);
 assert.match(pkg.version,/^\d+\.\d+\.\d+$/);assert.equal(pkg.archive,'lv24-opencode-consilium-'+pkg.version+'.tgz');assert.ok(hex(pkg.sha256)&&int(pkg.files,1,100000)&&int(pkg.importedSubpaths,22,1000));assert.deepEqual(m('package'),pkg);
 const archiveDir=join(root,'archive');assert.ok(lstatSync(archiveDir).isDirectory(),'Invalid archive directory');
 assert.equal(sha(readEvidenceBytes(join(archiveDir,pkg.archive))),pkg.sha256,'Archive digest mismatch');
 const soak=verifyMcpSoak(readEvidenceBytes(join(root,'mcp-stdio-result.json'),1048576));
 assert.deepEqual(m('mcp-stdio'),soak);
 const tail=lastJson(logs['mcp-stdio'].stdout);
 for(const k of ['completed','p50Ms','p95Ms'])assert.equal(tail[k],soak[k]);
 assert.equal(tail.runs,soak.generations);assert.equal(tail.status,'completed');assert.equal(tail.modelInference,false);assert.equal(tail.externalNetwork,false);
 return {schemaVersion:1,status:'verified-recorded-local-gates',head:r.head,tree:r.tree,reportSha256:sha(raw),archiveSha256:pkg.sha256,tests:m('javascript'),mcp:soak,execution:false,releaseReady:false,releaseAuthorized:false,limitations:['hashes-and-recorded-results-not-attestation','expected-head-is-caller-pinned-not-proof-of-build-origin','external-gates-unverified']};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [dir,head,...rest]=process.argv.slice(2);
 if(!dir||!head||rest.length)throw Error('Usage: verify-release-readiness.mjs <absolute-evidence-dir> <expected-head>');
 console.log(JSON.stringify(verifyReadiness(dir,head)));
}
