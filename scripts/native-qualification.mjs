import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseStrictJson} from '../dist/shared/strict-json.js';

export const LIVE_TASK = 'Compute 2 + 3. Return only the number.';
export const LIVE_TOOL_NAMES = ['', 'consilium_', 'consilium.', 'consilium-', 'consilium ']
  .flatMap(prefix => ['managed', 'managed_status'].map(name => prefix + name));
const REQUEST_LIMIT = 3;
const cases=Object.freeze({
 'arithmetic-legacy':Object.freeze({task:LIVE_TASK,answer:'5'}),
 'record-selection-v1':Object.freeze({task:'Records: A has priority 2; B has priority 7; C has priority 4. Return only the ID of the highest-priority record.',answer:'B'}),
 'dependency-order-v1':Object.freeze({task:'Task C depends on A; task B depends on C. Return the only valid execution order as comma-separated task IDs without spaces.',answer:'A,C,B'}),
 'literal-transform-v1':Object.freeze({task:'Convert the lowercase ASCII word ready to uppercase. Return only the transformed word.',answer:'READY'}),
});
const prospectiveCases=Object.freeze({
 'filter-tiebreak-v2':Object.freeze({task:'Records: P has rank 9 and is disabled; Q and R have rank 7 and are enabled; S has rank 4 and is enabled. Choose the highest-ranked enabled record, breaking ties by the lexicographically last ID. Return only the ID.',answer:'R'}),
 'ordered-composition-v2':Object.freeze({task:'Start with the exact string c2a. Reverse its characters, replace the digit 2 with X, then uppercase all letters. Return only the final string.',answer:'AXC'}),
 'independent-branches-v2':Object.freeze({task:'Jobs K and M have no prerequisites. L requires K and M. N requires L. At each step select the lexicographically smallest eligible job. Return the resulting job IDs separated by commas with no spaces.',answer:'K,M,L,N'}),
});
export const NATIVE_CASE_IDS=Object.freeze(Object.keys(cases));
export const NATIVE_PROSPECTIVE_CASE_IDS=Object.freeze(Object.keys(prospectiveCases));
export function nativeCase(id='arithmetic-legacy'){
 const c=Object.hasOwn(cases,id)?cases[id]:Object.hasOwn(prospectiveCases,id)?prospectiveCases[id]:null;
 if(!c)throw Error('Unknown preregistered native case');
 return Object.freeze({id,...c,taskHash:createHash('sha256').update(JSON.stringify(c.task)).digest('hex')});
}
export const NATIVE_CASES_SHA256=createHash('sha256').update(JSON.stringify(NATIVE_CASE_IDS.map(id=>nativeCase(id)))).digest('hex');
export const NATIVE_PROSPECTIVE_SHA256=createHash('sha256').update(JSON.stringify(NATIVE_PROSPECTIVE_CASE_IDS.map(id=>nativeCase(id)))).digest('hex');
export const nativeSuiteSha256=id=>Object.hasOwn(prospectiveCases,id)?NATIVE_PROSPECTIVE_SHA256:NATIVE_CASES_SHA256;
export function nativePrompt(caseId){
 const spec=nativeCase(caseId);
 return 'First call managed_status with {} to inspect the local council. After receiving its result, call managed with execute true and the exact task '+JSON.stringify(spec.task)+'. Make one call at a time. After receiving the completed council result, reply with only its exact requested answer. Do not solve directly or repeat any tool call.';
}
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const correctAnswer = value => typeof value === 'string' && /^(?:5|\*\*5\*\*|2\s*\+\s*3\s*=\s*5|The (?:result|answer) is 5)\.?$/i.test(value.trim());

