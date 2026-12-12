import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTapSummary,parsePythonSummary,localReadinessSummary,EXTERNAL_GATES,expectedPlatformSkips} from '../scripts/release-readiness.mjs';
const tapFor=(platform='win32',tests=1102)=>{
 const rows=expectedPlatformSkips(platform);
 return rows.map(([name,reason],i)=>'ok '+(i+1)+' - '+name+' # SKIP'+(reason?' '+reason:'')).join('\n')+
 '\n# tests '+tests+'\n# pass '+(tests-rows.length)+'\n# fail 0\n# cancelled 0\n# skipped '+rows.length+'\n# todo 0\n';
};
const tap=tapFor();
test('local readiness requires complete consistent TAP counters and retains the regression floor',()=>{
 assert.equal(parseTapSummary(tap,'win32').pass,1098);
 for(const text of [tap.replace('# pass 1098','# pass 1097'),tap.replace('# fail 0','# fail 1'),tap+'# tests 1\n',tap.replace('# skipped 4','# skipped 5'),tap.replace('# tests 1102','# tests 1101').replace('# pass 1098','# pass 1097')])assert.throws(()=>parseTapSummary(text,'win32'));
});
test('local readiness requires the exact platform-specific skip identities and reasons',()=>{
 for(const platform of ['win32','linux','darwin']){
  const text=tapFor(platform),expected=platform==='win32'?4:8;
  assert.equal(parseTapSummary(text,platform).skipped,expected);
  const name=expectedPlatformSkips(platform)[0][0];
  assert.throws(()=>parseTapSummary(text.replace(name,'arbitrary security test'),platform),/platform skip/);
  assert.throws(()=>parseTapSummary(text.replace(name+' # SKIP',name+' # SKIP unexpected'),platform),/platform skip/);
  assert.throws(()=>parseTapSummary(text,platform==='win32'?'linux':'win32'));
 }
 assert.throws(()=>parseTapSummary(tap,'unknown'));
});
test('local gate success never grants release authority or upgrades external gates',()=>{
 const stages=Object.fromEntries(['build','javascript','python','architecture','package','mcp-stdio'].map(n=>[n,{status:'passed'}]));
 const r=localReadinessSummary('fixture',stages);
 assert.equal(r.localGates,'passed');assert.equal(r.releaseReady,false);assert.equal(r.releaseAuthorized,false);assert.equal(r.externalGates.length,EXTERNAL_GATES.length);assert.ok(r.externalGates.every(g=>g.status==='unverified'));
 assert.equal(localReadinessSummary('fixture',{...stages,package:{status:'failed'}}).localGates,'failed');
 assert.equal(localReadinessSummary('fixture',stages,'source changed').localGates,'failed');
});

test('Python gate checks actual named outcomes and the exact POSIX-only skip allowance',()=>{
 const name='test_windows_shim_preserves_cmd_metacharacters',prefix='test_cli.MainTests.';
 const base=Array.from({length:15},(_,i)=>'test_'+i+' ('+prefix+'test_'+i+') ... ok').join('\n')+'\n';
 const last=name+' ('+prefix+name+') ... ';
 const result=(row,skip)=>base+row+'\n\n----------------------------------------------------------------------\nRan 16 tests in 0.1s\n\nOK'+(skip?' (skipped=1)':'')+'\n';
 const win=result(last+'ok',false),linux=result(last+"skipped 'Windows .cmd shims only'",true);
 assert.deepEqual(parsePythonSummary(win,'win32'),{tests:16,pass:16,failures:0,skipped:0});
 assert.deepEqual(parsePythonSummary(linux,'linux'),{tests:16,pass:15,failures:0,skipped:1});
 assert.deepEqual(parsePythonSummary(linux,'darwin'),{tests:16,pass:15,failures:0,skipped:1});
 const toPython39=text=>text.replace(/\(test_cli\.MainTests\.\w+\)/g,'(test_cli.MainTests)');
 assert.deepEqual(parsePythonSummary(toPython39(win),'win32'),{tests:16,pass:16,failures:0,skipped:0});
 const legacyLinux=toPython39(linux);
 assert.deepEqual(parsePythonSummary(legacyLinux,'linux'),{tests:16,pass:15,failures:0,skipped:1});
 assert.throws(()=>parsePythonSummary(legacyLinux.replace('test_1 (','test_0 ('),'linux'),/Duplicate unittest identity/);
 assert.throws(()=>parsePythonSummary(legacyLinux.replace(name,name+'_other'),'linux'),/platform skip/);
 assert.throws(()=>parsePythonSummary(linux.replace('test_1 (','test_other ('),'linux'),/Mismatched qualified unittest identity/);
 for(const bad of [linux.replaceAll(name,'test_safety'),linux.replace('Windows .cmd shims only','missing Node.js'),linux.replace('skipped=1','skipped=2'),linux.replace('test_1 ('+prefix+'test_1)','test_0 ('+prefix+'test_0)')])assert.throws(()=>parsePythonSummary(bad,'linux'));
 assert.throws(()=>parsePythonSummary(linux,'win32'));assert.throws(()=>parsePythonSummary(win,'linux'));
 const compact='................\n----------------------------------------------------------------------\nRan 16 tests in 0.1s\n\nOK\n';
 assert.throws(()=>parsePythonSummary(compact,'win32'));
 assert.deepEqual(parsePythonSummary(compact,'win32',true),{tests:16,failures:0});
 assert.throws(()=>parsePythonSummary(compact,'linux',true));
});
