import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const releaseVersion=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const commitHash=/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

export function verifyReleaseRef({requestedVersion,packageVersion,ref,expectedHead,checkoutHead}){
 const version=(requestedVersion??'').trim().replace(/^v/,'');
 assert.match(version,releaseVersion,'Expected a release version');
 assert.equal(version,packageVersion,'Release version differs from package.json');
 assert.equal(ref,'refs/tags/v'+version,'Select the matching release tag as the workflow ref');
 assert.match(expectedHead??'',commitHash,'Missing or invalid workflow SHA');
 assert.equal(checkoutHead,expectedHead,'Checkout differs from the workflow SHA');
 return version;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const root=new URL('../',import.meta.url);
 const pkg=JSON.parse(readFileSync(new URL('package.json',root),'utf8'));
 const checkoutHead=execFileSync('git',['rev-parse','--verify','HEAD'],{cwd:root,encoding:'utf8',timeout:10000}).trim();
 console.log(verifyReleaseRef({requestedVersion:process.env.RELEASE_TAG||process.env.INPUT_VERSION,
  packageVersion:pkg.version,ref:process.env.GITHUB_REF,expectedHead:process.env.GITHUB_SHA,checkoutHead}));
}
