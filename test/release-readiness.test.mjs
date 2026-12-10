import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTapSummary,localReadinessSummary,EXTERNAL_GATES} from '../scripts/release-readiness.mjs';
const tap='# tests 1102\n# pass 1098\n# fail 0\n# cancelled 0\n# skipped 4\n# todo 0\n';
test('local readiness requires complete consistent TAP counters and retains the regression floor',()=>{
 assert.equal(parseTapSummary(tap).pass,1098);
 for(const text of [tap.replace('# pass 1098','# pass 1097'),tap.replace('# fail 0','# fail 1'),tap+'# tests 1\n',tap.replace('# skipped 4','# skipped 5'),tap.replace('# tests 1102','# tests 1101').replace('# pass 1098','# pass 1097')])assert.throws(()=>parseTapSummary(text));
});
test('local gate success never grants release authority or upgrades external gates',()=>{
 const stages=Object.fromEntries(['build','javascript','python','architecture','package','mcp-stdio'].map(n=>[n,{status:'passed'}]));
 const r=localReadinessSummary('fixture',stages);
 assert.equal(r.localGates,'passed');assert.equal(r.releaseReady,false);assert.equal(r.releaseAuthorized,false);assert.equal(r.externalGates.length,EXTERNAL_GATES.length);assert.ok(r.externalGates.every(g=>g.status==='unverified'));
 assert.equal(localReadinessSummary('fixture',{...stages,package:{status:'failed'}}).localGates,'failed');
 assert.equal(localReadinessSummary('fixture',stages,'source changed').localGates,'failed');
});
