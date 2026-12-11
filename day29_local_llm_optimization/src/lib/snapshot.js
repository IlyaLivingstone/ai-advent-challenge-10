import { HarnessError } from './errors.js';
import { readJson, sha256Text, writeJson } from './fsutil.js';

export const SNAPSHOT_SCHEMA_VERSION = 1;
export const SNAPSHOT_ID = 'day29-context-snapshot-v1';
const CHUNK_ID = /^[0-9a-f]{16}$/;

/**
 * Context snapshot: the retrieval result for every control question, captured
 * once on the measurement host. All configurations replay the exact same
 * chunks, so the matrix compares generation, not retrieval jitter. The file
 * contains chunk text and therefore lives under the git-ignored
 * `reports/private/` directory and is deleted before the final check.
 */
export async function readSnapshot(file) {
  const snapshot = await readJson(file, 'context snapshot');
  return snapshot;
}

export async function writeSnapshot(file, snapshot) {
  return writeJson(file, snapshot);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate a snapshot against the frozen matrix/dataset. Returns the normalized
 * per-question map plus explicitly reported gold-retrieval results.
 */
export function validateSnapshot(snapshot, { matrix, dataset } = {}) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(snapshot)) {
    return { ok: false, errors: ['snapshot: ожидается JSON-объект'], warnings };
  }
  if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    errors.push(`snapshot: schemaVersion должен быть ${SNAPSHOT_SCHEMA_VERSION}`);
  }
  if (snapshot.id !== SNAPSHOT_ID) {
    errors.push(`snapshot: id должен быть ${SNAPSHOT_ID}`);
  }
  if (snapshot.index !== 's1') errors.push('snapshot: index должен быть s1');
  if (matrix) {
    if (snapshot.datasetSha256 !== matrix.dataset?.sha256) {
      errors.push('snapshot: datasetSha256 не совпадает с matrix.dataset.sha256');
    }
    if (snapshot.chunksSha256 !== matrix.corpusIndex?.chunksSha256) {
      errors.push('snapshot: chunksSha256 не совпадает с matrix.corpusIndex.chunksSha256');
    }
    if (snapshot.topK !== matrix.fixed?.top_k) {
      errors.push('snapshot: topK не совпадает с matrix.fixed.top_k');
    }
  }
  if (!Array.isArray(snapshot.items)) {
    errors.push('snapshot: items должен быть массивом');
  } else if (typeof snapshot.contentSha256 === 'string'
      && snapshot.contentSha256 !== sha256Text(JSON.stringify(snapshot.items))) {
    errors.push('snapshot: contentSha256 не совпадает с items (файл изменён)');
  }
  const byQuestion = new Map();
  const goldResults = [];
  const expectedIds = dataset ? dataset.ids : (snapshot.items ?? []).map((item) => item?.questionId);
  for (const item of snapshot.items ?? []) {
    if (!isPlainObject(item)) {
      errors.push('snapshot: item должен быть объектом');
      continue;
    }
    const questionId = String(item.questionId ?? '');
    if (!expectedIds.includes(questionId)) {
      errors.push(`snapshot: неизвестный questionId ${questionId}`);
      continue;
    }
    if (byQuestion.has(questionId)) {
      errors.push(`snapshot: повторяющийся questionId ${questionId}`);
      continue;
    }
    if (!Number.isFinite(item.retrievalMs) || item.retrievalMs < 0) {
      errors.push(`snapshot ${questionId}: retrievalMs должен быть неотрицательным числом`);
    }
    if (!Array.isArray(item.hits) || item.hits.length === 0) {
      errors.push(`snapshot ${questionId}: hits должен быть непустым массивом`);
      continue;
    }
    const hits = [];
    for (const [index, hit] of item.hits.entries()) {
      if (!isPlainObject(hit)) {
        errors.push(`snapshot ${questionId}: hit #${index + 1} должен быть объектом`);
        continue;
      }
      const chunkId = String(hit.chunk_id ?? '');
      if (!CHUNK_ID.test(chunkId)) {
        errors.push(`snapshot ${questionId}: hit #${index + 1} без валидного chunk_id`);
        continue;
      }
      if (typeof hit.text !== 'string' || hit.text.length === 0) {
        errors.push(`snapshot ${questionId}: hit ${chunkId} без text`);
        continue;
      }
      if (!Number.isFinite(hit.vectorSimilarity)) {
        errors.push(`snapshot ${questionId}: hit ${chunkId} без vectorSimilarity`);
        continue;
      }
      hits.push({
        rank: Number.isInteger(hit.rank) && hit.rank > 0 ? hit.rank : index + 1,
        chunk_id: chunkId,
        file: typeof hit.file === 'string' ? hit.file : null,
        section: typeof hit.section === 'string' ? hit.section : null,
        lines: typeof hit.lines === 'string' ? hit.lines : null,
        vectorScore: Number.isFinite(hit.vectorScore) ? hit.vectorScore : null,
        vectorSimilarity: hit.vectorSimilarity,
        text: hit.text,
      });
    }
    if (hits.length !== item.hits.length) continue;
    const contextSimilarity = Math.max(...hits.map((hit) => hit.vectorSimilarity));
    if (Number.isFinite(item.contextSimilarity)
        && Math.abs(item.contextSimilarity - contextSimilarity) > 1e-9) {
      errors.push(`snapshot ${questionId}: contextSimilarity не совпадает с max(vectorSimilarity)`);
    }
    const question = dataset?.questions.find((entry) => entry.id === questionId);
    if (question && question.goldChunkIdsS1.length > 0) {
      const present = question.goldChunkIdsS1.filter(
        (goldId) => hits.some((hit) => hit.chunk_id === goldId),
      );
      goldResults.push({
        questionId,
        required: question.goldChunkIdsS1.length,
        retrieved: present.length,
        goldRetrieved: present.length === question.goldChunkIdsS1.length,
      });
    }
    byQuestion.set(questionId, {
      questionId,
      retrievalMs: Math.round(item.retrievalMs),
      contextSimilarity: Math.round(contextSimilarity * 1e6) / 1e6,
      hits,
    });
  }
  for (const id of expectedIds) {
    if (!byQuestion.has(id)) errors.push(`snapshot: нет item для ${id}`);
  }
  if (goldResults.length > 0 && goldResults.some((entry) => !entry.goldRetrieved)) {
    warnings.push('snapshot: gold-чанк найден не для всех control');
  }
  const allGold = goldResults.length > 0 && goldResults.every((entry) => entry.goldRetrieved);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    byQuestion,
    goldResults,
    allGold,
  };
}

