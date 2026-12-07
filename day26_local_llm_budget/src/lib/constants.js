import os from 'node:os';
import path from 'node:path';

export const SCHEMA_VERSION = 'day26-results/v1';

/** Ollama HTTP API. Loopback only; never used to reach other services. */
const rawOllamaHost = process.env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434';
export const API_BASE_URL = (rawOllamaHost.startsWith('http')
  ? rawOllamaHost
  : `http://${rawOllamaHost}`
).replace(/\/+$/, '');

/** Models installed on this machine (verified 2026-12-07). */
export const DEFAULT_MODELS = Object.freeze(['qwen:1.8b', 'qwen2.5-coder:3b', 'deepseek-r1:8b']);

/** The single extra model the user allowed to download, for the model-size boundary. */
export const EXTRA_MODEL = 'qwen2.5:14b';
export const EXTRA_MODEL_MAX_BYTES = 12 * 1e9;

export const MIB = 1024 ** 2;
export const GIB = 1024 ** 3;

export const DEFAULT_RAM_TOTAL_BYTES = 17_179_869_184; // 16 GiB (fallback only)

/**
 * Numeric thresholds from docs/day26-contract.md §5.8, §5.9, §6.
 * Keep every magic number here so the report, tests and code agree.
 */
export const CRITERIA = Object.freeze({
  slowdownGenRatio: 0.7,
  slowdownPromptRatio: 0.5,
  slowdownTtftMs: 60_000,
  slowdownFixedGenMs: 60_000,

  requestTimeoutMs: 300_000,
  failureOccupiedRatio: 0.95,
  failureSwapDeltaBytes: 2 * GIB,
  failureMinGenTps: 1,
  failureMemoryFreePercent: 5,

  safetyAvailableBytes: 512 * MIB,
  safetySwapDeltaBytes: 2 * GIB,

  warmLoadSlowMs: 500,
  warmSpreadRatio: 0.2,
  determinismEvalCountRatio: 0.05,

  promptShortMinTokens: 24,
  promptShortMaxTokens: 60,
  promptLongMinTokens: 900,
  promptLongMaxTokens: 1200,

  suiteTimeBudgetMs: 120 * 60_000,
  contextSweepTimeBudgetMs: 25 * 60_000,

  extraModelMaxBytes: 12e9,
  extraModelMinFreeDiskAfterBytes: 20 * GIB,
});

/** Absolute macOS tools (ps/top are forbidden by the sandbox; do not add them). */
export const BIN = Object.freeze({
  pgrep: '/usr/bin/pgrep',
  footprint: '/usr/bin/footprint',
  vmStat: '/usr/bin/vm_stat',
  sysctl: '/usr/sbin/sysctl',
  swVers: '/usr/bin/sw_vers',
  systemProfiler: '/usr/sbin/system_profiler',
  df: '/bin/df',
  du: '/usr/bin/du',
  ollama: process.env.OLLAMA_BIN?.trim() || 'ollama',
});

export const SCRIPTS = Object.freeze({
  contextGrid: [512, 1024, 2048, 4096, 8192, 16384, 32768],
  promptLengthTargets: [512, 2048, 4096],
  promptLengthOptionalTarget: 7000,
  promptLengthNumCtx: 8192,
  coreNumCtx: 4096,
  coreNumPredict: 128,
  contextNumPredict: 64,
  promptLengthNumPredict: 64,
  qualityNumPredict: 512,
  promptLengthModels: ['qwen:1.8b', 'deepseek-r1:8b'],
});

export function modelsDir(env = process.env) {
  return env.OLLAMA_MODELS?.trim() || path.join(os.homedir(), '.ollama', 'models');
}

export const MANIFEST_REGISTRY_DIR = 'registry.ollama.ai';
