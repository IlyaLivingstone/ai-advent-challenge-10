import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareVariant,
  computeWinner,
  emptyAggregate,
  mergeAggregates,
  round6,
} from '../src/aggregate.js';

function aggregate(variant, index, overrides = {}) {
  return {
    ...emptyAggregate(variant, index, index === 's1' ? 'structured' : 'fixed', 10),
    evaluated: 10,
    ...overrides,
  };
}

test('mergeAggregates sums counts and mrr_sum while re-deriving weighted means', () => {
  const merged = mergeAggregates([
    aggregate('vector', 's1', {
      planned: 5,
      evaluated: 4,
      errors: 1,
      hit_at_post_top_k: 3,
      coverage_at_post_top_k: 2,
      mrr_sum: 2.5,
      noise_count_total: 4,
      noise_ratio_mean: 0.5,
      returned_mean: 4,
      filtered_out_mean: 1,
      duration_ms_total: 10,
    }),
    aggregate('vector', 's1', {
      planned: 5,
      evaluated: 3,
      errors: 2,
      hit_at_post_top_k: 2,
      coverage_at_post_top_k: 1,
      mrr_sum: 1.5,
      noise_count_total: 2,
      noise_ratio_mean: 0.25,
      returned_mean: 3,
      filtered_out_mean: 2,
      duration_ms_total: 20,
    }),
  ]);

  assert.equal(merged.length, 1);
  const row = merged[0];
  assert.equal(row.planned, 10);
  assert.equal(row.evaluated, 7);
  assert.equal(row.errors, 3);
  assert.equal(row.hit_at_post_top_k, 5);
  assert.equal(row.coverage_at_post_top_k, 3);
  assert.equal(row.mrr_sum, 4);
  assert.equal(row.mrr, round6(4 / 7));
  assert.equal(row.noise_count_total, 6);
  assert.equal(row.noise_ratio_mean, round6(((0.5 * 4) + (0.25 * 3)) / 7));
  assert.equal(row.returned_mean, round6(((4 * 4) + (3 * 3)) / 7));
  assert.equal(row.filtered_out_mean, round6(((1 * 4) + (2 * 3)) / 7));
  assert.equal(row.duration_ms_total, 30);
});

test('mergeAggregates keeps canonical variant then index order', () => {
  const merged = mergeAggregates([
    aggregate('hybrid-bm25', 's2'),
    aggregate('vector', 's2'),
    aggregate('hybrid-bm25', 's1'),
    aggregate('vector', 's1'),
  ]);
  assert.deepEqual(
    merged.map((row) => `${row.variant}/${row.index}`),
    ['vector/s1', 'vector/s2', 'hybrid-bm25/s1', 'hybrid-bm25/s2'],
  );
});

