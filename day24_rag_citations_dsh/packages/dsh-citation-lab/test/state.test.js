import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ConfigError } from '../src/errors.js';
import {
  CitationStore,
  DEFAULT_CONFIG,
  normalizeConfig,
  requiresLiveLlm,
} from '../src/state.js';
import { cleanupHome, tempHome } from './helpers.js';

const EXPECTED_DEFAULTS = {
  schemaVersion: 1,
  index: 's1',
  topK: 5,
  abstainThreshold: 0.4,
  generator: 'extractive',
  judgeMode: 'deterministic',
  chatQueryMode: 'agent',
};

test('normalizeConfig returns the pinned Day 24 defaults', () => {
  assert.deepEqual(normalizeConfig({}), EXPECTED_DEFAULTS);
  assert.deepEqual({ ...DEFAULT_CONFIG }, EXPECTED_DEFAULTS);
  assert.equal(requiresLiveLlm(DEFAULT_CONFIG), false);
});

test('normalizeConfig accepts the full contract range', () => {
  const config = normalizeConfig({
    index: 's2',
    topK: 10,
    abstainThreshold: 0.7,
    generator: 'llm',
    judgeMode: 'llm',
    chatQueryMode: 'original',
  });
  assert.deepEqual(config, {
    schemaVersion: 1,
    index: 's2',
    topK: 10,
    abstainThreshold: 0.7,
    generator: 'llm',
    judgeMode: 'llm',
    chatQueryMode: 'original',
  });
  assert.equal(requiresLiveLlm(config), true);
});

test('normalizeConfig rejects out-of-contract values, unknown keys and null threshold', () => {
  assert.throws(() => normalizeConfig({ index: 's3' }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: 0 }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: 11 }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: 5.5 }), ConfigError);
  assert.throws(() => normalizeConfig({ topK: '5' }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: null }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: -0.01 }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: 1.01 }), ConfigError);
  assert.throws(() => normalizeConfig({ abstainThreshold: '0.4' }), ConfigError);
  assert.throws(() => normalizeConfig({ generator: 'nope' }), ConfigError);
  assert.throws(() => normalizeConfig({ judgeMode: 'nope' }), ConfigError);
  assert.throws(() => normalizeConfig({ chatQueryMode: 'nope' }), ConfigError);
  assert.throws(() => normalizeConfig({ similarityThreshold: 0.4 }), ConfigError);
  assert.throws(() => normalizeConfig({ schemaVersion: 2 }), ConfigError);
});

test('CitationStore persists the normalized config atomically', async () => {
  const home = await tempHome('citation-lab-state-');
  try {
    const store = new CitationStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await store.getConfig(), EXPECTED_DEFAULTS);

    const saved = await store.saveConfig({ index: 's2', topK: 8, abstainThreshold: 0.55 });
    assert.equal(saved.index, 's2');
    assert.equal(saved.topK, 8);
    assert.equal(saved.abstainThreshold, 0.55);

    const raw = JSON.parse(await fs.readFile(
      path.join(home, 'citation-lab', 'config.json'),
      'utf8',
    ));
    assert.deepEqual(raw, saved);

    const reloaded = new CitationStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await reloaded.getConfig(), saved);
  } finally {
    await cleanupHome(home);
  }
});

test('CitationStore recovers from a corrupt config without losing the ability to save', async () => {
  const home = await tempHome('citation-lab-corrupt-');
  try {
    await fs.mkdir(path.join(home, 'citation-lab'), { recursive: true });
    await fs.writeFile(path.join(home, 'citation-lab', 'config.json'), '{broken', 'utf8');
    const store = new CitationStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await store.getConfigSafe(), EXPECTED_DEFAULTS);
    await assert.rejects(() => store.getConfig(), ConfigError);
    const saved = await store.saveConfig({ topK: 1 });
    assert.equal(saved.topK, 1);
    assert.deepEqual(await store.getConfig(), saved);
  } finally {
    await cleanupHome(home);
  }
});

test('run summaries are written into $DSH_HOME/citation-lab/runs', async () => {
  const home = await tempHome('citation-lab-runs-');
  try {
    const store = new CitationStore(home, () => '2026-12-03T00:00:00.000Z');
    const runId = '3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f';
    await store.writeRunSummary(runId, {
      schemaVersion: 1,
      runId,
      status: 'completed',
      items: [],
      aggregates: { evaluated: 0 },
      gates: null,
      errorCodes: [],
    });
    const summary = await store.readRunSummary(runId);
    assert.equal(summary.runId, runId);
    assert.equal(await store.readRunSummary('00000000-0000-0000-0000-000000000000'), null);
  } finally {
    await cleanupHome(home);
  }
});
