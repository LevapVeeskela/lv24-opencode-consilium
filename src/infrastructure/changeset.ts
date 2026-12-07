import {readFileSync,statSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {resolveInside} from '../shared/paths.js';
import {parseChangeSetManifest,normalizeImportedChangeSet,type ChangeSet} from '../domain/changeset.js';
function readBounded(path:string,max:number):string{
  const info=statSync(path);
  if(!info.isFile()||info.size>max)throw new Error('Change set input must be a bounded regular file');
  const bytes=readFileSync(path);
  if(bytes.length!==info.size||bytes.length>max)throw new Error('Change set input changed while reading');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
}
export function loadImportedChangeSet(file:string,cwd=process.cwd()):ChangeSet{
  const path=resolve(cwd,file);
  let input:unknown;
  try{input=JSON.parse(readBounded(path,65536).replace(/^\uFEFF/,''));}catch{throw new Error('Invalid change set manifest JSON');}
  const manifest=parseChangeSetManifest(input);
  const patchPath=resolveInside(dirname(path),manifest.patchFile,'change set patch');
  return normalizeImportedChangeSet(manifest,readBounded(patchPath,4*1024*1024));
}
