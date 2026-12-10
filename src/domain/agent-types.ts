import type {RuntimeId} from './runtime.js';
import type {ResourceAdmission} from './models/local-resources.js';
import type {ExternalRoleReceipt} from './council/external-role-types.js';

/** Код ошибки агента */
export type AgentErrorCode =
  | 'TIMEOUT'
  | 'EMPTY_RESPONSE'
  | 'SPAWN_ERROR'
  | 'PARSE_ERROR'
  | 'EXIT_ERROR'
  | 'CANCELLED'
  | 'AGENT_NOT_FOUND'
  | 'MODEL_UNAVAILABLE'
  | 'RUNTIME_UNAVAILABLE'
  | 'RESOURCE_LIMIT'
  | 'RATE_LIMITED'
  | 'COST_LIMIT'
  | 'DEADLINE'
  | 'EXTERNAL_FAILED';

/** Расход токенов и стоимость одного вызова */
export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cost?: number;
}

/** Evidence emitted by OpenCode, not independent provider verification. */
export interface ModelAttempt {
  sequence: number;
  runtime?: RuntimeId;
  externalReceipt?: ExternalRoleReceipt;
  resourceAdmission?: ResourceAdmission;
  /** Local queue wait, included in durationMs. */
  queueMs?: number;
  /** True when no inference request was sent. */
  dispatchSkipped?: boolean;
  phase: 'expert' | 'debate' | 'skeptic' | 'chair' | 'judge' | 'revision';
  agent: string;
  retry: number;
  requestedModel?: string;
  observedModels?: string[];
  durationMs: number;
  success: boolean;
  errorCode?: AgentErrorCode;
  usage?: AgentUsage;
}

/**
 * Результат одного агента
 */
export interface AgentResult {
  externalReceipt?: ExternalRoleReceipt;
  resourceAdmission?: ResourceAdmission;
  queueMs?: number;
  dispatchSkipped?: boolean;
  /** Имя агента */
  agent: string;
  /** Requested model (provider/model); legacy field, not verified runtime identity. */
  model?: string;
  /** Model identities reported by assistant-message telemetry, when available. */
  observedModels?: string[];
  /** Текст ответа */
  text: string;
  /** Успешность выполнения */
  success: boolean;
  /** Длительность в мс (включая retry) */
  duration?: number;
  /** Код ошибки (если есть) */
  errorCode?: AgentErrorCode;
  /** Человекочитаемое сообщение об ошибке */
  errorMessage?: string;
  /** Номер попытки */
  attempt?: number;
  /** Код выхода процесса OpenCode */
  exitCode?: number | null;
  /** Задержка до повтора, которую сообщил провайдер (мс) */
  retryAfterMs?: number;
  /** Идентификатор сессии OpenCode, в которой выполнялся агент */
  sessionId?: string;
  /** Токены и стоимость */
  usage?: AgentUsage;
}
