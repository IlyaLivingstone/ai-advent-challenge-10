import { RetrievalError } from './errors.js';

export const SCORE_SEMANTICS = 'lucene-cosine';
export const WEAK_CONTEXT_CLARIFICATION =
  'Уточните, пожалуйста, о каком модуле, процессе или разделе корпуса идёт речь?';

export function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Contract §4.3: Lucene returns `vector_score ∈ [0,1]` for a COSINE field with
 * L2-normalized vectors; the published similarity is the cosine itself.
 */
export function vectorSimilarityFromScore(vectorScore) {
  if (typeof vectorScore !== 'number' || !Number.isFinite(vectorScore)) {
    throw new RetrievalError('service_error', 'hit: нет числового vector_score');
  }
  return round6((2 * vectorScore) - 1);
}

function requireFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RetrievalError('service_error', `hit: ${label} должен быть числом`);
  }
  return value;
}

/**
 * Normalize one `/context` hit: validate identity fields, enforce the single
 * similarity formula, and keep the retrieval rank for deterministic ordering.
 */
export function normalizeHit(hit, fallbackRank) {
  if (!hit || typeof hit !== 'object' || Array.isArray(hit)) {
    throw new RetrievalError('service_error', 'hit должен быть объектом');
  }
  if (typeof hit.chunk_id !== 'string' || hit.chunk_id.length === 0) {
    throw new RetrievalError('service_error', 'hit без chunk_id');
  }
  if (typeof hit.text !== 'string') {
    throw new RetrievalError('service_error', `hit ${hit.chunk_id}: нет text`);
  }
  const rank = Number.isInteger(hit.rank) && hit.rank > 0
    ? hit.rank
    : fallbackRank;
  let similarity;
  if (hit.vector_similarity !== undefined) {
    // Java computes `vector_similarity` from the raw Lucene score while
    // serializing `vector_score` rounded to 6 decimals, so the two can differ
    // by up to ~1e-6. The explicit similarity field is authoritative; the
    // rounded score is only a fallback and a gross-mismatch guard.
    similarity = round6(requireFinite(hit.vector_similarity, 'vector_similarity'));
    if (similarity < -1 || similarity > 1) {
      throw new RetrievalError('service_error', `hit ${hit.chunk_id}: similarity вне [-1,1]`);
    }
    if (hit.vector_score !== undefined) {
      const computed = vectorSimilarityFromScore(requireFinite(hit.vector_score, 'vector_score'));
      if (Math.abs(computed - similarity) > 2e-6) {
        throw new RetrievalError(
          'service_error',
          `hit ${hit.chunk_id}: vector_similarity не совпадает с 2*vector_score-1`,
        );
      }
    }
  } else if (hit.vector_score !== undefined) {
    similarity = vectorSimilarityFromScore(requireFinite(hit.vector_score, 'vector_score'));
  } else {
    throw new RetrievalError(
      'service_error',
      `hit ${hit.chunk_id}: нет vector_score/vector_similarity`,
    );
  }
  return {
    rank,
    chunk_id: hit.chunk_id,
    file: typeof hit.file === 'string' ? hit.file : null,
    section: typeof hit.section === 'string' ? hit.section : null,
    lines: typeof hit.lines === 'string' ? hit.lines : null,
    vectorScore: hit.vector_score,
    vectorSimilarity: similarity,
    text: hit.text,
  };
}

export function normalizeHits(hits) {
  if (!Array.isArray(hits)) {
    throw new RetrievalError('service_error', 'context: hits должен быть массивом');
  }
  return hits.map((hit, index) => normalizeHit(hit, index + 1));
}

/**
 * `contextSimilarity = max(vector_similarity)` over the final context, `0` for
 * an empty context (contract §4.3). Compared to `abstainThreshold` at the
 * rounded 6-decimal value.
 */
export function contextSimilarity(hits) {
  if (!Array.isArray(hits) || hits.length === 0) return 0;
  let max = -1;
  for (const hit of hits) {
    const value = typeof hit.vectorSimilarity === 'number'
      ? hit.vectorSimilarity
      : vectorSimilarityFromScore(hit.vector_score);
    if (value > max) max = value;
  }
  return round6(max < 0 ? 0 : max);
}

export function isWeakContext(similarity, abstainThreshold) {
  return similarity < abstainThreshold;
}
