/**
 * @fileoverview Ключи проектной конфигурации OpenCode, которые read-only слой
 * Consilium не ограничивает: MCP-серверы, плагины и провайдеры.
 *
 * Read-only слой запрещает агентам инструменты, но `opencode.json` из
 * репозитория загружает сам OpenCode. Локальный MCP-сервер или плагин из
 * чужого репозитория — это запуск чужого кода, а провайдер с подменённым
 * адресом — канал утечки ключа. Consilium об этом только предупреждает.
 *
 * @module lv24-opencode-consilium
 */

import { existsSync, lstatSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { dirname, resolve } from 'path';
import type { ConsiliumConfig } from '../../domain/types.js';
import { isTrustedProjectConfig } from '../config/load.js';
import { LOCAL_PROVIDERS } from '../local-models.js';
import { listOpenCodeConfigPaths } from '../config/opencode.js';
import { stripJsonComments } from '../config/jsonc.js';
import { isRecord, readJsonFile } from '../config/jsonc.js';

/** Файлы проектной конфигурации OpenCode относительно рабочего каталога */
const PROJECT_CONFIG_FILES = [
  'opencode.json',
  'opencode.jsonc',
  '.opencode/opencode.json',
  '.opencode/opencode.jsonc'
] as const;

/** Ключи, которые запускают код или меняют адрес провайдера */
const RISK_KEYS = ['mcp', 'plugin', 'plugins', 'provider', 'providers'] as const;

function isNonEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return typeof value === 'string' && value.trim().length > 0;
}

/** Найденные ключи одного файла конфигурации */
export interface ProjectConfigRisk {
  /** Путь относительно рабочего каталога */
  file: string;
  keys: string[];
}

/**
 * Возвращает файлы проектной конфигурации OpenCode с непустыми ключами
 * `mcp`, `plugin(s)`, `provider(s)`. Нечитаемые файлы пропускаются:
 * о них сообщают другие проверки.
 */
