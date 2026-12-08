/** Bounded local discovery. Read only the GGUF header; never load weights or follow links. */
import {lstatSync,realpathSync,opendirSync,openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import {isRecord} from '../shared/record.js';
const int=(v:unknown,a:number,b:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=a&&v<=b;
export function parseGgufScan(v:unknown){
  if(!isRecord(v)||Object.keys(v).some(k=>!['root','maxDepth','maxEntries','maxModels','maxFileBytes','excludeDirectories'].includes(k))||typeof v.root!=='string'||!isAbsolute(v.root)||v.root.length>1024||/[\x00-\x1f]/.test(v.root)||!int(v.maxDepth,0,8)||!int(v.maxEntries,1,20000)||!int(v.maxModels,1,256)||!int(v.maxFileBytes,1,1024**4))throw new Error('Invalid GGUF discovery manifest');
  const exclude=v.excludeDirectories??[];
  if(!Array.isArray(exclude)||exclude.length>32||exclude.some(x=>typeof x!=='string'||!/^[-.A-Za-z0-9_]{1,80}$/.test(x)||x==='.'||x==='..')||new Set(exclude).size!==exclude.length)throw new Error('Invalid excluded directories');
  return {root:v.root,maxDepth:v.maxDepth,maxEntries:v.maxEntries,maxModels:v.maxModels,maxFileBytes:v.maxFileBytes,excludeDirectories:exclude as string[]};
}
export function parseGgufHeader(buf:Buffer){
  if(buf.length!==24||buf.toString('ascii',0,4)!=='GGUF')throw new Error('Invalid GGUF magic');
  const version=buf.readUInt32LE(4);
  if(version!==2&&version!==3)throw new Error('Unsupported GGUF header version');
  const tensors=buf.readBigUInt64LE(8),metadata=buf.readBigUInt64LE(16);
  if(tensors<1n||tensors>10000000n||metadata>10000000n)throw new Error('Invalid GGUF counts');
  return {version,tensorCount:Number(tensors),metadataCount:Number(metadata)};
}
export function scanGguf(input:unknown,options:{dryRun?:boolean;signal?:AbortSignal}={}){
  const p=parseGgufScan(input);
  if(options.dryRun)return {schemaVersion:1,status:'planned',execution:false,network:false};
  if(!lstatSync(p.root).isDirectory())throw new Error('Explicit GGUF root must be a directory');
  const root=realpathSync(p.root);
  const models:Record<string,unknown>[]=[];
  let visited=0,rejected=0,skippedLinks=0,excludedDirectories=0,depthLimited=0,truncated=false;
  const walk=(dir:string,depth:number)=>{
    const entries=opendirSync(dir);
    try{for(;;){
      if(options.signal?.aborted||visited>=p.maxEntries||models.length>=p.maxModels){truncated=true;break;}
      const e=entries.readSync();if(!e)break;
      visited++;const path=join(dir,e.name);
      try{
        const stat=lstatSync(path);
        if(stat.isSymbolicLink()){skippedLinks++;continue;}
        const actual=realpathSync(path),rel=relative(root,actual);
        if(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)){skippedLinks++;continue;}
        if(stat.isDirectory()){if(p.excludeDirectories.includes(e.name)){excludedDirectories++;continue;}if(depth<p.maxDepth)walk(path,depth+1);else depthLimited++;continue;}
        if(!stat.isFile()||!e.name.toLowerCase().endsWith('.gguf'))continue;
        const fd=openSync(path,'r');
        try{
          const s=fstatSync(fd),header=Buffer.alloc(24);
          if(!s.isFile()||s.size<24||s.size!==stat.size||s.mtimeMs!==stat.mtimeMs||readSync(fd,header,0,24,0)!==24)throw new Error('Invalid file');
          const h=parseGgufHeader(header);
          models.push({relativePath:relative(root,path).split(sep).join('/'),bytes:s.size,modifiedMs:s.mtimeMs,...h,withinFileBudget:s.size<=p.maxFileBytes,split:/-\d{5}-of-\d{5}\.gguf$/i.test(e.name),possibleAuxiliary:/mmproj|embed|rerank/i.test(e.name),quantizationHint:e.name.match(/(?:^|[-_.])(PTQ1_0|PQ2_0|IQ[1-4]_[A-Z0-9_]+|Q[2-8](?:_[A-Z0-9]+){0,3}|MXFP4|BF16|F16|F32)(?=\.gguf$)/i)?.[1]?.toUpperCase()??null});
        }finally{closeSync(fd);}
      }catch{rejected++;}
    }}finally{entries.closeSync();}
  };
  walk(root,0);
  return {schemaVersion:1,status:options.signal?.aborted?'partial':'completed',root,visited,rejected,skippedLinks,excludedDirectories,depthLimited,truncated,models:models.sort((a,b)=>String(a.relativePath).localeCompare(String(b.relativePath))),limitations:['header-only-not-full-validation','no-weight-hash','filename-quantization-hint','file-size-not-vram','no-runtime-compatibility-claim']};
}
