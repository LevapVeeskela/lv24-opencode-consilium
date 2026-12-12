/** Local, source-bound readiness gates. No push, publish, network service
 * requests or model inference. This is not a release authorization. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,writeFileSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
export const EXTERNAL_GATES=Object.freeze(['hosted-final-sha-ci','independent-security-and-architecture-review','independent-validation-and-sealed-holdout','real-model-autonomy-and-optimization','physical-cluster','authorized-live-provider-trials','long-duration-inference-soak','operator-release-authorization']);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const lastJson=s=>JSON.parse(s.trim().split(/\r?\n/).at(-1));
// The allowed skip identities and reasons are platform-specific. A numeric
// allowance alone can conceal a disabled security test on the native OS.
const PLATFORM_SKIPS={
  "win32": [
    [
      "darwin: корень через симлинк, пробелы/Unicode — ошибка и отмена очищают worktree",
      "только macOS"
    ],
    [
      "linux: ошибка и отмена очищают worktree и read-only слой",
      "только Linux"
    ],
    [
      "POSIX watchdog rejects invocation in caller process group",
      ""
    ],
    [
      "POSIX supervisor restarts a real self-terminating owned server before any accepted job",
      ""
    ]
  ],
  "linux": [
    [
      "win32: проект с пробелами и Unicode — isolate создаёт и убирает worktree",
      "только Windows"
    ],
    [
      "win32: занятый дочерним процессом файл — remove() не бросает, уборка завершается после снятия блокировки",
      "только Windows"
    ],
    [
      "win32: длинный путь внутри worktree удаляется (git-фолбэк или rmSync)",
      "только Windows"
    ],
    [
      "darwin: корень через симлинк, пробелы/Unicode — ошибка и отмена очищают worktree",
      "только macOS"
    ],
    [
      "buildSpawnSpec использует cmd.exe только для .cmd/.bat",
      ""
    ],
    [
      "managed Windows Job confirms assigned process and explicit cleanup",
      ""
    ],
    [
      "abrupt Windows launcher death kills its assigned listener without a false cleanup receipt",
      ""
    ],
    [
      "closing Windows launcher input before startup yields owned cleanup or a no-launch receipt",
      ""
    ]
  ],
  "darwin": [
    [
      "win32: проект с пробелами и Unicode — isolate создаёт и убирает worktree",
      "только Windows"
    ],
    [
      "win32: занятый дочерним процессом файл — remove() не бросает, уборка завершается после снятия блокировки",
      "только Windows"
    ],
    [
      "win32: длинный путь внутри worktree удаляется (git-фолбэк или rmSync)",
      "только Windows"
    ],
    [
      "buildSpawnSpec использует cmd.exe только для .cmd/.bat",
      ""
    ],
    [
      "managed Windows Job confirms assigned process and explicit cleanup",
      ""
    ],
    [
      "abrupt Windows launcher death kills its assigned listener without a false cleanup receipt",
      ""
    ],
    [
      "closing Windows launcher input before startup yields owned cleanup or a no-launch receipt",
      ""
    ],
    [
      "linux: ошибка и отмена очищают worktree и read-only слой",
      "только Linux"
    ]
  ]
};
export function expectedPlatformSkips(platform=process.platform){
 assert.ok(Object.hasOwn(PLATFORM_SKIPS,platform),'Unsupported qualification platform');
 return PLATFORM_SKIPS[platform].map(([name,reason])=>[name,reason]);
}
export function parseTapSummary(text,platform=process.platform){
 const count=k=>{const m=[...text.matchAll(new RegExp('^# '+k+' (\\d+)\\r?$','gm'))];assert.equal(m.length,1,'Missing or ambiguous TAP summary: '+k);return Number(m[0][1]);};
 const r=Object.fromEntries(['tests','pass','fail','cancelled','skipped','todo'].map(k=>[k,count(k)]));
 assert.ok(r.tests>=1102&&r.pass+r.fail+r.cancelled+r.skipped+r.todo===r.tests);
 assert.equal(r.fail,0);assert.equal(r.cancelled,0);assert.equal(r.todo,0);
 const skipped=[...text.matchAll(/^ok \d+ - (.*?) # SKIP(?: ([^\r\n]*))?\r?$/gm)].map(m=>[m[1],m[2]??'']);
 const expected=expectedPlatformSkips(platform);
 const sorted=rows=>rows.map(row=>JSON.stringify(row)).sort();
 assert.equal(skipped.length,r.skipped,'TAP skip rows disagree with summary');
 assert.deepEqual(sorted(skipped),sorted(expected),'Unexpected or missing platform skip');
 return r;
}
export function parsePythonSummary(text,platform=process.platform,allowLegacyWindows=false){
 expectedPlatformSkips(platform);
 const summaries=[...text.matchAll(/^Ran (\d+) tests? in [^\r\n]+\r?\n\r?\nOK(?: \(skipped=(\d+)\))?\s*$/gm)];
 assert.equal(summaries.length,1,'Invalid unittest summary');
 const tests=Number(summaries[0][1]),skipped=Number(summaries[0][2]??0);
 assert.ok(Number.isSafeInteger(tests)&&tests>=16);
 const rows=[...text.matchAll(/^(\S+) \(([^()\r\n]+)\) \.\.\. (ok|skipped '[^'\r\n]*')\r?$/gm)];
 if(allowLegacyWindows&&platform==='win32'&&!rows.length&&!skipped){
  const compact=[...text.matchAll(/^\.+\r?$/gm)];
  assert.equal(compact.length,1);assert.equal(compact[0][0].trim().length,tests);
  return {tests,failures:0};
 }
 assert.equal(rows.length,tests,'Missing or unexpected unittest outcomes');
 // Python 3.9 prints the method separately from its class. Newer versions
 // include the method in the descriptor as well.
 const methodNames=new Set(rows.map(r=>r[1]));
 const qualified=rows.some(r=>methodNames.has(r[2].split('.').at(-1)));
 const outcomes=rows.map(([,method,descriptor,status])=>{
  if(qualified)assert.ok(descriptor.endsWith('.'+method),'Mismatched qualified unittest identity');
  return [qualified?descriptor:descriptor+'.'+method,status];
 });
 assert.equal(new Set(outcomes.map(([id])=>id)).size,tests,'Duplicate unittest identity');
 const skipRows=outcomes.filter(([,status])=>status!=='ok');
 const expected=platform==='win32'?[]:[['test_cli.MainTests.test_windows_shim_preserves_cmd_metacharacters',"skipped 'Windows .cmd shims only'"]];
 assert.equal(skipped,skipRows.length);
 assert.deepEqual(skipRows,expected,'Unexpected or missing unittest platform skip');
 return {tests,pass:tests-skipped,failures:0,skipped};
}
export function localReadinessSummary(head,stages,failure){
 const required=['build','javascript','python','architecture','package','mcp-stdio'];
 const ok=!failure&&required.every(n=>stages[n]?.status==='passed');
 return {schemaVersion:1,head,localGates:ok?'passed':'failed',status:ok?'local-gates-pass-external-gates-open':'blocked',releaseReady:false,releaseAuthorized:false,externalGates:EXTERNAL_GATES.map(id=>({id,status:'unverified'})),stages,...(failure?{failure}:{})};
}
async function main(){
 const flags=process.argv.slice(2);
 if(!flags.length){console.log(JSON.stringify({status:'planned',execution:false,releaseReady:false,externalGates:EXTERNAL_GATES,localGates:['build','javascript','python','architecture','package','mcp-stdio']}));return;}
 if(flags.length!==1||flags[0]!=='--execute')throw Error('Usage: npm run release:readiness -- --execute');
 const npm=process.env.npm_execpath;
 assert.ok(npm&&existsSync(npm),'Run through npm');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^npm_config_/i.test(k)&&!/^CONSILIUM_/i.test(k)&&!/^(NODE_OPTIONS|NODE_PATH|NODE_AUTH_TOKEN|NPM_TOKEN)$/i.test(k)&&!/(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|HF_TOKEN|GITHUB_TOKEN|GH_TOKEN|CONSILIUM_.*TOKEN)$/i.test(k)));
 Object.assign(env,{npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false'});
 const git=(...args)=>{
  const r=spawnSync('git',args,{cwd:root,env,encoding:'utf8',timeout:10000,windowsHide:true});
  if(r.error||r.status!==0)throw Error('Git source identity unavailable');
  return r.stdout.trim();
 };
 const head=git('rev-parse','--verify','HEAD'),tree=git('rev-parse','HEAD^{tree}');
 assert.match(head,/^[a-f0-9]{40,64}$/);assert.equal(git('status','--porcelain','--untracked-files=normal'),'','Clean source required');
 const dir=mkdtempSync(join(tmpdir(),'consilium-release-readiness-')),stages={};
 const dest=join(dir,'archive');mkdirSync(dest);
 console.log('EVIDENCE_DIR='+dir);
 console.log(JSON.stringify({head,tree}));
 let failure;
 const stage=(name,command,args,verify,timeout=240000)=>{
  console.log(JSON.stringify({stage:name,status:'started'}));
  const started=performance.now();
  const r=spawnSync(command,args,{cwd:root,env,encoding:'utf8',timeout,maxBuffer:16*1024*1024,windowsHide:true});
  const stdout=r.stdout??'',stderr=r.stderr??'';
  const save=(ext,text)=>{const file=name+'.'+ext;writeFileSync(join(dir,file),text,{flag:'wx',mode:0o600});return {file,sha256:digest(text)};};
  const receipt={status:'failed',exitCode:r.status,wallMs:Math.round(performance.now()-started),stdout:save('stdout.log',stdout),stderr:save('stderr.log',stderr)};
  stages[name]=receipt;
  if(r.error||r.status!==0)throw Error(name+' execution failed or timed out');
  const metrics=verify(stdout,stderr);Object.assign(receipt,{status:'passed',metrics});
  console.log(JSON.stringify({stage:name,status:'passed',metrics}));
 };
 try{
  stage('build',process.execPath,[npm,'run','build'],()=>({compiled:true}),120000);
  const tests=readdirSync(join(root,'test')).filter(n=>n.endsWith('.test.mjs')).sort().map(n=>join('test',n));
  assert.ok(tests.length);
  stage('javascript',process.execPath,['--test','--test-concurrency=2','--test-reporter=tap',...tests],s=>parseTapSummary(s),300000);
  stage('python','python',['-m','unittest','discover','-s','python/tests','-v'],(s,e)=>parsePythonSummary(s+'\n'+e),60000);
  stage('architecture',process.execPath,['scripts/architecture-audit.mjs'],s=>{
   const a=JSON.parse(s);for(const k of ['runtimeCycles','allCycles','violations','unresolved','computed'])assert.deepEqual(a[k],[]);return {modules:a.files,edges:a.edges,cycles:0,violations:0};
  },30000);
  stage('package',process.execPath,[npm,'run','package:verify','--',dest],s=>{
   const a=lastJson(s),pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
   assert.equal(a.status,'passed');assert.equal(a.version,pkg.version);assert.equal(a.offlineInstall,true);assert.equal(a.reproducible,true);
   assert.equal(a.importedSubpaths,Object.keys(pkg.exports).filter(k=>k!=='./package.json').length);
   assert.equal(basename(a.archive),a.archive);assert.match(a.sha256,/^[a-f0-9]{64}$/);assert.equal(digest(readFileSync(join(dest,a.archive))),a.sha256);
   return a;
  },120000);
  stage('mcp-stdio',process.execPath,['scripts/soak-mcp-stdio.mjs','--execute'],s=>{
   const a=lastJson(s);assert.equal(a.status,'completed');assert.equal(a.completed,1024);assert.equal(a.runs,4);assert.equal(a.modelInference,false);assert.equal(a.externalNetwork,false);
   const raw=readFileSync(join(a.evidenceDir,'result.json')),r=JSON.parse(raw);
   assert.equal(r.completed,1024);assert.equal(r.runs.length,4);assert.ok(r.runs.every(g=>g.exitCode===0&&g.records.length===256));
   writeFileSync(join(dir,'mcp-stdio-result.json'),raw,{flag:'wx',mode:0o600});
   return {completed:a.completed,generations:a.runs,p50Ms:a.p50Ms,p95Ms:a.p95Ms,evidenceSha256:digest(raw)};
  },120000);
  assert.equal(git('rev-parse','--verify','HEAD'),head);assert.equal(git('rev-parse','HEAD^{tree}'),tree);assert.equal(git('status','--porcelain','--untracked-files=normal'),'','Source changed during gates');
 }catch(e){failure=e instanceof Error?e.message:'Unknown failure';process.exitCode=1;}
 const report={...localReadinessSummary(head,stages,failure),tree,node:process.version,platform:process.platform,arch:process.arch,limitations:['local-cooperating-source-snapshot-not-attestation','no-gpu-model-inference-or-cloud-trials','not-independent-audit','no-push-or-release'],evidenceDir:dir};
 writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify(report));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main();
