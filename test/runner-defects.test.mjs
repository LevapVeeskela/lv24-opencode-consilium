import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../dist/cli.js';
import { saveArtifact } from '../dist/artifacts.js';
import {
  buildAgentSession,
  buildChairSession
} from '../dist/domain/council/sessions.js';
import { parseArgs } from '../dist/interfaces/cli/args.js';
import {
  MAX_TIMEOUT_MS,
  isRetryable,
  sanitizeTimeout
} from '../dist/infrastructure/opencode/retry.js';
import { executeOpenCode } from '../dist/infrastructure/opencode/spawn.js';
import { buildConfiguredFallbackChain } from '../dist/infrastructure/opencode/calls.js';

test('таймаут оставляет SIGKILL-таймер: потомок, игнорирующий SIGTERM, добивается', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'consilium-kill-timer-'));
  let connection;
  let connectionClosed;
  const server = createServer(socket => {
    connection = socket;
    connectionClosed = new Promise(resolve => {
      let error;
      socket.once('error', value => { error = value; });
      socket.once('close', () => resolve(error));
    });
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    // The fixture holds this connection until it exits. Closing it from the
    // parent is a cleanup fallback if the escalation assertion fails.
    const script = [
      "process.on('SIGTERM', () => {});",
      `const socket = require('node:net').createConnection(${server.address().port}, '127.0.0.1');`,
      "socket.on('error', () => process.exit(1));",
      "socket.on('close', () => process.exit(0));",
    ].join('\n');

    const outcome = await executeOpenCode({
      opencodePath: process.execPath,
      args: ['-e', script],
      cwd: dir,
      timeoutMs: 1000
    });

    assert.equal(outcome.timedOut, true);
    assert.ok(connection, 'дочерний процесс должен соединиться с тестовым сервером');
    if (process.platform === 'win32') {
      // The timeout result lets its caller remove the workspace immediately.
      rmSync(dir, { recursive: true });
    }
    const socketError = await Promise.race([
      connectionClosed,
      once(AbortSignal.timeout(3500), 'abort').then(() => assert.fail('Дочерний процесс пережил таймаут')),
    ]);
    if (socketError) assert.equal(socketError.code, 'ECONNRESET');
    assert.equal(connection.destroyed, true);
  } finally {
    connection?.destroy();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('RATE_LIMITED без retryAfterMs повторяется с настроенной задержкой', () => {
  // По умолчанию берётся DEFAULT_RETRY_DELAY.
  assert.equal(isRetryable('RATE_LIMITED'), true);
  assert.equal(isRetryable('RATE_LIMITED', undefined, 2500), true);
  // Нулевая/отрицательная задержка провайдера означает «точного значения нет».
  assert.equal(isRetryable('RATE_LIMITED', 0, 2500), true);
  assert.equal(isRetryable('RATE_LIMITED', -1, 2500), true);
  // Длинный явный лимит по-прежнему не ждём.
  assert.equal(isRetryable('RATE_LIMITED', 30_001), false);
  assert.equal(isRetryable('RATE_LIMITED', undefined, 60_000), false);
  assert.equal(isRetryable('MODEL_UNAVAILABLE'), false);
  assert.equal(isRetryable('CANCELLED'), false);
});

test('sanitizeTimeout зажимает значения выше предела setTimeout', () => {
  assert.equal(MAX_TIMEOUT_MS, 2_147_483_647);
  assert.equal(sanitizeTimeout(MAX_TIMEOUT_MS + 1, 500), MAX_TIMEOUT_MS);
  assert.equal(sanitizeTimeout(Number.MAX_SAFE_INTEGER, 500), MAX_TIMEOUT_MS);
  assert.equal(sanitizeTimeout(500, Number.MAX_SAFE_INTEGER), 500);
  assert.equal(sanitizeTimeout(1500.5, 500), 1501);
});

test('сессии требуют префикс ses_, а не любое начало ses', () => {
  assert.equal(buildAgentSession('session-42', 'arch'), 'ses_session-42-arch');
  assert.equal(buildAgentSession('ses', 'arch'), 'ses_ses-arch');
  assert.equal(buildAgentSession('ses_abc', 'arch'), 'ses_abc-arch');

  assert.equal(buildChairSession('session-42'), 'ses_session-42');
  assert.equal(buildChairSession('ses'), 'ses_ses');
  assert.equal(buildChairSession('ses_abc'), 'ses_abc');
  assert.match(buildChairSession('ses_'), /^ses_/);
});

test('командное слово не распознаётся внутри задачи', () => {
  // Ровно исходный баг: задача, начинающаяся со слова-команды.
  const firstWord = parseArgs(['models', 'should', 'be', 'cached']);
  assert.equal(firstWord.command, undefined);
  assert.equal(firstWord.task, 'models should be cached');

  const prefixed = parseArgs(['consilium', 'models', 'should', 'be', 'cached']);
  assert.equal(prefixed.command, undefined);
  assert.equal(prefixed.task, 'consilium models should be cached');

  // Флаги до команды/задачи продолжают разбираться как раньше.
  const flagsFirst = parseArgs(['--silent', 'models', 'should', 'be', 'cached']);
  assert.equal(flagsFirst.command, undefined);
  assert.equal(flagsFirst.silent, true);
  assert.equal(flagsFirst.task, 'models should be cached');
  assert.equal(parseArgs(['--silent', 'models']).command, 'models');

  // Настоящая команда перед своими флагами продолжает работать.
  assert.equal(parseArgs(['models', '--available']).command, 'models');
  assert.equal(parseArgs(['init', '--free']).command, 'init');
  assert.equal(parseArgs(['watch', '--debounce', '100', 'ревью']).command, 'watch');
  assert.equal(parseArgs(['hooks', 'install']).hookAction, 'install');

  // Слово-команда внутри текста задачи не перехватывает управление.
  const inside = parseArgs(['проверь', 'models', 'should', 'be', 'cached']);
  assert.equal(inside.command, undefined);
  assert.equal(inside.task, 'проверь models should be cached');

  // После -- команда — часть задачи.
  const afterTerminator = parseArgs(['--', 'models', 'should', 'be', 'cached']);
  assert.equal(afterTerminator.command, undefined);
  assert.equal(afterTerminator.task, 'models should be cached');
});

test('--no-artifacts не меняет корень чтения --diff-runs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'consilium-replay-root-'));
  const configPath = join(dir, 'consilium.json');
  const runsDir = join(dir, 'custom-runs');
  const logged = [];
  t.mock.method(console, 'log', (...args) => {
    logged.push(args.join(' '));
  });
  t.mock.method(console, 'error', () => {});

  try {
    writeFileSync(
      configPath,
      JSON.stringify({
        cwd: dir,
        artifacts: 'custom-runs',
        experts: [{ name: 'arch' }],
        chair: { agent: 'consilium' }
      }),
      'utf8'
    );

    const makeRun = (id, text) => ({
      version: 1,
      id,
      createdAt: '2026-01-01T00:00:00.000Z',
      task: 'Задача',
      success: true,
      text,
      experts: [{ agent: 'arch', model: 'p/a', success: true, text }],
      models: { arch: 'p/a' }
    });
    const leftId = '20260101-000000-aaaa';
    const rightId = '20260101-000001-bbbb';
    saveArtifact(makeRun(leftId, 'первый ответ'), { root: runsDir });
    saveArtifact(makeRun(rightId, 'второй ответ'), { root: runsDir });

    const code = await main([
      '-c',
      configPath,
      '--no-artifacts',
      '--diff-runs',
      leftId,
      rightId
    ]);

    assert.equal(code, 0);
    assert.ok(logged.join('\n').includes(`Сравнение запусков: ${leftId}`));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('fallback-цепочка использует весь настроенный список с разумным пределом', () => {
  const pool = ['a/1', 'b/2', 'c/3', 'd/4'];
  assert.deepEqual(buildConfiguredFallbackChain(undefined, pool), pool);
  assert.deepEqual(buildConfiguredFallbackChain('a/1', pool), ['b/2', 'c/3', 'd/4']);

  const many = Array.from({ length: 12 }, (_, index) => `provider/model-${index}`);
  assert.equal(buildConfiguredFallbackChain(undefined, many).length, 10);
});
