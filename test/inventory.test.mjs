import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {parseNvidiaSnapshot} from '../dist/infrastructure/hardware.js';
import {parseInventory,inspectLocalInventory} from '../dist/infrastructure/inventory.js';
import {getMcpTools,handleMcpRequest} from '../dist/mcp.js';

async function server(t,respond){
  const calls=[];
  const s=createServer((req,res)=>{calls.push({path:req.url,method:req.method,auth:req.headers.authorization});respond(req,res);});
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
  t.after(()=>{s.closeAllConnections();s.close();});
  return {port:s.address().port,calls};
}
const json=(res,value)=>res.end(JSON.stringify(value));
test('NVIDIA telemetry distinguishes reserved memory and unsupported utilization',()=>{
  assert.deepEqual(parseNvidiaSnapshot('0, NVIDIA GeForce RTX 5080, 16303, 13737, 2241, 1\r\n1, Other, 8192, 4000, 4000, [N/A]\n'),[
    {index:0,name:'NVIDIA GeForce RTX 5080',totalMiB:16303,freeMiB:13737,usedMiB:2241,utilizationPercent:1},
    {index:1,name:'Other',totalMiB:8192,freeMiB:4000,usedMiB:4000,utilizationPercent:null}
  ]);
  for(const s of ['','0, GPU, 8, 9, 0, 1','0, GPU, 8, 2, 6, 101','0, GPU, 8, -1, 0, 0','0, GPU, 8, 4, 4, 0\n0, GPU, 8, 4, 4, 0'])assert.throws(()=>parseNvidiaSnapshot(s),/Invalid GPU/);
});
test('catalog parser validates IDs, deduplicates, caps output, distinguishes unknown from empty',()=>{
  const models=[{name:'qwen:latest',size:1024},{name:'qwen:latest'},{name:'qwen:cloud'},{name:'bad\nname:tag'},...Array.from({length:220},(_,i)=>({name:'m'+i+':latest',size:-1}))];
  const r=parseInventory('ollama-tags',{status:'ok',value:{models}});
  assert.equal(r.status,'ok');assert.equal(r.count,221);assert.equal(r.rejected,3);assert.equal(r.models.length,200);assert.equal(r.truncated,true);
  assert.equal(r.models[0].diskBytes,1024);assert.equal(r.models[1].diskBytes,undefined);
  assert.equal(parseInventory('ollama-tags',{status:'ok',value:{models:[]}}).count,0);
  assert.equal(parseInventory('ollama-tags',{status:'unavailable'}).count,null);
  assert.equal(parseInventory('lmstudio-models',{status:'ok',value:{models:[]}}).status,'invalid');
  const ps=parseInventory('ollama-ps',{status:'ok',value:{models:[{name:'a:latest',size:5,size_vram:6},{name:'b:latest',size:8,size_vram:3}]}});
  assert.equal(ps.models[0].loadedVramBytes,undefined);assert.equal(ps.models[1].loadedVramBytes,3);
  assert.equal(ps.models[1].diskBytes,undefined);
});
test('inventory uses only fixed GETs, separates model residency and forwards token only to LM Studio',async t=>{
  const previous=process.env.CONSILIUM_LMSTUDIO_TOKEN;
  process.env.CONSILIUM_LMSTUDIO_TOKEN='synthetic-inventory-token';
  t.after(()=>{if(previous===undefined)delete process.env.CONSILIUM_LMSTUDIO_TOKEN;else process.env.CONSILIUM_LMSTUDIO_TOKEN=previous;});
  const oll=await server(t,(req,res)=>json(res,{models:req.url==='/api/tags'?[{name:'a:latest',size:123}]:[{name:'a:latest',size:200,size_vram:100}]}));
  const lm=await server(t,(_req,res)=>json(res,{data:[{id:'publisher/model'}]}));
  const r=await inspectLocalInventory({ollamaPort:oll.port,lmstudioPort:lm.port});
  assert.equal(r.schemaVersion,1);assert.ok(r.hardware.host.ramTotalBytes>0);
  assert.equal(r.providers.ollama.installed.models[0].diskBytes,123);
  assert.equal(r.providers.ollama.loaded.models[0].loadedVramBytes,100);
  assert.deepEqual(r.providers.lmstudio.advertised.models,[{id:'lmstudio/publisher/model'}]);
  assert.deepEqual(oll.calls.map(c=>c.path).sort(),['/api/ps','/api/tags']);
  assert.ok(oll.calls.every(c=>c.method==='GET'&&c.auth===undefined));
  assert.deepEqual(lm.calls,[{path:'/v1/models',method:'GET',auth:'Bearer synthetic-inventory-token'}]);
  assert.ok(!JSON.stringify(r).includes('synthetic-inventory-token'));
});

