import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {createNativeQualification, LIVE_TASK, nativeCase, nativePrompt, describeNativeAnswer, NATIVE_CASE_IDS, NATIVE_CASES_SHA256, NATIVE_PROSPECTIVE_CASE_IDS, NATIVE_PROSPECTIVE_SHA256, nativeSuiteSha256, parseNativeSmokeArgs} from '../scripts/native-qualification.mjs';

const statusName = 'consilium_managed_status';
const managedName = 'consilium_managed';
const tools = [statusName, managedName].map(name => ({type: 'function', function: {name}}));
const statusCall = call('status-id', statusName, '{}');
const runCall = call('run-id', managedName, JSON.stringify({task: LIVE_TASK, execute: true}));
const status = {
  schemaVersion: 1, status: 'completed', execution: false, advisory: true, network: false,
  leaseState: 'present', configured: true, executionEnabled: true, hostExecutionActive: false,
  expertCount: 1, profileCount: 1,
};
const sessionId = 'c3d1bb41-0094-40a5-986b-1519cbfece2f';
const launchRunId = 'ed3db8e6-1741-4ad0-a46a-76e71cf9ca33';
const receipt = {
  schemaVersion: 1, mode: 'standard-consilium-managed-roles', status: 'completed',
  execution: true, dispatchAttempted: true, serverLaunches: 1, rounds: 1, revisionRounds: 0,
  taskHash: createHash('sha256').update(JSON.stringify(LIVE_TASK)).digest('hex'), answer: '5',
  roles: [{agentId: 'approved', phases: ['expert', 'chair']}],
  receipts: ['expert', 'chair'].map((phase, index) => ({
    phase, profileId: 'approved', agent: index ? 'general' : 'expert-one', status: 'completed',
    sessionId, reused: index === 1, cleanup: 'resident-request-terminal',
  })),
  sessions: [{
    sessionId, launchRunId, execution: true, status: 'completed', ownedProcessExited: true,
    leaseStatus: 'released', evidenceRecorded: true, calls: 2,
  }],
};

