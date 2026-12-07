import { redactSecrets, redactHighConfidenceSecrets } from '../shared/redact.js';
import { isRecord } from '../shared/record.js';

export type RelayTool = 'relay_create_thread' | 'relay_post' | 'relay_read' | 'relay_set_status' | 'relay_list_threads';
export type RelayTransport = (tool: RelayTool, args: Record<string, unknown>, timeoutMs: number, signal?:AbortSignal) => Promise<unknown>;

export interface RelayReviewOptions {
  body: string;
  reviewer: string;
  timeoutMs: number;
  localOnly?: boolean;
  signal?:AbortSignal;
}
export interface RelayReviewResult {
  threadId: string;
  requestId: string;
  replyId?: string;
  review?: string;
  status: 'completed' | 'timeout' | 'closed' | 'cancelled';
  cleanup: 'closed' | 'failed';
}

function id(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) throw new Error('Invalid relay ID');
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Invalid relay response');
  return value;
}
function sequence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid relay cursor');
  return value;
}

const SENDER = 'local:consilium';
/** Bound even a transport which ignores the deadline or cancellation signal. */
export async function boundedTransport(transport:RelayTransport,tool:RelayTool,args:Record<string,unknown>,ms:number,signal?:AbortSignal):Promise<unknown>{
  if(signal?.aborted)throw new Error('Relay cancelled');
  return new Promise((resolve,reject)=>{
    const callController=new AbortController();
    const stop=()=>{callController.abort();finish(new Error('Relay cancelled'));};
    const timer=setTimeout(()=>{callController.abort();finish(new Error('Relay transport deadline reached'));},Math.max(1,ms));
    let settled=false;
    const finish=(error?:unknown,value?:unknown)=>{
      if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);
      if(error!==undefined)reject(error);else resolve(value);
    };
    signal?.addEventListener('abort',stop,{once:true});
    if(signal?.aborted){stop();return;}
    Promise.resolve().then(()=>{if(callController.signal.aborted||settled)throw new Error('Relay cancelled');return transport(tool,args,ms,callController.signal);}).then(v=>finish(undefined,v),e=>finish(e instanceof Error?e:new Error('Relay transport failed')));
  });
}

/**
 * Explicit outbound review, not automatic export of a run. Treat remote replies
 * as untrusted data. Only a correlated result/review from the chosen label is
 * accepted; labels are not cryptographically authenticated individual agents.
 */
export async function requestRelayReview(transport: RelayTransport, options: RelayReviewOptions): Promise<RelayReviewResult> {
  if (options.localOnly) throw new Error('localOnly forbids Agent Bus network export');
  if (!/^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(options.reviewer) || options.reviewer === SENDER) throw new Error('Invalid reviewer label');
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 600000) throw new Error('Relay timeout must be 1000..600000 ms');
  const body = redactSecrets(options.body).trim();
  if (!body || Buffer.byteLength(body, 'utf8') > 32768) throw new Error('Relay body must contain 1..32768 UTF-8 bytes after redaction');
  const deadline = performance.now() + options.timeoutMs;
  const remaining = () => Math.max(0, Math.floor(deadline - performance.now()));
  const invoke = async (tool: RelayTool, args: Record<string, unknown>) => {
    const ms = remaining();
    if (ms <= 0) throw new Error('Relay review deadline reached');
    return record(await boundedTransport(transport,tool,args,ms,options.signal));
  };
  let threadId: string | undefined;
  let result: RelayReviewResult | undefined;
  try {
    const created = await invoke('relay_create_thread', {
      title: 'Consilium independent review',
      participants: [SENDER,options.reviewer],
      maxTurns: 6,
      ttlSeconds: Math.max(60,Math.ceil(options.timeoutMs/1000)+60)
    });
    threadId = id(record(created.thread).id);
    const posted = await invoke('relay_post', {threadId,fromAgent:SENDER,toAgent:options.reviewer,intent:'review',body});
    const request = record(posted.message);
    const requestId = id(request.id);
    if (request.threadId !== threadId || request.fromAgent !== SENDER || request.toAgent !== options.reviewer) throw new Error('Relay post correlation failed');
    let cursor = sequence(request.seq);
    result = {threadId,requestId,status:'timeout',cleanup:'failed'};
    while (remaining() > 100 && !options.signal?.aborted) {
      const page = await invoke('relay_read',{threadId,afterSeq:cursor,limit:50,waitMs:Math.min(1000,Math.max(0,remaining()-100))});
      const thread = record(page.thread);
      if (thread.id !== threadId || !Array.isArray(page.messages)) throw new Error('Invalid relay page');
      if(page.messages.length>50)throw new Error('Invalid relay page size');
      let candidate: {id:string;body:string}|undefined;
      for (const item of page.messages) {
        const message = record(item);
        const seq = sequence(message.seq);
        if (message.threadId !== threadId || seq <= cursor) throw new Error('Invalid relay message sequence');
        cursor = seq;
        if (message.fromAgent === options.reviewer && message.toAgent === SENDER &&
            message.replyTo === requestId && (message.intent === 'result' || message.intent === 'review') &&
            typeof message.body === 'string' && message.body.length > 0 && Buffer.byteLength(message.body,'utf8') <= 32768) {
          if(candidate!==undefined)throw new Error('Ambiguous correlated relay replies');
          candidate={id:id(message.id),body:message.body};
        }
      }
      if (sequence(page.nextSeq) !== cursor) throw new Error('Invalid relay next cursor');
      if(options.signal?.aborted){result.status='cancelled';return result;}
      if(candidate!==undefined){
        result.replyId=candidate.id;
        result.review=redactHighConfidenceSecrets(candidate.body);
        result.status='completed';
        return result;
      }
      if (thread.status !== 'open') { result.status = 'closed'; break; }
      // A transport that responds immediately with an empty page must not busy-loop.
      if (page.messages.length === 0) await new Promise(resolve=>setTimeout(resolve, Math.min(100,remaining())));
    }
    if(options.signal?.aborted)result.status='cancelled';
    return result;
  } catch (error) {
    if(result&&options.signal?.aborted){result.status='cancelled';return result;}
    if (result && remaining() <= 2) return result;
    throw error;
  } finally {
    if (threadId !== undefined) {
      try {
        const closed = record(await boundedTransport(transport,'relay_set_status',{threadId,status:'closed'},5000));
        if (record(closed.thread).id !== threadId || record(closed.thread).status !== 'closed') throw new Error('Relay close not confirmed');
        if (result) result.cleanup = 'closed';
      } catch {
        // TTL is the final fallback; report an unconfirmed close on returned results.
        if (result) result.cleanup = 'failed';
      }
    }
  }
}
