import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { handleMcpRequest, startMcpServer } from '../dist/mcp.js';
import { PathContainmentError, isInside, resolveInside } from '../dist/shared/paths.js';

function makeTemp(prefix = 'consilium-security-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

async function runServer(messages) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', chunk => {
    output += chunk.toString('utf8');
  });

  const running = startMcpServer({ stdin, stdout, version: 'test' });
  const payload = messages.map(message => JSON.stringify(message)).join('\n');
  stdin.end(`${payload}\n`);
  await running;

  return output
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line));
}

test('id-less tools/call отклоняется с -32600 и не выполняется', async () => {
  const responses = await runServer([
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'consilium_list_agents', arguments: {} }
    }
  ]);

  assert.equal(responses.length, 1);
  assert.equal(responses[0].id, null);
  assert.equal(responses[0].error.code, -32600);
  assert.match(responses[0].error.message, /requires an id/i);
});

test('очередь tool-call ограничена 16 запросами', async () => {
  const messages = [];
  for (let index = 1; index <= 17; index += 1) {
    messages.push({
      jsonrpc: '2.0',
      id: index,
      method: 'tools/call',
      params: { name: 'consilium_list_agents', arguments: {} }
    });
  }

  const responses = await runServer(messages);
  const busy = responses.filter(response => response.error?.code === -32000);
  assert.equal(busy.length, 1);
  assert.equal(busy[0].id, 17);
  assert.match(busy[0].error.message, /busy/i);
  assert.equal(responses.filter(response => response.result !== undefined).length, 16);
});

test('отменённый до старта tool-call не выполняется', async () => {
  const responses = await runServer([
    {
      jsonrpc: '2.0',
      id: 'queued-cancel',
      method: 'tools/call',
      params: { name: 'consilium_list_agents', arguments: {} }
    },
    {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'queued-cancel' }
    }
  ]);

  assert.equal(responses.length, 0);
});

test('init_free с force без confirm отклоняется без записи', async () => {
  const response = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'consilium_init_free',
      arguments: { apply: true, force: true }
    }
  });

  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /confirm/i);
});

function writeModelCache(file) {
  const model = {
    id: 'opencode/security-test-model',
    providerID: 'opencode',
    modelID: 'security-test-model',
    name: 'Security Test Model',
    context: 200000,
    outputLimit: 8192,
    reasoning: false,
    toolCall: true,
    structuredOutput: false,
    releaseDate: '2026-01-01',
    canonicalID: 'security-test-model',
    score: 0,
    available: true,
    source: 'builtin'
  };
  writeFileSync(
    file,
    JSON.stringify({ fetchedAt: Date.now(), models: [model], sources: [] }),
    'utf8'
  );
}

