/** Пресет состава и таймаутов консилиума */
export interface CouncilPreset {
  name: string;
  description: string;
  experts?: string[];
  chair?: string;
  retries?: number;
  expertTimeout?: number;
  chairTimeout?: number;
  focus?: string;
  /** Дополнительный промпт пользовательского пресета (передаётся как есть) */
  prompt?: string;
}

/** Пользовательские пресеты: имя пресета — ключ, поля — частичный пресет. */
export type CustomPresetConfig = Record<string, Partial<CouncilPreset>>;