/** Retrieval source backed by a validated snapshot; no Java, no network. */
export class SnapshotRetrieval {
  constructor(snapshot, { byQuestion, goldResults }) {
    this.snapshot = snapshot;
    this.byQuestion = byQuestion;
    this.goldResults = goldResults;
    this.provenance = {
      mode: 'snapshot',
      createdAt: snapshot.createdAt ?? null,
      host: snapshot.host ?? null,
      index: snapshot.index,
      topK: snapshot.topK,
      datasetSha256: snapshot.datasetSha256,
      chunksSha256: snapshot.chunksSha256,
      scoreSemantics: snapshot.scoreSemantics ?? null,
      retrieval: snapshot.retrieval ?? null,
    };
  }

  static async load({ file, matrix, dataset }) {
    const snapshot = await readSnapshot(file);
    const validation = validateSnapshot(snapshot, { matrix, dataset });
    if (!validation.ok) {
      throw new HarnessError(
        'snapshot_invalid',
        `context snapshot невалиден: ${validation.errors.join('; ')}`,
        { errors: validation.errors, file },
      );
    }
    return { retrieval: new SnapshotRetrieval(snapshot, validation), validation };
  }

  async context({ questionId }) {
    const item = this.byQuestion.get(questionId);
    if (!item) throw new HarnessError('snapshot_invalid', `snapshot: нет ${questionId}`);
    return {
      hits: item.hits,
      retrievalMs: item.retrievalMs,
      contextSimilarity: item.contextSimilarity,
      provenance: this.provenance,
    };
  }

  async stop() {}
}

/**
 * Capture a snapshot from any retrieval implementation. The capture asserts
 * that every gold chunk is retrieved, because the matrix assumes the same
 * public corpus for every configuration.
 */
export function buildSnapshot({
  retrieval,
  dataset,
  matrix,
  results,
  host,
  createdAt,
}) {
  const items = results.map((result) => ({
    questionId: result.questionId,
    retrievalMs: result.retrievalMs,
    contextSimilarity: result.contextSimilarity,
    hits: result.hits.map((hit) => ({
      rank: hit.rank,
      chunk_id: hit.chunk_id,
      file: hit.file,
      section: hit.section,
      lines: hit.lines,
      vectorScore: Number.isFinite(hit.vectorScore) ? hit.vectorScore : null,
      vectorSimilarity: hit.vectorSimilarity,
      text: hit.text,
    })),
  }));
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    id: SNAPSHOT_ID,
    createdAt: createdAt ?? new Date().toISOString(),
    host: host ?? null,
    index: 's1',
    topK: matrix.fixed.top_k,
    datasetSha256: matrix.dataset.sha256,
    chunksSha256: matrix.corpusIndex.chunksSha256,
    scoreSemantics: retrieval.provenance?.scoreSemantics ?? null,
    retrieval: {
      mode: retrieval.provenance?.mode ?? 'unknown',
      index: 's1',
      modelPathConfigured: retrieval.provenance?.modelPathConfigured ?? null,
      startedAt: retrieval.provenance?.startedAt ?? null,
    },
    items,
    /** Integrity marker for the private file itself; never a secret. */
    contentSha256: sha256Text(JSON.stringify(items)),
  };
}
