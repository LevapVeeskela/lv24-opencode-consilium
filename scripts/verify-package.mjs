// Packaged distribution contract. Run via npm run package:verify after build.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=process.cwd(),pkg=JSON.parse(readFileSync('package.json','utf8')),npm=process.env.npm_execpath;
assert.ok(npm&&existsSync(npm),'Run through npm');
const scratch=mkdtempSync(join(tmpdir(),'consilium-pack-')),dest=process.argv[2]?resolve(process.argv[2]):join(scratch,'out');
const run=(args,cwd,env=process.env,input)=>{const r=spawnSync(process.execPath,args,{cwd,env,input,encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024,windowsHide:true});if(r.error||r.status!==0)throw Error('Package check failed: '+args[0]+' '+(r.error?.message??r.stderr?.slice(-2000)??r.status));return r.stdout;};
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
try{
 mkdirSync(dest,{recursive:true});
 const second=join(scratch,'second'),consumer=join(scratch,'consumer');mkdirSync(second);mkdirSync(consumer);
 const config=join(scratch,'empty.npmrc');writeFileSync(config,'');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^npm_config_/i.test(k)&&!/^(NODE_OPTIONS|NODE_PATH|NODE_AUTH_TOKEN|NPM_TOKEN)$/i.test(k)));
 Object.assign(env,{npm_config_userconfig:config,npm_config_globalconfig:join(scratch,'global.npmrc'),npm_config_cache:join(scratch,'cache'),npm_config_offline:'true',npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false'});
 writeFileSync(env.npm_config_globalconfig,'');
 const pack=d=>JSON.parse(run([npm,'pack','--ignore-scripts','--offline','--json','--pack-destination',d],root,env))[0];
 const a=pack(dest),b=pack(second),tar=join(dest,basename(a.filename));
 assert.equal(a.name,pkg.name);assert.equal(a.version,pkg.version);assert.equal(a.filename,b.filename);assert.equal(sha(tar),sha(join(second,b.filename)),'Non-reproducible archive');
 const paths=new Set(a.files.map(x=>x.path));
 for(const name of paths)assert.ok(/^(dist\/|bin\/|schema\/|docs\/(?!plans\/)|examples\/|eval\/|(?:README\.md|LICENSE|NOTICE|package\.json|llms\.txt|consilium\.config\.example\.json)$)/.test(name)&&!/(^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.consilium\/|node_modules\/)/i.test(name),'Unexpected archive path: '+name);
 for(const value of Object.values(pkg.exports)){const target=typeof value==='string'?value:value.import;assert.ok(paths.has(target.slice(2)),target);}
 for(const file of Object.values(pkg.bin))assert.ok(paths.has(file),file);
 const workerPath='dist/interfaces/worker/managed-council-worker.js';
 assert.ok(paths.has(workerPath),'Private worker entrypoint missing');
 writeFileSync(join(consumer,'package.json'),JSON.stringify({name:'package-smoke',version:'0.0.0',private:true,type:'module'}));
 run([npm,'install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-package-lock',tar],consumer,env);
 const imports=Object.keys(pkg.exports).filter(k=>k!=='./package.json').map(k=>pkg.name+(k==='.'?'':k.slice(1)));
 run(['--input-type=module','-e',"for(const name of "+JSON.stringify(imports)+"){await import(name)}"],consumer,env);
 const installed=join(consumer,'node_modules',pkg.name);
 run(['--check',join(installed,workerPath)],consumer,env);
 assert.ok(run([join(installed,'bin/cli.js'),'--version'],consumer,env).includes(pkg.version));
 // npm must expose an actual executable shim, including when a Windows-made
 // tarball carries mode 0644 on its bin targets.
 const shim=join(consumer,'node_modules','.bin',process.platform==='win32'?'consilium.cmd':'consilium');
 const cli=process.platform==='win32'?spawnSync('cmd.exe',['/d','/c','node_modules\\.bin\\consilium.cmd','--version'],{cwd:consumer,env,encoding:'utf8',timeout:10000,windowsHide:true}):spawnSync(shim,['--version'],{cwd:consumer,env,encoding:'utf8',timeout:10000});
 assert.equal(cli.status,0,'Installed CLI shim failed');
 assert.ok(cli.stdout.includes(pkg.version),'Installed CLI shim version mismatch');
 for(const name of ['managed-deliberation','managed-placement-study','managed-launch-recovery','managed-service-control']){
  const source=JSON.parse(readFileSync(join(installed,'examples/model-management',name+'.json'),'utf8'));
  const native=x=>{if(Array.isArray(x))return x.map(native);if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,native(v)]));return typeof x==='string'&&x.startsWith('C:/absolute/')?join(consumer,x.slice(12)):x;};
  const manifest=join(consumer,name+'.json');writeFileSync(manifest,JSON.stringify(native(source)));
  const r=JSON.parse(run([join(installed,'bin/cli.js'),'model-manage','-c',manifest,'--dry-run'],consumer,env));assert.equal(r.status,'planned',name);
 }
 console.log(JSON.stringify({status:'passed',version:pkg.version,archive:a.filename,sha256:sha(tar),files:a.files.length,importedSubpaths:imports.length,offlineInstall:true,reproducible:true}));
}finally{rmSync(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
