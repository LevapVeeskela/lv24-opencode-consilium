import { describeError } from './format.js';
import { isRecord } from './validation.js';

export const DEFAULT_VERSION = '1.14.0';
export const SERVER_NAME = 'lv24-opencode-consilium';
export const MAX_LINE_BYTES = 4 * 1024 * 1024;
export const FALLBACK_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  '2024-11-05',
  '2025-03-26',
  '2025-06-18'
];

export type ProgressToken = string | number;
export type RequestId = string | number | null;
export type NotificationSink = (message: Record<string, unknown>) => void;

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: RequestId;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: RequestId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface InitializeResult {
  protocolVersion: string;
  capabilities: {
    tools: { listChanged: boolean };
    logging: Record<string, never>;
  };
  serverInfo: { name: string; version: string };
  instructions: string;
}

let notificationSink: NotificationSink | null = null;

export function getNotificationSink(): NotificationSink | null {
  return notificationSink;
}

export function setNotificationSink(sink: NotificationSink | null): void {
  notificationSink = sink;
}

export function emitNotification(message: Record<string, unknown>): void {
  const sink = notificationSink;
  if (sink === null) return;
  try {
    sink(message);
  } catch {
    // Progress notifications are best-effort.
  }
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function jsonRpcSuccess(id: RequestId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(
  id: RequestId,
  code: number,
  message: string,
  data?: unknown
): JsonRpcFailure {
  return data === undefined
    ? { jsonrpc: '2.0', id, error: { code, message } }
    : { jsonrpc: '2.0', id, error: { code, message, data } };
}

export function normalizeRequestId(value: unknown): RequestId {
  if (typeof value === 'string' && Buffer.byteLength(value)<=256 || typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return null;
}

export function extractProgressToken(
  params: Record<string, unknown>
): ProgressToken | undefined {
  const meta = params['_meta'];
  if (!isRecord(meta)) return undefined;
  const token = meta['progressToken'];
  if (typeof token === 'string' || typeof token === 'number') return token;
  return undefined;
}

export {parseStrictJson as parseMcpLine} from '../../shared/strict-json.js';

/** Byte-bounded newline framing. Invalid UTF-8 and unfinished EOF frames
 * are never silently repaired into executable requests. */
export function readLines(
  stream:NodeJS.ReadableStream,
  onLine:(line:string)=>void,
  onOversizedLine:()=>void,
  onInvalidLine:()=>void=()=>{},
  signal?:AbortSignal
):Promise<void>{
  return new Promise<void>(resolve=>{
    let buffer=Buffer.alloc(0),size=0,discarding=false,finished=false;
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    function finish(){
      if(finished)return;finished=true;
      signal?.removeEventListener('abort',onAbort);
      stream.off('data',onData);stream.off('end',onEnd);
      stream.off('close',finish);stream.off('error',onError);
      resolve();
    }
    function append(bytes:Buffer){
      if(discarding)return;
      if(size+bytes.length>MAX_LINE_BYTES){
        size=0;discarding=true;onOversizedLine();return;
      }
      if(size+bytes.length>buffer.length){
        const grown=Buffer.alloc(Math.min(MAX_LINE_BYTES,Math.max(1024,buffer.length*2,size+bytes.length)));
        buffer.copy(grown,0,0,size);buffer=grown;
      }
      bytes.copy(buffer,size);size+=bytes.length;
    }
    function complete(){
      if(!discarding){
        let line:string|undefined;
        try{line=decoder.decode(buffer.subarray(0,size));}catch{onInvalidLine();}
        if(line!==undefined&&line.trim().length)onLine(line.endsWith('\r')?line.slice(0,-1):line);
      }
      size=0;discarding=false;
    }
    function onData(chunk:Buffer|string){
      const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk;
      let start=0;
      while(start<bytes.length&&!finished){
        const end=bytes.indexOf(10,start);
        if(end===-1){append(bytes.subarray(start));break;}
        append(bytes.subarray(start,end));complete();start=end+1;
      }
    }
    function onEnd(){
      // MCP stdio messages must be newline-delimited. A truncated final
      // request, even if it happens to contain valid JSON, is not dispatched.
      if(size&&!discarding)onInvalidLine();
      finish();
    }
    function onError(error:unknown){
      process.stderr.write('MCP stdin error: '+describeError(error)+'\n');finish();
    }
    function onAbort(){stream.pause();finish();}
    const state=stream as NodeJS.ReadableStream&{readableEnded?:boolean;destroyed?:boolean};
    if(signal?.aborted||state.readableEnded===true||state.destroyed===true){resolve();return;}
    signal?.addEventListener('abort',onAbort,{once:true});
    stream.on('data',onData);stream.on('end',onEnd);
    stream.on('close',finish);stream.on('error',onError);
  });
}
