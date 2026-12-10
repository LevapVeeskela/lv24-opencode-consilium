/** Источник каталога моделей */
export type FreeModelSource = 'models.dev' | 'openrouter' | 'builtin';

/** Нормализованная бесплатная модель */
export interface FreeModel {
  /** Полный id OpenCode: `${providerID}/${modelID}` */
  id: string;
  providerID: string;
  modelID: string;
  name: string;
  context: number;
  outputLimit: number;
  reasoning: boolean;
  toolCall: boolean;
  structuredOutput: boolean;
  releaseDate?: string;
  canonicalID?: string;
  score: number;
  available: boolean;
  source: FreeModelSource;
  env?: string[];
}

/** Результат загрузки каталога */
export interface FreeModelFetchResult {
  models: FreeModel[];
  sources: Array<{ source: string; ok: boolean; error?: string; count: number }>;
  fromCache: boolean;
  fetchedAt: number;
}

/** Опции загрузки каталога */
export interface FetchFreeModelsOptions {
  forceRefresh?: boolean;
  timeoutMs?: number;
  cacheTtlMs?: number;
  minContext?: number;
  includeUnavailable?: boolean;
}