test('compareVariant follows the lexicographic contract order', () => {
  const hit = compareVariant([
    aggregate('vector', 's1', { hit_at_post_top_k: 10 }),
    aggregate('vector', 's2', { hit_at_post_top_k: 9 }),
  ], 'vector');
  assert.deepEqual(hit, { winner: 's1', reason: 'hit 10 vs 9' });

  const coverage = compareVariant([
    aggregate('vector', 's1', { hit_at_post_top_k: 9, coverage_at_post_top_k: 8 }),
    aggregate('vector', 's2', { hit_at_post_top_k: 9, coverage_at_post_top_k: 9 }),
  ], 'vector');
  assert.deepEqual(coverage, { winner: 's2', reason: 'coverage 8 vs 9' });

  const mrr = compareVariant([
    aggregate('vector', 's1', { hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.8 }),
    aggregate('vector', 's2', { hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.7 }),
  ], 'vector');
  assert.deepEqual(mrr, { winner: 's1', reason: 'mrr 0.8 vs 0.7' });

  const noise = compareVariant([
    aggregate('vector', 's1', {
      hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.8, noise_ratio_mean: 0.4,
    }),
    aggregate('vector', 's2', {
      hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.8, noise_ratio_mean: 0.3,
    }),
  ], 'vector');
  assert.deepEqual(noise, { winner: 's2', reason: 'noise 0.4 vs 0.3' });

  const errors = compareVariant([
    aggregate('vector', 's1', {
      hit_at_post_top_k: 9,
      coverage_at_post_top_k: 5,
      mrr: 0.8,
      noise_ratio_mean: 0.3,
      errors: 2,
    }),
    aggregate('vector', 's2', {
      hit_at_post_top_k: 9,
      coverage_at_post_top_k: 5,
      mrr: 0.8,
      noise_ratio_mean: 0.3,
      errors: 1,
    }),
  ], 'vector');
  assert.deepEqual(errors, { winner: 's2', reason: 'errors 2 vs 1' });

  const tie = compareVariant([
    aggregate('vector', 's1', {
      hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.8, noise_ratio_mean: 0.3, errors: 1,
    }),
    aggregate('vector', 's2', {
      hit_at_post_top_k: 9, coverage_at_post_top_k: 5, mrr: 0.8, noise_ratio_mean: 0.3, errors: 1,
    }),
  ], 'vector');
  assert.deepEqual(tie, { winner: 's1', reason: 'tie-break s1' });
});

test('computeWinner counts per-variant wins and names the overall strategy', () => {
  const winner = computeWinner([
    aggregate('vector', 's1', { hit_at_post_top_k: 10 }),
    aggregate('vector', 's2', { hit_at_post_top_k: 9 }),
    aggregate('hybrid-bm25', 's1', { hit_at_post_top_k: 8 }),
    aggregate('hybrid-bm25', 's2', { hit_at_post_top_k: 7 }),
  ], { indexes: ['s1', 's2'], variants: ['vector', 'hybrid-bm25'] });

  assert.equal(winner.overall, 's1');
  assert.deepEqual(winner.wins, { s1: 2, s2: 0 });
  assert.equal(winner.reason, 's1 wins 2 of 2 variant comparisons');
  assert.equal(winner.by_variant.vector.winner, 's1');
  assert.equal(winner.by_variant['hybrid-bm25'].winner, 's1');
});

test('computeWinner falls back to aggregate totals when variant wins are even', () => {
  const winner = computeWinner([
    aggregate('vector', 's1', { hit_at_post_top_k: 8 }),
    aggregate('vector', 's2', { hit_at_post_top_k: 10 }),
    aggregate('hybrid-bm25', 's1', { hit_at_post_top_k: 10 }),
    aggregate('hybrid-bm25', 's2', { hit_at_post_top_k: 9 }),
  ], { indexes: ['s1', 's2'], variants: ['vector', 'hybrid-bm25'] });

  assert.deepEqual(winner.wins, { s1: 1, s2: 1 });
  assert.equal(winner.overall, 's2');
  assert.match(winner.reason, /aggregate tie-break \(hit\)/);
});

test('computeWinner uses the deterministic s1 tie-break', () => {
  const winner = computeWinner([
    aggregate('vector', 's1'),
    aggregate('vector', 's2'),
  ], { indexes: ['s1', 's2'], variants: ['vector'] });
  assert.equal(winner.overall, 's1');
  assert.equal(winner.by_variant.vector.reason, 'tie-break s1');
  assert.equal(winner.reason, 's1 wins 1 of 1 variant comparisons');
});

test('computeWinner reports the only selected index without comparing', () => {
  const winner = computeWinner([
    aggregate('vector', 's2'),
    aggregate('hybrid-bm25', 's2'),
  ], { indexes: ['s2'], variants: ['vector', 'hybrid-bm25'] });
  assert.equal(winner.overall, 's2');
  assert.deepEqual(winner.wins, { s1: 0, s2: 2 });
  assert.equal(winner.reason, 'only s2 selected');
  assert.equal(winner.by_variant.vector.winner, 's2');
  assert.equal(winner.by_variant.vector.reason, 'only s2 selected');
});
