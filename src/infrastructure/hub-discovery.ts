/** Public metadata only. Fixed HTTPS origin, bounded body, no redirects/authentication. */
import {request} from 'node:https';
import {isRecord} from '../shared/record.js';
const repo=(v:unknown):v is string=>typeof v==='string'&&v.length<=200&&/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)&&!v.includes('..');
export type HubQuery={search:string;limit:number;maxFileBytes:number;repository?:string};
export function parseHubQuery(v:unknown):HubQuery{
  if(!isRecord(v)||Object.keys(v).some(k=>!['search','limit','maxFileBytes','repository'].includes(k))||typeof v.search!=='string'||!/^[A-Za-z0-9 ._-]{1,80}$/.test(v.search)||typeof v.limit!=='number'||!Number.isSafeInteger(v.limit)||v.limit<1||v.limit>20||typeof v.maxFileBytes!=='number'||!Number.isSafeInteger(v.maxFileBytes)||v.maxFileBytes<1||v.maxFileBytes>1024**4||(v.repository!==undefined&&!repo(v.repository)))throw new Error('Invalid public Hub metadata query');
  return v as unknown as HubQuery;
}
export function projectHubModels(value:unknown,query:HubQuery){
  const entries=query.repository?[value]:value;
  if(!Array.isArray(entries)||entries.length>query.limit)throw new Error('Invalid Hub result count');
  const seen=new Set<string>();
  const models=[];
  for(const entry of entries){
    if(!isRecord(entry)||!repo(entry.id)||seen.has(entry.id)||entry.private!==false||entry.gated!==false||entry.disabled===true||(query.repository&&entry.id!==query.repository))continue;
    seen.add(entry.id);
    const files=[];
    if(Array.isArray(entry.siblings)&&entry.siblings.length<=2000){
      for(const f of entry.siblings){
        if(!isRecord(f)||typeof f.rfilename!=='string'||f.rfilename.length>240||!f.rfilename.toLowerCase().endsWith('.gguf')||!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.rfilename)||/mmproj|(?:-\d{5}-of-\d{5})/i.test(f.rfilename))continue;
        const size=typeof f.size==='number'&&Number.isSafeInteger(f.size)&&f.size>0?f.size:null;
        const quant=f.rfilename.match(/(?:^|[-_.])(IQ[1-4]_[A-Z0-9_]+|Q[2-8](?:_[A-Z0-9]+){0,3}|BF16|F16|F32)(?=\.gguf$)/i)?.[1]?.toUpperCase()??null;
        files.push({name:f.rfilename,bytes:size,quantization:quant,withinFileBudget:size===null?null:size<=query.maxFileBytes});
      }
    }
    models.push({id:entry.id,revision:typeof entry.sha==='string'&&/^[a-f0-9]{40}$/.test(entry.sha)?entry.sha:null,files:files.slice(0,100),filesTruncated:files.length>100,downloads:typeof entry.downloads==='number'&&Number.isSafeInteger(entry.downloads)&&entry.downloads>=0?entry.downloads:null});
  }
  return {schemaVersion:1,source:'huggingface.co',models,limitations:['metadata-only','file-size-not-vram','split-gguf-and-mmproj-excluded','license-and-runtime-compatibility-unverified','no-download']};
}
export async function discoverHubModels(input:unknown,signal?:AbortSignal){
  const q=parseHubQuery(input);
  const params=new URLSearchParams({search:q.search,filter:'gguf',limit:String(q.limit),full:'true'});
  const path=q.repository?'/api/models/'+q.repository.split('/').map(encodeURIComponent).join('/')+'?blobs=true':'/api/models?'+params;
  const value=await new Promise<unknown>((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('Hub query cancelled'));return;}
    let settled=false,bytes=0;const chunks:Buffer[]=[];
    const finish=(err?:Error,v?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(err){req.destroy();reject(err);}else resolve(v);};
    const cancel=()=>finish(new Error('Hub query cancelled'));
    const req=request({hostname:'huggingface.co',port:443,path,method:'GET',agent:false,headers:{accept:'application/json','user-agent':'lv24-opencode-consilium/1'}},res=>{
      if(res.statusCode!==200){finish(new Error('Hub metadata request failed'));return;}
      res.on('data',(c:Buffer)=>{bytes+=c.length;if(bytes>2*1024*1024){finish(new Error('Hub metadata too large'));return;}chunks.push(c);});
      res.on('error',()=>finish(new Error('Hub response failed')));
      res.on('aborted',()=>finish(new Error('Hub response interrupted')));
      res.on('end',()=>{try{finish(undefined,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));}catch{finish(new Error('Invalid Hub response'));}});
    });
    const timer=setTimeout(()=>finish(new Error('Hub deadline')),12000);
    req.on('error',()=>finish(new Error('Hub unavailable')));signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted){cancel();return;}req.end();
  });
  return projectHubModels(value,q);
}
