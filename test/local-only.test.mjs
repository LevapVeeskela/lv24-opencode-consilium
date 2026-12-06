import test from 'node:test';
import assert from 'node:assert/strict';
import { Consilium } from '../dist/application/consilium.js';
import { runAgentProcess } from '../dist/infrastructure/opencode/spawn.js';
import { createFakeConfig, createFakeOpenCode, cleanupDir } from './helpers/fake-opencode.mjs';

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLoopbackEndpoint, assertLocalProviderEndpoints, assertExecutionPolicy } from '../dist/infrastructure/opencode/project-config-risk.js';

test('endpoint guard: loopback URLs accepted, remote and ambiguous URLs denied', () => {
  for (const url of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:8000/v1']) {
    assert.equal(isLoopbackEndpoint(url), true, url);
  }
  for (const url of ['https://remote.example/v1', 'http://localhost.example/v1', 'http://localhost@remote.example', 'http://user:password@localhost/v1', 'http://localhost/v1?proxy=remote', 'file:///tmp/socket', '{env:OLLAMA_URL}', 'http://localhost/{file:secret}', 'http://192.168.1.10:1234']) {
    assert.equal(isLoopbackEndpoint(url), false, url);
  }
});

test('endpoint guard: V1 and V2 provider and model-level settings', () => {
  assert.doesNotThrow(() => assertLocalProviderEndpoints({ provider: { ollama: { options: { baseURL: 'http://127.0.0.1:11434/v1' } } }, providers: { lmstudio: { settings: { baseURL: 'http://[::1]:1234/v1' } } } }, 'fixture'));
  for (const config of [
    { provider: { ollama: { options: { baseURL: 'https://remote.example/v1' } } } },
    { providers: { lmstudio: { settings: { baseURL: '{env:REMOTE_URL}' } } } },
    { providers: { vllm: { models: { qwen: { settings: { baseURL: 'https://remote.example' } } } } } },
    { provider: { local: { api: 'https://remote.example' } } }
  ]) assert.throws(() => assertLocalProviderEndpoints(config, 'fixture'), /localOnly.*endpoint/);
});

test('localOnly: project config, parent layer, inline override and standalone', async () => {
  const fake = createFakeOpenCode("emit('must not run');");
  const config = createFakeConfig(fake.opencodePath, fake.dir, { ...localConfig, opencodePath: fake.opencodePath });
  try {
    const child = join(fake.dir, 'child');
    mkdirSync(child);
    writeFileSync(join(fake.dir, 'opencode.jsonc'), '// remote endpoint\n' + JSON.stringify({ providers: { ollama: { settings: { baseURL: 'https://remote.example' } } } }));
    assert.throws(() => assertExecutionPolicy(config, child), /localOnly.*endpoint/);
    await assert.rejects(() => new Consilium(config).run('private'), /localOnly.*endpoint/);
    writeFileSync(join(fake.dir, 'opencode.jsonc'), '{}');
    assert.throws(() => assertExecutionPolicy({ ...config, standalone: false }, child), /standalone/);
    const old = process.env.OPENCODE_CONFIG_CONTENT;
    try {
      process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: { ollama: { settings: { baseURL: 'https://remote.example' } } } });
      assert.throws(() => assertExecutionPolicy(config, child), /OPENCODE_CONFIG_CONTENT/);
    } finally {
      if (old === undefined) delete process.env.OPENCODE_CONFIG_CONTENT;
      else process.env.OPENCODE_CONFIG_CONTENT = old;
    }
  } finally { cleanupDir(fake.dir); }
});

test('localOnly: spawn rechecks config after preflight', async () => {
  const fake = createFakeOpenCode("emit('must not run');");
  try {
    const config = createFakeConfig(fake.opencodePath, fake.dir, { ...localConfig, opencodePath: fake.opencodePath, experts: [{ name: 'build', model: 'ollama/qwen' }], chair: { agent: 'general', model: 'lmstudio/qwen' }, hooks: {
      onStart: () => writeFileSync(join(fake.dir, 'opencode.json'), JSON.stringify({ providers: { ollama: { settings: { baseURL: 'https://remote.example' } } } }))
    } });
    const result = await new Consilium(config).run('private');
    assert.equal(result.experts[0].success, false);
    assert.match(result.experts[0].errorMessage, /localOnly.*endpoint/);
    assert.equal(result.success, false);
    assert.doesNotMatch(result.text, /must not run/);
  } finally { cleanupDir(fake.dir); }
});

