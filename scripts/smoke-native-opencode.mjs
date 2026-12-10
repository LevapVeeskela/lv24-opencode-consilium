import {launchManagedServer,awaitManagedServerCleanup} from '../dist/infrastructure/managed-server-owner.js';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,lstatSync} from 'node:fs';
import {createServer} from 'node:http';import {join,isAbsolute} from 'node:path';import {tmpdir} from 'node:os';import {randomBytes} from 'node:crypto';
// Explicit operator-only smoke. No credentials or global configuration inherited.
const [exe,manifest,...flags]=process.argv.slice(2);
if(!exe||!manifest||!isAbsolute(exe)||!isAbsolute(manifest)||flags.some(x=>x!=='--execute')||flags.length>1||!lstatSync(exe).isFile()||!lstatSync(manifest).isFile()||lstatSync(manifest).size>128*1024)throw Error('Usage: node scripts/smoke-native-opencode.mjs <absolute-opencode-executable> <absolute-managed-manifest> [--execute]');
const execute=flags.includes('--execute');
const dir=mkdtempSync(join(tmpdir(),'consilium-native-smoke-'));console.log('EVIDENCE_DIR='+dir);
const config=join(dir,'config'),data=join(dir,'data'),home=join(dir,'home'),cache=join(dir,'cache'),state=join(dir,'state'),plugin=join(dir,'.opencode','plugins','consilium');
for(const p of [home,config,data,cache,state,plugin])mkdirSync(p,{recursive:true});
writeFileSync(join(plugin,'index.js'),'export { default } from '+JSON.stringify(new URL('../dist/plugin.js',import.meta.url).href)+';\n');
writeFileSync(join(plugin,'package.json'),JSON.stringify({name:'consilium-local-smoke',type:'module',exports:{'./server':'./index.js'}}));
const {parseManagedDeliberation}=await import('../dist/application/managed-deliberation.js');
const manifestBody=JSON.parse(readFileSync(manifest,'utf8'));
if(Object.keys(manifestBody).length!==1)throw Error('Expected only managedDeliberation');
const plan=parseManagedDeliberation(manifestBody.managedDeliberation);
if(plan.launches.length!==1||plan.experts.length!==1||plan.rounds!==1||plan.findings||plan.revisionRounds!==0||!plan.reuseResident||plan.chair!==plan.experts[0].profileId)throw Error('Smoke requires one profile, expert + chair, one resident round');
const lease=plan.launches[0].leaseDir;
const before=new Set(execute?readdirSync(lease):[]);
let calls=0,toolName=null,toolResult=null,toolIssued=false;
const server=createServer(async(req,res)=>{
 try{
 if(req.method!=='POST'||!req.url.endsWith('/chat/completions')){res.writeHead(404);res.end();return}
 let raw='';for await(const b of req){raw+=b;if(raw.length>1024*1024)throw Error('oversize')}
 const v=JSON.parse(raw);calls++;
 const tools=(v.tools??[]).map(t=>t.function?.name??t.name).filter(Boolean);
 const result=(v.messages??[]).findLast(m=>m.role==='tool');
 if(result)toolResult=String(typeof result.content==='string'?result.content:JSON.stringify(result.content));
 const match=tools.find(n=>/consilium.*managed|^managed$/i.test(n));
 console.log(JSON.stringify({call:calls,tool:match??null,toolResult:!!result,stream:v.stream,tools:tools.filter(n=>/consilium|managed/i.test(n))}));
 const select=match&&!toolIssued&&!result;
 if(select){toolIssued=true;toolName=match}
 const action={id:'call_w27_native',type:'function',function:{name:match,arguments:JSON.stringify({task:'Return the result of 2 + 3. Be concise.',execute})}};
 const base={id:'chatcmpl-w27-'+calls,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'fixture'};
 const emit=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+'\n\n');
 if(v.stream){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});emit({role:'assistant'});if(select){emit({tool_calls:[{index:0,...action}]});emit({},'tool_calls')}else{emit({content:'W27_SMOKE_DONE'});emit({},'stop')}res.end('data: [DONE]\n\n');}
 else {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:select?{role:'assistant',content:null,tool_calls:[action]}:{role:'assistant',content:'W27_SMOKE_DONE'},finish_reason:select?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));}
 }catch(e){res.writeHead(400);res.end('fixture error');console.log('FIXTURE_ERROR '+e.name)}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const conf={update:'disable',model:'fixture/fixture',providers:{fixture:{name:'Local deterministic tool fixture',package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:'http://127.0.0.1:'+port+'/v1',apiKey:'local-fixture',timeout:60000},models:{fixture:{name:'Fixture',capabilities:{tools:true,input:['text'],output:['text']},limit:{context:32768,output:4096}}}}},plugins:['./.opencode/plugins/consilium'],permissions:[{action:'*',resource:'*',effect:'deny'},{action:'consilium*',resource:'*',effect:'allow'},{action:'managed',resource:'*',effect:'allow'}],policies:[{action:'provider.use',resource:'*',effect:'deny'},{action:'provider.use',resource:'fixture',effect:'allow'}]};
const file=join(dir,'opencode.json');writeFileSync(file,JSON.stringify(conf));writeFileSync(join(config,'opencode.json'),JSON.stringify({...conf,plugins:[]}));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp','systemdrive','programfiles','programdata','comspec','pathext'].includes(k.toLowerCase())));
Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:config,LOCALAPPDATA:data,XDG_CONFIG_HOME:config,XDG_DATA_HOME:data,XDG_CACHE_HOME:cache,XDG_STATE_HOME:state,OPENCODE_CONFIG_DIR:config,OPENCODE_CONFIG:file,OPENCODE_CONFIG_CONTENT:JSON.stringify(conf),OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_PASSWORD:randomBytes(32).toString('hex'),CONSILIUM_MANAGED_MANIFEST:manifest,CONSILIUM_MANAGED_ALLOW_EXECUTION:execute?'1':'0'});
const x=launchManagedServer(exe,['run','--standalone','--model','fixture/fixture','--agent','general','--format','json','--archived','Run the managed consilium tool for a local test.'],dir,env);x.child.on('error',()=>{});
let cleanup=false;
try{const deadline=Date.now()+Math.min(630000,plan.deadlineMs+30000);while(!x.closed&&Date.now()<deadline&&!toolResult)await new Promise(r=>setTimeout(r,200));if(toolResult)await new Promise(r=>setTimeout(r,800));}
finally{cleanup=await awaitManagedServerCleanup(x);server.closeAllConnections();await new Promise(r=>server.close(r))}
const logs=execute?readdirSync(lease).filter(f=>f.startsWith('managed-launch-')&&!before.has(f)):[];
let receipt;try{receipt=JSON.parse(toolResult)}catch{}
const evidence={calls,toolName,toolResultPresent:!!toolResult,resultStatus:receipt?.status,execution:receipt?.execution,receipts:receipt?.receipts?.length,serverLaunches:receipt?.serverLaunches,journals:logs,cleanup,ownerReady:x.ready,wrapperExit:x.child.exitCode};
writeFileSync(join(dir,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
if(!cleanup||receipt?.status!==(execute?'completed':'planned')||receipt?.execution!==execute||(execute&&(logs.length!==1||receipt.serverLaunches!==1||receipt.receipts?.length!==2||receipt.sessions?.[0]?.leaseStatus!=='released'||receipt.sessions?.[0]?.evidenceRecorded!==true)))process.exitCode=1;
