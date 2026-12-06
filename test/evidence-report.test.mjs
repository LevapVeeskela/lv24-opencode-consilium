import test from 'node:test';
import assert from 'node:assert/strict';
import { renderHtmlReport } from '../dist/report.js';
import { buildEvidenceGraph } from '../dist/index.js';
const secret='sk-'+'AbC123de'.repeat(4);
const malicious='<script>alert(1)</script><img src=x onerror=alert(2)>';
const raw={claim:malicious,category:'security',file:'src/a.ts',severity:'high',evidence:secret+' '+malicious};
const block=p=>'\x60\x60\x60json\n'+JSON.stringify(p)+'\n\x60\x60\x60';
const agent=(name,findings,rejected=[])=>({agent:name,success:true,text:block({findings,rejected})});
const base={success:true,text:'final',experts:[],chair:{agent:'general',success:true,text:'final'},totalTime:1,parallelTime:1};
test('HTML evidence report renders linked assertions, sources and ambiguous objections safely',()=>{
  const expert={...agent('build',[raw,{...raw,file:'src/b.ts'}]),model:'ollama/model',observedModels:['ollama/actual']};
  const graph=buildEvidenceGraph([expert],agent('general',[],[{claim:malicious,reason:'ambiguous '+malicious}]));
  const html=renderHtmlReport({...base,metadata:{evidenceGraph:graph}});
  assert.match(html,/Evidence Graph/);
  assert.match(html,/Assertions → Sources/);
  assert.match(html,/Ambiguous \/ unresolved objections/);
  assert.match(html,/ollama\/actual/);
  assert.match(html,/&lt;script&gt;/);
  assert.ok(!html.includes(secret));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.match(html,/Claims: 2 · Assertions: 2/);
});
test('HTML evidence report exposes judge assessments and both revision answers, escapes all data',()=>{
  const judge={status:'completed',recommendation:'revise',requestedModel:'ollama/judge',assessments:[{claimId:'c_test',verdict:'needs-revision',reason:malicious,assertionIds:['a1']}],missingClaimIds:[],omittedClaims:0};
  const metadata={judge,skeptic:{...judge,recommendation:undefined},revision:{status:'accepted',limit:1,selectedRound:1,initialChair:{text:'initial '+malicious},initialJudge:judge,candidates:[{round:1,chair:{text:'candidate '+malicious},judge,missingOriginalClaimIds:[]}]}};
  const html=renderHtmlReport({...base,metadata});
  for(const s of ['Skeptic Agent','Independent Judge','Revision history','Selected round: 1','Original chair (round 0)','Round 1 — selected','initial &lt;script&gt;','candidate &lt;script&gt;','needs-revision'])assert.ok(html.includes(s),s);
  assert.ok(!html.includes('<script>'));
});
test('HTML evidence report tolerates malformed history and leaves old reports unchanged',()=>{
  const html=renderHtmlReport({...base,metadata:{evidenceGraph:{schemaVersion:1,claims:[null,1],assertions:[],sources:[],objections:[]},judge:{assessments:[null,42,{}]},revision:{candidates:[null]}}});
  assert.match(html,/Claims: 0/);
  assert.match(renderHtmlReport({...base,metadata:{evidenceGraph:{schemaVersion:999}}}),/Unsupported or malformed graph metadata/);
  assert.doesNotMatch(renderHtmlReport(base),/Evidence Graph|Independent Judge|Revision history/);
});

test('HTML evidence projection deduplicates malformed graph links and signals truncation',()=>{
  const graph=buildEvidenceGraph([agent('build',[raw])]);
  graph.claims[0].assertionIds=Array(400).fill(graph.assertions[0].id);
  graph.claims.push(...Array(100).fill(graph.claims[0]));
  const html=renderHtmlReport({...base,metadata:{evidenceGraph:graph}});
  assert.match(html,/Graph truncated; coverage is incomplete/);
  assert.match(html,/Claims: 1 · Assertions: 1/);
  assert.equal((html.match(/<h4>Assertions → Sources<\/h4>/g)||[]).length,1);
  assert.ok(html.length<30000);
});
