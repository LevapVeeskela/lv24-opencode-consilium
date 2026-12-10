/** Верхняя граница дедлайна экспертной фазы — 24 часа */
export const MAX_DEADLINE_MS = 24 * 60 * 60 * 1000;

/**
 * Нормализует дедлайн экспертной фазы: положительное целое не больше 24 часов.
 * Ноль, отрицательные, NaN и Infinity игнорируются.
 */
export function sanitizeDeadlineMs(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const ms = Math.floor(value);
  if (ms <= 0) return undefined;
  return Math.min(ms, MAX_DEADLINE_MS);
}