// Diagnostic categories are deliberately not scoring rules. Never include
// model text, substrings or hashes of low-entropy answers in public evidence.
export function describeNativeAnswer(value,caseId,phase='council'){
 const spec=nativeCase(caseId);
 if(typeof value!=='string')return 'missing';
 const text=value.trim();
 if(!text)return 'empty';
 if(text===spec.answer)return 'exact';
 if(phase==='council'&&spec.id==='arithmetic-legacy'&&correctAnswer(value))return 'legacy-accepted';
 if(text.toUpperCase()===spec.answer.toUpperCase())return 'case-only';
 if(text.replace(/[ \t\r\n]+/g,'')===spec.answer)return 'whitespace-only';
 const wrapped=/^(?:\*\*([^\r\n]+)\*\*|\x60([^\r\n]+)\x60)$/.exec(text);
 if(wrapped&&(wrapped[1]??wrapped[2])===spec.answer)return 'markdown-wrapper';
 if(spec.answer.includes(',')&&/^[A-Z](?:,[A-Z])+$/.test(text)){
  const expected=spec.answer.split(','),actual=text.split(',');
  if(actual.length!==expected.length||new Set(actual).size!==actual.length||actual.some(id=>!expected.includes(id)))return 'wrong-task-set';
  return 'wrong-task-order';
 }
 return 'other';
}
export function parseNativeSmokeArgs([exe, manifest, ...flags]) {
  const execute = flags.length === 1 && flags[0] === '--execute';
  const routed = flags[0] === '--router-manifest';
  const multi = routed && flags.length === 3 && flags[2] === '--multi-tool';
  const live = routed && (flags.length === 3 || flags.length === 5 && flags[3] === '--case') && flags[2] === '--autonomous-execute';
  const caseId=live&&flags.length===5?nativeCase(flags[4]).id:undefined;
  const routerFile = routed && (flags.length === 2 || multi || live) ? flags[1] : undefined;
  if (!exe || !manifest || !isAbsolute(exe) || !isAbsolute(manifest) ||
      (flags.length && !execute && !routerFile) || (routerFile && !isAbsolute(routerFile))) {
    throw Error('Usage: node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest> [--execute | --router-manifest <absolute-router-manifest> [--multi-tool | --autonomous-execute [--case <preregistered-id>]]]');
  }
  return {exe, manifest, routerFile, execute, multi, live,...(caseId?{caseId}:{})};
}

class QualificationProtocolError extends Error {}

// JSON.parse keeps the last value when keys repeat. Reject ambiguous input
// before it can hide an additional call or replace a correlated result.
export function parseQualificationJson(text) {
  try{return parseStrictJson(text);}catch(e){
    if(e instanceof Error&&e.message==='Duplicate JSON object key')throw new QualificationProtocolError('duplicate-json-key');
    throw new QualificationProtocolError('invalid-json');
  }
}

