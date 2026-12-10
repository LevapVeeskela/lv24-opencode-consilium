/** Bounded SSE accumulator; a terminal event and exact reported identity are required. */
import {isRecord} from '../shared/record.js';
import {parseStrictJson} from '../shared/strict-json.js';
import {PROVIDERS,type ProviderRoute} from '../domain/models/providers.js';
export function createProviderStream(route:ProviderRoute,start=performance.now()){
  const protocol=PROVIDERS[route.provider].protocol,expected=route.expectedReportedModel??route.model;
  let bytes=0,buf='',data:string[]=[],text='',reported:string|undefined,usage:Record<string,unknown>={},finish:string|undefined,terminal=false,started=false,block:number|undefined,ttftMs:number|null=null,frames=0;
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const identity=(v:unknown)=>{if(v===undefined)return;if(v!==expected)throw new Error('Stream model mismatch');reported=v as string;};
  const add=(v:unknown)=>{if(v===undefined||v===null||v==='')return;if(typeof v!=='string'||finish!==undefined)throw new Error('Invalid text delta');if(ttftMs===null)ttftMs=Math.round(performance.now()-start);text+=v;if(text.length>16000||Buffer.byteLength(text)>30000)throw new Error('Stream output limit');};
  const tokenFields=new Set(['input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens','prompt_tokens','completion_tokens','promptTokenCount','candidatesTokenCount','thoughtsTokenCount']);
  const merge=(v:unknown)=>{
    if(v===undefined||v===null)return;
    if(!isRecord(v))throw Error('Invalid stream usage');
    for(const [k,n] of Object.entries(v)){
      if(!tokenFields.has(k)&&k!=='cost')continue;
      if(typeof n!=='number'||!Number.isFinite(n)||n<0||k!=='cost'&&!Number.isSafeInteger(n))throw Error('Invalid cumulative usage');
      const previous=usage[k];if(typeof previous==='number'&&n<previous)throw Error('Regressive cumulative usage');
    }
    usage={...usage,...v};
  };
  const end=(v:unknown,wanted:string)=>{if(v===undefined||v===null)return;if(v!==wanted||finish!==undefined)throw new Error('Incomplete stream');finish=wanted;};
  const event=(raw:string)=>{
    if(++frames>16384||terminal)throw new Error('Invalid terminal stream');
    if(raw==='[DONE]'){if(protocol==='anthropic'||protocol==='gemini'||finish!=='stop')throw new Error('Unexpected DONE');terminal=true;return;}
    const v:unknown=parseStrictJson(raw);
    if(!isRecord(v)||v.error!==undefined)throw new Error('Stream error');
    if(protocol==='anthropic'){
      if(v.type==='ping')return;
      if(v.type==='message_start'){
        if(started||!isRecord(v.message)||v.message.role!=='assistant'||!Array.isArray(v.message.content)||v.message.content.length)throw new Error('Invalid message start');
        started=true;identity(v.message.model);merge(v.message.usage);
      }else if(!started)throw new Error('Missing message start');
      else if(v.type==='content_block_start'){
        if(block!==undefined||finish!==undefined||!Number.isSafeInteger(v.index)||!isRecord(v.content_block)||v.content_block.type!=='text')throw new Error('Non-text block');
        block=v.index as number;add(v.content_block.text);
      }else if(v.type==='content_block_delta'){
        if(block===undefined||v.index!==block||!isRecord(v.delta)||v.delta.type!=='text_delta')throw new Error('Invalid block delta');
        add(v.delta.text);
      }else if(v.type==='content_block_stop'){
        if(block===undefined||v.index!==block)throw new Error('Invalid block stop');block=undefined;
      }else if(v.type==='message_delta'){
        if(block!==undefined||!isRecord(v.delta))throw new Error('Invalid message delta');
        end(v.delta.stop_reason==='stop_sequence'?'end_turn':v.delta.stop_reason,'end_turn');merge(v.usage);
      }else if(v.type==='message_stop'){
        if(finish!=='end_turn'||block!==undefined)throw new Error('Incomplete message');terminal=true;
      }else throw new Error('Unsupported event');
    }else if(protocol==='gemini'){
      identity(v.modelVersion);merge(v.usageMetadata);
      if(v.promptFeedback!==undefined&&isRecord(v.promptFeedback)&&v.promptFeedback.blockReason)throw new Error('Blocked stream');
      if(!Array.isArray(v.candidates)||v.candidates.length>1)throw new Error('Invalid candidates');
      if(!v.candidates.length)return;
      if(finish!==undefined)throw Error('Candidate after finish');
      const c=v.candidates[0];if(!isRecord(c)||c.index!==undefined&&c.index!==0)throw new Error('Invalid candidate');
      if(c.content!==undefined){
        if(!isRecord(c.content)||!Array.isArray(c.content.parts))throw new Error('Invalid parts');
        for(const p of c.content.parts){if(!isRecord(p)||typeof p.text!=='string'||p.thought===true||p.functionCall!==undefined)throw new Error('Non-text part');add(p.text);}
      }
      end(c.finishReason,'STOP');
    }else{
      identity(v.model);merge(v.usage);
      if(!Array.isArray(v.choices)||v.choices.length>1)throw new Error('Invalid stream choices');
      if(!v.choices.length)return;
      if(finish!==undefined)throw Error('Choice after finish');
      const c=v.choices[0];
      if(!isRecord(c)||c.index!==0||!isRecord(c.delta)||c.delta.tool_calls!==undefined&&c.delta.tool_calls!==null||c.delta.function_call!==undefined&&c.delta.function_call!==null||c.delta.role!==undefined&&c.delta.role!=='assistant'||c.delta.refusal)throw new Error('Non-text chat delta');
      add(c.delta.content);end(c.finish_reason,'stop');
    }
  };
  const line=(s:string)=>{
    if(s.endsWith('\r'))s=s.slice(0,-1);
    if(!s){if(data.length){event(data.join('\n'));data=[];}return;}
    if(s.startsWith(':'))return;
    if(s.startsWith('data:')){data.push(s.slice(5).replace(/^ /,''));return;}
    if(s.startsWith('event:')||s.startsWith('id:')||s.startsWith('retry:'))return;
    throw new Error('Invalid SSE line');
  };
  const drain=()=>{for(;;){const i=buf.indexOf('\n');if(i<0)break;line(buf.slice(0,i));buf=buf.slice(i+1);}};
  return {push(chunk:Buffer){bytes+=chunk.length;if(bytes>2*1024*1024)throw new Error('Stream size limit');buf+=decoder.decode(chunk,{stream:true});drain();},end(){
    buf+=decoder.decode();drain();
    if(buf||data.length)throw new Error('Truncated SSE frame');
    if(protocol==='gemini'?finish!=='STOP':!terminal)throw new Error('Missing terminal');
    if(!reported||!text.trim())throw new Error('Missing stream text or identity');
    const value=protocol==='anthropic'?{model:reported,stop_reason:'end_turn',content:[{type:'text',text}],usage}:protocol==='gemini'?{modelVersion:reported,candidates:[{finishReason:'STOP',content:{parts:[{text}]}}],usageMetadata:usage}:{model:reported,choices:[{finish_reason:'stop',message:{role:'assistant',content:text}}],usage};
    return {value,ttftMs};
  }};
}
