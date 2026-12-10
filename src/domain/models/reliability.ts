/** Pure reliability scoring and shared domain types. No storage dependency. */
const MIN_BONUS_ATTEMPTS = 3;
/** Число попыток, после которого доверие к статистике максимально */
const FULL_CONFIDENCE_ATTEMPTS = 10;
/** Максимальный штраф/бонус к score */
const MAX_BONUS = 0.05;


export interface ModelReliability {
  /** Всего попыток вызова */
  attempts: number;
  /** Успешных попыток */
  successes: number;
  /** Ошибок RATE_LIMITED */
  rateLimited: number;
  /** Ошибок TIMEOUT */
  timeouts: number;
  /** Ошибок MODEL_UNAVAILABLE */
  unavailable: number;
  /** Пустых ответов (EMPTY_RESPONSE) */
  empty: number;
  /** Прочие ошибки */
  otherErrors: number;
  /** Суммарная задержка всех попыток, мс */
  totalLatencyMs: number;
  /** Время последней попытки (ISO 8601) */
  lastUsedAt: string;
}

/** Файл `.consilium/reliability.json` */
export interface ReliabilityStore {
  version: 1;
  models: Record<string, ModelReliability>;
}


function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value > 1 ? 1 : value;
}

/** Округляет бонус до 6 знаков, чтобы ranking оставался детерминированным */
function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}


function findEntry(
  store: ReliabilityStore,
  model: string
): ModelReliability | undefined {
  const key = model.trim();
  if (key.length === 0) return undefined;
  const direct = Object.hasOwn(store.models,key)?store.models[key]:undefined;
  if (direct !== undefined) return direct;
  const lower = key.toLowerCase();
  for (const [candidate, entry] of Object.entries(store.models)) {
    if (candidate.toLowerCase() === lower) return entry;
  }
  return undefined;
}

/**
 * Бонус к score модели в диапазоне [-0.05, +0.05].
 *
 * Учитываются успешность, доля тяжёлых ошибок (rate limit, таймауты,
 * недоступность) и размер выборки: до 3 попыток бонус равен нулю, после
 * 10 попыток доверие максимально.
 */
export function reliabilityBonus(model: string, store?: ReliabilityStore): number {
  if (store === undefined) return 0;
  const entry = findEntry(store, model);
  if (entry === undefined || !Number.isSafeInteger(entry.attempts) || entry.attempts < MIN_BONUS_ATTEMPTS) return 0;

  const attempts = entry.attempts;
  const successRate = clamp01(entry.successes / attempts);
  const severeErrorRate = clamp01(
    (entry.rateLimited + entry.timeouts + entry.unavailable) / attempts
  );
  const confidence = Math.min(1, attempts / FULL_CONFIDENCE_ATTEMPTS);

  const raw = (successRate - 0.5) * 0.10 - severeErrorRate * 0.05;
  const bonus = Math.max(-MAX_BONUS, Math.min(MAX_BONUS, raw * confidence));
  return round6(bonus);
}