export function findProjectConfigRisks(cwd: string): ProjectConfigRisk[] {
  const risks: ProjectConfigRisk[] = [];
  for (const file of PROJECT_CONFIG_FILES) {
    const path = resolve(cwd, file);
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try {
      parsed = readJsonFile(path);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const keys = RISK_KEYS.filter(key => isNonEmpty(parsed[key]));
    if (keys.length > 0) risks.push({ file, keys: [...keys] });
  }
  return risks;
}

/** Однострочное предупреждение для лога или undefined, если рисков нет */
export function formatProjectConfigRisks(risks: readonly ProjectConfigRisk[]): string | undefined {
  if (risks.length === 0) return undefined;
  const details = risks.map(risk => `${risk.file} (${risk.keys.join(', ')})`).join('; ');
  return (
    'Read-only does not restrict the project OpenCode config: ' +
    `${details}. MCP servers and plugins run code and providers can redirect requests; ` +
    'review these keys before running the council on a repository you do not trust.'
  );
}

/** Accept only literal HTTP(S) loopback endpoints, never DNS aliases or templates. */
export function isLoopbackEndpoint(value: unknown): boolean {
  if (typeof value !== 'string' || value !== value.trim() || /[{}$\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password && !url.search && !url.hash &&
      (url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}

/** Typed policy failure; errors identify config locations, never endpoint credentials. */
export class ExecutionPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionPolicyError';
  }
}

const ENDPOINT_KEYS = new Set(['baseurl', 'api', 'endpoint', 'url', 'host']);
const LOCAL_IDS = new Set<string>(LOCAL_PROVIDERS);

function checkEndpointFields(value: unknown, location: string): void {
  if (Array.isArray(value)) {
    for (const entry of value) checkEndpointFields(entry, location);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (ENDPOINT_KEYS.has(key.toLowerCase())) {
      if (!isLoopbackEndpoint(entry)) {
        throw new ExecutionPolicyError(`localOnly: non-loopback or unresolved endpoint in ${location} (${key})`);
      }
    } else if (key !== 'headers' && key !== 'body') {
      checkEndpointFields(entry, location);
    }
  }
}

/** Audit both legacy provider/options and native V2 providers/settings. */
export function assertLocalProviderEndpoints(value: unknown, location: string): void {
  if (!isRecord(value)) throw new ExecutionPolicyError(`localOnly: invalid config object in ${location}`);
  for (const section of ['provider', 'providers']) {
    const providers = value[section];
    if (providers === undefined) continue;
    if (!isRecord(providers)) throw new ExecutionPolicyError(`localOnly: invalid provider section in ${location}`);
    for (const [id, provider] of Object.entries(providers)) {
      if (!LOCAL_IDS.has(id.toLowerCase())) continue;
      if (!isRecord(provider)) throw new ExecutionPolicyError(`localOnly: invalid local provider in ${location}`);
      checkEndpointFields(provider, location);
    }
  }
}

function* ancestors(cwd: string): Generator<string> {
  let current = resolve(cwd);
  for (;;) {
    yield current;
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function present(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new ExecutionPolicyError(`Cannot inspect OpenCode configuration: ${path}`);
  }
}

function readPolicyConfig(path: string): unknown {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error('symlink');
    return readJsonFile(path);
  } catch {
    throw new ExecutionPolicyError(`Cannot verify OpenCode configuration: ${path}`);
  }
}

/** Inspect known config layers without fetching remote config or expanding secrets. */
export function assertExecutionPolicy(config: ConsiliumConfig, cwd: string): void {
  const localOnly = config.localOnly === true;
  const strictProject = config.readOnly === true && !isTrustedProjectConfig(config);
  if (!localOnly && !strictProject) return;

  if (localOnly && config.standalone === false) {
    throw new ExecutionPolicyError('localOnly requires standalone OpenCode');
  }
  if (localOnly) {
    for (const key of Object.keys(process.env)) {
      if (/^(https?_proxy|all_proxy)$/i.test(key) && process.env[key]?.trim()) {
        throw new ExecutionPolicyError(`localOnly cannot verify network proxy: ${key}`);
      }
    }
    const host = process.env.OLLAMA_HOST;
    if (host && !isLoopbackEndpoint(host.includes('://') ? host : `http://${host}`)) {
      throw new ExecutionPolicyError('localOnly: non-loopback OLLAMA_HOST');
    }
  }

  // Project layers are untrusted even when the user has a trusted global profile.
  const projectFiles = new Set<string>();
  for (const directory of ancestors(cwd)) {
    for (const file of PROJECT_CONFIG_FILES) {
      const path = resolve(directory, file);
      if (present(path)) projectFiles.add(path);
    }
    if (strictProject) {
      for (const name of ['plugins', 'plugin', 'tools', 'tool']) {
        const path = resolve(directory, '.opencode', name);
        if (!present(path)) continue;
        try {
          if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory() || readdirSync(path).length > 0) {
            throw new Error('executable extension');
          }
        } catch {
          throw new ExecutionPolicyError(`Untrusted OpenCode extension directory: ${path}`);
        }
      }
    }
  }

  const files = new Set(projectFiles);
  if (localOnly) {
    for (const path of listOpenCodeConfigPaths(cwd)) files.add(path);
    const globalDir = resolve(process.env.XDG_CONFIG_HOME || resolve(homedir(), '.config'), 'opencode');
    const managed = process.platform === 'win32'
      ? resolve(process.env.ProgramData || 'C:/ProgramData', 'opencode')
      : process.platform === 'darwin' ? '/Library/Application Support/opencode' : '/etc/opencode';
    for (const directory of [globalDir, managed, process.env.OPENCODE_CONFIG_DIR].filter((v): v is string => Boolean(v))) {
      for (const file of ['opencode.json', 'opencode.jsonc', 'config.json', 'config.jsonc']) {
        const path = resolve(directory, file);
        if (present(path)) files.add(path);
      }
    }
    for (const configured of [config.opencodeConfigPath, process.env.OPENCODE_CONFIG]) {
      if (!configured) continue;
      const path = resolve(cwd, configured);
      if (present(path)) files.add(path);
      else if (present(path + 'c')) files.add(path + 'c');
      else throw new ExecutionPolicyError('localOnly: configured OpenCode config file is missing');
    }
    const inline = process.env.OPENCODE_CONFIG_CONTENT;
    if (inline) {
      let parsed: unknown;
      try { parsed = JSON.parse(stripJsonComments(inline)); }
      catch { throw new ExecutionPolicyError('localOnly: invalid OPENCODE_CONFIG_CONTENT'); }
      assertLocalProviderEndpoints(parsed, 'OPENCODE_CONFIG_CONTENT');
    }
  }

  for (const path of files) {
    const value = readPolicyConfig(path);
    if (!isRecord(value)) throw new ExecutionPolicyError(`Invalid OpenCode config object: ${path}`);
    if (strictProject && projectFiles.has(path)) {
      const keys = [...RISK_KEYS, 'tools', 'tool'].filter(key => isNonEmpty(value[key]));
      if (keys.length > 0) {
        throw new ExecutionPolicyError(`Untrusted OpenCode configuration: ${path} (${keys.join(', ')}). Review and explicitly trust the project configuration before running.`);
      }
    }
    if (localOnly) assertLocalProviderEndpoints(value, path);
  }
}