test('init_free с confirm создаёт .bak перед перезаписью opencode.json', async () => {
  const dir = makeTemp('consilium-init-free-');
  const previousCwd = process.cwd();
  const previousCache = process.env.CONSILIUM_MODELS_CACHE;
  const previousXdg = process.env.XDG_CONFIG_HOME;
  const opencodePath = path.join(dir, 'opencode.json');
  const original = `${JSON.stringify({ agent: { custom: { model: 'keep/me' } } }, null, 2)}\n`;

  try {
    writeFileSync(opencodePath, original, 'utf8');
    writeModelCache(path.join(dir, 'models-cache.json'));
    process.env.CONSILIUM_MODELS_CACHE = path.join(dir, 'models-cache.json');
    process.env.XDG_CONFIG_HOME = path.join(dir, 'xdg');
    process.chdir(dir);

    const response = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'consilium_init_free',
        arguments: { apply: true, force: true, confirm: true }
      }
    });

    assert.ok(response.result, JSON.stringify(response));
    assert.notEqual(response.result.isError, true, response.result.content?.[0]?.text);
    assert.ok(existsSync(`${opencodePath}.bak`));
    assert.equal(readFileSync(`${opencodePath}.bak`, 'utf8'), original);
  } finally {
    process.chdir(previousCwd);
    if (previousCache === undefined) delete process.env.CONSILIUM_MODELS_CACHE;
    else process.env.CONSILIUM_MODELS_CACHE = previousCache;
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveInside отклоняет .. и абсолютный путь вне базы', () => {
  const base = makeTemp('consilium-paths-');
  const outside = makeTemp('consilium-outside-');
  try {
    assert.throws(
      () => resolveInside(base, '../escape.txt', 'candidate'),
      PathContainmentError
    );
    assert.throws(
      () => resolveInside(base, path.join(outside, 'escape.txt'), 'candidate'),
      PathContainmentError
    );
    assert.equal(isInside(base, path.join('nested', 'file.txt')), true);
    assert.equal(isInside(base, '../escape.txt'), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveInside отклоняет симлинк, ведущий наружу', t => {
  const base = makeTemp('consilium-paths-link-');
  const outside = makeTemp('consilium-outside-link-');
  const link = path.join(base, 'link');
  try {
    try {
      symlinkSync(outside, link, 'junction');
    } catch (error) {
      const code = error && error.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'UNKNOWN') {
        t.skip(`symlink creation is not permitted: ${code}`);
        return;
      }
      throw error;
    }

    assert.throws(
      () => resolveInside(base, path.join('link', 'escape.txt'), 'candidate'),
      PathContainmentError
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('duplicate pending MCP ids cannot inherit queued cancellation', async () => {
  const call = id => ({jsonrpc:'2.0', id, method:'tools/call', params:{name:'consilium_list_agents',arguments:{}}});
  const replies = await runServer([
    call('same'), call('same'), call(1), call('1'),
    {jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'same'}}
  ]);
  assert.equal(replies.filter(r=>r.error?.code===-32600).length,1);
  assert.equal(replies.find(r=>r.error)?.id,null);
  assert.ok(replies.find(r=>r.id===1)?.result);
  assert.ok(replies.find(r=>r.id==='1')?.result);
  assert.equal(replies.filter(r=>r.id==='same').length,0);
});
test('MCP rejects null, compound and unsafe numeric tool ids', async()=>{
  const replies=await runServer([null, {}, 1.5, 9007199254740992].map(id=>({jsonrpc:'2.0',id,method:'tools/call',params:{name:'consilium_list_agents',arguments:{}}})));
  assert.equal(replies.length,4);assert.ok(replies.every(r=>r.error?.code===-32600&&r.id===null));
});

test('MCP control methods cannot reuse a queued tool id or cancel through invalid envelopes',async()=>{
 const call={jsonrpc:'2.0',id:'owned',method:'tools/call',params:{name:'consilium_list_agents',arguments:{}}};
 const replies=await runServer([call,{jsonrpc:'2.0',id:'owned',method:'ping'},
  {jsonrpc:'1.0',method:'notifications/cancelled',params:{requestId:'owned'}},
  {jsonrpc:'2.0',id:'cancel',method:'notifications/cancelled',params:{requestId:'owned'}},
  {jsonrpc:'2.0',id:'other',method:'ping'}]);
 assert.equal(replies.filter(x=>x.error?.code===-32600&&x.id===null).length,3);
 assert.equal(replies.filter(x=>x.id==='owned'&&x.result).length,1);
 assert.ok(replies.find(x=>x.id==='other')?.result);
});
test('direct handler rejects id-less mutations and invalid protocol identities',async()=>{
 for(const r of [
  {jsonrpc:'2.0',method:'tools/call',params:{name:'consilium_init_free',arguments:{apply:true,force:true,confirm:true}}},
  {jsonrpc:'1.0',id:1,method:'ping'},{id:1,method:'ping'},
  ...[null,1.5,9007199254740992,{}].map(id=>({jsonrpc:'2.0',id,method:'ping'})),
  {jsonrpc:'2.0',id:1,method:'notifications/initialized'}
 ]){const x=await handleMcpRequest(r);assert.equal(x.error.code,-32600);assert.equal(x.id,null);}
});
test('duplicate control ids and tool/control collisions do not dispatch a second request',async()=>{
 const replies=await runServer([{jsonrpc:'2.0',id:42,method:'ping'},
  {jsonrpc:'2.0',id:42,method:'tools/list'},
  {jsonrpc:'2.0',id:42,method:'tools/call',params:{name:'consilium_list_agents',arguments:{}}},
  {jsonrpc:'2.0',id:'42',method:'ping'}]);
 assert.equal(replies.filter(x=>x.error?.code===-32600).length,2);
 assert.equal(replies.filter(x=>x.id===42&&x.result).length,1);
 assert.equal(replies.filter(x=>x.id==='42'&&x.result).length,1);
});

async function runWire(chunks){
 const stdin=new PassThrough(),stdout=new PassThrough();
 const out=[];stdout.on('data',c=>out.push(c));
 const running=startMcpServer({stdin,stdout,version:'test'});
 for(const chunk of chunks)stdin.write(chunk);
 stdin.end();await running;
 return Buffer.concat(out).toString('utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
}
test('MCP rejects duplicate JSON keys, escaped aliases and nested duplicate arguments',async()=>{
 const good='{"jsonrpc":"2.0","id":"good","method":"ping"}\n';
 const malformed=[
  '{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}\n',
  '{"jsonrpc":"2.0","id":1,"\\u0069d"\t:2,"method":"ping"}\n',
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"consilium_list_agents","arguments":{"confirm":false,"confirm":true}}}\n',
  '{"jsonrpc":"2.0","id":3,"method":"ping","params":{"deep":'+ '['.repeat(130)+'0'+']'.repeat(130)+'}}\n'
 ];
 const replies=await runWire([...malformed,good]);
 assert.equal(replies.filter(x=>x.error?.code===-32700).length,4);
 assert.equal(replies.filter(x=>x.id==='good'&&x.result).length,1);
});
test('MCP UTF-8 byte framing resynchronizes after corrupt and oversized lines, refuses unfinished EOF',async()=>{
 const valid=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:'Проверка',method:'ping',params:{a:{x:'[} \\"'},b:{x:1}}})+'\r\n');
 const split=valid.indexOf(Buffer.from('П'))+1;
 const invalid=Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":"'),Buffer.from([0xc3,0x28]),Buffer.from('","method":"ping"}\n')]);
 const replies=await runWire([invalid,Buffer.alloc(4*1024*1024,65),Buffer.from('x\n'),valid.subarray(0,split),valid.subarray(split),Buffer.from('{"jsonrpc":"2.0","id":"incomplete","method":"ping"}')]);
 assert.equal(replies.filter(x=>x.error?.code===-32700).length,3);
 assert.equal(replies.filter(x=>x.id==='Проверка'&&x.result).length,1);
 assert.ok(!replies.some(x=>x.id==='incomplete'));
});

