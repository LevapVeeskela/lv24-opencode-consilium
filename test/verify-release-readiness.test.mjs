import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {verifyReadiness,verifyMcpSoak,readEvidenceBytes} from '../scripts/verify-release-readiness.mjs';
import {EXTERNAL_GATES,expectedPlatformSkips} from '../scripts/release-readiness.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const head='a'.repeat(40);
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'consilium-readiness-fixture-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const archive=Buffer.from('synthetic archive bytes, not a package');
 const pkg={status:'passed',version:'1.14.0',archive:'lv24-opencode-consilium-1.14.0.tgz',sha256:hash(archive),files:1239,importedSubpaths:22,offlineInstall:true,reproducible:true};
 mkdirSync(join(dir,'archive'));writeFileSync(join(dir,'archive',pkg.archive),archive);
 const soak={schemaVersion:1,generations:4,wavesPerGeneration:16,callsPerWave:16,deadlineMs:90000,modelInference:false,externalNetwork:false,status:'completed',wallMs:1000,completed:1024,p50Ms:1,p95Ms:1,runs:Array.from({length:4},(_,g)=>({generation:g+1,requests:256,exitCode:0,stderrBytes:0,records:Array.from({length:256},(_,i)=>({wave:Math.floor(i/16)+1,slot:i%16+1,method:i%16<8?'ping':i%16<12?'tools/list':'tools/call',wallMs:1}))}))};
 const sb=JSON.stringify(soak);writeFileSync(join(dir,'mcp-stdio-result.json'),sb);
 const metrics={build:{compiled:true},javascript:{tests:1102,pass:1098,fail:0,cancelled:0,skipped:4,todo:0},python:{tests:16,failures:0},architecture:{modules:266,edges:1151,cycles:0,violations:0},package:pkg,'mcp-stdio':{completed:1024,generations:4,p50Ms:1,p95Ms:1,evidenceSha256:hash(sb)}};
 const logs={build:['build',''],javascript:[expectedPlatformSkips('win32').map(([name,reason],i)=>'ok '+(i+1)+' - '+name+' # SKIP'+(reason?' '+reason:'')).join('\n')+'\n# tests 1102\n# pass 1098\n# fail 0\n# cancelled 0\n# skipped 4\n# todo 0\n',''],python:['','................\n----------------------------------------------------------------------\nRan 16 tests in 0.1s\n\nOK\n'],architecture:[JSON.stringify({files:266,edges:1151,runtimeCycles:[],allCycles:[],violations:[],unresolved:[],computed:[]}),''],package:[JSON.stringify(pkg),''],'mcp-stdio':[JSON.stringify({...soak,runs:4}),'']};
 const stages={};
 for(const n of Object.keys(metrics)){
  stages[n]={status:'passed',exitCode:0,wallMs:1,metrics:metrics[n]};
  for(const [i,k] of ['stdout','stderr'].entries()){
   const file=n+'.'+k+'.log';writeFileSync(join(dir,file),logs[n][i]);stages[n][k]={file,sha256:hash(logs[n][i])};
  }
 }
 const report={schemaVersion:1,head,localGates:'passed',status:'local-gates-pass-external-gates-open',releaseReady:false,releaseAuthorized:false,externalGates:EXTERNAL_GATES.map(id=>({id,status:'unverified'})),stages,tree:'b'.repeat(40),node:'v24.0.0',platform:'win32',arch:'x64',limitations:[],evidenceDir:dir};
 const save=()=>writeFileSync(join(dir,'report.json'),JSON.stringify(report));save();
 return {dir,report,save,soak,pkg};
}
test('read-only readiness verifier correlates pinned head, logs, metrics and archive digest without release authority',t=>{
 const {dir}=fixture(t),r=verifyReadiness(dir,head);assert.equal(r.status,'verified-recorded-local-gates');assert.equal(r.execution,false);assert.equal(r.releaseReady,false);assert.equal(r.releaseAuthorized,false);assert.equal(r.tests.pass,1098);assert.equal(r.mcp.completed,1024);
 assert.throws(()=>verifyReadiness(dir,'c'.repeat(40)));
});
test('readiness rejects altered logs, even if a changed digest hides contradictory counters',t=>{
 const f=fixture(t),file=join(f.dir,'javascript.stdout.log');
 const text=readFileSync(file,'utf8').replace('# pass 1098','# pass 1099');writeFileSync(file,text);
 assert.throws(()=>verifyReadiness(f.dir,head),/Log digest mismatch/);
 f.report.stages.javascript.stdout.sha256=hash(text);f.save();assert.throws(()=>verifyReadiness(f.dir,head));
});
test('readiness refuses changed archive, traversal, missing stages and invented external authority',t=>{
 const f=fixture(t),archive=join(f.dir,'archive',f.pkg.archive),old=readFileSync(archive);writeFileSync(archive,'changed');assert.throws(()=>verifyReadiness(f.dir,head),/Archive digest mismatch/);writeFileSync(archive,old);
 const stage=f.report.stages.build,stdout=stage.stdout.file;
 stage.stdout.file='../build.stdout.log';f.save();assert.throws(()=>verifyReadiness(f.dir,head),/Unexpected stage log reference/);
 stage.stdout.file=stdout;delete f.report.stages.build;f.save();assert.throws(()=>verifyReadiness(f.dir,head));
 f.report.stages.build=stage;f.report.releaseAuthorized=true;f.save();assert.throws(()=>verifyReadiness(f.dir,head));
});
test('MCP evidence verifies complete method grid and recalculates latencies',t=>{
 const f=fixture(t);assert.equal(verifyMcpSoak(Buffer.from(JSON.stringify(f.soak))).completed,1024);
 f.soak.runs[1].records[0].method='tools/call';assert.throws(()=>verifyMcpSoak(Buffer.from(JSON.stringify(f.soak))));
 f.soak.runs[1].records[0].method='ping';f.soak.p95Ms=10;assert.throws(()=>verifyMcpSoak(Buffer.from(JSON.stringify(f.soak))));
 const file=join(f.dir,'report.json');assert.throws(()=>readEvidenceBytes(file,10));assert.throws(()=>readEvidenceBytes(f.dir));
});
