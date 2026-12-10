import { describeError } from './format.js';
import {
  cancelActiveConsilium,
  getActiveRunRequestId,
  handleMcpRequest
} from './handlers.js';
import {
  DEFAULT_VERSION,
  getNotificationSink,
  jsonRpcError,
  normalizeRequestId,
  parseMcpLine,
  readLines,
  safeJson,
  setNotificationSink
} from './protocol.js';
import { isRecord } from './validation.js';

/** Максимум одновременно принятых (ожидающих или выполняющихся) tool-call. */
const MAX_PENDING_TOOL_CALLS = 16;
const MAX_PENDING_REQUESTS=32;
const MAX_CANCELLED_IDS = 256;
const MAX_PENDING_TOOL_BYTES=8*1024*1024;
const MAX_BUFFERED_OUTPUT_BYTES=8*1024*1024;
const MAX_RESPONSE_BYTES=4*1024*1024;

function requestIdKey(value: unknown): string | null {
  if (typeof value === 'string' && Buffer.byteLength(value)<=256) return `s:${value}`;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return `n:${value}`;
  return null;
}

export interface StartMcpServerOptions {
  version?: string;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
}


async function processInputRequest(
  parsed:unknown,
  send:(message:unknown)=>void,
  version:string
):Promise<void>{
  const response=await handleMcpRequest(parsed,{version});
  if(response!==null)send(response);
}

function stringifyConsoleValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  return safeJson(value);
}

function redirectConsoleLogs(): () => void {
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalDebug = console.debug;

  const writeToStderr = (...data: unknown[]): void => {
    try {
      const text = data.map(stringifyConsoleValue).join(' ');
      process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
    } catch {
      // Logging must never break the protocol.
    }
  };

  console.log = writeToStderr;
  console.info = writeToStderr;
  console.debug = writeToStderr;

  return (): void => {
    console.log = originalLog;
    console.info = originalInfo;
    console.debug = originalDebug;
  };
}