test('MCP cumulative pending bytes reject a third 3 MiB call even below the count cap',async()=>{
 const padding='x'.repeat(3*1024*1024);
 const calls=[1,2,3].map(id=>({jsonrpc:'2.0',id,method:'tools/call',params:{name:'consilium_list_agents',arguments:{padding}}}));
 const r=await runServer(calls);
 assert.equal(r.find(x=>x.id===3).error.code,-32000);
 assert.equal(r.filter(x=>x.result).length,2);
});
test('MCP bounds IDs in bytes for both direct and wire handlers',async()=>{
 const bad={jsonrpc:'2.0',id:'Я'.repeat(129),method:'ping'};
 assert.equal((await handleMcpRequest(bad)).error.code,-32600);
 const r=await runServer([bad,{...bad,id:'Я'.repeat(128)}]);
 assert.equal(r[0].error.code,-32600);assert.ok(r.find(x=>x.id==='Я'.repeat(128)).result);
});
test('MCP stalled output stops admission rather than accumulating unbounded writes',{timeout:15000},async()=>{
 const stdin=new PassThrough(),stdout=new Writable({write(_chunk,_encoding,_callback){/* deliberate non-reader */}});
 let peak=0;const write=stdout.write.bind(stdout);
 stdout.write=(...args)=>{const r=write(...args);peak=Math.max(peak,stdout.writableLength);return r;};
 const running=assert.rejects(startMcpServer({stdin,stdout,version:'test'}),/output transport unavailable or saturated/);
 // tools/list returns a large schema. Reuse 32 distinct IDs per batch and
 // allow the already bounded control requests to settle between batches.
 for(let batch=0;batch<1000&&!stdout.destroyed;batch++){
  stdin.write(Array.from({length:32},(_,i)=>JSON.stringify({jsonrpc:'2.0',id:batch*32+i,method:'tools/list'})).join('\n')+'\n');
  await new Promise(r=>setImmediate(r));
 }
 assert.equal(stdout.destroyed,true);await running;
 assert.ok(peak>0&&peak<=8*1024*1024);stdin.destroy();
});

test('MCP stops idle admission when stdout closes or finishes without an error',{timeout:5000},async()=>{
 for(const mode of ['close','finish','already-closed']){
  const stdin=new PassThrough(),stdout=new PassThrough();
  const previousLog=console.log;
  if(mode==='already-closed'){stdout.destroy();await new Promise(r=>setImmediate(r));}
  const running=assert.rejects(startMcpServer({stdin,stdout,version:'test'}),/output transport unavailable or saturated/);
  if(mode==='close')stdout.destroy();
  if(mode==='finish')stdout.end();
  await running;
  assert.equal(stdin.listenerCount('data'),0);
  assert.equal(stdout.listenerCount('close'),0);
  assert.equal(stdout.listenerCount('finish'),0);
  assert.equal(console.log,previousLog);
  stdin.destroy();
 }
});
test('MCP applies one shared pending-request cap when control requests arrive first',async()=>{
 const controls=Array.from({length:32},(_,id)=>({jsonrpc:'2.0',id,method:'ping'}));
 const tools=Array.from({length:16},(_,id)=>({jsonrpc:'2.0',id:id+32,method:'tools/call',params:{name:'consilium_list_agents',arguments:{}}}));
 const replies=await runServer([...controls,...tools]);
 assert.equal(replies.filter(x=>x.result).length,32);
 assert.equal(replies.filter(x=>x.error?.code===-32000).length,16);
 assert.ok(replies.filter(x=>x.error?.code===-32000).every(x=>x.id>=32));
});