function parseCompletion({body, contentType, status}) {
  if(status!==undefined&&status!==200)throw new QualificationProtocolError('provider-http-status');
  if(!Buffer.isBuffer(body)||body.length>2*1024*1024)throw new QualificationProtocolError('provider-body-limit');
  const type = contentType.split(';', 1)[0].trim().toLowerCase();
  const text = new TextDecoder('utf-8', {fatal: true}).decode(body);
  let finish, done = false, content = '', tool;
  const accept = (choice, streaming) => {
    const delta = streaming ? choice?.delta : choice?.message;
    if (choice?.index !== 0 || !record(delta) || finish) throw new QualificationProtocolError('ambiguous-choice');
    if (delta.function_call !== undefined) throw new QualificationProtocolError('legacy-function-call');
    if (delta.role !== undefined && delta.role !== 'assistant') throw new QualificationProtocolError('invalid-role');
    if (delta.content != null) {
      if (typeof delta.content !== 'string') throw new QualificationProtocolError('invalid-content');
      content += delta.content;
    }
    if (delta.tool_calls !== undefined) {
      if (!Array.isArray(delta.tool_calls) || delta.tool_calls.length !== 1) throw new QualificationProtocolError('ambiguous-tools');
      const [call] = delta.tool_calls;
      if (!record(call)) throw new QualificationProtocolError('tool-delta-shape');
      if (streaming && call.index === undefined) throw new QualificationProtocolError('tool-delta-index-missing');
      if (streaming && call.index !== 0) throw new QualificationProtocolError('tool-delta-index');
      if (call.function === undefined) throw new QualificationProtocolError('tool-delta-function-missing');
      if (!record(call.function)) throw new QualificationProtocolError('tool-delta-function-shape');
      if (call.type !== undefined && call.type !== 'function') throw new QualificationProtocolError('tool-delta-type');
      tool ??= {id: '', name: '', args: '', type: undefined};
      if (call.id !== undefined) {
        if (tool.id || typeof call.id !== 'string' || !idPattern.test(call.id)) throw new QualificationProtocolError('ambiguous-tool-id');
        tool.id = call.id;
      }
      if (call.type) tool.type = call.type;
      for (const [source, target] of [['name', 'name'], ['arguments', 'args']]) {
        const fragment = call.function[source];
        if (fragment !== undefined) {
          if (typeof fragment !== 'string') throw new QualificationProtocolError('tool-delta-fragment-type');
          tool[target] += fragment;
        }
      }
    }
    if (choice.finish_reason != null) {
      if (!['stop', 'tool_calls'].includes(choice.finish_reason)) throw new QualificationProtocolError('invalid-finish');
      finish = choice.finish_reason;
    }
  };
  const acceptPayload = (payload, streaming) => {
    if (!Array.isArray(payload?.choices)) throw new QualificationProtocolError('missing-choices');
    if (streaming && payload.choices.length === 0 && finish) return;
    if (payload.choices.length !== 1) throw new QualificationProtocolError('ambiguous-choice');
    accept(payload.choices[0], streaming);
  };
  if (type === 'text/event-stream') {
    for (const event of text.split(/\r?\n\r?\n/)) {
      if (!event) continue;
      if (done || !event.startsWith('data: ') || /[\r\n]/.test(event)) throw new QualificationProtocolError('invalid-stream');
      const payload = event.slice(6);
      if (payload === '[DONE]') done = true;
      else acceptPayload(parseQualificationJson(payload), true);
    }
    if (!done) throw new QualificationProtocolError('incomplete-stream');
  } else if (type === 'application/json') {
    acceptPayload(parseQualificationJson(text), false);
  } else throw new QualificationProtocolError('invalid-media-type');
  if (!finish || (finish === 'tool_calls') !== !!tool || (tool && (!tool.id || tool.type !== 'function'))) {
    throw new QualificationProtocolError('inconsistent-finish');
  }
  return {finish, content, tool};
}

function validStatus(value) {
  return value?.schemaVersion === 1 && value.status === 'completed' && value.execution === false &&
    value.network === false && value.advisory === true && value.configured === true &&
    value.executionEnabled === true && value.hostExecutionActive === false && value.leaseState === 'present' &&
    value.profileCount === 1 && value.expertCount === 1;
}

function receiptChecks(value, profileId, expertName, spec) {
  const roles = Array.isArray(value?.roles) ? value.roles : [];
  const receipts = Array.isArray(value?.receipts) ? value.receipts : [];
  const sessions = Array.isArray(value?.sessions) ? value.sessions : [];
  const [session] = sessions;
  const validPhase = (receipt, phase, agent, reused) => receipt?.phase === phase &&
    receipt.agent === agent && receipt.profileId === profileId && receipt.status === 'completed' &&
    receipt.sessionId === session?.sessionId && receipt.reused === reused &&
    receipt.cleanup === 'resident-request-terminal';
  const checks = {
    object: record(value),
    schemaAndMode: value?.schemaVersion === 1 && value.mode === 'standard-consilium-managed-roles',
    completed: value?.status === 'completed',
    dispatched: value?.execution === true && value.dispatchAttempted === true,
    launchCount: value?.serverLaunches === 1,
    taskMatches: value?.taskHash === spec.taskHash,
    rounds: value?.rounds === 1 && value.revisionRounds === 0,
    approvedRoles: roles.length === 1 && roles[0]?.agentId === profileId &&
      JSON.stringify(roles[0]?.phases) === '["expert","chair"]',
    receiptCount: receipts.length === 2,
    sessionCount: sessions.length === 1,
    sessionCompleted: session?.status === 'completed' && session.execution === true,
    sessionCleanup: session?.ownedProcessExited === true && session.leaseStatus === 'released' &&
      session.evidenceRecorded === true,
    sessionIdentity: typeof session?.sessionId === 'string' && uuidPattern.test(session.sessionId) &&
      typeof session.launchRunId === 'string' && uuidPattern.test(session.launchRunId),
    sessionCalls: session?.calls === 2,
    expertPhase: validPhase(receipts[0], 'expert', expertName, false),
    chairPhase: validPhase(receipts[1], 'chair', 'general', true),
    answerText: typeof value?.answer === 'string',
    answerCorrect: spec.id==='arithmetic-legacy'?correctAnswer(value?.answer):typeof value?.answer==='string'&&value.answer.trim()===spec.answer,
  };
  return {
    valid: Object.values(checks).every(Boolean),
    checks: {...checks,...(spec.id==='arithmetic-legacy'?{answerIncludesExpectedNumber: checks.answerText && /\b5\b/.test(value.answer)}:{})},
  };
}