export async function startMcpServer(opts: StartMcpServerOptions = {}): Promise<void> {
  const version = opts.version ?? DEFAULT_VERSION;
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;

  const readAbort=new AbortController();
  let outputFailed=false,transportClosed=false;
  const failOutput=()=>{
    if(outputFailed)return;
    outputFailed=true;transportClosed=true;
    readAbort.abort();cancelActiveConsilium();
    // Drop a stalled output channel rather than leave a subprocess waiting
    // indefinitely for a client which is no longer reading.
    const writable=stdout as NodeJS.WritableStream&{destroy?:()=>void};
    writable.destroy?.();
  };
  const send=(message:unknown)=>{
    if(outputFailed)return;
    try{
      let line=JSON.stringify(message)+'\n';
      if(Buffer.byteLength(line)>MAX_RESPONSE_BYTES){
        const id=isRecord(message)?normalizeRequestId(message['id']):null;
        // Oversized notifications need not be queued. A request still gets a
        // small explicit failure instead of a truncated successful result.
        if(id===null)return;
        line=JSON.stringify(jsonRpcError(id,-32000,'Response exceeds limit'))+'\n';
      }
      const state=stdout as NodeJS.WritableStream&{writableLength?:number;destroyed?:boolean;writableEnded?:boolean};
      if(state.destroyed||state.writableEnded||(state.writableLength??0)+Buffer.byteLength(line)>MAX_BUFFERED_OUTPUT_BYTES){failOutput();return;}
      stdout.write(line);
    }catch{failOutput();}
  };
  const previousSink = getNotificationSink();
  setNotificationSink((message: Record<string, unknown>): void => {
    send(message);
  });

  const restoreConsole = redirectConsoleLogs();

  const onOutputError = (error: unknown): void => {
    failOutput();
    process.stderr.write(`MCP stdout error: ${describeError(error)}\n`);
  };

  const onOutputClosed=()=>failOutput();
  try {
    stdout.on('error', onOutputError);
    stdout.on('close',onOutputClosed);
    stdout.on('finish',onOutputClosed);
  } catch {
    // A custom stream may not support event listeners.
  }

  let queue: Promise<void> = Promise.resolve();
  const controls=new Set<Promise<void>>();
  let pendingToolCalls = 0,pendingBytes=0;
  const queuedIds = new Set<string>();
  const pendingIds = new Set<string>();
  const cancelledIds = new Set<string>();

  const enqueueToolCall = (parsed: unknown, id: unknown, bytes:number): void => {
    const key = requestIdKey(id);
    if (key === null || (typeof id === 'number' && !Number.isSafeInteger(id))) {
      send(jsonRpcError(null, -32600, 'Invalid Request: tool id must be a string of at most 256 bytes or safe integer'));
      return;
    }
    // Never let a second in-flight call with the same id inherit cancellation.
    // Use null for the rejection to avoid completing the original client call.
    if (pendingIds.has(key)) {
      send(jsonRpcError(null, -32600, 'Invalid Request: duplicate pending tool id'));
      return;
    }
    if (pendingToolCalls >= MAX_PENDING_TOOL_CALLS||pendingIds.size>=MAX_PENDING_REQUESTS||pendingBytes+bytes>MAX_PENDING_TOOL_BYTES) {
      send(
        jsonRpcError(normalizeRequestId(id), -32000, 'Server busy: pending tool count or byte limit')
      );
      return;
    }

    pendingIds.add(key);
    queuedIds.add(key);
    pendingToolCalls += 1;pendingBytes+=bytes;

    queue = queue
      .then(async () => {
        if (key !== null) {
          queuedIds.delete(key);
          // Отменённый до старта запрос не должен выполнять инструмент.
          if (cancelledIds.delete(key)) return;
        }
        if (transportClosed) return;
        await processInputRequest(parsed, send, version);
      })
      .catch((error: unknown) => {
        process.stderr.write(`MCP handler error: ${describeError(error)}\n`);
      })
      .finally(() => {
        pendingIds.delete(key);
        cancelledIds.delete(key);
        pendingToolCalls -= 1;pendingBytes-=bytes;
      });
  };

  const handleLine = (line: string): void => {
    if(outputFailed)return;
    let parsed: unknown;
    try {
      parsed = parseMcpLine(line);
    } catch {
      send(jsonRpcError(null, -32700, 'Parse error'));
      return;
    }

    if (isRecord(parsed)) {
      const hasId=Object.prototype.hasOwnProperty.call(parsed,'id');
      const idKey=requestIdKey(parsed['id']);
      if(parsed['jsonrpc']!=='2.0'||hasId&&idKey===null){
        send(jsonRpcError(null,-32600,'Invalid Request: version or id'));return;
      }
      if(hasId&&idKey!==null&&pendingIds.has(idKey)){
        send(jsonRpcError(null,-32600,'Invalid Request: duplicate pending id'));return;
      }
      const method = parsed['method'];
      if (method === 'notifications/cancelled') {
        if(hasId){send(jsonRpcError(null,-32600,'Invalid Request: notification must not have an id'));return;}
        const cancelParams = isRecord(parsed['params']) ? parsed['params'] : undefined;
        const target = cancelParams?.['requestId'];
        const key = requestIdKey(target);
        if (key !== null && queuedIds.has(key)) {
          cancelledIds.add(key);
          if (cancelledIds.size > MAX_CANCELLED_IDS) {
            const oldest = cancelledIds.values().next().value;
            if (typeof oldest === 'string') cancelledIds.delete(oldest);
          }
        }
        if (key !== null && target === getActiveRunRequestId()) {
          cancelActiveConsilium();
        }
        return;
      }
      if (method === 'tools/call') {
        if (!hasId) {
          send(
            jsonRpcError(null, -32600, 'Invalid Request: tools/call requires an id')
          );
          return;
        }
        enqueueToolCall(parsed, parsed['id'],Buffer.byteLength(line));
        return;
      }
    }

    // Control methods and notifications never wait behind a long council run.
    const key=isRecord(parsed)?requestIdKey(parsed['id']):null;
    // The remaining well-formed notifications have no side effects or reply.
    // Avoid accumulating promises for a notification flood.
    if(key===null&&isRecord(parsed)&&typeof parsed['method']==='string')return;
    if(key===null){send(jsonRpcError(null,-32600,'Invalid Request'));return;}
    const bytes=Buffer.byteLength(line);
    if(pendingIds.size>=MAX_PENDING_REQUESTS||pendingBytes+bytes>MAX_PENDING_TOOL_BYTES){
      send(jsonRpcError(normalizeRequestId(isRecord(parsed)?parsed['id']:undefined),-32000,'Server busy: too many pending requests'));return;
    }
    pendingIds.add(key);pendingBytes+=bytes;
    const control=processInputRequest(parsed, send, version).catch((error:unknown)=>{
      process.stderr.write('MCP control handler error: '+describeError(error)+'\n');
    }).finally(()=>{pendingIds.delete(key);pendingBytes-=bytes;controls.delete(control);});
    controls.add(control);
  };

  function cleanup(): void {
    setNotificationSink(previousSink);
    restoreConsole();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    try {
      stdout.off('error', onOutputError);
      stdout.off('close',onOutputClosed);
      stdout.off('finish',onOutputClosed);
    } catch {
      // Ignore streams without removeListener support.
    }
  }

  const drain=()=>Promise.all([queue,...controls]);
  let shuttingDown=false;
  function onSignal(): void {
    if(shuttingDown)return;
    shuttingDown=true;transportClosed=true;
    readAbort.abort();cancelActiveConsilium();
    const timer=setTimeout(()=>{cleanup();process.exit(1);},15000);
    void drain().then(()=>{clearTimeout(timer);cleanup();process.exit(0);},()=>{clearTimeout(timer);cleanup();process.exit(1);});
  }

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const state=stdout as NodeJS.WritableStream&{destroyed?:boolean;writableEnded?:boolean;closed?:boolean};
    if(state.destroyed||state.writableEnded||state.closed)failOutput();
    await readLines(stdin, handleLine, () => {
      send(
        jsonRpcError(null, -32700, 'Parse error: input line exceeds 4 MiB')
      );
    },()=>send(jsonRpcError(null,-32700,'Parse error: invalid UTF-8 or incomplete frame')),readAbort.signal);
    // Транспорт закрыт — отменяем активный запуск, не начинаем новые и не висим дольше таймаута.
    transportClosed = true;
    cancelActiveConsilium();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([
        drain(),
        new Promise<never>((_,rejectTimeout)=>{
          timer=setTimeout(()=>rejectTimeout(Error('MCP shutdown cleanup unconfirmed')),15000);
        })
      ]);
    }finally{if(timer!==undefined)clearTimeout(timer);}
  } finally {
    cleanup();
  }
  if(outputFailed)throw Error('MCP output transport unavailable or saturated');
}
