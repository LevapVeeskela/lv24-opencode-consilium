import test from 'node:test';
import assert from 'node:assert/strict';
import { Consilium } from '../dist/application/consilium.js';
import { runAgentProcess } from '../dist/infrastructure/opencode/spawn.js';
import { createFakeConfig, createFakeOpenCode, cleanupDir } from './helpers/fake-opencode.mjs';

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
