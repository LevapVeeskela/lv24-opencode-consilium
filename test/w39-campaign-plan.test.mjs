import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {parseCampaignRequest} from '../scripts/prepare-w39-endurance.mjs';

const request={
 schemaVersion:1,stage:'smoke',manifest:join(tmpdir(),'example-manifest.json'),targetSeconds:60,maxGenerations:1,
 limits:{pollIntervalMs:5000,minRamFreeMiB:4096,minVramFreeMiB:1024,maxGpuTempC:80,maxHostCpuPercent:90},
};

test('W39 request fixes the stage, duration, generation bound and all telemetry limits',()=>{
 assert.deepEqual(parseCampaignRequest(request),request);
 const load={...request,stage:'load',targetSeconds:300,maxGenerations:4};
 assert.deepEqual(parseCampaignRequest(load),load);
 assert.throws(()=>parseCampaignRequest({...request,maxGenerations:4}),/Smoke is one generation/);
 assert.throws(()=>parseCampaignRequest({...request,targetSeconds:301}),/Invalid campaign envelope/);
 assert.throws(()=>parseCampaignRequest({...request,manifest:'manifest.json'}),/Absolute manifest/);
});

test('W39 precommit rejects unspecified limits and an execution flag in the request',()=>{
 assert.throws(()=>parseCampaignRequest({...request,execute:true}),/Invalid W39 campaign request/);
 const {maxGpuTempC,...partial}=request.limits;
 assert.throws(()=>parseCampaignRequest({...request,limits:partial}),/Explicit telemetry limits required/);
 assert.throws(()=>parseCampaignRequest({...request,limits:{...request.limits,maxGpuTempC:maxGpuTempC+100}}),/Invalid telemetry limits/);
});
