import { promises as fs } from 'node:fs';
import path from 'node:path';

import { ConfigError } from './errors.js';

export const SCHEMA_VERSION = 1;
export const CONFIG_SCHEMA_VERSION = 1;
export const INDEX_IDS = Object.freeze(['s1', 's2']);
export const GENERATOR_MODES = Object.freeze(['extractive', 'llm']);
export const JUDGE_MODES = Object.freeze(['deterministic', 'llm']);
export const CHAT_QUERY_MODES = Object.freeze(['original', 'agent']);
export const CONFIG_KEYS = Object.freeze([
  'schemaVersion',
  'index',
  'topK',
  'abstainThreshold',
  'generator',
  'judgeMode',
  'chatQueryMode',
]);

/**
 * Pinned Day 24 defaults (contract §3.2/§3.3). They are fixed a priori, never
 * picked from control-set results: `abstainThreshold=0.40` is a conservative
 * guard, not a calibrated value.
 */
export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  index: 's1',
  topK: 5,
  abstainThreshold: 0.4,
  generator: 'extractive',
  judgeMode: 'deterministic',
  chatQueryMode: 'agent',
});

export const TOPK_MIN = 1;
export const TOPK_MAX = 10;
export const MIN_QUOTE_CHARS = 20;
export const MAX_QUOTE_CHARS = 400;
export const MAX_QUOTES = 5;
export const MAX_SOURCES = 5;
export const MAX_ANSWER_CHARS = 1200;
export const MAX_CLARIFICATION_CHARS = 300;
export const MAX_QUESTION_CHARS = 1000;
export const MIN_TOOL_QUESTION_CHARS = 3;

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
 * switched off through the UI. The separate "live LLM permitted" check belongs
 * to the service/HTTP layer, not to this pure validator, so a stored config
 * can still be read when the gate is closed.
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
    generator: input.generator ?? DEFAULT_CONFIG.generator,
    judgeMode: input.judgeMode ?? DEFAULT_CONFIG.judgeMode,
    chatQueryMode: input.chatQueryMode ?? DEFAULT_CONFIG.chatQueryMode,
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
  if (!GENERATOR_MODES.includes(config.generator)) {
    throw new ConfigError(
      'config_invalid',
      `неизвестный generator: ${String(config.generator)}`,
    );
  }
  if (!JUDGE_MODES.includes(config.judgeMode)) {
    throw new ConfigError(
      'config_invalid',
      `неизвестный judgeMode: ${String(config.judgeMode)}`,
    );
  }
  if (!CHAT_QUERY_MODES.includes(config.chatQueryMode)) {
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
  rejectUnknownKeys(patch, CONFIG_KEYS, 'patch');
  return normalizeConfig({ ...current, ...patch });
}

export function cloneConfig(config) {
  return { ...config };
}

/** True when the config requires the live-LLM gate. */
export function requiresLiveLlm(config) {
  return config?.generator === 'llm' || config?.judgeMode === 'llm';
}

/**
 * Process-local owner of `$DSH_HOME/citation-lab/`. Only the config and the
 * privacy-safe run summaries are ever written here; answers, quotes, prompts
 * and chunk text never touch disk.
 */
export class CitationStore {
  constructor(home, now = () => new Date().toISOString()) {
    if (typeof home !== 'string' || home.length === 0) {
      throw new ConfigError('config_invalid', 'DSH_HOME не задан');
    }
    this.home = home;
    this.root = path.join(home, 'citation-lab');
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
