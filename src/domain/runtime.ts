/** Runtime capability contract. Capability flags are not security attestations. */
export type RuntimeId='opencode'|'ollama-text'|'lmstudio-text'|'mixed-text'|'hybrid'|'external-agent';
export type TextBackend='ollama-text'|'lmstudio-text';
export type PhysicalRuntime='opencode'|TextBackend|'external-agent';
export interface HybridRoute {model:string;runtime:PhysicalRuntime}
export interface RuntimeCapabilities {
  tools:boolean;
  projectReadOnly:boolean;
  textOnly:boolean;
  worktree:boolean;
  sessions:boolean;
  reportedCost:boolean;
  explicitModel:boolean;
  cancellation:boolean;
}
export const RUNTIME_CAPABILITIES: Readonly<Record<RuntimeId,Readonly<RuntimeCapabilities>>>=Object.freeze({
  opencode:Object.freeze({tools:true,projectReadOnly:true,textOnly:false,worktree:true,sessions:true,reportedCost:true,explicitModel:false,cancellation:true}),
  'ollama-text':Object.freeze({tools:false,projectReadOnly:false,textOnly:true,worktree:false,sessions:false,reportedCost:false,explicitModel:true,cancellation:true}),
  'lmstudio-text':Object.freeze({tools:false,projectReadOnly:false,textOnly:true,worktree:false,sessions:false,reportedCost:false,explicitModel:true,cancellation:true}),
  'mixed-text':Object.freeze({tools:false,projectReadOnly:false,textOnly:true,worktree:false,sessions:false,reportedCost:false,explicitModel:true,cancellation:true}),
  'external-agent':Object.freeze({tools:false,projectReadOnly:false,textOnly:true,worktree:false,sessions:false,reportedCost:false,explicitModel:true,cancellation:true}),
  hybrid:Object.freeze({tools:true,projectReadOnly:true,textOnly:false,worktree:false,sessions:false,reportedCost:false,explicitModel:true,cancellation:true})
});
export function resolveRuntime(value:unknown):RuntimeId {
  if(value===undefined||value==='opencode')return 'opencode';
  if(value==='ollama-text'||value==='lmstudio-text'||value==='mixed-text'||value==='hybrid')return value;
  throw new Error('Unsupported runtime');
}
/** OpenAI-compatible servers may use namespaced IDs; exact equality is required. */
export function isLmStudioTextModel(model:unknown):model is string {
  return typeof model==='string'&&model.length<=256&&/^lmstudio\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(model);
}
/** Resolve an explicit model to a text backend; no implicit cloud or OpenCode route. */
export function resolveTextBackend(model:unknown):TextBackend {
  if(isOllamaTextModel(model))return 'ollama-text';
  if(isLmStudioTextModel(model))return 'lmstudio-text';
  throw new Error('mixed-text requires explicit compatible model IDs without variants');
}
/** Only explicitly tagged local model names; no cloud variants, model aliases or #variants. */
export function isOllamaTextModel(model:unknown):model is string {
  return typeof model==='string'&&model.length<=256&&/^ollama\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model)
    &&!/(?:^|[/:._-])cloud(?:$|[/:._-])/i.test(model.slice(7));
}
