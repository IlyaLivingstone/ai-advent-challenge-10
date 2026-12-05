import { promises as fs } from 'node:fs';
import path from 'node:path';

import { ConfigError } from './errors.js';

export const SCHEMA_VERSION = 1;
export const CONFIG_SCHEMA_VERSION = 1;
export const INDEX_IDS = Object.freeze(['s1', 's2']);
export const CHAT_QUERY_MODES = Object.freeze(['original', 'agent']);
export const RESTORE_MODES = Object.freeze(['deterministic', 'llm']);
export const GENERATOR_MODES = Object.freeze(['extractive', 'llm']);
export const CONFIG_KEYS = Object.freeze([
  'schemaVersion',
  'index',
  'topK',
  'abstainThreshold',
  'chatQueryMode',
  'restoreMode',
  'generator',
]);

/**
 * Pinned Day 25 defaults (contract §3.3). `abstainThreshold=0.40` is an a-priori
 * guard, not a value calibrated on gold.
 */
export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  index: 's1',
  topK: 5,
  abstainThreshold: 0.4,
  chatQueryMode: 'agent',
  restoreMode: 'deterministic',
  generator: 'extractive',
});

export const MIN_QUOTE_CHARS = 20;
export const MAX_QUOTE_CHARS = 400;
export const MAX_QUOTES = 5;
export const MAX_SOURCES = 5;
export const MAX_ANSWER_CHARS = 1200;
export const MAX_CLARIFICATION_CHARS = 300;

export const TOPK_MIN = 1;
export const TOPK_MAX = 10;

function requireObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError('config_invalid', `${label} должен быть JSON-объектом`);
  }
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new ConfigError('config_invalid', `неизвестный ключ ${label}: ${key}`);
    }
  }
}

/**
 * Validate a complete config and return a fresh normalized copy. A `null`
 * abstainThreshold is forbidden: the weak-context guard cannot be switched off
 * through the panel. The live-LLM gate belongs to the service/HTTP layer so a
 * stored config is still readable while the gate is closed.
 */
export function normalizeConfig(input) {
  requireObject(input, 'config');
  rejectUnknownKeys(input, CONFIG_KEYS, 'config');
  if (input.schemaVersion !== undefined && input.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new ConfigError('config_invalid', 'schemaVersion должен быть 1');
  }
  const config = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    index: input.index ?? DEFAULT_CONFIG.index,
    topK: input.topK ?? DEFAULT_CONFIG.topK,
    abstainThreshold: input.abstainThreshold === undefined
      ? DEFAULT_CONFIG.abstainThreshold
      : input.abstainThreshold,
    chatQueryMode: input.chatQueryMode ?? DEFAULT_CONFIG.chatQueryMode,
    restoreMode: input.restoreMode ?? DEFAULT_CONFIG.restoreMode,
    generator: input.generator ?? DEFAULT_CONFIG.generator,
  };

  if (!INDEX_IDS.includes(config.index)) {
    throw new ConfigError('config_invalid', `неизвестный индекс: ${String(config.index)}`);
  }
  if (!Number.isInteger(config.topK) || config.topK < TOPK_MIN || config.topK > TOPK_MAX) {
    throw new ConfigError(
      'config_invalid',
      `topK должен быть целым числом от ${TOPK_MIN} до ${TOPK_MAX}`,
    );
  }
  if (config.abstainThreshold === null
      || typeof config.abstainThreshold !== 'number'
      || !Number.isFinite(config.abstainThreshold)
      || config.abstainThreshold < 0
      || config.abstainThreshold > 1) {
    throw new ConfigError(
      'config_invalid',
      'abstainThreshold должен быть числом от 0 до 1 (null запрещён)',
    );
  }
  if (!CHAT_QUERY_MODES.includes(config.chatQueryMode)) {
    throw new ConfigError(
      'config_invalid',
      `неизвестный chatQueryMode: ${String(config.chatQueryMode)}`,
    );
  }
  if (!RESTORE_MODES.includes(config.restoreMode)) {
    throw new ConfigError(
      'config_invalid',
      `неизвестный restoreMode: ${String(config.restoreMode)}`,
    );
  }
  if (!GENERATOR_MODES.includes(config.generator)) {
    throw new ConfigError(
      'config_invalid',
      `неизвестный generator: ${String(config.generator)}`,
    );
  }
  return config;
}

/** Merge a partial patch over a config and validate the result. */
export function mergeConfig(current, patch) {
  requireObject(patch, 'patch');
  rejectUnknownKeys(patch, CONFIG_KEYS, 'patch');
  return normalizeConfig({ ...current, ...patch });
}

export function cloneConfig(config) {
  return { ...config };
}

/** True when the config needs the live-LLM gate (`MEMORY_ALLOW_LIVE_LLM=1`). */
export function requiresLiveLlm(config) {
  return config?.restoreMode === 'llm' || config?.generator === 'llm';
}

/**
 * Process-local owner of `$DSH_HOME/memory-lab/`. Only the config and the
 * privacy-safe run summaries are written; questions, answers, restored
 * questions, memory text, chunk text and prompts never touch disk.
 */
export class MemoryLabStore {
  constructor(home, now = () => new Date().toISOString()) {
    if (typeof home !== 'string' || home.length === 0) {
      throw new ConfigError('config_invalid', 'DSH_HOME не задан');
    }
    this.home = home;
    this.root = path.join(home, 'memory-lab');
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
