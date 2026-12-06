/** Offline role assignment: explicit evidence per role, bounded joint search. */
import { isRecord } from '../../shared/record.js';
import { validRegistryModel, type ModelIntelligenceRegistry } from '../models/intelligence.js';
import { parseRoutingPolicy, recommendModel, type RoutingPolicy, type RoutingDecision, type RoutingCandidate } from '../models/router.js';
import { selectSmartExperts, ROLE_KEYWORDS } from './smart-experts.js';

const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const fail=(field:string):never=>{throw new Error('Invalid expert selection policy: '+field);};
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const label=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)&&!['constructor','prototype'].includes(v);
export interface RolePolicy {
  role:string;
  kind:'expert'|'chair';
  required:boolean;
  routing:RoutingPolicy;
}
export interface ExpertSelectionPolicy {
  roles:RolePolicy[];
  maxExperts:number;
  minDistinctModels:number;
  minDistinctFamilies:number;
  families:Record<string,string>;
  localOnly:boolean;
  maxEstimatedCost?:number;
  maxEstimatedTokens?:number;
}
type Metrics=NonNullable<RoutingCandidate['metrics']>;
export interface ExpertAssignment {
  role:string;
  kind:'expert'|'chair';
  model:string;
  evidenceIds:string[];
  metrics:Metrics;
  family?:string;
}
export interface RoleAssessment {
  role:string;
  kind:'expert'|'chair';
  required:boolean;
  relevance:number;
  active:boolean;
  reason?:string;
  routing?:RoutingDecision;
}
export interface ExpertSelectionDecision {
  schemaVersion:1;
  status:'recommended'|'no-feasible-roster';
  assessments:RoleAssessment[];
  assignments:ExpertAssignment[];
  omittedRoles:string[];
  examined:number;
  distinctModels?:number;
  distinctFamilies?:number;
  estimatedCost?:number|null;
  estimatedTokens?:number|null;
  explanation:string;
}
export function parseExpertSelectionPolicy(value:unknown):ExpertSelectionPolicy {
  if(!isRecord(value))return fail('root');
  const keys=['roles','maxExperts','minDistinctModels','minDistinctFamilies','families','localOnly','maxEstimatedCost','maxEstimatedTokens'];
  if(Object.keys(value).some(k=>!keys.includes(k)))return fail('unknown field');
  if(!Array.isArray(value.roles)||value.roles.length<2||value.roles.length>6)return fail('roles: 2..6');
  const roles=value.roles.map((r):RolePolicy=>{
    if(!isRecord(r)||Object.keys(r).some(k=>!['role','kind','required','routing'].includes(k))||!label(r.role)||(r.kind!=='expert'&&r.kind!=='chair')||(r.required!==undefined&&typeof r.required!=='boolean'))return fail('role');
    const required=r.required!==false;
    if(r.kind==='chair'&&!required)return fail('chair must be required');
    if(!required&&!Object.prototype.hasOwnProperty.call(ROLE_KEYWORDS,r.role))return fail('optional role needs a known relevance lexicon');
    const routing=parseRoutingPolicy(r.routing);
    // Single-agent score is only a competence proxy, not a measured chair/role result.
    if(routing.arm!=='single-agent'||routing.objective!=='quality'||routing.allowedModels.length>6)return fail('role routing requires single-agent, quality objective and at most 6 models');
    return {role:r.role,kind:r.kind,required,routing};
  });
  if(new Set(roles.map(r=>r.role)).size!==roles.length||roles.filter(r=>r.kind==='chair').length!==1||!roles.some(r=>r.kind==='expert'&&r.required))return fail('unique roles, one chair and at least one required expert');
  const maxExperts=value.maxExperts??roles.filter(r=>r.kind==='expert').length;
  if(!integer(maxExperts,1,5)||maxExperts<roles.filter(r=>r.kind==='expert'&&r.required).length)return fail('maxExperts');
  const minDistinctModels=value.minDistinctModels??1,minDistinctFamilies=value.minDistinctFamilies??0;
  if(!integer(minDistinctModels,1,maxExperts+1)||!integer(minDistinctFamilies,0,maxExperts+1))return fail('diversity minimum');
  if(value.localOnly!==undefined&&typeof value.localOnly!=='boolean')return fail('localOnly');
  for(const k of ['maxEstimatedCost','maxEstimatedTokens'] as const)if(value[k]!==undefined&&!finite(value[k]))return fail(k);
  const families:Record<string,string>=Object.create(null);
  if(value.families!==undefined){
    if(!isRecord(value.families)||Object.keys(value.families).length>36)return fail('families');
    for(const [model,family] of Object.entries(value.families)){
      if(!validRegistryModel(model)||!label(family))return fail('family mapping');
      families[model]=family;
    }
  }
  if(minDistinctFamilies>0&&roles.some(r=>r.routing.allowedModels.some(m=>!families[m])))return fail('explicit family required for all allowed models');
  return {roles,maxExperts,minDistinctModels,minDistinctFamilies,families,localOnly:value.localOnly===true,maxEstimatedCost:value.maxEstimatedCost as number|undefined,maxEstimatedTokens:value.maxEstimatedTokens as number|undefined};
}
interface Plan {assignments:ExpertAssignment[]; relevance:number;quality:number;models:number;families:number;cost:number|null;tokens:number|null;signature:string}
const baseModel=(model:string)=>model.split('#')[0];
function comparePlans(a:Plan,b:Plan):number {
  const primary=b.relevance-a.relevance||b.quality-a.quality||b.models-a.models||b.families-a.families;
  if(primary)return primary;
  const costA=a.cost??Infinity,costB=b.cost??Infinity;
  if(costA!==costB)return costA<costB?-1:1;
  return cmp(a.signature,b.signature);
}

