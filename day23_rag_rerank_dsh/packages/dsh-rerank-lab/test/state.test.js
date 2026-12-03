import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ConfigError } from '../src/errors.js';
import {
  DEFAULT_CONFIG,
  RerankStore,
  normalizeConfig,
} from '../src/state.js';
import { cleanupHome, tempHome } from './helpers.js';

const EXPECTED_DEFAULTS = {
  schemaVersion: 1,
  indexes: ['s1', 's2'],
  variants: ['vector', 'vector-filter-rerank', 'hybrid-bm25'],
  candidatePool: 50,
  preTopK: 10,
  postTopK: 5,
  similarityThreshold: 0.35,
  rewriteEnabled: false,
  chatVariant: 'vector',
  chatIndex: 's1',
  chatQueryMode: 'agent',
};

test('normalizeConfig returns the pinned Day 23 defaults', () => {
  assert.deepEqual(normalizeConfig({}), EXPECTED_DEFAULTS);
  assert.deepEqual(DEFAULT_CONFIG.variants, ['vector', 'vector-filter-rerank', 'hybrid-bm25']);
});

test('normalizeConfig canonicalizes indexes and variants', () => {
  const config = normalizeConfig({
    indexes: ['s2', 's1', 's1'],
    variants: ['vector-rewrite', 'hybrid-bm25', 'vector'],
    rewriteEnabled: true,
  });
  assert.deepEqual(config.indexes, ['s1', 's2']);
  assert.deepEqual(config.variants, ['vector', 'hybrid-bm25', 'vector-rewrite']);
});

test('normalizeConfig enforces ranges and the top-K invariant', () => {
  assert.throws(() => normalizeConfig({ indexes: [] }), ConfigError);
  assert.throws(() => normalizeConfig({ indexes: ['s3'] }), ConfigError);
  assert.throws(() => normalizeConfig({ variants: [] }), ConfigError);
  assert.throws(() => normalizeConfig({ variants: ['bm25'] }), ConfigError);
  assert.throws(() => normalizeConfig({ candidatePool: 0 }), ConfigError);
  assert.throws(() => normalizeConfig({ candidatePool: 201 }), ConfigError);
  assert.throws(() => normalizeConfig({ preTopK: 0 }), ConfigError);
  assert.throws(() => normalizeConfig({ preTopK: 21 }), ConfigError);
  assert.throws(() => normalizeConfig({ postTopK: 21 }), ConfigError);
  assert.throws(
    () => normalizeConfig({ preTopK: 4, postTopK: 5 }),
    /postTopK <= preTopK/,
  );
  assert.throws(() => normalizeConfig({ candidatePool: 9, preTopK: 10 }), ConfigError);
  assert.throws(() => normalizeConfig({ similarityThreshold: -0.1 }), ConfigError);
  assert.throws(() => normalizeConfig({ similarityThreshold: 1.1 }), ConfigError);
  assert.throws(() => normalizeConfig({ similarityThreshold: '0.5' }), ConfigError);
  assert.throws(() => normalizeConfig({ rewriteEnabled: 'yes' }), ConfigError);
  assert.throws(() => normalizeConfig({ chatVariant: 'unknown' }), ConfigError);
  assert.throws(() => normalizeConfig({ chatIndex: 's3' }), ConfigError);
  assert.throws(() => normalizeConfig({ chatQueryMode: 'unknown' }), ConfigError);
});

test('normalizeConfig keeps threshold null and enforces rewrite coupling', () => {
  const config = normalizeConfig({ similarityThreshold: null });
  assert.equal(config.similarityThreshold, null);

  assert.throws(
    () => normalizeConfig({ variants: ['vector', 'vector-rewrite'] }),
    (error) => error instanceof ConfigError && error.code === 'rewrite_required_for_variant',
  );
  assert.throws(
    () => normalizeConfig({ rewriteEnabled: true }),
    (error) => error instanceof ConfigError && error.code === 'rewrite_without_variant',
  );
  const withRewrite = normalizeConfig({
    variants: ['vector-rewrite'],
    rewriteEnabled: true,
  });
  assert.deepEqual(withRewrite.variants, ['vector-rewrite']);
});

test('RerankStore persists only the normalized config atomically', async () => {
  const home = await tempHome('rerank-lab-state-');
  try {
    const store = new RerankStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await store.getConfig(), EXPECTED_DEFAULTS);

    const saved = await store.saveConfig({
      indexes: ['s2'],
      variants: ['vector', 'vector-filter-rerank'],
      preTopK: 8,
      postTopK: 4,
      candidatePool: 40,
      similarityThreshold: null,
    });
    assert.deepEqual(saved.indexes, ['s2']);
    assert.equal(saved.preTopK, 8);
    assert.equal(saved.postTopK, 4);
    assert.equal(saved.candidatePool, 40);
    assert.equal(saved.similarityThreshold, null);

    const raw = JSON.parse(await fs.readFile(
      path.join(home, 'rerank-lab', 'config.json'),
      'utf8',
    ));
    assert.deepEqual(raw, saved);

    const reloaded = new RerankStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await reloaded.getConfig(), saved);
  } finally {
    await cleanupHome(home);
  }
});

test('RerankStore recovers from a corrupt config without losing the ability to save', async () => {
  const home = await tempHome('rerank-lab-corrupt-');
  try {
    await fs.mkdir(path.join(home, 'rerank-lab'), { recursive: true });
    await fs.writeFile(path.join(home, 'rerank-lab', 'config.json'), '{broken', 'utf8');
    const store = new RerankStore(home, () => '2026-12-03T00:00:00.000Z');
    assert.deepEqual(await store.getConfigSafe(), EXPECTED_DEFAULTS);
    await assert.rejects(() => store.getConfig(), ConfigError);
    const saved = await store.saveConfig({ topK: 5, postTopK: 5, preTopK: 10 });
    assert.equal(saved.postTopK, 5);
    assert.deepEqual(await store.getConfig(), saved);
  } finally {
    await cleanupHome(home);
  }
});