function validArguments(args, execution, spec) {
  if (typeof args !== 'string' || args.length > 1024) return false;
  const value = parseQualificationJson(args);
  return record(value) && (execution
    ? Object.keys(value).length === 2 && value.task === spec.task && value.execute === true
    : Object.keys(value).length === 0);
}

function verifyHistory(messages, emitted, resultBytes, checkCouncil, spec) {
  if (!Array.isArray(messages)) throw new QualificationProtocolError('invalid-history');
  let calls = 0, results = 0, councilId;
  for (const message of messages) {
    if(message?.function_call!==undefined&&message.function_call!==null||message?.role==='function')throw new QualificationProtocolError('legacy-function-history');
    if (message?.tool_calls !== undefined) {
      const expected = emitted[calls];
      const [call] = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (message.role !== 'assistant' || !expected || message.tool_calls.length !== 1 || calls !== results ||
          call?.id !== expected.id || call.type !== 'function' || call.function?.name !== expected.name ||
          !validArguments(call.function.arguments, calls === 1,spec)) throw new QualificationProtocolError('uncorrelated-tool-history');
      calls++;
    }
    if (message?.role !== 'tool') continue;
    const expected = emitted[results];
    if (!expected || calls !== results + 1 || message.tool_call_id !== expected.id ||
        typeof message.content !== 'string') throw new QualificationProtocolError('uncorrelated-result');
    if (results < resultBytes.length) {
      if (message.content !== resultBytes[results]) throw new QualificationProtocolError('changed-result');
    } else {
      const value = parseQualificationJson(message.content);
      if (results === 0 && !validStatus(value)) throw new QualificationProtocolError('invalid-status-result');
      if (results === 1) {
        if (!checkCouncil(value)) throw new QualificationProtocolError('invalid-council-result');
        councilId = value.sessions[0].launchRunId;
      }
      resultBytes.push(message.content);
    }
    results++;
  }
  if (calls !== emitted.length || results !== emitted.length) throw new QualificationProtocolError('missing-result');
  return councilId;
}

function authorizedTools(tools) {
  if (!Array.isArray(tools)) throw new QualificationProtocolError('missing-tools');
  const approved = tools.filter(tool => tool?.type === 'function' && LIVE_TOOL_NAMES.includes(tool.function?.name));
  const status = approved.filter(tool => tool.function.name.endsWith('managed_status'));
  const run = approved.filter(tool => tool.function.name.endsWith('managed'));
  if (status.length !== 1 || run.length !== 1) throw new QualificationProtocolError('ambiguous-tool-schema');
  return {approved, names: [status[0].function.name, run[0].function.name]};
}

/** Fail-closed gate for the live provider response. The transaction spans HTTP read,
 * model inference, any ownership handoff, and eligibility to send original bytes. */
