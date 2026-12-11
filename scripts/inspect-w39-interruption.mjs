import {verifyEndurance} from './verify-w39-endurance.mjs';
import {readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

// Inventory only: never read a potentially active log or infer process death.
export function inspectInterruption(dir,pin){
 const verified=verifyEndurance(dir,pin,{allowIncomplete:true});
 const names=readdirSync(dir);
 const receipts=new Set(names.filter(n=>/^generation-\d{3}\.json$/.test(n)));
 const unreceiptedLogs=names.filter(n=>/^generation-\d{3}\.log$/.test(n)&&!receipts.has(n.replace(/\.log$/,'.json'))).sort();
 return {schemaVersion:1,verified,unreceiptedLogs,terminalObserved:names.includes('result.json'),executionState:verified.enduranceCompleted?'recorded-completed':'unknown',retryAuthorized:false,leaseReleaseAuthorized:false};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 assert.equal(process.argv.length,4,'Usage: inspect-w39-interruption.mjs <directory> <pin>');
 console.log(JSON.stringify(inspectInterruption(process.argv[2],process.argv[3]),null,2));
}
