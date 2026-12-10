import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditArchitecture,stronglyConnected} from '../scripts/architecture-audit.mjs';
test('graph detects actual cycles, type-only edges, and unresolved dynamic imports',t=>{
 const dir=mkdtempSync(join(tmpdir(),'consilium-arch-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 for(const d of ['domain','application','infrastructure'])mkdirSync(join(dir,'src',d),{recursive:true});
 const put=(name,text)=>writeFileSync(join(dir,'src',name),text);
 put('domain/a.ts',"import type {B} from '../infrastructure/b.js';export type A=B;");
 put('infrastructure/b.ts',"import type {A} from '../domain/a.js';import {c} from '../application/c.js';export type B=A;export const b=c;");
 put('application/c.ts',"import {b} from '../infrastructure/b.js';export const c=b;void import('x'+c);void import('../domain/missing.js');");
 const r=auditArchitecture(dir);
 assert.equal(r.files,3);
 assert.deepEqual(r.runtimeCycles,[['application/c.ts','infrastructure/b.ts']]);
 assert.equal(r.allCycles.length,1);assert.equal(r.allCycles[0].length,3);
 assert.equal(r.violations.length,2);assert.equal(r.violations.filter(e=>e.typeOnly).length,1);
 assert.equal(r.computed.length,1);assert.equal(r.unresolved.length,1);
 assert.deepEqual(stronglyConnected(['self'],[{from:'self',to:'self'}]),[['self']]);
});
test('repository keeps zero runtime cycles and no new layer violations',()=>{
 const r=auditArchitecture(fileURLToPath(new URL('..',import.meta.url)));
 assert.deepEqual(r.runtimeCycles,[]);assert.deepEqual(r.unresolved,[]);assert.deepEqual(r.computed,[]);
 // Existing composition-boundary debt is explicitly enumerated, never silently ignored.
 const allowed=new Set([
  'infrastructure/external-role-runtime.ts -> application/external-dispatch.ts',
  'infrastructure/managed-council-worker.ts -> application/consilium.ts'
 ]);
 assert.deepEqual(r.violations.filter(e=>!allowed.has(e.from+' -> '+e.to)),[]);
 assert.ok(r.allCycles.length<=1);
});
