/** Select once before inference, only from operator-authorized alternatives. */
import {isExternalModel,resolveExternalRole,type ExternalPhase,type ExternalRolePolicy} from '../domain/council/external-roles.js';
import {readExternalRoleHistory} from './external-role-history.js';
export interface ExternalSelection {phase:ExternalPhase;requestedModel:string;selectedModel:string;reason:'fixed'|'history-unavailable'|'insufficient-evidence'|'observed-reliability';samples?:number;lowerBound95?:number}
export function createExternalSelector(policy:ExternalRolePolicy){
  const cache=new Map<ExternalPhase,ReturnType<typeof readExternalRoleHistory>|null>();
  return (model:string|undefined,phase:ExternalPhase):ExternalSelection|undefined=>{
    if(!isExternalModel(model))return undefined;
    resolveExternalRole(policy,model,phase);
    const id=model.slice(9),group=policy.adaptiveRoutes?.find(g=>g.primary===id);
    const fixed={phase,requestedModel:model,selectedModel:model};
    if(!group||!policy.historyDir)return {...fixed,reason:'fixed'};
    if(!cache.has(phase)){try{cache.set(phase,readExternalRoleHistory(policy.historyDir,policy.registry,phase));}catch{cache.set(phase,null);}}
    const history=cache.get(phase);
    if(!history||history.scanTruncated||history.malformed>0||history.conflictingRequestIds>0)return {...fixed,reason:'history-unavailable'};
    const allowed=new Set([id,...group.candidates]);
    const ranked=history.metrics.filter(m=>allowed.has(m.agentId)&&m.samples>=5&&m.lowerBound95!==null&&m.lowerBound95>0.5)
      .sort((a,b)=>b.lowerBound95!-a.lowerBound95!||Number(b.agentId===id)-Number(a.agentId===id)||(a.medianMs??Infinity)-(b.medianMs??Infinity)||a.agentId.localeCompare(b.agentId));
    const selected=ranked[0];
    if(!selected)return {...fixed,reason:'insufficient-evidence'};
    const selectedModel='external/'+selected.agentId;
    resolveExternalRole(policy,selectedModel,phase);
    return {...fixed,selectedModel,reason:'observed-reliability',samples:selected.samples,lowerBound95:selected.lowerBound95!};
  };
}
