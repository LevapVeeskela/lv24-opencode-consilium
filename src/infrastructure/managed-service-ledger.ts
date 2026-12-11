import {createHash} from 'node:crypto';
import {closeSync, fsyncSync, openSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isRecord} from '../shared/record.js';
import {parseStrictJson} from '../shared/strict-json.js';
import {readBoundedRegularFile} from './bounded-regular-file.js';

export type RequestScope = {
  deviceId:string; runId:string; leaseId:string; configurationHash:string; caseHash:string;
};
type Outcome = 'completed' | 'unconfirmed' | 'skipped';
const uuid = (x:unknown):x is string => typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const hash = (x:unknown):x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const outcome = (x:unknown):x is Outcome => x === 'completed' || x === 'unconfirmed' || x === 'skipped';
const code = (e:unknown) => isRecord(e) ? e.code : undefined;

function requestFile(root:string, deviceId:string, requestId:string){
  if (!uuid(requestId) || !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId)) throw Error('Invalid request identity');
  const key = createHash('sha256').update(JSON.stringify([deviceId, requestId])).digest('hex');
  return join(root, `managed-service-request-${key}`);
}

function write(path:string, value:unknown){
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value) + '\n');
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

/** At most one admission per device/request ID in an operator-private ledger root.
 * An incomplete claim is retained. The ledger contains no prompt or response. */
export function createServiceRequestLedger(dir:string, scope:RequestScope){
  const root = realpathSync(dir);
  return (requestId:string) => {
    const file = requestFile(root, scope.deviceId, requestId);
    const intent = {schemaVersion:1, ...scope, requestId};
    // An orphan outcome is contradictory. Retain the claim and fail closed.
    try { write(file + '.intent.json', intent); }
    catch (e) { if (code(e) === 'EEXIST') return null; throw e; }
    try { readBoundedRegularFile(file + '.terminal.json', 4096); }
    catch (e) {
      if (code(e) === 'ENOENT') return (status:Outcome) => write(file + '.terminal.json', {...intent, status});
      throw e;
    }
    throw Error('Orphan service request outcome');
  };
}
export type ServiceRequestLedger = ReturnType<typeof createServiceRequestLedger>;

/** A missing claim is legacy or absent evidence, never authority to retry. */
export function inspectServiceRequest(dir:string, deviceId:string, requestId:string){
  const file = requestFile(dir, deviceId, requestId);
  const keys = ['schemaVersion','runId','leaseId','deviceId','configurationHash','caseHash','requestId'];
  const read = (suffix:string):unknown => parseStrictJson(readBoundedRegularFile(file + suffix, 4096).text);
  let intent:unknown;
  try { intent = read('.intent.json'); }
  catch (e) {
    if (code(e) !== 'ENOENT') throw e;
    try { read('.terminal.json'); } catch (terminalError) { if (code(terminalError) === 'ENOENT') return null; throw terminalError; }
    throw Error('Orphan service request outcome');
  }
  if (!isRecord(intent) || Object.keys(intent).length !== keys.length || intent.schemaVersion !== 1 ||
      intent.deviceId !== deviceId || intent.requestId !== requestId || !uuid(intent.runId) || !uuid(intent.leaseId) ||
      !hash(intent.configurationHash) || !hash(intent.caseHash)) throw Error('Invalid request intent');
  const scope = {runId:intent.runId, leaseId:intent.leaseId, deviceId, configurationHash:intent.configurationHash, caseHash:intent.caseHash};
  let receipt:unknown;
  try { receipt = read('.terminal.json'); } catch (e) { if (code(e) === 'ENOENT') return {...scope, status:null}; throw e; }
  if (!isRecord(receipt) || Object.keys(receipt).length !== keys.length + 1 || keys.some(k => receipt[k] !== intent[k]) ||
      !outcome(receipt.status)) throw Error('Request terminal identity mismatch');
  return {...scope, status:receipt.status};
}
