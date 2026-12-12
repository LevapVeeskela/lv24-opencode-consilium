import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyReleaseRef} from '../scripts/verify-release-ref.mjs';

const release={requestedVersion:'v1.15.0',packageVersion:'1.15.0',ref:'refs/tags/v1.15.0',
 expectedHead:'a'.repeat(40),checkoutHead:'a'.repeat(40)};

test('release guard binds the requested version, release tag and checkout SHA',()=>{
 assert.equal(verifyReleaseRef(release),'1.15.0');
 assert.equal(verifyReleaseRef({...release,requestedVersion:'1.15.0'}),'1.15.0');
 assert.throws(()=>verifyReleaseRef({...release,ref:'refs/heads/master'}),/matching release tag/);
 assert.throws(()=>verifyReleaseRef({...release,ref:'refs/tags/v1.14.0'}),/matching release tag/);
 assert.throws(()=>verifyReleaseRef({...release,checkoutHead:'b'.repeat(40)}),/Checkout differs/);
 assert.throws(()=>verifyReleaseRef({...release,packageVersion:'1.14.0'}),/differs from package/);
 assert.throws(()=>verifyReleaseRef({...release,requestedVersion:'latest'}),/Expected a release version/);
});