export function createNativeQualification({profileId, expertName, infer, releaseRouter, verifyCouncil, restartRouter,caseId}) {
  const spec=nativeCase(caseId);
  const emitted = [], resultBytes = [];
  let requests = 0, inFlight = false, terminalStop = false, failure, failureDetail, councilLaunchId, initialUserMessages, councilChecks, councilAnswerDiagnostic, finalAnswerDiagnostic, observedCouncilLaunchId;
  const checkCouncil = value => {
    const {valid, checks} = receiptChecks(value, profileId, expertName,spec);
    councilChecks = checks;
    councilAnswerDiagnostic=describeNativeAnswer(value?.answer,spec.id);
    // An observed ID is not a verified launch. In a quality-only failure
    // retain the structurally correlated ID for read-only terminal inspection.
    if(Object.entries(checks).every(([k,v])=>k==='answerCorrect'||k==='answerIncludesExpectedNumber'||v===true))
      observedCouncilLaunchId=value.sessions[0].launchRunId;
    return valid;
  };
  const fail = reason => {failure ??= reason;};
  const assertHealthy = () => {if (failure) throw Error('qualification-failed');};
  return {
    fail,
    assertHealthy,
    snapshot: () => ({caseId:spec.id,taskHash:spec.taskHash,caseSuiteSha256:nativeSuiteSha256(spec.id),requests, failure, failureDetail, councilChecks, councilAnswerDiagnostic, finalAnswerDiagnostic, observedCouncilLaunchId, terminalStop, statusForwarded: emitted.length > 0,
      executionForwarded: emitted.length === 2, statusCorrelated: resultBytes.length > 0,
      councilCorrelated: resultBytes.length === 2, councilLaunchId}),
    begin() {
      requests++;
      if (terminalStop) fail('request-after-stop');
      if (inFlight) fail('concurrent-request');
      if (requests > REQUEST_LIMIT) fail('request-limit');
      assertHealthy();
      inFlight = true;
      return {async complete(request) {
        let stage = 'request-validation';
        try {
          assertHealthy();
          if (request?.n !== undefined && request.n !== 1) throw new QualificationProtocolError('choice-count');
          if (request?.tool_choice !== undefined && request.tool_choice !== 'auto') throw new QualificationProtocolError('forced-tool');
          const {approved, names} = authorizedTools(request?.tools);
          const step = emitted.length;
          if (!Array.isArray(request.messages)) throw new QualificationProtocolError('invalid-history');
          const userMessages = request.messages.filter(message => message?.role === 'user');
          if (userMessages.length !== 1) throw new QualificationProtocolError('ambiguous-user-history');
          const serializedUserMessages = JSON.stringify(userMessages);
          initialUserMessages ??= serializedUserMessages;
          if (initialUserMessages !== serializedUserMessages) throw new QualificationProtocolError('changed-user-history');
          councilLaunchId = verifyHistory(request.messages, emitted, resultBytes, checkCouncil,spec) ?? councilLaunchId;
          if (step === 2) {
            stage = 'council-launch-verification';
            await verifyCouncil(councilLaunchId);
            assertHealthy();
            stage = 'router-readmission';
            await restartRouter();
            assertHealthy();
          }
          stage = 'router-inference';
          const response = await infer({...request, tools: approved});
          assertHealthy();
          stage = 'router-completion-validation';
          const {tool, finish, content} = parseCompletion(response);
          if (step === 2) {
            finalAnswerDiagnostic=finish==='stop'?describeNativeAnswer(content,spec.id,'final'):'unexpected-finish';
            if (finish !== 'stop' || content.trim() !== spec.answer) throw new QualificationProtocolError('incorrect-final-answer');
            terminalStop = true;
          } else {
            if (!tool || tool.name !== names[step] || emitted.some(call => call.id === tool.id) ||
                !validArguments(tool.args, step === 1,spec)) throw new QualificationProtocolError('invalid-tool-call');
            if (step === 1) {
              stage = 'router-handoff';
              await releaseRouter();
              assertHealthy();
            }
            emitted.push(tool);
          }
          return response;
        } catch (error) {
          if (!failure && error instanceof QualificationProtocolError) failureDetail = error.message;
          fail(stage);
          throw Error('qualification-failed');
        } finally {
          inFlight = false;
        }
      }};
    },
  };
}

// The POSIX owner watchdog kills its own group when its direct child exits and
// cannot preserve its status. Record the trusted native host's exit first.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [marker, executable, ...args] = process.argv.slice(2);
  if (!marker || !executable || !isAbsolute(marker) || !isAbsolute(executable)) process.exit(1);
  const child = spawn(executable, args, {shell: false, stdio: 'ignore'});
  child.once('error', () => {process.exitCode = 1;});
  child.once('exit', (code, signal) => {
    if (code === 0 && signal === null) writeFileSync(marker, 'completed\n', {flag: 'wx', mode: 0o600});
    process.exitCode = code ?? 1;
  });
}
