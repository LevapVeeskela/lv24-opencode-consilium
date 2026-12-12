/** Single-use journal for a prepared W39 directory. The caller owns execution and cancellation. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,linkSync,lstatSync,openSync,readdirSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {readEndurancePlan,readEvidence,verifyEndurance,verifyNextEnduranceGeneration} from './verify-w39-endurance.mjs';

const maxLogBytes=1024*1024;
const sha256=text=>createHash('sha256').update(text,'utf8').digest('hex');

function syncDirectory(dir){
 if(process.platform==='win32')return;
 const fd=openSync(dir,'r');
 try{fsyncSync(fd);}finally{closeSync(fd);}
}

function createFile(path,data){
 const fd=openSync(path,'wx',0o600);
 try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
}

function publish(path,value){
 const dir=dirname(path),staging=join(dir,`.${basename(path)}-${randomUUID()}.stage`);
 createFile(staging,JSON.stringify(value,null,2)+'\n');
 try{
  linkSync(staging,path);
  syncDirectory(dir);
 }finally{unlinkSync(staging);}
}

export function openEnduranceJournal(campaignDir,pin){
 const {plan}=readEndurancePlan(campaignDir,pin);
 assert.ok(lstatSync(campaignDir).isDirectory(),'Campaign directory must not be a symlink');
 const dir=realpathSync(campaignDir);
 assert.equal(realpathSync(plan.manifest),join(dir,'manifest.json'),'Prepared manifest required');
 const request=readEvidence(join(dir,'request.json'),32768);
 assert.equal(sha256(request),plan.requestSha256,'Prepared request digest mismatch');
 assert.deepEqual(readdirSync(dir).sort(),['manifest.json','plan.json','request.json'],'Campaign already used or directory has unexpected files');
 createFile(join(dir,'campaign.started'),JSON.stringify({schemaVersion:1,planSha256:pin})+'\n');
 syncDirectory(dir);

 const verificationDir=()=>{
  // Receipt and log paths use the spelling supplied to the campaign runner.
  assert.equal(realpathSync(campaignDir),dir,'Campaign directory moved');
  return campaignDir;
 };

 let next=1,active=null,closed=false,poisoned=false;
 const startGeneration=()=>{
  assert.ok(!closed&&!active&&!poisoned&&next<=plan.maxGenerations,'No generation is admissible');
  const index=next,stem='generation-'+String(index).padStart(3,'0');
  // From this point an interrupted or failed reservation is spent.
  poisoned=true;
  const fd=openSync(join(dir,stem+'.log'),'wx',0o600);
  let logBytes=0,writeFailed=false;
  const seal=()=>{
   if(active===seal){active=null;closeSync(fd);}
  };
  active=seal;
  fsyncSync(fd);syncDirectory(dir);
  return {
   generation:index,
   append(text){
    assert.ok(!closed&&active===seal&&!writeFailed,'Generation log is sealed');
    try{
     assert.equal(typeof text,'string');
     const bytes=Buffer.byteLength(text);
     assert.ok(logBytes+bytes<=maxLogBytes,'Generation log exceeds its bound');
     writeFileSync(fd,text);fsyncSync(fd);logBytes+=bytes;
    }catch(error){writeFailed=true;throw error;}
   },
   checkpoint(receipt){
    assert.ok(!closed&&active===seal,'Generation checkpoint already attempted');
    seal();
    assert.ok(!writeFailed,'Generation log write failed');
    assert.equal(receipt.generation,index,'Wrong generation checkpoint');
    verifyNextEnduranceGeneration(verificationDir(),pin,receipt);
    publish(join(dir,stem+'.json'),receipt);
    next++;poisoned=false;
   },
  };
 };
 const finish=(elapsedSeconds,failure=null)=>{
  assert.ok(!closed,'Campaign is closed');
  if(failure===null)assert.ok(!poisoned&&!active,'Campaign has an unresolved generation');
  else assert.ok(typeof failure==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(failure),'Invalid failure code');
  active?.();
  closed=true;
  let receipts;
  const verified=verifyEndurance(verificationDir(),pin,{allowIncomplete:true,collectIdentity:value=>{receipts=value.receipts;}});
  assert.equal(verified.status,'verified-prefix');
  assert.equal(verified.verifiedGenerations,next-1,'Committed prefix changed');
  const minimum=receipts.reduce((total,row)=>total+row.elapsedSeconds,0)-receipts.length*.001;
  assert.ok(Number.isFinite(elapsedSeconds)&&elapsedSeconds>=Math.max(0,minimum)&&elapsedSeconds<=plan.targetSeconds+300,
   'Invalid campaign duration');
  assert.ok(elapsedSeconds>=(verified.telemetry?.generations.at(-1)?.endSeconds??0),'Campaign ended before its last host sample');
  if(failure===null){
   assert.ok(verified.verifiedJobs>0&&elapsedSeconds>=plan.targetSeconds,'Campaign target was not reached');
   assert.deepEqual(readdirSync(dir).filter(name=>/^generation-\d{3}\.log$/.test(name)).sort(),
    receipts.map(({generation})=>'generation-'+String(generation).padStart(3,'0')+'.log'),'Unreceipted generation log');
  }
  const result={schemaVersion:1,head:plan.head,planSha256:pin,status:failure===null?'completed':'failed',failure,elapsedSeconds,
   generations:verified.verifiedGenerations,completedJobs:verified.verifiedJobs,p50Ms:verified.p50Ms,p95Ms:verified.p95Ms,
   rows:receipts,releaseAuthorized:false};
  publish(join(dir,'result.json'),result);
  return result;
 };
 return {startGeneration,finish};
}
