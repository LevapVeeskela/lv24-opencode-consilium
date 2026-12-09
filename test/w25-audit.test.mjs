import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {confirmLoopbackClosed} from '../dist/infrastructure/managed-port-cleanup.js';
test('post-exit port observation distinguishes closed from foreign listener and never stops it',async t=>{
 const server=createServer(s=>s.end());
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 t.after(()=>{if(server.listening)server.close();});
 assert.equal(await confirmLoopbackClosed(port),false);
 assert.equal(server.listening,true);
 await new Promise(r=>server.close(r));
 assert.equal(await confirmLoopbackClosed(port),true);
 await assert.rejects(()=>confirmLoopbackClosed(1),/Invalid loopback/);
});