/** Does not spawn models or mutate configuration; policy is explicit and task stays local. */
export function selectExpertRoster(registry:ModelIntelligenceRegistry,input:unknown,task:string,isLocal?:(model:string)=>boolean):ExpertSelectionDecision{
  const policy=parseExpertSelectionPolicy(input);
  if(typeof task!=='string'||task.length>128000)throw new Error('Expert selection task must be text of at most 128000 characters');
  // Existing keyword relevance is only a signal for optional roles, never model competence.
  const signals=selectSmartExperts(policy.roles.filter(r=>r.kind==='expert').map(r=>({name:r.role})),task,{min:1,max:5,onLog:()=>{}});
  const assessments:RoleAssessment[]=policy.roles.map(r=>{
    const relevance=r.kind==='chair'?0:signals.scores[r.role]??0;
    const active=r.required||relevance>0;
    const a:RoleAssessment={role:r.role,kind:r.kind,required:r.required,relevance,active};
    if(!active){a.reason='no-task-relevance-signal';return a;}
    a.routing=recommendModel(registry,{...r.routing,localOnly:policy.localOnly||r.routing.localOnly===true},isLocal);
    if(a.routing.status!=='recommended')a.reason=a.routing.status;
    return a;
  });
  const result:ExpertSelectionDecision={schemaVersion:1,status:'no-feasible-roster',assessments,assignments:[],omittedRoles:policy.roles.map(r=>r.role),examined:0,explanation:''};
  if(assessments.some(a=>a.required&&a.routing?.status!=='recommended')){
    result.explanation='A required role has no unambiguous eligible model. No partial roster or implicit fallback.';
    return result;
  }
  const slots=assessments.filter(a=>a.active);
  let best:Plan|undefined;
  const selected:ExpertAssignment[]=[];
  // Bounded exhaustive search: <=6 roles, <=6 candidates per role, plus optional skip.
  const visit=(index:number,expertCount:number,cost:number|null,tokens:number|null,relevance:number,quality:number)=>{
    result.examined++;
    if(expertCount>policy.maxExperts)return;
    if(policy.maxEstimatedCost!==undefined&&(cost===null||cost>policy.maxEstimatedCost))return;
    if(policy.maxEstimatedTokens!==undefined&&(tokens===null||tokens>policy.maxEstimatedTokens))return;
    if(index===slots.length){
      const models=new Set(selected.map(a=>baseModel(a.model))).size;
      const families=new Set(selected.flatMap(a=>a.family?[a.family]:[])).size;
      if(models<policy.minDistinctModels||families<policy.minDistinctFamilies)return;
      const plan:Plan={assignments:[...selected],relevance,quality,models,families,cost,tokens,signature:JSON.stringify(selected.map(a=>[a.role,a.model]))};
      if(!best||comparePlans(plan,best)<0)best=plan;
      return;
    }
    const a=slots[index];
    if(!a.required)visit(index+1,expertCount,cost,tokens,relevance,quality);
    for(const c of a.routing?.candidates??[]){
      if(a.routing?.status!=='recommended'||!c.metrics)continue;
      selected.push({role:a.role,kind:a.kind,model:c.model,evidenceIds:c.evidenceIds,metrics:c.metrics,family:policy.families[c.model]});
      visit(index+1,expertCount+Number(a.kind==='expert'),cost===null||c.metrics.maxKnownCost===null?null:cost+c.metrics.maxKnownCost,tokens===null||c.metrics.maxKnownTokens===null?null:tokens+c.metrics.maxKnownTokens,relevance+(!a.required?a.relevance:0),quality+c.metrics.f1);
      selected.pop();
    }
  };
  visit(0,0,0,0,0,0);
  if(!best){result.explanation='No complete roster satisfies joint diversity, expert count and observed resource constraints.';return result;}
  const plan=best as Plan;
  result.status='recommended';result.assignments=plan.assignments;result.omittedRoles=policy.roles.filter(r=>!plan.assignments.some(a=>a.role===r.role)).map(r=>r.role);
  for(const a of assessments)if(!a.required&&a.active&&!a.reason&&!plan.assignments.some(x=>x.role===a.role))a.reason='not-selected-by-joint-constraints-and-objective';
  result.distinctModels=plan.models;result.distinctFamilies=plan.families;result.estimatedCost=plan.cost;result.estimatedTokens=plan.tokens;
  result.explanation='Maximize optional role relevance, then total conservative F1, distinct base model IDs, declared families, and lower known cost. Single-agent evidence is a role competence proxy; summed observed maxima are not a budget guarantee or measured mixed-council quality.';
  return result;
}
