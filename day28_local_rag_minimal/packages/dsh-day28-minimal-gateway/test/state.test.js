import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_CONFIG,
  Day28Store,
  PINNED_MAX_TOKENS,
  PINNED_NUM_CTX,
  PINNED_RETRY_MAX,
  PINNED_TOP_K,
  PROMPT_BUDGET,
  normalizeConfig,
  publicConfig,
} from '../src/rag/state.js';
import { createTestHost, cleanupHome, tempHome, invokeApi, API } from './helpers.js';

test('state: pinned Day 28 defaults', () => {
  const config = normalizeConfig({});
  assert.deepEqual(config, {
    schemaVersion: 1,
    index: 's1',
    abstainThreshold: 0.4,
    numCtx: 8192,
    maxTokens: 2048,
  });
  assert.equal(PINNED_TOP_K, 5);
  assert.equal(PINNED_RETRY_MAX, 2);
  assert.equal(PINNED_NUM_CTX, 8192);
  assert.equal(PINNED_MAX_TOKENS, 2048);
  assert.equal(PROMPT_BUDGET, 6144);
  const publicView = publicConfig(config);
  assert.equal(publicView.topK, 5);
  assert.equal(publicView.contextStrategy, 'full');
  assert.equal(publicView.retryMax, 2);
  assert.equal(publicView.think, false);
  assert.equal(publicView.temperature, 0);
});

test('state: unknown keys and invalid values are rejected', () => {
  assert.throws(() => normalizeConfig({ topK: 5 }), /неизвестный ключ/);
  assert.throws(() => normalizeConfig({ index: 's3' }), /неизвестный индекс/);
  assert.throws(() => normalizeConfig({ abstainThreshold: null }), /null запрещён/);
  assert.throws(() => normalizeConfig({ abstainThreshold: -0.1 }), /от 0 до 1/);
  assert.throws(() => normalizeConfig({ numCtx: 4096 }), /numCtx v1/);
  assert.throws(() => normalizeConfig({ maxTokens: 4096 }), /maxTokens v1/);
  assert.throws(() => normalizeConfig({ schemaVersion: 2 }), /schemaVersion/);
});

test('state: config is atomically stored under day28-minimal-rag and defaults on absence', async () => {
  const home = await tempHome('day28-state-');
  try {
    const store = new Day28Store(home);
    assert.deepEqual(await store.getConfigSafe(), DEFAULT_CONFIG);
    const saved = await store.saveConfig({ index: 's2' });
    assert.equal(saved.index, 's2');
    const file = path.join(home, 'day28-minimal-rag', 'config.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(raw.index, 's2');
    assert.equal(await store.clearRunSummaries(), 0);
    await store.writeRunSummary('00000000-0000-4000-8000-000000000000', { runId: 'x' });
    assert.equal(await store.clearRunSummaries(), 1);
  } finally {
    await cleanupHome(home);
  }
});

test('state: status exposes gate, pinned context and Ollama/Java facts', async () => {
  const host = await createTestHost();
  try {
    const status = await invokeApi(host.handler, { url: `${API}/status` });
    assert.equal(status.status, 200);
    assert.equal(status.json.ok, true);
    assert.equal(status.json.config.numCtx, 8192);
    assert.equal(status.json.config.topK, 5);
    assert.equal(status.json.questions.control.count, 10);
    assert.equal(status.json.questions.trap.count, 5);
    assert.equal(status.json.indexes.s1.chunks, 98);
    assert.equal(status.json.ollama.model, 'qwen3.5:4b');
    assert.equal(status.json.ollama.nativeContextWindow, 262144);
    assert.equal(status.json.ollama.numCtx, 8192);
    assert.equal(status.json.cloud.gated, true);
    assert.equal(status.json.cloud.permitted, false);
    assert.equal(status.json.capabilities.scenarios.length, 4);
    assert.equal(status.json.service.state, 'idle');
  } finally {
    await host.cleanup();
  }
});
