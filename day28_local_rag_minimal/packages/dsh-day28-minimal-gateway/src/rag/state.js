import { promises as fs } from 'node:fs';
import path from 'node:path';

import { ConfigError } from './errors.js';

export const SCHEMA_VERSION = 1;
export const CONFIG_SCHEMA_VERSION = 1;
export const INDEX_IDS = Object.freeze(['s1', 's2']);
export const CONFIG_KEYS = Object.freeze([
  'schemaVersion',
  'index',
  'abstainThreshold',
  'numCtx',
  'maxTokens',
]);

/**
 * Pinned Day 28 defaults (contract §1.4/§3.3). `topK`, `contextStrategy`,
 * `retryMax`, `temperature` and `think` are pinned contract values, not UI
 * knobs, so they are deliberately absent from the config file.
 */
export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  index: 's1',
  abstainThreshold: 0.4,
  numCtx: 8192,
  maxTokens: 2048,
});

export const PINNED_NUM_CTX = 8192;
export const PINNED_MAX_TOKENS = 2048;
export const PINNED_TOP_K = 5;
export const PINNED_RETRY_MAX = 2;
export const PINNED_TEMPERATURE = 0;
export const PINNED_THINK = false;
export const PROMPT_BUDGET = PINNED_NUM_CTX - PINNED_MAX_TOKENS;
export const NATIVE_CONTEXT_WINDOW = 262_144;
export const CLOUD_CONTEXT_WINDOW = 1_048_576;
export const CLOUD_PROVIDER = 'deepseek-official';
export const CLOUD_MODEL = 'deepseek-flash';
export const LOCAL_PROVIDER = 'ollama';
export const LOCAL_MODEL = 'qwen3.5:4b';
export const LOCAL_BASE_URL = 'http://127.0.0.1:11434';

export const TOPK_MIN = 1;
export const TOPK_MAX = 10;
export const MIN_QUOTE_CHARS = 20;
export const MAX_QUOTE_CHARS = 400;
export const MAX_QUOTES = 5;
export const MAX_SOURCES = 5;
export const MAX_ANSWER_CHARS = 1200;
export const MAX_CLARIFICATION_CHARS = 300;
export const MAX_QUESTION_CHARS = 1000;

export const CONTEXT_STRATEGIES = Object.freeze([
  'full',
  'topk3',
  'truncate',
  'extractive',
]);
export const DEFAULT_CONTEXT_STRATEGY = 'full';
export const TRUNCATE_CHARS = 500;
export const EXTRACTIVE_WINDOW_CHARS = 600;

export const SCENARIOS = Object.freeze([
  'local-control',
  'local-traps',
  'cloud',
  'context-variants',
]);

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
 * Validate a complete config and return a fresh normalized copy.
 *
 * `null` is forbidden for `abstainThreshold`: the weak-context rule cannot be
 * switched off through the UI. v1 accepts only the pinned `numCtx=8192` and
 * `maxTokens=2048`; changing either requires a new contract version.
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
    abstainThreshold: input.abstainThreshold === undefined
      ? DEFAULT_CONFIG.abstainThreshold
      : input.abstainThreshold,
    numCtx: input.numCtx ?? DEFAULT_CONFIG.numCtx,
    maxTokens: input.maxTokens ?? DEFAULT_CONFIG.maxTokens,
  };
  if (!INDEX_IDS.includes(config.index)) {
    throw new ConfigError('config_invalid', `неизвестный индекс: ${String(config.index)}`);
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
  if (config.numCtx !== PINNED_NUM_CTX) {
    throw new ConfigError('config_invalid', `numCtx v1 принимает только ${PINNED_NUM_CTX}`);
  }
  if (config.maxTokens !== PINNED_MAX_TOKENS) {
    throw new ConfigError(
      'config_invalid',
      `maxTokens v1 принимает только ${PINNED_MAX_TOKENS}`,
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

/** Public read-only view of the pinned values the panel may display. */
export function publicConfig(config) {
  return {
    ...cloneConfig(config),
    topK: PINNED_TOP_K,
    contextStrategy: DEFAULT_CONTEXT_STRATEGY,
    retryMax: PINNED_RETRY_MAX,
    temperature: PINNED_TEMPERATURE,
    think: PINNED_THINK,
    numCtx: PINNED_NUM_CTX,
    maxTokens: PINNED_MAX_TOKENS,
  };
}

/**
 * Process-local owner of `$DSH_HOME/day28-minimal-rag/`. Only the config and the
 * privacy-safe run summaries are ever written here; answers, quotes, prompts,
 * questions and chunk text never touch disk.
 */
export class Day28Store {
  constructor(home, now = () => new Date().toISOString()) {
    if (typeof home !== 'string' || home.length === 0) {
      throw new ConfigError('config_invalid', 'DSH_HOME не задан');
    }
    this.home = home;
    this.root = path.join(home, 'day28-minimal-rag');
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

  /** Read every stored summary, newest first, without textual payloads. */
  async listRunSummaries() {
    let entries;
    try {
      entries = await fs.readdir(this.runsDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name);
    const summaries = [];
    for (const name of files) {
      try {
        const summary = JSON.parse(await fs.readFile(path.join(this.runsDir, name), 'utf8'));
        if (summary?.runId === name.slice(0, -5)) summaries.push(summary);
      } catch (_) {
        // A corrupt summary is ignored; it cannot be mistaken for a run.
      }
    }
    summaries.sort((left, right) => String(right.startedAt ?? '')
      .localeCompare(String(left.startedAt ?? '')));
    return summaries;
  }

  /** Remove Day 28 run summaries only; the config is untouched. */
  async clearRunSummaries() {
    let entries;
    try {
      entries = await fs.readdir(this.runsDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      await fs.rm(path.join(this.runsDir, entry.name), { force: true });
      removed += 1;
    }
    return removed;
  }
}
