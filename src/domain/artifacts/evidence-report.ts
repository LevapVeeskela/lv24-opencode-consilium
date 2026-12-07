/** Bounded, script-free projection of untrusted historical metadata. */
import { redactHighConfidenceSecrets } from '../../shared/redact.js';
const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const arr=(v:unknown,n:number):Record<string,unknown>[]=>Array.isArray(v)?v.slice(0,n).filter(x=>x!==null&&typeof x==='object'&&!Array.isArray(x)).map(obj):[];
const str=(v:unknown)=>typeof v==='string'?v:'';
const esc=(v:unknown)=>redactHighConfidenceSecrets(str(v)).slice(0,6000).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?String(v):'—';
const strings=(v:unknown,n=100)=>Array.isArray(v)?v.slice(0,n).filter((x):x is string=>typeof x==='string'):[];
const list=(items:string[])=>items.length?'<ul>'+items.map(x=>'<li>'+x+'</li>').join('')+'</ul>':'<p>—</p>';
const details=(title:string,body:string)=>'<details><summary>'+title+'</summary>'+body+'</details>';
const label=(v:unknown)=>esc(v)||'—';
const uniqueIds=(v:unknown,n:number)=>[...new Set(strings(v,n))];
const uniqueRecords=(v:unknown,n:number)=>{const seen=new Set<string>();return arr(v,n).filter(x=>{const id=str(x.id);if(!id||seen.has(id))return false;seen.add(id);return true;});};
function assessmentSection(name:string,value:unknown):string{
  const report=obj(value);
  if(!Object.keys(report).length)return '';
  const assessments=arr(report.assessments,20);
  return '<section><h3>'+name+'</h3><p>Status: '+label(report.status)+' · Model: '+label(report.requestedModel)
    +(report.recommendation===undefined?'':' · Recommendation: '+label(report.recommendation))
    +' · Omitted: '+count(report.omittedClaims)+' · Missing: '+strings(report.missingClaimIds).length+'</p>'
    +(report.error?'<p>'+label(report.error)+'</p>':'')
    +list(assessments.map(a=>'<code>'+label(a.claimId)+'</code> — <strong>'+label(a.verdict)+'</strong>: '+label(a.reason)+'<p>Assertions: '+esc(strings(a.assertionIds,5).join(', '))+'</p>'))+'</section>';
}

