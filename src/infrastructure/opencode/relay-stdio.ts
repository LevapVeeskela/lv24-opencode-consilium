import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import {parseStrictJson} from '../../shared/strict-json.js';
import { isRecord } from '../../shared/record.js';
import type { RelayTransport,RelayTool } from '../../domain/council/relay-transport.js';
export type RdcTool='start_agent_run'|'read_agent_stream'|'stop_agent_run';
export type RdcTransport=(tool:RdcTool,args:Record<string,unknown>,timeoutMs:number,signal?:AbortSignal)=>Promise<unknown>;
export type ClusterTool='list_devices'|'execute_command';
export type ClusterTransport=(tool:ClusterTool,args:Record<string,unknown>,timeoutMs:number,signal?:AbortSignal)=>Promise<unknown>;
type GatewayTool=RelayTool|RdcTool|ClusterTool;
type GatewayTransport=(tool:GatewayTool,args:Record<string,unknown>,timeoutMs:number,signal?:AbortSignal)=>Promise<unknown>;
import { buildSpawnSpec } from './spawn.js';
import {killProcessTree,killTimers} from './controller.js';

/** Explicitly configured local relay-mcp executable; no gateway credentials. */
function createGatewayStdioTransport(command: string, args: readonly string[] = [],maxRpcMs=25000): GatewayTransport {
  if (!isAbsolute(command) || args.length > 16 || args.some(a=>a.length>4096)) throw new Error('Relay requires an explicit absolute executable path and bounded arguments');
  const spec = buildSpawnSpec(command,[...args]);
  return (tool, input, timeoutMs,signal) => new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('Relay cancelled'));return;}
    const child = spawn(spec.command,spec.args,{stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false,detached:process.platform!=='win32',windowsVerbatimArguments:spec.windowsVerbatimArguments});
    const decoder = new TextDecoder('utf8',{fatal:true,ignoreBOM:true});
    let buffer = '', bytes = 0, phase = 0, settled = false,closed=false,completed=false;
    let finalError:Error|undefined,finalValue:unknown,cleanupTimer:ReturnType<typeof setTimeout>|undefined,graceTimer:ReturnType<typeof setTimeout>|undefined;
    const complete=()=>{
      if(completed)return;completed=true;
      if(cleanupTimer!==undefined)clearTimeout(cleanupTimer);
      if(graceTimer!==undefined)clearTimeout(graceTimer);
      signal?.removeEventListener('abort',cancel);
      if(finalError)reject(finalError);else resolve(finalValue);
    };
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;finalError=error;finalValue=value;
      clearTimeout(timer);
      if(error)child.stdin.destroy();else child.stdin.end();
      child.stdout.destroy();
      if(closed){complete();return;}
      // A response is not proof that the local gateway process has exited.
      // Wait for its close event; a bounded failure is preferable to success
      // while the gateway still owns handles. This is not tree attestation.
      cleanupTimer=setTimeout(()=>{finalError??=new Error('Relay executable cleanup unconfirmed');complete();},3000);
      const terminate=()=>{if(child.exitCode===null&&child.signalCode===null)killProcessTree(child);};
      if(error)terminate();else graceTimer=setTimeout(terminate,250);
    };
    const cancel=()=>{if(settled){finalError??=new Error('Relay cancelled');}else finish(new Error('Relay cancelled'));};
    const timer = setTimeout(()=>finish(new Error('Relay stdio request timed out')),Math.max(1,Math.min(timeoutMs,maxRpcMs)));
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value)+'\n');
    child.on('error',()=>finish(new Error('Relay executable could not be started')));
    child.stdin.on('error',()=>finish(new Error('Relay stdin failed')));
    child.stdout.on('error',()=>finish(new Error('Relay stdout failed')));
    child.on('close',()=>{closed=true;const killer=killTimers.get(child);if(killer){clearTimeout(killer);killTimers.delete(child);}if(settled)complete();else finish(new Error('Relay executable closed before response'));});
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted){cancel();return;}
    child.stdout.on('data',(chunk: Buffer)=>{
      if(settled) return;
      bytes += chunk.length;
      if(bytes>1024*1024) {finish(new Error('Relay response exceeds limit'));return;}
      try{buffer += decoder.decode(chunk,{stream:true});}catch{finish(new Error('Invalid relay UTF-8'));return;}
      for (;;) {
        const end = buffer.indexOf('\n');
        if(end<0) break;
        const line=buffer.slice(0,end); buffer=buffer.slice(end+1);
        if(/^[ \t\r]*$/.test(line)) continue;
        try {
          const response: unknown = parseStrictJson(line);
          if(!isRecord(response) || response.jsonrpc!=='2.0') throw new Error('protocol');
          if(response.id===undefined){if(typeof response.method!=='string'||!response.method.trim()||response.result!==undefined||response.error!==undefined)throw Error('Invalid notification');continue;}
          if(response.error!==undefined || !isRecord(response.result)) throw new Error('RPC failure');
          if(phase===0 && response.id===1) {
            if(response.result.protocolVersion!=='2024-11-05') throw new Error('protocol version');
            phase=1;
            send({jsonrpc:'2.0',method:'notifications/initialized'});
            send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:tool,arguments:input}});
          } else if(phase===1 && response.id===2) {
            const result=response.result;
            if(result.isError!==undefined&&result.isError!==false) throw new Error('tool failed');
            if(!Array.isArray(result.content)||result.content.length!==1||!isRecord(result.content[0])||result.content[0].type!=='text'||typeof result.content[0].text!=='string') throw new Error('tool content');
            finish(undefined,parseStrictJson(result.content[0].text));
            return;
          } else throw new Error('unexpected response ID');
        } catch {finish(new Error('Relay MCP protocol/tool failure'));return;}
      }
    });
    send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'lv24-opencode-consilium',version:'1'}}});
  });
}

export function createRelayStdioTransport(command:string,args:readonly string[]=[]):RelayTransport{return createGatewayStdioTransport(command,args);}
export function createRdcStdioTransport(command:string,args:readonly string[]=[]):RdcTransport{return createGatewayStdioTransport(command,args);}
export function createClusterStdioTransport(command:string,args:readonly string[]=[]):ClusterTransport{return createGatewayStdioTransport(command,args,120000);}
