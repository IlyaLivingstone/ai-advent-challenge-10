import assert from 'node:assert/strict';
import test from 'node:test';

import { RetrievalError } from '../src/errors.js';
import {
  contextSimilarity,
  isWeakContext,
  normalizeHit,
  normalizeHits,
  round6,
  vectorSimilarityFromScore,
  WEAK_CONTEXT_CLARIFICATION,
} from '../src/similarity.js';

function rawHit(overrides = {}) {
  return {
    rank: 1,
    chunk_id: '0000000000000001',
    file: 'docs/fixture-guide.md',
    section: 'Retention',
    lines: '1-3',
    vector_score: 0.8,
    vector_similarity: 0.6,
    text: 'The fixture corpus keeps raw evidence for 14 days.',
    ...overrides,
  };
}

test('similarity is the cosine published from the Lucene score at 6 decimals', () => {
  assert.equal(vectorSimilarityFromScore(0.8), 0.6);
  assert.equal(vectorSimilarityFromScore(0.5), 0);
  assert.equal(vectorSimilarityFromScore(1), 1);
  assert.equal(vectorSimilarityFromScore(0), -1);
  assert.equal(round6(2 * 0.5046664 - 1), 0.009333);
  assert.throws(() => vectorSimilarityFromScore('0.8'), RetrievalError);
});

test('rounded vector_score may differ from the authoritative similarity by <=1e-6', () => {
  // Java rounds vector_score to 6 decimals but derives the similarity from the
  // raw Lucene score: the two differ in the last digit, which must not fail.
  const hit = normalizeHit(rawHit({
    vector_score: 0.504666,
    vector_similarity: 0.009333,
  }));
  assert.equal(hit.vectorSimilarity, 0.009333);

  const fallback = normalizeHit(rawHit({
    vector_score: 0.504666,
    vector_similarity: undefined,
  }));
  assert.equal(fallback.vectorSimilarity, 0.009332);
});

test('a grossly inconsistent similarity fails closed', () => {
  assert.throws(
    () => normalizeHit(rawHit({ vector_score: 0.8, vector_similarity: 0.2 })),
    (error) => error instanceof RetrievalError && error.code === 'service_error',
  );
  assert.throws(
    () => normalizeHit(rawHit({ vector_similarity: 1.5 })),
    RetrievalError,
  );
});

test('context similarity is the max over the final context and 0 when empty', () => {
  const hits = normalizeHits([
    rawHit({ rank: 1, vector_score: 0.7, vector_similarity: 0.4 }),
    rawHit({ rank: 2, vector_score: 0.8, vector_similarity: 0.6 }),
    rawHit({ rank: 3, vector_score: 0.75, vector_similarity: 0.5 }),
  ]);
  assert.equal(contextSimilarity(hits), 0.6);
  assert.equal(contextSimilarity([]), 0);
  assert.equal(isWeakContext(0.399999, 0.4), true);
  assert.equal(isWeakContext(0.4, 0.4), false);
  assert.equal(
    WEAK_CONTEXT_CLARIFICATION,
    'Уточните, пожалуйста, о каком модуле, процессе или разделе корпуса идёт речь?',
  );
});

test('malformed hits fail with a service error, never silently', () => {
  for (const hit of [
    { ...rawHit(), chunk_id: undefined },
    { ...rawHit(), text: undefined },
    { ...rawHit(), vector_score: undefined, vector_similarity: undefined },
    { ...rawHit(), vector_score: '0.8' },
  ]) {
    assert.throws(() => normalizeHit(hit, 1), RetrievalError);
  }
});