function call(id, name, args) {
  return {id, type: 'function', function: {name, arguments: args}};
}
function stream(...choices) {
  return {
    contentType: 'text/event-stream; charset=utf-8',
    body: Buffer.from(choices.map(c => `data: ${JSON.stringify({choices: c})}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n'),
  };
}
function choice(delta, finish_reason = null, index = 0) {
  return {index, delta, finish_reason};
}
function tool(call, tail = [choice({}, 'tool_calls')]) {
  return stream([choice({tool_calls: [{index: 0, ...call}]})], tail);
}
const stop = stream([choice({content: '5'})], [choice({}, 'stop')]);
const userMessage = {role: 'user', content: 'Arithmetic fixture'};
const assistant = (...calls) => ({role: 'assistant', content: null, tool_calls: calls});
const result = (call, content) => ({role: 'tool', tool_call_id: call.id, content: JSON.stringify(content)});
const statusHistory = [userMessage, assistant(statusCall), result(statusCall, status)];
const councilHistory = [...statusHistory, assistant(runCall), result(runCall, receipt)];
const request = messages => ({stream: true, messages, tools});

function harness({response = [tool(statusCall), tool(runCall), stop], release = async () => {},caseId} = {}) {
  const events = [];
  const gate = createNativeQualification({
    profileId: 'approved', expertName: 'expert-one',caseId,
    async infer(v) {events.push(['infer', v.messages]); return response.shift();},
    async releaseRouter() {events.push(['release']); await release();},
    async verifyCouncil(id) {events.push(['verify', id]);},
    async restartRouter() {events.push(['restart']);},
  });
  async function send(messages) {
    return gate.begin().complete(request(messages));
  }
  return {gate, events, send};
}

test('valid status → council → stop preserves bytes, original history and handoff order', async () => {
  const chunked = stream(
    [choice({role: 'assistant', tool_calls: [{index: 0, id: runCall.id, type: 'function', function: {name: managedName, arguments: '{"task":'}}]})],
    [choice({tool_calls: [{index: 0, function: {arguments: JSON.stringify(LIVE_TASK) + ',"execute":true}'}}]})],
    [choice({}, 'tool_calls')], [],
  );
  const statusResponse = tool(statusCall);
  const {gate, events, send} = harness({response: [statusResponse, chunked, stop]});
  assert.equal(await send([userMessage]), statusResponse);
  assert.equal(await send(statusHistory), chunked);
  assert.equal(await send(councilHistory), stop);
  assert.deepEqual(events, [
    ['infer', [userMessage]], ['infer', statusHistory], ['release'],
    ['verify', launchRunId], ['restart'], ['infer', councilHistory],
  ]);
  assert.equal(gate.snapshot().terminalStop, true);
  assert.equal(gate.snapshot().requests, 3);
});

test('explicit opt-in excludes deterministic and multi-tool dry-run flags', async () => {
  const {parseNativeSmokeArgs} = await import('../scripts/native-qualification.mjs');
  const paths = process.platform === 'win32' ? ['C:\\native.exe', 'C:\\council.json', 'C:\\router.json'] : ['/native', '/council.json', '/router.json'];
  const [exe, council, router] = paths;
  assert.deepEqual(parseNativeSmokeArgs([exe, council, '--router-manifest', router, '--autonomous-execute']), {
    exe, manifest: council, routerFile: router, execute: false, multi: false, live: true,
  });
  assert.equal(parseNativeSmokeArgs([exe, council, '--execute']).execute, true);
  assert.equal(parseNativeSmokeArgs([exe, council, '--router-manifest', router, '--multi-tool']).multi, true);
  assert.equal(parseNativeSmokeArgs([exe, council, '--router-manifest', router]).live, false);
  assert.throws(() => parseNativeSmokeArgs([exe, council, '--autonomous-execute']), /Usage/);
  assert.throws(() => parseNativeSmokeArgs([exe, council, '--router-manifest', router, '--multi-tool', '--autonomous-execute']), /Usage/);
});

for (const [label, invalid] of [
  ['malformed arguments', tool(call('run-id', managedName, '{"execute":true,'))],
  ['duplicate argument key', tool(call('run-id', managedName, `{"task":${JSON.stringify(LIVE_TASK)},"execute":false,"execute":true}`))],
  ['dry-run argument', tool(call('run-id', managedName, JSON.stringify({task: LIVE_TASK, execute: false})))],
  ['changed task', tool(call('run-id', managedName, '{"task":"Compute 2 + 4","execute":true}'))],
  ['unknown tool', tool(call('run-id', 'shell', runCall.function.arguments))],
  ['reused emitted ID', tool(call('status-id', managedName, runCall.function.arguments))],
  ['multi-choice finish mismatch', tool(runCall, [choice({}, 'tool_calls', 1)])],
  ['duplicate tool indices', stream([choice({tool_calls: [{index: 0, ...runCall}, {index: 1, ...runCall}]})], [choice({}, 'tool_calls')])],
  ['duplicate tool on one index', stream([choice({tool_calls: [{index: 0, ...runCall}]})], [choice({tool_calls: [{index: 0, ...runCall}]})], [choice({}, 'tool_calls')])],
]) {
  test(`fails closed before releasing an execution response with ${label}`, async () => {
    const {gate, events, send} = harness({response: [tool(statusCall), invalid]});
    await send([userMessage]);
    await assert.rejects(send(statusHistory));
    assert.deepEqual(events.map(([event]) => event), ['infer', 'infer']);
    assert.equal(gate.snapshot().executionForwarded, false);
    assert.ok(gate.snapshot().failure);
  });
}

test('a duplicate, mismatched result in replayed history prevents any new admission', async () => {
  const {events, send} = harness();
  await send([userMessage]);
  await send(statusHistory);
  await assert.rejects(send([...councilHistory, result(runCall, {...receipt, status: 'partial'})]));
  assert.deepEqual(events.map(([event]) => event), ['infer', 'infer', 'release']);
});

test('result correlation and resident phase identity precede router restart', async () => {
  for (const bad of [
    {...councilHistory.at(-1), tool_call_id: 'another-run'},
    result(runCall, {...receipt, taskHash: 'unrelated'}),
    result(runCall, {...receipt, answer: '2 + 3 = 6'}),
    result(runCall, {...receipt, receipts: receipt.receipts.map(r => ({...r, phase: 'expert'}))}),
  ]) {
    const {events, send} = harness();
    await send([userMessage]);
    await send(statusHistory);
    await assert.rejects(send([...councilHistory.slice(0, -1), bad]));
    assert.deepEqual(events.map(([event]) => event), ['infer', 'infer', 'release']);
  }
});

test('unconfirmed router release suppresses the execution bytes', async () => {
  const {gate, send} = harness({release: async () => {throw Error('cleanup unconfirmed');}});
  await send([userMessage]);
  await assert.rejects(send(statusHistory));
  assert.equal(gate.snapshot().executionForwarded, false);
});

test('any further request after terminal stop invalidates qualification before inference', async () => {
  const {gate, events, send} = harness();
  await send([userMessage]);
  await send(statusHistory);
  await send(councilHistory);
  await assert.rejects(send(councilHistory));
  assert.equal(gate.snapshot().failure, 'request-after-stop');
  assert.equal(gate.snapshot().requests, 4);
  assert.equal(events.filter(([event]) => event === 'infer').length, 3);
});

test('concurrent request during router release makes pending execution ineligible', async () => {
  let releaseRouter, startedRelease;
  const waiting = new Promise(resolve => {startedRelease = resolve;});
  const {gate, send} = harness({release: () => {startedRelease(); return new Promise(resolve => {releaseRouter = resolve;});}});
  await send([userMessage]);
  const pending = assert.rejects(send(statusHistory));
  await waiting;
  await assert.rejects(send(statusHistory));
  releaseRouter();
  await pending;
  assert.equal(gate.snapshot().executionForwarded, false);
  assert.equal(gate.snapshot().failure, 'concurrent-request');
});

test('changing a previously correlated status result invalidates the final history', async () => {
  const {events, send} = harness();
  await send([userMessage]);
  await send(statusHistory);
  const altered = [...councilHistory];
  altered[2] = result(statusCall, {...status, leaseState: 'missing'});
  await assert.rejects(send(altered));
  assert.deepEqual(events.map(([event]) => event), ['infer', 'infer', 'release']);
});

test('rejects altered user conversation and mixed legacy function calls before handoff', async () => {
  const invalidCall = stream([choice({
    tool_calls: [{index: 0, ...runCall}], function_call: {name: 'shell', arguments: '{}'},
  })], [choice({}, 'tool_calls')]);
  const altered = [{role: 'user', content: 'Different conversation'}, ...statusHistory.slice(1)];
  for (const [history, response] of [[altered, tool(runCall)], [statusHistory, invalidCall]]) {
    const {events, send} = harness({response: [tool(statusCall), response]});
    await send([userMessage]);
    await assert.rejects(send(history));
    assert.equal(events.some(([event]) => event === 'release'), false);
  }
});

test('only the correct final answer with a stop qualifies', async () => {
  for (const invalid of [stream([choice({content: '4'})], [choice({}, 'stop')]), tool(runCall)]) {
    const {gate, send} = harness({response: [tool(statusCall), tool(runCall), invalid]});
    await send([userMessage]);
    await send(statusHistory);
    await assert.rejects(send(councilHistory));
    assert.equal(gate.snapshot().terminalStop, false);
  }
});

test('provider JSON cannot hide an alternative tool call behind a repeated key', async () => {
  const invalid = tool(runCall);
  invalid.body = Buffer.from(invalid.body.toString().replace('"tool_calls":[', '"tool_calls":[],"tool_call\\u0073":['));
  const {gate, events, send} = harness({response: [tool(statusCall), invalid]});
  await send([userMessage]);
  await assert.rejects(send(statusHistory));
  assert.equal(gate.snapshot().failureDetail, 'duplicate-json-key');
  assert.equal(gate.snapshot().executionForwarded, false);
  assert.equal(events.some(([event]) => event === 'release'), false);
});

test('failed council answer exposes bounded field checks without the answer or task', async () => {
  const {gate, send} = harness();
  await send([userMessage]);
  await send(statusHistory);
  const extraText = 'private-label: 2 + 3 = 5';
  await assert.rejects(send([...councilHistory.slice(0, -1), result(runCall, {...receipt, answer: extraText})]));
  const state = gate.snapshot();
  assert.equal(state.failureDetail, 'invalid-council-result');
  assert.equal(state.councilChecks.answerText, true);
  assert.equal(state.councilChecks.answerCorrect, false);
  assert.equal(state.councilChecks.answerIncludesExpectedNumber, true);
  assert.equal(state.councilChecks.expertPhase, true);
  assert.equal(state.councilChecks.chairPhase, true);
  assert.equal(state.councilChecks.sessionCount, true);
  assert.equal(JSON.stringify(state).includes(extraText), false);
  assert.equal(JSON.stringify(state).includes(LIVE_TASK), false);
});

test('tool delta diagnostics distinguish a missing index from a malformed function', async () => {
  for (const [invalid, detail] of [
    [{...statusCall}, 'tool-delta-index-missing'],
    [{...statusCall, index: 0, function: []}, 'tool-delta-function-shape'],
  ]) {
    const {gate, send} = harness({response: [stream([choice({tool_calls: [invalid]})], [choice({}, 'tool_calls')])]});
    await assert.rejects(send([userMessage]));
    assert.equal(gate.snapshot().failureDetail, detail);
  }
});

test('rejects correct equation followed by unexpected report prose', async () => {
  const {gate, send} = harness();
  await send([userMessage]);
  await send(statusHistory);
  const structured = {...receipt, answer: '2 + 3 = 5.\n\n**Summary**\nA plain arithmetic calculation.'};
  await assert.rejects(send([...councilHistory.slice(0, -1), result(runCall, structured)]));
  assert.equal(gate.snapshot().terminalStop, false);
});

test('does not accept an unrelated 5 in chair prose or a nonnumeric final reply', async () => {
  for (const answer of ['2 + 3 = 6.\n2 + 3 = 5.', 'A report mentions 5.', '2 + 3 = 5; or perhaps 6.']) {
    const {events, send} = harness();
    await send([userMessage]);
    await send(statusHistory);
    await assert.rejects(send([...councilHistory.slice(0, -1), result(runCall, {...receipt, answer})]));
    assert.equal(events.some(([event]) => event === 'restart'), false);
  }
  const response = [tool(statusCall), tool(runCall), stream([choice({content: 'The answer is 5.'})], [choice({}, 'stop')])];
  const {gate, send} = harness({response});
  await send([userMessage]);
  await send(statusHistory);
  await assert.rejects(send(councilHistory));
  assert.equal(gate.snapshot().terminalStop, false);
});

test('provider non-200 or oversized reply cannot authorize handoff',async()=>{
 for(const bad of [{...tool(runCall),status:429},{...tool(runCall),body:Buffer.alloc(2*1024*1024+1)}]){
  const {gate,events,send}=harness({response:[tool(statusCall),bad]});
  await send([userMessage]);await assert.rejects(send(statusHistory));
  assert.equal(gate.snapshot().executionForwarded,false);assert.equal(events.some(([e])=>e==='release'),false);
 }
});
test('legacy function history cannot be inserted around an otherwise valid receipt',async()=>{
 const {gate,events,send}=harness();await send([userMessage]);
 await assert.rejects(send([...statusHistory,{role:'function',name:'shell',content:'synthetic'}]));
 assert.equal(gate.snapshot().executionForwarded,false);assert.equal(events.some(([e])=>e==='release'),false);
});

test('preregistered cases are explicit live-only CLI choices and preserve the legacy default',()=>{
 const [exe,council,router]=process.platform==='win32'?['C:\\native.exe','C:\\council.json','C:\\router.json']:['/native','/council.json','/router.json'];
 const flags=[exe,council,'--router-manifest',router,'--autonomous-execute'];
 assert.equal(nativeCase().task,LIVE_TASK);
 assert.equal(new Set(NATIVE_CASE_IDS.map(id=>nativeCase(id).taskHash)).size,4);
 assert.match(NATIVE_CASES_SHA256,/^[a-f0-9]{64}$/);
 for(const id of [...NATIVE_CASE_IDS,...NATIVE_PROSPECTIVE_CASE_IDS]){
  assert.equal(parseNativeSmokeArgs([...flags,'--case',id]).caseId,id);
  assert.ok(nativePrompt(id).includes(JSON.stringify(nativeCase(id).task)));
 }
 assert.throws(()=>parseNativeSmokeArgs([...flags,'--case','constructor']),/Unknown preregistered/);
 assert.throws(()=>parseNativeSmokeArgs([exe,council,'--execute','--case','record-selection-v1']),/Usage/);
 assert.throws(()=>parseNativeSmokeArgs([exe,council,'--router-manifest',router,'--case','record-selection-v1']),/Usage/);
 assert.throws(()=>nativeCase('unregistered'));
});
for(const caseId of [...NATIVE_CASE_IDS.slice(1),...NATIVE_PROSPECTIVE_CASE_IDS]){
 test('preregistered native case '+caseId+' binds task, receipt and exact final answer',async()=>{
  const spec=nativeCase(caseId),taskCall=call('run-id',managedName,JSON.stringify({task:spec.task,execute:true}));
  const correct={...receipt,taskHash:spec.taskHash,answer:spec.answer};
  const finish=value=>stream([choice({content:value})],[choice({},'stop')]);
  const history=value=>[...statusHistory,assistant(taskCall),result(taskCall,value)];
  const ok=harness({caseId,response:[tool(statusCall),tool(taskCall),finish(spec.answer)]});
  await ok.send([userMessage]);await ok.send(statusHistory);await ok.send(history(correct));
  assert.equal(ok.gate.snapshot().terminalStop,true);
  assert.equal(ok.gate.snapshot().taskHash,spec.taskHash);
  assert.equal(ok.gate.snapshot().caseSuiteSha256,nativeSuiteSha256(caseId));
  for(const bad of [{...correct,taskHash:receipt.taskHash},{...correct,answer:'incorrect'},{...correct,answer:spec.answer+' explanation'}]){
   const x=harness({caseId,response:[tool(statusCall),tool(taskCall),finish(spec.answer)]});
   await x.send([userMessage]);await x.send(statusHistory);await assert.rejects(x.send(history(bad)));
   assert.equal(x.events.some(([e])=>e==='restart'),false);
  }
  const wrong=harness({caseId,response:[tool(statusCall),tool(runCall),finish(spec.answer)]});
  await wrong.send([userMessage]);await assert.rejects(wrong.send(statusHistory));
  assert.equal(wrong.events.some(([e])=>e==='release'),false);
  const final=harness({caseId,response:[tool(statusCall),tool(taskCall),finish(spec.answer+' explanation')]});
  await final.send([userMessage]);await final.send(statusHistory);await assert.rejects(final.send(history(correct)));
  assert.equal(final.gate.snapshot().terminalStop,false);
 });
}

test('answer diagnostics are bounded categories, never broaden acceptance or authorize readmission',async()=>{
 const caseId='dependency-order-v1',spec=nativeCase(caseId);
 const taskCall=call('run-id',managedName,JSON.stringify({task:spec.task,execute:true}));
 const valid={...receipt,taskHash:spec.taskHash,answer:spec.answer};
 for(const [answer,category] of [['A, C, B','whitespace-only'],['a,c,b','case-only'],['**A,C,B**','markdown-wrapper'],['A,B,C','wrong-task-order'],['A,C,C','wrong-task-set'],['private synthetic unexpected answer','other'],['   ','empty'],[undefined,'missing']]){
  const x=harness({caseId,response:[tool(statusCall),tool(taskCall)]});
  await x.send([userMessage]);await x.send(statusHistory);
  await assert.rejects(x.send([...statusHistory,assistant(taskCall),result(taskCall,{...valid,answer})]));
  const state=x.gate.snapshot();
  assert.equal(state.councilAnswerDiagnostic,category);
  assert.equal(state.councilCorrelated,false);assert.equal(state.terminalStop,false);
  assert.equal(state.councilLaunchId,undefined);
  assert.equal(state.observedCouncilLaunchId,category==='missing'?undefined:launchRunId);
  assert.equal(x.events.some(([e])=>e==='verify'||e==='restart'),false);
  assert.equal(JSON.stringify(state).includes('private synthetic unexpected answer'),false);
 }
 const x=harness({caseId,response:[tool(statusCall),tool(taskCall)]});
 await x.send([userMessage]);await x.send(statusHistory);
 await assert.rejects(x.send([...statusHistory,assistant(taskCall),result(taskCall,{...valid,taskHash:receipt.taskHash,answer:'wrong'})]));
 assert.equal(x.gate.snapshot().observedCouncilLaunchId,undefined);
 assert.equal(describeNativeAnswer('**5**','arithmetic-legacy'),'legacy-accepted');
 assert.equal(describeNativeAnswer('**5**','arithmetic-legacy','final'),'markdown-wrapper');
 const finish=stream([choice({content:'A, C, B'})],[choice({},'stop')]);
 const final=harness({caseId,response:[tool(statusCall),tool(taskCall),finish]});
 await final.send([userMessage]);await final.send(statusHistory);
 await assert.rejects(final.send([...statusHistory,assistant(taskCall),result(taskCall,valid)]));
 assert.equal(final.gate.snapshot().finalAnswerDiagnostic,'whitespace-only');
 assert.equal(final.gate.snapshot().terminalStop,false);
});

test('the prospective suite has its own identity without changing frozen historical cases',()=>{
 assert.notEqual(NATIVE_PROSPECTIVE_SHA256,NATIVE_CASES_SHA256);
 assert.equal(new Set([...NATIVE_CASE_IDS,...NATIVE_PROSPECTIVE_CASE_IDS]).size,7);
});
