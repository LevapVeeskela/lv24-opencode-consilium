/** Explicit read-only remote import. No model calls, writes or arbitrary hosts. */
import {createHash} from 'node:crypto';
import {isRecord} from '../shared/record.js';
import {normalizeImportedChangeSet,parseChangeSetManifest,type ImportedChangeSetManifest} from '../domain/changeset.js';
export interface RemoteChangeRef {source:'github'|'gitlab';repository:string;number:number}
export interface RemoteChangeBundle {schemaVersion:1;manifest:ImportedChangeSetManifest;patch:string}
export type RemoteGet=(url:string,headers:Record<string,string>,timeoutMs:number,maxBytes:number)=>Promise<string>;
const commit=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
function check(ok:unknown,message:string):asserts ok {if(!ok)throw new Error(message);}
export function parseRemoteChangeRef(value:unknown):RemoteChangeRef{
  check(typeof value==='string'&&value.length<=300,'Invalid remote change reference');
  const match=/^(github|gitlab):([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+)#([1-9][0-9]{0,9})$/.exec(value);
  check(match,'Expected github:owner/repo#number or gitlab:group/project#number');
  const source=match[1] as RemoteChangeRef['source'],repository=match[2],number=Number(match[3]);
  check(source!=='github'||repository.split('/').length===2,'GitHub requires owner/repo');
  return {source,repository,number};
}
export const getRemoteText:RemoteGet=async(url,headers,timeoutMs,maxBytes)=>{
  const u=new URL(url);
  check(u.protocol==='https:'&&['api.github.com','gitlab.com'].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&!u.hash,'Unsupported remote origin');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetch(url,{headers,method:'GET',redirect:'error',signal:controller.signal});
    if(response.status!==200){await response.body?.cancel();throw new Error('Remote HTTP '+response.status);}
    const reader=response.body?.getReader();
    check(reader,'Remote response missing body');
    const chunks:Buffer[]=[];let total=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>maxBytes){controller.abort();throw new Error('Remote response exceeds size limit');}
      chunks.push(Buffer.from(value));
    }
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
  }catch(e){
    // Never echo raw remote response, URL credentials, token or fetch cause.
    if(controller.signal.aborted)throw new Error('Remote request timed out or exceeded size limit');
    if(e instanceof Error&&/^Remote HTTP [0-9]{3}$/.test(e.message))throw e;
    throw new Error('Remote read failed (redirects are not followed)');
  }finally{clearTimeout(timer);}
};
function snapshot(source:RemoteChangeRef['source'],raw:string,ref:RemoteChangeRef){
  let v:unknown;try{v=JSON.parse(raw);}catch{throw new Error('Invalid remote metadata JSON');}
  check(isRecord(v),'Invalid remote metadata');
  let base:unknown,head:unknown,count:unknown,additions:unknown,deletions:unknown;
  if(source==='github'){
    check(v.number===ref.number&&isRecord(v.base)&&isRecord(v.head)&&isRecord(v.base.repo)&&typeof v.base.repo.full_name==='string'&&v.base.repo.full_name.toLowerCase()===ref.repository.toLowerCase(),'GitHub PR identity mismatch');
    base=v.base.sha;head=v.head.sha;count=v.changed_files;additions=v.additions;deletions=v.deletions;
  }else{
    check(v.iid===ref.number&&isRecord(v.diff_refs)&&isRecord(v.references)&&v.references.full===ref.repository+'!'+ref.number,'GitLab MR identity mismatch');
    base=v.diff_refs.base_sha;head=v.diff_refs.head_sha;
    // GitLab's changes_count can be capped (e.g. "1000+").
    count=typeof v.changes_count==='string'&&/^\d+$/.test(v.changes_count)?Number(v.changes_count):undefined;
  }
  check(commit(base)&&commit(head)&&base!==head,'Missing remote commit identity');
  const nonnegative=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:undefined;
  return {base,head,count:typeof count==='number'&&Number.isSafeInteger(count)&&count>0?count:undefined,additions:nonnegative(additions),deletions:nonnegative(deletions)};
}
export async function fetchRemoteChange(refInput:unknown,options:{token?:string;timeoutMs?:number;get?:RemoteGet}={}):Promise<RemoteChangeBundle>{
  const ref=parseRemoteChangeRef(refInput);
  const timeout=options.timeoutMs??30000;
  check(Number.isSafeInteger(timeout)&&timeout>=1000&&timeout<=120000,'Invalid remote timeout');
  const token=options.token;
  check(token===undefined||(typeof token==='string'&&token.length<=4096&&/^[\x21-\x7e]+$/.test(token)),'Invalid remote credential');
  const start=performance.now(),get=options.get??getRemoteText;
  const url=ref.source==='github'?'https://api.github.com/repos/'+ref.repository.split('/').map(encodeURIComponent).join('/')+'/pulls/'+ref.number:
    'https://gitlab.com/api/v4/projects/'+encodeURIComponent(ref.repository)+'/merge_requests/'+ref.number;
  const headers:Record<string,string>={'User-Agent':'lv24-opencode-consilium','Accept':'application/json'};
  if(token)headers[ref.source==='github'?'Authorization':'PRIVATE-TOKEN']=ref.source==='github'?'Bearer '+token:token;
  if(ref.source==='github')headers['X-GitHub-Api-Version']='2022-11-28';
  const read=(target:string,accept:string,maxBytes:number)=>{
    const remaining=Math.floor(timeout-(performance.now()-start));
    check(remaining>0,'Remote change deadline reached');
    return get(target,{...headers,Accept:accept},remaining,maxBytes);
  };
  const before=snapshot(ref.source,await read(url,'application/json',1024*1024),ref);
  const patch=await read(ref.source==='github'?url:url+'/raw_diffs',ref.source==='github'?'application/vnd.github.diff':'text/plain',4*1024*1024);
  const after=snapshot(ref.source,await read(url,'application/json',1024*1024),ref);
  check(before.base===after.base&&before.head===after.head&&before.count===after.count&&before.additions===after.additions&&before.deletions===after.deletions,'Remote change moved during fetch; retry explicitly');
  let files=0,additions=0,deletions=0,inHunk=false;
  for(const line of patch.split('\n')){
    if(line.startsWith('diff --git ')){files++;inHunk=false;continue;}
    if(line.startsWith('@@ ')){inHunk=true;continue;}
    if(inHunk&&line.startsWith('+'))additions++;
    if(inHunk&&line.startsWith('-'))deletions++;
  }
  // Aggregate line counts detect missing whole hunks even when file counts match.
  // Counts still do not authenticate the content; GitLab limits remain unknown.
  const complete=ref.source==='github'&&before.count!==undefined&&files===before.count&&
    before.additions!==undefined&&before.deletions!==undefined&&additions===before.additions&&deletions===before.deletions;
  const manifest=parseChangeSetManifest({schemaVersion:1,source:ref.source,repository:ref.repository,number:ref.number,baseSha:before.base,headSha:before.head,patchFile:'inline.diff',patchSha256:createHash('sha256').update(patch,'utf8').digest('hex'),complete});
  const normalized=normalizeImportedChangeSet(manifest,patch,1000000);
  // Preserve original bytes, mark incomplete if syntax checks or caps failed.
  return {schemaVersion:1,manifest:{...manifest,complete:manifest.complete&&normalized.provenance.complete},patch};
}
