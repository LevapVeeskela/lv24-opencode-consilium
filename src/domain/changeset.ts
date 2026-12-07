/** Normalized review input. Source metadata is declared, not authenticated. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';

export interface ChangeSetProvenance {
  schemaVersion:1;
  source:'git'|'github'|'gitlab';
  repository?:string;
  number?:number;
  baseSha?:string;
  headSha?:string;
  scope?:'worktree'|'staged'|'base'|'range';
  /** Hash of the exact supplied UTF-8 patch, or included text for local truncated diff. */
  suppliedSha256:string;
  includedSha256:string;
  complete:boolean;
  filesChanged:number;
}
export interface ChangeSet {
  diff:string;
  truncated:boolean;
  filesChanged:number;
  provenance:ChangeSetProvenance;
}
const sha=(text:string)=>createHash('sha256').update(text,'utf8').digest('hex');
const commit=(v:unknown):v is string=>typeof v==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
function check(ok:unknown,field:string):asserts ok {if(!ok)throw new Error('Invalid change set: '+field);}
export function normalizeGitChangeSet(diff:{diff:string;truncated:boolean;filesChanged:number},scope:NonNullable<ChangeSetProvenance['scope']>):ChangeSet {
  const digest=sha(diff.diff);
  return {...diff,provenance:{schemaVersion:1,source:'git',scope,suppliedSha256:digest,includedSha256:digest,complete:!diff.truncated,filesChanged:diff.filesChanged}};
}
export interface ImportedChangeSetManifest {
  schemaVersion:1;
  source:'github'|'gitlab';
  repository:string;
  number:number;
  baseSha:string;
  headSha:string;
  patchFile:string;
  patchSha256:string;
  complete:boolean;
}
export function parseChangeSetManifest(v:unknown):ImportedChangeSetManifest {
  check(isRecord(v)&&Object.keys(v).every(k=>['schemaVersion','source','repository','number','baseSha','headSha','patchFile','patchSha256','complete'].includes(k)),'manifest');
  check(v.schemaVersion===1&&(v.source==='github'||v.source==='gitlab'),'source/schema');
  check(typeof v.repository==='string'&&v.repository.length<=256&&/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/.test(v.repository),'repository label');
  check(typeof v.number==='number'&&Number.isSafeInteger(v.number)&&v.number>0,'review number');
  check(commit(v.baseSha)&&commit(v.headSha)&&v.baseSha.length===v.headSha.length&&v.baseSha!==v.headSha,'base/head commit');
  check(typeof v.patchFile==='string'&&v.patchFile.length>0&&v.patchFile.length<=512&&typeof v.patchSha256==='string'&&/^[a-f0-9]{64}$/.test(v.patchSha256)&&typeof v.complete==='boolean','patch declaration');
  return v as unknown as ImportedChangeSetManifest;
}
function completeTextHunks(section:string):boolean{
  let hunks=0,old=0,next=0,inHunk=false;
  for(const raw of section.split('\n')){
    const line=raw.replace(/\r$/,'');
    if(line.startsWith('@@')){
      if(inHunk&&(old!==0||next!==0))return false;
      const match=/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?:.*)$/.exec(line);
      if(!match)return false;
      old=Number(match[1]??1);next=Number(match[2]??1);
      if(!Number.isSafeInteger(old)||!Number.isSafeInteger(next))return false;
      hunks++;inHunk=true;continue;
    }
    if(!inHunk)continue;
    if(line==='\\ No newline at end of file')continue;
    if(line===''&&old===0&&next===0)continue;
    if(line.startsWith(' ')){old--;next--;}
    else if(line.startsWith('-'))old--;
    else if(line.startsWith('+'))next--;
    else return false;
    if(old<0||next<0)return false;
  }
  return hunks>0&&old===0&&next===0;
}
export function normalizeImportedChangeSet(input:unknown,patch:string,maxChars=60000):ChangeSet {
  const m=parseChangeSetManifest(input);
  check(typeof patch==='string'&&Buffer.byteLength(patch,'utf8')<=4*1024*1024&&sha(patch)===m.patchSha256,'patch SHA-256 or size');
  check(Number.isSafeInteger(maxChars)&&maxChars>=1&&maxChars<=1000000,'maxChars');
  // Require standardized Git patch headers, never interpret paths as file reads.
  const filesChanged=patch.split('\n').filter(l=>l.startsWith('diff --git ')).length;
  check(filesChanged>0&&patch.startsWith('diff --git ')&&!patch.includes('\0'),'nonempty unified Git patch required');
  // Binary-only, rename-only and mode-only changes lack text hunks; do not
  // claim that full content was supplied merely because the export says so.
  const sections=patch.split(/(?=^diff --git )/m);
  const missingText=sections.some(s=>!completeTextHunks(s)||/^GIT binary patch$|^Binary files .* differ$/m.test(s));
  let end=Math.min(patch.length,maxChars);
  if(end<patch.length&&end>0&&/^[\uD800-\uDBFF]$/.test(patch[end-1]))end--;
  const truncated=!m.complete||missingText||end<patch.length;
  const diff=patch.slice(0,end)+(end<patch.length?'\n\n[... imported patch truncated ...]':'');
  return {diff,truncated,filesChanged,provenance:{schemaVersion:1,source:m.source,repository:m.repository,number:m.number,baseSha:m.baseSha,headSha:m.headSha,
    suppliedSha256:m.patchSha256,includedSha256:sha(diff),complete:!truncated,filesChanged}};
}
