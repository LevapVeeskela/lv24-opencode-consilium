/** Offline installation, upgrade and rollback of explicitly pinned local archives in an
 * isolated consumer. Never installs globally, publishes or invokes models. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,lstatSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {readEvidenceBytes} from './read-evidence-bytes.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const [oldPath,oldHash,newPath,newHash,...rest]=process.argv.slice(2);
assert.ok(!rest.length&&oldPath&&newPath&&isAbsolute(oldPath)&&isAbsolute(newPath)&&/^[a-f0-9]{64}$/.test(oldHash)&&/^[a-f0-9]{64}$/.test(newHash)&&oldHash!==newHash,'Usage: npm run package:upgrade -- <old-absolute-tgz> <old-sha256> <new-absolute-tgz> <new-sha256>');
const npm=process.env.npm_execpath;assert.ok(npm&&existsSync(npm),'Run through npm');
const old=readEvidenceBytes(oldPath),next=readEvidenceBytes(newPath);
assert.equal(hash(old),oldHash);assert.equal(hash(next),newHash);
const root=mkdtempSync(join(tmpdir(),'consilium-offline-upgrade-')),consumer=join(root,'consumer'),home=join(root,'home');
mkdirSync(consumer);mkdirSync(home);
const before=join(root,'before.tgz'),after=join(root,'after.tgz');writeFileSync(before,old,{flag:'wx',mode:0o600});writeFileSync(after,next,{flag:'wx',mode:0o600});
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive'].includes(k.toLowerCase())));
Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,npm_config_userconfig:join(root,'empty.npmrc'),npm_config_globalconfig:join(root,'global.npmrc'),npm_config_cache:join(root,'cache'),npm_config_offline:'true',npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false'});
writeFileSync(env.npm_config_userconfig,'');writeFileSync(env.npm_config_globalconfig,'');
const name='lv24-opencode-consilium',modules=join(consumer,'node_modules'),installed=join(modules,name);
const run=(args)=>{const r=spawnSync(process.execPath,args,{cwd:consumer,env,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024,windowsHide:true});if(r.error||r.status!==0)throw Error('Offline package command failed: '+(args[0]===npm?args[1]:args[0])+' '+(r.error?.message??r.stderr?.slice(-500)??r.status));return r.stdout;};
const offlineNpm=(command,operand)=>run([npm,command,'--offline','--ignore-scripts','--no-audit','--no-fund','--no-package-lock',operand]);
const install=archive=>offlineNpm('install',archive);
const pkg=()=>JSON.parse(readFileSync(join(installed,'package.json'),'utf8'));
const cli=(...a)=>run([join(installed,'bin/cli.js'),...a]);
const shimVersion=()=>{
 const options={cwd:consumer,env,encoding:'utf8',timeout:10000,windowsHide:true};
 const r=process.platform==='win32'?spawnSync('cmd.exe',['/d','/c','node_modules\\.bin\\consilium.cmd','--version'],options):spawnSync(join(consumer,'node_modules','.bin','consilium'),['--version'],options);
 assert.equal(r.status,0,'Installed CLI shim failed');return r.stdout;
};
const installedVersion=()=>{
 const manifest=pkg();
 assert.equal(manifest.name,name);
 assert.match(manifest.version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,'Expected a stable package version');
 const banner='consilium v'+manifest.version;
 assert.equal(cli('--version').trim(),banner);
 assert.equal(shimVersion().trim(),banner);
 return manifest.version;
};
const versionParts=version=>version.split('.').map(part=>BigInt(part));
const report={schemaVersion:1,offline:true,oldSha256:oldHash,newSha256:newHash,modelInference:false,releaseAuthorized:false,status:'failed'};
try{
 writeFileSync(join(consumer,'package.json'),JSON.stringify({name:'upgrade-fixture',version:'0.0.0',private:true,type:'module'}));
 install(before);report.from=installedVersion();
 // User-owned sentinel content must survive npm's package replacement.
 const state=join(consumer,'.consilium');mkdirSync(state);
 const sentinel=join(state,'upgrade-sentinel.json'),config=join(consumer,'consilium.config.json');
 const bytes=Buffer.from('{"schemaVersion":1,"fixture":"do-not-overwrite"}\n');
 writeFileSync(sentinel,bytes,{flag:'wx'});writeFileSync(config,bytes,{flag:'wx'});
 // Generate real persisted version-1 data using the old package's own writers.
 const artifactRoot=join(state,'runs'),relFile=join(state,'reliability.json');
 const legacyRun={version:1,id:'upgrade-legacy',createdAt:'2026-01-01T00:00:00.000Z',task:'Synthetic compatibility',success:true,text:'Legacy result',experts:[{agent:'review',model:'fixture/model',success:true,text:'Legacy expert'}],models:{review:'fixture/model'},metadata:{fixture:true}};
 // Use a proper file URL below for both Windows and POSIX.
 const relUrl=JSON.stringify(pathToFileURL(join(installed,'dist/infrastructure/models/reliability.js')).href);
 run(['--input-type=module','-e',"import {saveArtifact} from 'lv24-opencode-consilium/artifacts';import {recordModelAttempt} from "+relUrl+";saveArtifact("+JSON.stringify(legacyRun)+",{root:"+JSON.stringify(artifactRoot)+"});recordModelAttempt({model:'fixture/model',ok:true,latencyMs:12,dir:"+JSON.stringify(consumer)+"});"]);
 const runFile=join(artifactRoot,legacyRun.id,'run.json'),oldRun=readFileSync(runFile),oldRel=readFileSync(relFile);
 const assertPreserved=()=>{
  assert.deepEqual(readFileSync(sentinel),bytes);assert.deepEqual(readFileSync(config),bytes);
  assert.deepEqual(readFileSync(runFile),oldRun);assert.deepEqual(readFileSync(relFile),oldRel);
 };
 const assertLegacyReadable=()=>{
  const result=JSON.parse(run(['--input-type=module','-e',"import {loadArtifact,listArtifacts} from 'lv24-opencode-consilium/artifacts';import {loadReliability,reliabilityBonus} from "+relUrl+";const root="+JSON.stringify(artifactRoot)+";const r=loadArtifact('upgrade-legacy',root);const rel=loadReliability("+JSON.stringify(consumer)+");console.log(JSON.stringify({run:r,ids:listArtifacts(root).map(x=>x.id),entry:rel.models['fixture/model'],bonus:reliabilityBonus('fixture/model',rel)}));"]));
  assert.deepEqual(result.run,legacyRun);assert.deepEqual(result.ids,['upgrade-legacy']);assert.equal(result.entry.attempts,1);assert.equal(result.entry.successes,1);assert.equal(result.entry.totalLatencyMs,12);assert.equal(result.bonus,0);
  assertPreserved();
 };
 install(after);report.to=installedVersion();
 const beforeVersion=versionParts(report.from),afterVersion=versionParts(report.to);
 const firstDifference=afterVersion.findIndex((part,index)=>part!==beforeVersion[index]);
 assert.ok(firstDifference>=0&&afterVersion[firstDifference]>beforeVersion[firstDifference],'Candidate must be newer than the pinned baseline');
 report.installedCliShim=true;report.platform=process.platform;
 assertPreserved();
 assertLegacyReadable();
 report.userFilesPreserved=true;
 report.legacyArtifactRead=true;report.legacyReliabilityRead=true;report.legacyFilesUnchanged=true;
 // The sentinel is deliberately not a real consilium config. Do not feed it
 // to an executing tool. Version/help/import checks require no inference.
 assert.ok(cli('--help').length>100);
 const imports=Object.keys(pkg().exports).filter(k=>k!=='./package.json').map(k=>name+(k==='.'?'':k.slice(1)));
 assert.ok(imports.length>=22);
 run(['--input-type=module','-e',"for(const name of "+JSON.stringify(imports)+"){await import(name)}"]);
 run(['--check',join(installed,'dist/interfaces/worker/managed-council-worker.js')]);
 report.importedSubpaths=imports.length;report.workerSyntax=true;report.help=true;

 const bins=['consilium','consilium-mcp','lv24-opencode-consilium'];
 const suffixes=process.platform==='win32'?['','.cmd','.ps1']:[''];
 const shims=bins.flatMap(bin=>suffixes.map(suffix=>join(modules,'.bin',bin+suffix)));
 assert.ok(shims.every(existsSync),'Candidate CLI shims are incomplete');
 offlineNpm('uninstall',name);
 assert.ok([installed,...shims].every(path=>!lstatSync(path,{throwIfNoEntry:false})),'Candidate package or CLI shim survived uninstall');
 assertPreserved();
 install(before);
 assert.equal(installedVersion(),report.from,'Rollback did not restore the pinned baseline version');
 assertPreserved();
 assertLegacyReadable();
 report.rollback={candidateUninstalled:true,removedShims:shims.length,reinstalledVersion:pkg().version,
  installedCliShim:true,userFilesPreserved:true,legacyDataReadable:true};
 report.status='passed';
}catch(e){report.failure=e instanceof Error?e.message:'Unknown failure';process.exitCode=1;}
finally{
 // Keep the receipt and copied archives, not the consumer/home/cache.
 for(const d of ['consumer','home','cache'])rmSync(join(root,d),{recursive:true,force:true,maxRetries:5,retryDelay:100});
 writeFileSync(join(root,'upgrade-evidence.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify({...report,evidenceDir:root}));
}
