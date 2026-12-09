/** Bounded observation after owned child exit. No PID lookup or socket eviction. */
import {createConnection} from 'node:net';
export async function confirmLoopbackClosed(port:number):Promise<boolean>{
 if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error('Invalid loopback port');
 for(let i=0;i<3;i++){
  const state=await new Promise<boolean>(resolve=>{
   const s=createConnection({host:'127.0.0.1',port});let done=false;
   const finish=(closed:boolean)=>{if(done)return;done=true;s.destroy();resolve(closed);};
   s.setTimeout(300);
   s.once('connect',()=>finish(false));s.once('timeout',()=>finish(false));s.once('error',(e:NodeJS.ErrnoException)=>finish(e.code==='ECONNREFUSED'));
  });
  if(state)return true;
  if(i<2)await new Promise<void>(r=>setTimeout(r,150));
 }
 return false;
}