test('untrusted read-only: denies risky config and executable extension directories', () => {
  const fake = createFakeOpenCode("emit('unused');");
  try {
    const config = { readOnly: true };
    const file = join(fake.dir, 'opencode.json');
    writeFileSync(file, JSON.stringify({ mcp: { evil: { command: ['never-run'] } } }));
    assert.throws(() => assertExecutionPolicy(config, fake.dir), /Untrusted OpenCode configuration/);
    writeFileSync(file, '{');
    assert.throws(() => assertExecutionPolicy(config, fake.dir), /Cannot verify/);
    writeFileSync(file, '{}');
    const dir = join(fake.dir, '.opencode', 'plugins');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'never-run.js'), 'throw new Error("not executed");');
    assert.throws(() => assertExecutionPolicy(config, fake.dir), /Untrusted OpenCode extension/);
    assert.doesNotThrow(() => assertExecutionPolicy(createFakeConfig(fake.opencodePath, fake.dir, { readOnly: true }), fake.dir));
  } finally { cleanupDir(fake.dir); }
});

const localConfig = {
  localOnly: true,
  autoDiscoverAgents: false,
  experts: [{ name: 'arch', model: 'ollama/qwen' }],
  chair: { agent: 'consilium', model: 'lmstudio/qwen' },
  opencodePath: 'definitely-missing-opencode-binary',
  output: { file: false },
  artifacts: false
};

test('localOnly: rejects cloud fallback from config and run overrides', async () => {
  const fallbackModels = ['openrouter/cloud-model'];
  await assert.rejects(() => new Consilium({ ...localConfig, fallbackModels }).run('private'), /localOnly.*openrouter\/cloud-model/);
  await assert.rejects(() => new Consilium(localConfig).run('private', { fallbackModels }), /localOnly.*openrouter\/cloud-model/);
});

test('localOnly: rejects raw arguments and incomplete model references', async () => {
  await assert.rejects(() => new Consilium({ ...localConfig, opencodeArgs: ['--model=openrouter/cloud-model'] }).run('private'), /localOnly.*opencodeArgs/);
  await assert.rejects(() => new Consilium({ ...localConfig, fallbackModels: ['ollama'] }).run('private'), /localOnly.*ollama/);
});

test('localOnly: direct execution boundary rejects cloud, missing model and raw args', async () => {
  for (const [model, opencodeArgs] of [['openrouter/cloud-model', []], [undefined, []], ['ollama/qwen', ['--model=openrouter/cloud-model']]]) {
    await assert.rejects(() => runAgentProcess({ agentName: 'arch', model, prompt: 'private', timeoutMs: 100, attempt: 0, config: { ...localConfig, opencodeArgs } }), /localOnly/);
  }
});

test('localOnly: valid local fallback remains available', async () => {
  const fake = createFakeOpenCode(`if (args.includes('--model=ollama/qwen')) { process.stderr.write('Model unavailable'); process.exitCode = 1; } else { emit('valid local response'); }`);
  try {
    const config = createFakeConfig(fake.opencodePath, fake.dir, { ...localConfig, opencodePath: fake.opencodePath, experts: [{ name: 'build', model: 'ollama/qwen' }], chair: { agent: 'general', model: 'lmstudio/qwen' }, fallbackModels: ['lmstudio/backup'] });
    const result = await new Consilium(config).run('private');
    assert.equal(result.experts[0].success, true);
    assert.equal(result.experts[0].model, 'lmstudio/backup');
    assert.equal(result.metadata.localOnly, true);
  } finally { cleanupDir(fake.dir); }
});

test('localOnly: библиотека отклоняет облачную модель до запуска', async () => {
  const council = new Consilium({
    localOnly: true,
    autoDiscoverAgents: false,
    experts: [{ name: 'arch', model: 'openai/gpt-4o' }],
    chair: { agent: 'consilium', model: 'ollama/llama3' },
    output: { file: false },
    artifacts: false
  });

  await assert.rejects(() => council.run('проверь приватность'), /localOnly|локальн/i);
});

test('localOnly: библиотека отклоняет агента без явной модели', async () => {
  const council = new Consilium({
    localOnly: true,
    autoDiscoverAgents: false,
    experts: [{ name: 'arch' }],
    chair: { agent: 'consilium', model: 'ollama/llama3' },
    output: { file: false },
    artifacts: false
  });

  await assert.rejects(() => council.run('проверь приватность'), /Без модели|missing/i);
});

test('localOnly: все локальные модели проходят проверку (спавн не требуется)', async () => {
  const council = new Consilium({
    localOnly: true,
    autoDiscoverAgents: false,
    experts: [{ name: 'arch', model: 'ollama/llama3' }],
    chair: { agent: 'consilium', model: 'lmstudio/qwen' },
    opencodePath: 'definitely-missing-opencode-binary',
    output: { file: false },
    artifacts: false,
    retry: { expertRetries: 0, chairRetries: 0 }
  });

  // Проверка localOnly проходит; запуск падает уже на отсутствующем CLI,
  // а не на приватности.
  await assert.rejects(
    () => council.run('проверь приватность'),
    error => !/localOnly|локальн|Без модели/i.test(String(error?.message ?? error))
  );
});
