import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ConfigError } from '../src/errors.js';
import {
  DEFAULT_CONFIG,
  MemoryLabStore,
  mergeConfig,
  normalizeConfig,
  requiresLiveLlm,
} from '../src/state.js';
import { cleanupHome, tempHome } from './helpers.js';

test('defaults match the Day 25 contract exactly', () => {
  assert.deepEqual(DEFAULT_CONFIG, {
    schemaVersion: 1,
    index: 's1',
    topK: 5,
    abstainThreshold: 0.4,
    chatQueryMode: 'agent',
    restoreMode: 'deterministic',
    generator: 'extractive',
  });
  assert.equal(requiresLiveLlm(DEFAULT_CONFIG), false);
  assert.equal(requiresLiveLlm({ ...DEFAULT_CONFIG, restoreMode: 'llm' }), true);
  assert.equal(requiresLiveLlm({ ...DEFAULT_CONFIG, generator: 'llm' }), true);
});

test('config validation rejects unknown keys and invalid values', () => {
  assert.equal(normalizeConfig({}).topK, 5);
  assert.throws(() => normalizeConfig({ topK: 0 }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: 11 }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: 2.5 }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: null }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: 1.1 }), ConfigError);
  assert.throws(() => normalizeConfig({ chatQueryMode: 'llm' }), ConfigError);
  assert.throws(() => normalizeConfig({ restoreMode: 'rewrite' }), ConfigError);
  assert.throws(() => normalizeConfig({ generator: 'other' }), ConfigError);
  assert.throws(() => normalizeConfig({ judgeMode: 'llm' }), ConfigError);
  assert.throws(() => normalizeConfig({ schemaVersion: 2 }), ConfigError);
});

test('mergeConfig applies a partial patch over the current values', () => {
  const next = mergeConfig(DEFAULT_CONFIG, { index: 's2', topK: 8, restoreMode: 'llm' });
  assert.equal(next.index, 's2');
  assert.equal(next.topK, 8);
  assert.equal(next.restoreMode, 'llm');
  assert.equal(next.abstainThreshold, 0.4);
  assert.throws(() => mergeConfig(DEFAULT_CONFIG, { unknown: 1 }), ConfigError);
});

test('config is persisted atomically under $DSH_HOME/memory-lab and re-read', async () => {
  const home = await tempHome();
  try {
    const store = new MemoryLabStore(home);
    assert.deepEqual(await store.getConfigSafe(), DEFAULT_CONFIG);
    await store.saveConfig({ index: 's2', topK: 9, abstainThreshold: 0.55 });
    const raw = JSON.parse(await fs.readFile(path.join(home, 'memory-lab', 'config.json'), 'utf8'));
    assert.equal(raw.index, 's2');
    assert.equal(raw.topK, 9);
    assert.equal(raw.abstainThreshold, 0.55);
    const fresh = new MemoryLabStore(home);
    assert.equal((await fresh.getConfigSafe()).index, 's2');
  } finally {
    await cleanupHome(home);
  }
});

test('a broken stored config falls back to defaults instead of crashing status', async () => {
  const home = await tempHome();
  try {
    await fs.mkdir(path.join(home, 'memory-lab'), { recursive: true });
    await fs.writeFile(path.join(home, 'memory-lab', 'config.json'), '{broken', 'utf8');
    const store = new MemoryLabStore(home);
    assert.deepEqual(await store.getConfigSafe(), DEFAULT_CONFIG);
  } finally {
    await cleanupHome(home);
  }
});

test('run summaries are JSON files without any private text', async () => {
  const home = await tempHome();
  try {
    const store = new MemoryLabStore(home);
    await store.writeRunSummary('run-1', { schemaVersion: 1, runId: 'run-1', items: [] });
    assert.deepEqual(await store.readRunSummary('run-1'), {
      schemaVersion: 1,
      runId: 'run-1',
      items: [],
    });
    assert.equal(await store.readRunSummary('missing'), null);
  } finally {
    await cleanupHome(home);
  }
});
