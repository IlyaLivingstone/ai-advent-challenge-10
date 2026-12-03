import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ConfigError } from './errors.js';

export const SCHEMA_VERSION = 1;
export const INDEX_IDS = Object.freeze(['s1', 's2']);
export const VARIANT_IDS = Object.freeze([
  'vector',
  'vector-filter-rerank',
  'hybrid-bm25',
  'vector-rewrite',
]);
export const VARIANT_LABELS = Object.freeze({
  'vector': 'vector',
  'vector-filter-rerank': 'vector + filter/rerank',
  'hybrid-bm25': 'vector + BM25 (RRF)',
  'vector-rewrite': 'vector + rewrite',
});
export const RRF_K = 60;
export const CONFIG_SCHEMA_VERSION = 1;

/**
 * Pinned Day 23 defaults. They are fixed by the contract, never selected from
 * gold or tuned against the matrix.
 */
export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  indexes: Object.freeze([...INDEX_IDS]),
  variants: Object.freeze(['vector', 'vector-filter-rerank', 'hybrid-bm25']),
  candidatePool: 50,
  preTopK: 10,
  postTopK: 5,
  similarityThreshold: 0.35,
  rewriteEnabled: false,
  chatVariant: 'vector',
  chatIndex: 's1',
  chatQueryMode: 'agent',
});

const NUMBER_LIMITS = Object.freeze({
  candidatePool: [1, 200],
  preTopK: [1, 20],
  postTopK: [1, 20],
});

function requireObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError('config_invalid', `${label} должен быть JSON-объектом`);
  }
}

function canonicalOrder(values, allowed, label) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new ConfigError('config_invalid', `${label} должен быть непустым массивом`);
  }
  const unique = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || !allowed.includes(value)) {
      throw new ConfigError('config_invalid', `неизвестное значение ${label}: ${String(value)}`);
    }
    unique.add(value);
  }
  return allowed.filter((value) => unique.has(value));
}

function normalizeInteger(value, name, config) {
  const [min, max] = NUMBER_LIMITS[name];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(
      'config_invalid',
      `${name} должен быть целым числом от ${min} до ${max}`,
    );
  }
  config[name] = value;
}

/**
 * Validate a complete config and return a fresh normalized copy.
 *
 * The rewrite/variant coupling is part of the persisted shape. The separate
 * "live LLM permitted" check belongs to the HTTP layer, not to this pure
 * validator, so a stored config can still be read when the gate is closed.
 */