export function renderEvidenceReport(metadata:unknown):string{
  const m=obj(metadata),g=obj(m.evidenceGraph);
  let html='';
  if(g.schemaVersion===1&&Array.isArray(g.claims)&&Array.isArray(g.assertions)&&Array.isArray(g.sources)&&Array.isArray(g.objections)){
    const claims=uniqueRecords(g.claims,400),assertions=uniqueRecords(g.assertions,400),sources=uniqueRecords(g.sources,64),objections=uniqueRecords(g.objections,200);
    const bySource=new Map(sources.map(s=>[str(s.id),s]));
    const byAssertion=new Map(assertions.map(a=>[str(a.id),a]));
    const byObjection=new Map(objections.map(o=>[str(o.id),o]));
    const judge=obj(m.judge);
    const dispositions=new Map(arr(judge.dispositions,400).map(d=>[str(d.claimId),d]));
    const sourceLabel=(id:unknown)=>{
      const s=bySource.get(str(id));
      return s?label(s.agent)+' ('+label(s.role)+') · requested '+label(s.requestedModel)+' · observed '+(esc(strings(s.observedModels).join(', '))||'unknown'):'Unknown source '+label(id);
    };
    html+='<section class="evidence-report"><h2>Граф аргументации (Evidence Graph)</h2><p>Claims: '+claims.length+' · Assertions: '+assertions.length+' · Sources: '+sources.length+' · Objections: '+objections.length+'. Reported evidence is not verified truth.</p>';
    if(g.truncated===true||g.claims.length!==claims.length||g.assertions.length!==assertions.length||g.sources.length!==sources.length||g.objections.length!==objections.length)html+='<p class="err">Graph truncated; coverage is incomplete.</p>';
    html+=details('Sources ('+sources.length+')',list(sources.map(s=>'<code>'+label(s.id)+'</code> → '+sourceLabel(s.id))));
    html+=claims.map((c,i)=>{
      const d=dispositions.get(str(c.id));
      const a=uniqueIds(c.assertionIds,400).flatMap(id=>{const x=byAssertion.get(id);return x&&x.claimId===c.id?[x]:[];});
      const o=uniqueIds(c.objectionIds,200).flatMap(id=>{const x=byObjection.get(id);return x&&x.link==='exact'&&strings(x.candidateClaimIds,2).length===1&&strings(x.candidateClaimIds,2)[0]===c.id?[x]:[];});
      return '<details class="evidence-claim"><summary>Claim '+(i+1)+' · '+label(c.status)+' · '+label(c.claim)+'</summary>'
        +'<p><code>'+label(c.id)+'</code> · '+label(c.category)+' · '+label(c.file)+' · Expert roles: '+count(c.expertRoles)+'</p>'
        +(d?'<p>Chair reported: '+(d.chairReported===true?'yes':'no')+' · Explicit objection: '+(d.chairObjected===true?'yes':'no')+' · Ambiguous objection: '+(d.ambiguousObjection===true?'yes':'no')+'</p>':'')
        +'<div class="evidence-edges"><h4>Assertions → Sources</h4>'+list(a.map(x=>'<code>'+label(x.id)+'</code> → '+sourceLabel(x.sourceId)+'<p>'+label(x.evidenceStatus)+' · '+label(x.severity)+' · line '+count(x.line)+'</p><pre>'+label(x.evidence)+'</pre>'))
        +'<h4>Objections → Sources</h4>'+list(o.map(x=>'<code>'+label(x.id)+'</code> → '+sourceLabel(x.sourceId)+': '+label(x.reason)))+'</div></details>';
    }).join('');
    html+=details('Ambiguous / unresolved objections',list(objections.filter(o=>o.link!=='exact').map(o=>label(o.claim)+' · '+label(o.link)+' · '+sourceLabel(o.sourceId)+' · '+label(o.reason)+' · candidates: '+esc(strings(o.candidateClaimIds,400).join(', ')))));
    html+=details('Excluded responses',list(arr(g.excluded,64).map(e=>label(e.agent)+' — '+label(e.reason))))+'</section>';
  }else if(m.evidenceGraph!==undefined){html+='<section><h2>Evidence Graph</h2><p>Unsupported or malformed graph metadata.</p></section>';}
  html+=assessmentSection('Skeptic Agent',m.skeptic)+assessmentSection('Independent Judge',m.judge);
  const external=obj(m.externalReview);
  if(external.schemaVersion===1&&external.advisory===true){
    html+='<section><h3>External advisory review</h3><p>Status: '+label(external.status)+'; omitted claims: '+count(external.omittedClaims)+'. Reported assessments are not verified findings or independent proof.</p>'
      +(external.graphIncomplete===true?'<p class="err">Source graph incomplete.</p>':'')
      +list(arr(external.claims,5).map(c=>'<code>'+label(c.claimId)+'</code>: '+label(c.pattern)+'; support '+count(c.supported)+', objection '+count(c.unsupported)+', uncertain '+count(c.uncertain)))
      +arr(external.observations,8).map(o=>details(label(o.agentId)+' - '+label(o.status),'<p>Dispatch: '+label(o.receiptStatus)+'; cleanup: '+label(o.cleanup)+'</p>'+list(arr(o.verdicts,5).map(v=>'<code>'+label(v.claimId)+'</code> '+label(v.verdict)+': '+label(v.reason))))).join('')+'</section>';
  }
  const revision=obj(m.revision);
  if(Object.keys(revision).length){
    const candidates=arr(revision.candidates,2);
    html+='<section><h3>Revision history</h3><p>Status: '+label(revision.status)+' · Limit: '+count(revision.limit)+' · Selected round: '+count(revision.selectedRound)+'</p>'
      +details('Original chair (round 0)', '<pre>'+label(obj(revision.initialChair).text)+'</pre>'+assessmentSection('Original judge',revision.initialJudge))
      +candidates.map(c=>details('Round '+count(c.round)+(c.round===revision.selectedRound?' — selected':''),'<p>Missing original claims: '+esc(strings(c.missingOriginalClaimIds,400).join(', '))+'</p><pre>'+label(obj(c.chair).text)+'</pre>'+assessmentSection('Candidate judge',c.judge))).join('')+'</section>';
  }
  return html;
}
