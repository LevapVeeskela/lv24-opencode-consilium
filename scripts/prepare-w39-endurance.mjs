/** Freeze the inputs to a new W39 campaign. No model or service is launched. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,readdirSync,readSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {openCheckedFile} from '../dist/infrastructure/bounded-regular-file.js';
import {managedCouncilIdentity} from '../dist/infrastructure/managed-council.js';
import {parseSupervisedManagedService} from '../dist/application/supervised-managed-service.js';
import {parseStrictJson} from '../dist/shared/strict-json.js';
import {readEndurancePlan,readEvidence} from './verify-w39-endurance.mjs';
import {w39TelemetryVersion} from './w39-campaign-runner.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const maxModelBytes=256*1024**3;
const hash=text=>createHash('sha256').update(text).digest('hex');
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const git=(...args)=>execFileSync('git',['--no-optional-locks',...args],{cwd:root,encoding:'utf8',timeout:10000,windowsHide:true}).trim();

export function parseCampaignRequest(value){
 assert.ok(exact(value,['schemaVersion','stage','manifest','targetSeconds','maxGenerations','limits']),'Invalid W39 campaign request');
 const {schemaVersion,stage,manifest,targetSeconds,maxGenerations,limits}=value;
 assert.equal(schemaVersion,1);
 assert.ok(['smoke','load','endurance'].includes(stage),'Unknown W39 stage');
 assert.ok(typeof manifest==='string'&&isAbsolute(manifest)&&manifest.length<=1024&&!/[\x00-\x1f]/.test(manifest),'Absolute manifest path required');
 assert.ok(integer(targetSeconds,60,86400)&&integer(maxGenerations,1,120)&&targetSeconds<=maxGenerations*300,'Invalid campaign envelope');
 if(stage==='smoke')assert.equal(maxGenerations,1,'Smoke is one generation');
 assert.ok(exact(limits,['pollIntervalMs','minRamFreeMiB','minVramFreeMiB','maxGpuTempC','maxHostCpuPercent']),'Explicit telemetry limits required');
 assert.ok(integer(limits.pollIntervalMs,1000,30000)&&integer(limits.minRamFreeMiB,1,1048576)&&
  integer(limits.minVramFreeMiB,1,1048576)&&integer(limits.maxGpuTempC,1,100)&&integer(limits.maxHostCpuPercent,1,100),'Invalid telemetry limits');
 return {schemaVersion,stage,manifest:resolve(manifest),targetSeconds,maxGenerations,limits};
}

function digestFile(path,maxBytes){
 const {fd,stat}=openCheckedFile(path,constants.O_RDONLY,maxBytes);
 const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(Math.min(maxBytes,1024*1024));
 let remaining=Number(stat.size);
 const unchanged=now=>now.isFile()&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>now[key]===stat[key]);
 try{
  while(remaining>0){
   const bytes=readSync(fd,buffer,0,Math.min(buffer.length,remaining),null);
   assert.ok(bytes>0,'Truncated campaign input');
   digest.update(buffer.subarray(0,bytes));remaining-=bytes;
  }
  assert.ok(unchanged(fstatSync(fd,{bigint:true}))&&unchanged(lstatSync(path,{bigint:true})),'Campaign input changed while hashing');
  return digest.digest('hex');
 }finally{closeSync(fd);}
}

function digestBuild(path){
 assert.ok(lstatSync(path).isDirectory(),'Compiled artifact directory required');
 const files=[];
 const walk=dir=>{
  for(const name of readdirSync(dir).sort()){
   const pathName=join(dir,name),entry=lstatSync(pathName);
   if(entry.isDirectory())walk(pathName);
   else{
    assert.ok(entry.isFile()&&files.length<4096,'Invalid compiled artifact inventory');
    files.push([relative(path,pathName).split(sep).join('/'),digestFile(pathName,4*1024**2)]);
   }
  }
 };
 walk(path);
 assert.ok(files.some(([name])=>name==='application/supervised-managed-service.js'),'Build the candidate before preparing W39');
 return hash(JSON.stringify(files));
}

function writeExclusive(path,text){
 const fd=openSync(path,'wx',0o600);
 try{writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}
}

function campaignInputs(council,telemetryVersion){
 const [profile]=council.launches;
 const runner=fileURLToPath(new URL('./soak-managed-service.mjs',import.meta.url));
 return {runnerSha256:digestFile(runner,1024**2),distSha256:digestBuild(join(root,'dist')),
  binarySha256:digestFile(profile.executable,1024**3),modelSha256:digestFile(profile.modelFile,maxModelBytes),
  ...managedCouncilIdentity(council),...(telemetryVersion!==undefined?{campaignRunnerSha256:hash(JSON.stringify(['run-w39-endurance.mjs','w39-campaign-runner.mjs','w39-campaign-journal.mjs','verify-w39-endurance.mjs','prepare-w39-endurance.mjs'].map(name=>digestFile(join(root,'scripts',name),1024**2))))}:{})};
}

export function prepareEnduranceCampaign(specPath,campaignDir){
 assert.ok(isAbsolute(specPath)&&isAbsolute(campaignDir),'Absolute request and output paths required');
 assert.equal(lstatSync(campaignDir,{throwIfNoEntry:false}),undefined,'Campaign directory must not exist');
 assert.equal(git('status','--porcelain'),'','Prepare W39 from a clean checkout');
 const head=git('rev-parse','HEAD');
 const specText=readEvidence(specPath,32768),request=parseCampaignRequest(parseStrictJson(specText));
 const manifestText=readEvidence(request.manifest,128*1024),raw=parseStrictJson(manifestText);
 const parsed=parseSupervisedManagedService(raw),{p:council}=parsed;
 assert.ok(parsed.maxStarts===1&&council.launches.length===1&&council.experts.length===1&&
  council.experts[0].profileId===council.chair&&council.service.maxJobs===12&&council.service.idleMs>=15000&&
  council.service.jobTimeoutMs>=15000&&parsed.deadlineMs>=120000&&parsed.deadlineMs<=240000&&council.deadlineMs>=120000,
 'Manifest is outside the W39 service drill envelope');
 const [profile]=council.launches;
 assert.equal(profile.leaseDir,raw.council.launches[0].leaseDir,'Manifest lease path changed during parsing');
 assert.equal(profile.deviceId,raw.council.launches[0].deviceId,'Manifest device changed during parsing');
 const manifest=join(resolve(campaignDir),'manifest.json');
 const plan={schemaVersion:1,telemetryVersion:w39TelemetryVersion,head,stage:request.stage,targetSeconds:request.targetSeconds,maxGenerations:request.maxGenerations,
  jobsPerGeneration:12,maxJobs:request.maxGenerations*12,noRetry:true,releaseAuthorized:false,
  manifest,manifestSha256:hash(manifestText),leaseDir:profile.leaseDir,deviceId:profile.deviceId,
  requestSha256:hash(specText),...campaignInputs(council,w39TelemetryVersion),limits:request.limits};
 assert.equal(git('rev-parse','HEAD'),head,'Source changed while preparing W39');
 assert.equal(git('status','--porcelain'),'','Source changed while preparing W39');
 mkdirSync(campaignDir,{mode:0o700});
 writeExclusive(join(campaignDir,'request.json'),specText);
 writeExclusive(manifest,manifestText);
 const planText=JSON.stringify(plan,null,2)+'\n',planSha256=hash(planText);
 writeExclusive(join(campaignDir,'plan.json'),planText);
 readEndurancePlan(campaignDir,planSha256);
 return {status:'prepared',execution:false,releaseAuthorized:false,head,stage:plan.stage,planSha256,verifiedGenerations:0};
}

export function verifyPreparedEnduranceCampaign(campaignDir,pin){
 const {plan,manifest}=readEndurancePlan(campaignDir,pin);
 assert.equal(plan.manifest,join(resolve(campaignDir),'manifest.json'),'Expected frozen manifest path');
 const specText=readEvidence(join(campaignDir,'request.json'),32768);
 assert.equal(hash(specText),plan.requestSha256,'Prepared request digest mismatch');
 const request=parseCampaignRequest(parseStrictJson(specText));
 for(const field of ['stage','targetSeconds','maxGenerations','limits'])assert.deepEqual(plan[field],request[field],`Prepared ${field} mismatch`);
 assert.equal(git('rev-parse','HEAD'),plan.head,'Prepared source mismatch');
 assert.equal(git('status','--porcelain'),'','Verify W39 from a clean checkout');
 const actual=campaignInputs(parseSupervisedManagedService(manifest).p,plan.telemetryVersion);
 for(const [field,digest] of Object.entries(actual))assert.equal(plan[field],digest,`Prepared ${field} mismatch`);
 assert.equal(git('rev-parse','HEAD'),plan.head,'Source changed while verifying W39');
 assert.equal(git('status','--porcelain'),'','Source changed while verifying W39');
 return {status:'prepared-inputs-verified',execution:false,releaseAuthorized:false,head:plan.head,stage:plan.stage,planSha256:pin};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const args=process.argv.slice(2);
 const usage='Usage: prepare-w39-endurance.mjs <absolute-request.json> <absolute-new-campaign-directory> | --verify <absolute-campaign-directory> <plan-sha256>';
 assert.ok(args.length===2&&args[0]!=='--verify'||args.length===3&&args[0]==='--verify',usage);
 const result=args[0]==='--verify'?verifyPreparedEnduranceCampaign(args[1],args[2]):prepareEnduranceCampaign(args[0],args[1]);
 console.log(JSON.stringify(result));
}
