/** Private one-shot data plane. The owner's stdin and stdout remain exclusively
 * its lifetime and OS cleanup protocol. No task or report goes through argv or disk. */
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer,Socket} from 'node:net';
import {parseStrictJson} from '../shared/strict-json.js';

const host='127.0.0.1',requestLimit=512*1024,reportLimit=65536,tokenSize=32;
const decode=(b:Buffer):unknown=>parseStrictJson(new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(b));
const encode=(v:unknown,limit:number)=>{
 const bytes=Buffer.from(JSON.stringify(v));
 if(!bytes.length||bytes.length>limit)throw Error('Worker message limit');
 return bytes;
};

// Per-invocation key stays in memory. Domain-separated MACs bind the worker
// nonce to the exact request, then the request tag to the exact report.
function tag(key:Buffer,role:'hello'|'request'|'report',context:Buffer,body:Buffer=Buffer.alloc(0)){
 return createHmac('sha256',key).update('consilium-worker-v1/'+role+'\0').update(context).update(body).digest();
}

export async function openWorkerChannel(request:unknown){
 const manifest=encode(request,requestLimit),key=randomBytes(tokenSize);
 let peer:Socket|undefined,report:unknown,failed=false;
 const server=createServer({allowHalfOpen:true});
 const closed=new Promise<void>(resolve=>server.once('close',resolve));
 const fail=()=>{failed=true;peer?.destroy();};
 server.maxConnections=1;
 server.on('connection',socket=>{
  if(peer){socket.destroy();return;}
  peer=socket;server.close();
  let requestTag:Buffer|undefined,received=0;
  const data=Buffer.alloc(tokenSize+reportLimit);
  socket.on('error',fail);
  socket.on('data',(chunk:Buffer)=>{
   if(failed||received+chunk.length>(requestTag?data.length:2*tokenSize)){fail();return;}
   chunk.copy(data,received);received+=chunk.length;
   if(!requestTag&&received===2*tokenSize){
    const nonce=data.subarray(0,tokenSize);
    if(!timingSafeEqual(data.subarray(tokenSize,received),tag(key,'hello',nonce))){fail();return;}
    requestTag=tag(key,'request',nonce,manifest);received=0;
    socket.write(Buffer.concat([requestTag,manifest,Buffer.from('\n')]));
   }
  });
  socket.once('end',()=>{
   const body=data.subarray(tokenSize,received);
   if(!requestTag||!body.length||!timingSafeEqual(data.subarray(0,tokenSize),tag(key,'report',requestTag,body))){fail();return;}
   try{report=decode(body);socket.end();}catch{fail();}
  });
 });
 await new Promise<void>((resolve,reject)=>{
  server.once('error',reject);
  server.listen({host,port:0,exclusive:true},()=>{server.off('error',reject);resolve();});
 });
 server.on('error',fail);
 const address=server.address();
 if(!address||typeof address==='string'){server.close();throw Error('Worker listener unavailable');}
 return {
  env:{CONSILIUM_WORKER_PORT:String(address.port),CONSILIUM_WORKER_KEY:key.toString('hex')},
  get failed(){return failed;},
  get report(){return failed?undefined:report;},
  async close(){if(server.listening)server.close();peer?.destroy();await closed;}
 };
}

export async function serveWorkerChannel(run:(request:unknown)=>Promise<unknown>){
 const port=Number(process.env.CONSILIUM_WORKER_PORT),key=process.env.CONSILIUM_WORKER_KEY;
 delete process.env.CONSILIUM_WORKER_PORT;delete process.env.CONSILIUM_WORKER_KEY;
 if(!Number.isSafeInteger(port)||port<1||port>65535||!key||!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid worker channel');
 const secret=Buffer.from(key,'hex'),nonce=randomBytes(tokenSize);
 const socket=new Socket({allowHalfOpen:true});
 const data=Buffer.alloc(tokenSize+requestLimit+1);
 let received=0,started=false,sent=false;
 await new Promise<void>((resolve,reject)=>{
  const fail=()=>{socket.destroy();reject(Error('Worker channel failed'));};
  socket.on('error',fail);
  socket.once('end',()=>{if(sent)resolve();else fail();});
  socket.once('close',()=>{if(!sent)fail();});
  socket.on('data',(chunk:Buffer)=>{
   if(started||received+chunk.length>data.length){fail();return;}
   chunk.copy(data,received);received+=chunk.length;
   const end=data.subarray(tokenSize,received).indexOf(10);
   if(end<0)return;
   if(tokenSize+end+1!==received){fail();return;}
   const body=data.subarray(tokenSize,received-1),requestTag=data.subarray(0,tokenSize);
   if(!timingSafeEqual(requestTag,tag(secret,'request',nonce,body))){fail();return;}
   started=true;
   void (async()=>{
    const result=await run(decode(body));
    const reply=encode(result,reportLimit);
    sent=true;socket.end(Buffer.concat([tag(secret,'report',requestTag,reply),reply]));
   })().catch(fail);
  });
  socket.connect({host,port},()=>socket.write(Buffer.concat([nonce,tag(secret,'hello',nonce)])));
 });
}