export function normalizeConfig(input) {
  requireObject(input, 'config');
  const config = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    indexes: canonicalOrder(input.indexes ?? [...INDEX_IDS], INDEX_IDS, 'indexes'),
    variants: canonicalOrder(
      input.variants ?? [...DEFAULT_CONFIG.variants],
      VARIANT_IDS,
      'variants',
    ),
    candidatePool: input.candidatePool ?? DEFAULT_CONFIG.candidatePool,
    preTopK: input.preTopK ?? DEFAULT_CONFIG.preTopK,
    postTopK: input.postTopK ?? DEFAULT_CONFIG.postTopK,
    similarityThreshold: input.similarityThreshold === undefined
      ? DEFAULT_CONFIG.similarityThreshold
      : input.similarityThreshold,
    rewriteEnabled: input.rewriteEnabled ?? DEFAULT_CONFIG.rewriteEnabled,
    chatVariant: input.chatVariant ?? DEFAULT_CONFIG.chatVariant,
    chatIndex: input.chatIndex ?? DEFAULT_CONFIG.chatIndex,
    chatQueryMode: input.chatQueryMode ?? DEFAULT_CONFIG.chatQueryMode,
  };

  normalizeInteger(config.candidatePool, 'candidatePool', config);
  normalizeInteger(config.preTopK, 'preTopK', config);
  normalizeInteger(config.postTopK, 'postTopK', config);
  if (!(config.postTopK <= config.preTopK && config.preTopK <= config.candidatePool)) {
    throw new ConfigError(
      'config_invalid',
      'нарушен инвариант top-K: postTopK <= preTopK <= candidatePool',
    );
  }

  const threshold = config.similarityThreshold;
  if (threshold !== null
      && (typeof threshold !== 'number' || !Number.isFinite(threshold)
          || threshold < 0 || threshold > 1)) {
    throw new ConfigError(
      'config_invalid',
      'similarityThreshold должен быть null или числом от 0 до 1',
    );
  }

  if (typeof config.rewriteEnabled !== 'boolean') {
    throw new ConfigError('config_invalid', 'rewriteEnabled должен быть boolean');
  }
  const hasRewriteVariant = config.variants.includes('vector-rewrite');
  if (hasRewriteVariant && !config.rewriteEnabled) {
    throw new ConfigError(
      'rewrite_required_for_variant',
      'vector-rewrite требует rewriteEnabled=true',
    );
  }
  if (!hasRewriteVariant && config.rewriteEnabled) {
    throw new ConfigError(
      'rewrite_without_variant',
      'rewriteEnabled=true требует вариант vector-rewrite',
    );
  }
  if (!VARIANT_IDS.includes(config.chatVariant)) {
    throw new ConfigError('config_invalid', `неизвестный chatVariant: ${String(config.chatVariant)}`);
  }
  if (!INDEX_IDS.includes(config.chatIndex)) {
    throw new ConfigError('config_invalid', `неизвестный chatIndex: ${String(config.chatIndex)}`);
  }
  if (config.chatQueryMode !== 'agent' && config.chatQueryMode !== 'original') {
    throw new ConfigError(
      'config_invalid',
      `неизвестный chatQueryMode: ${String(config.chatQueryMode)}`,
    );
  }
  return config;
}

/** Merge a partial patch over a config and validate the result. */
export function mergeConfig(current, patch) {
  requireObject(patch, 'patch');
  return normalizeConfig({ ...current, ...patch });
}

export function cloneConfig(config) {
  return {
    ...config,
    indexes: [...config.indexes],
    variants: [...config.variants],
  };
}

/** Process-local owner of `$DSH_HOME/rerank-lab/config.json`. */
export class RerankStore {
  constructor(home, now = () => new Date().toISOString()) {
    if (typeof home !== 'string' || home.length === 0) {
      throw new ConfigError('config_invalid', 'DSH_HOME не задан');
    }
    this.home = home;
    this.root = path.join(home, 'rerank-lab');
    this.configFile = path.join(this.root, 'config.json');
    this.runsDir = path.join(this.root, 'runs');
    this.startedAt = now();
    this.cache = null;
  }

  async getConfig() {
    if (this.cache) return cloneConfig(this.cache);
    try {
      const raw = await fs.readFile(this.configFile, 'utf8');
      this.cache = normalizeConfig(JSON.parse(raw));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw new ConfigError(
          'config_invalid',
          `не удалось прочитать ${this.configFile}: ${error.message}`,
        );
      }
      this.cache = normalizeConfig(DEFAULT_CONFIG);
    }
    return cloneConfig(this.cache);
  }

  /** Read config, falling back to defaults when the stored file is broken. */
  async getConfigSafe() {
    try {
      return await this.getConfig();
    } catch (_) {
      return normalizeConfig(DEFAULT_CONFIG);
    }
  }

  async saveConfig(patch) {
    requireObject(patch, 'patch');
    const current = await this.getConfigSafe();
    const next = mergeConfig(current, patch);
    await fs.mkdir(this.root, { recursive: true });
    const temporary = `${this.configFile}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, this.configFile);
    this.cache = next;
    return cloneConfig(next);
  }

  async writeRunSummary(runId, summary) {
    await fs.mkdir(this.runsDir, { recursive: true });
    const file = path.join(this.runsDir, `${runId}.json`);
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, file);
    return file;
  }

  async readRunSummary(runId) {
    const file = path.join(this.runsDir, `${runId}.json`);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw new ConfigError('config_invalid', `не удалось прочитать ${file}: ${error.message}`);
    }
  }
}
