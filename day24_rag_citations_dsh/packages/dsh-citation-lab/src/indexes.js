import { promises as fs } from 'node:fs';
import path from 'node:path';

import { INDEX_IDS } from './state.js';

const DEFAULT_STRATEGY = Object.freeze({ s1: 'structured', s2: 'fixed' });
export const EXPECTED_NORMALIZE = 'l2';
export const EXPECTED_SCORE_SEMANTICS = 'lucene-cosine';

async function exists(target) {
  if (!target) return false;
  try {
    await fs.access(target);
    return true;
  } catch (_) {
    return false;
  }
}

function unavailable(reason) {
  return {
    available: false,
    chunks: 0,
    strategy: null,
    embedder: null,
    dim: null,
    normalize: null,
    reason,
  };
}

/**
 * Read one index description without loading Lucene or the embedding model.
 * Status needs the same facts the Java ready-line publishes: size, chunking
 * strategy, embedder, dimension, and L2 normalization.
 */
async function inspectOne(id, directory, modelPath) {
  if (!directory) {
    return unavailable(`каталог индекса ${id} не задан`);
  }
  let meta;
  try {
    meta = JSON.parse(await fs.readFile(path.join(directory, 'index-meta.json'), 'utf8'));
  } catch (error) {
    return unavailable(`нет index-meta.json в ${directory} (${error.code ?? error.name})`);
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return unavailable('index-meta.json не является объектом');
  }
  if (meta.schemaVersion !== 1 && meta.schema_version !== 1) {
    return unavailable('index-meta.json: неизвестная schemaVersion');
  }
  if (meta.normalize !== EXPECTED_NORMALIZE) {
    return unavailable('index-meta.json: normalize != l2, threshold недоступен');
  }
  if (!Number.isInteger(meta.dim) || meta.dim < 1) {
    return unavailable('index-meta.json: неверная размерность');
  }
  if (!Number.isInteger(meta.chunks) || meta.chunks < 1) {
    return unavailable('index-meta.json: неверное число чанков');
  }
  if (typeof meta.embedder !== 'string' || meta.embedder.length === 0) {
    return unavailable('index-meta.json: не указан embedder');
  }
  if (meta.embedder !== 'hash-256' && !(await exists(modelPath))) {
    return unavailable('модель эмбеддингов недоступна (EMBEDDING_MODEL_PATH)');
  }
  return {
    available: true,
    chunks: meta.chunks,
    strategy: typeof meta.strategy === 'string'
      ? meta.strategy
      : DEFAULT_STRATEGY[id] ?? null,
    embedder: meta.embedder,
    dim: meta.dim,
    normalize: meta.normalize,
    reason: null,
  };
}

/**
 * Inspect both configured index directories. Never throws: an unavailable
 * index is a reported fact, not a crash, so status stays useful.
 */
export async function inspectIndexes({ indexDirs, modelPath }) {
  const result = {};
  await Promise.all(INDEX_IDS.map(async (id) => {
    result[id] = await inspectOne(id, indexDirs?.[id], modelPath);
  }));
  return result;
}

/** Strip internal diagnostics for the public status payload. */
export function publicIndexes(inspected) {
  const result = {};
  for (const id of INDEX_IDS) {
    const entry = inspected?.[id] ?? unavailable('индекс не проверялся');
    result[id] = {
      available: entry.available === true,
      chunks: entry.chunks ?? 0,
      strategy: entry.strategy ?? null,
      embedder: entry.embedder ?? null,
      dim: entry.dim ?? null,
      normalize: entry.normalize ?? null,
    };
  }
  return result;
}

export function unavailableIndexMessage(inspected, indexes) {
  const parts = [];
  for (const id of indexes) {
    const entry = inspected?.[id];
    parts.push(`${id}: ${entry?.reason ?? 'недоступен'}`);
  }
  return `индекс недоступен — ${parts.join('; ')}`;
}
