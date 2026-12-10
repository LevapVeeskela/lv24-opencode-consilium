import type {ExternalRegistry} from '../external-agent.js';
import type {ClusterResourcePolicy} from '../models/cluster-resources.js';
export const EXTERNAL_PHASES=['expert','debate','skeptic','chair','judge','revision'] as const;
export type ExternalPhase=typeof EXTERNAL_PHASES[number];
export interface ExternalRolePolicy {
  registry:ExternalRegistry;
  allowFullPrompt:true;
  roles:{agentId:string;phases:ExternalPhase[]}[];
  concurrency:number;
  perDeviceConcurrency:number;
  historyDir?:string;
  clusterResources?:ClusterResourcePolicy;
  adaptiveRoutes?:{primary:string;candidates:string[]}[];
}
export interface ExternalRoleReceipt {
  agentId:string;routeKey:string;phase:ExternalPhase;status:string;cleanup:string;
  durationMs:number;requestId?:string;packetId?:string;remoteRunId?:string;
  identity:string;advisory:true;historyRecorded?:boolean;
  leaseStatus?:'released'|'retained'|'release-unconfirmed';
  providerUsage?:import('../models/provider-telemetry.js').ProviderUsageReceipt;
  apiAdmission?:import('../models/api-budget.js').ApiAdmission;
  quota?:import('../models/provider-telemetry.js').ProviderQuota;
}