test('inventory rejects redirects and oversized responses without inventing model counts',async t=>{
  const target=await server(t,(_req,res)=>json(res,{data:[{id:'unexpected'}]}));
  const oll=await server(t,(req,res)=>{
    if(req.url==='/api/tags'){res.statusCode=302;res.setHeader('location','http://127.0.0.1:'+target.port+'/');json(res,{});}
    else res.end('x'.repeat(1024*1024+1));
  });
  const lm=await server(t,(_req,res)=>{res.statusCode=401;json(res,{error:'private error'});});
  const r=await inspectLocalInventory({ollamaPort:oll.port,lmstudioPort:lm.port});
  assert.equal(r.providers.ollama.installed.status,'invalid');
  assert.equal(r.providers.ollama.loaded.status,'invalid');
  assert.equal(r.providers.lmstudio.advertised.status,'unauthorized');
  assert.equal(r.providers.lmstudio.advertised.count,null);
  assert.equal(target.calls.length,0);
  assert.ok(!JSON.stringify(r).includes('private error'));
  const before=oll.calls.length;
  await assert.rejects(()=>inspectLocalInventory({ollamaPort:oll.port,lmstudioPort:0}),/Invalid inventory TCP port/);
  assert.equal(oll.calls.length,before);
});
test('inventory CLI reads trusted custom ports and reports JSON without calling inference',async t=>{
  const oll=await server(t,(_req,res)=>json(res,{models:[]}));
  const lm=await server(t,(_req,res)=>json(res,{data:[{id:'local-model'}]}));
  const cwd=mkdtempSync(join(tmpdir(),'consilium-inventory-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const conf=join(cwd,'inventory.json');
  writeFileSync(conf,JSON.stringify({autoDiscoverAgents:false,ollamaPort:oll.port,lmstudioPort:lm.port}));
  const cli=fileURLToPath(new URL('../dist/interfaces/cli/main.js',import.meta.url));
  const run=()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'inventory','-c',conf,'--json'],{cwd,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  const r=await run();
  assert.equal(r.code,0,r.stderr);
  const out=JSON.parse(r.stdout);
  assert.equal(out.providers.ollama.installed.count,0);
  assert.equal(out.providers.lmstudio.advertised.models[0].id,'lmstudio/local-model');
  assert.ok([...oll.calls,...lm.calls].every(c=>c.method==='GET'));
  const before=oll.calls.length+lm.calls.length;
  writeFileSync(conf,'{"ollamaPort":1,"ollamaPort":'+oll.port+',"lmstudioPort":'+lm.port+'}');
  assert.equal((await run()).code,2);
  assert.equal(oll.calls.length+lm.calls.length,before);
});
test('MCP inventory advertises closed input schema and rejects arbitrary endpoint parameters',async()=>{
  const tool=getMcpTools().find(t=>t.name==='consilium_inventory');
  assert.equal(tool.inputSchema.additionalProperties,false);
  const response=await handleMcpRequest({jsonrpc:'2.0',id:10,method:'tools/call',params:{name:'consilium_inventory',arguments:{url:'http://192.0.2.1'}}});
  assert.equal(response.result.isError,true);
  assert.match(response.result.content[0].text,/takes no arguments/);
});
