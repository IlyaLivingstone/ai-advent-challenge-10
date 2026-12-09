/**
 * Day 27 Local LLM Lab — shared constants and the static profile catalog.
 *
 * Everything here is local-only. The single provider is Ollama's native API on
 * loopback; there is deliberately no cloud provider, fallback or endpoint list.
 */

export const SCHEMA_VERSION = 1;

/** Same-origin loopback API used by the right-sidebar panel and verify.mjs. */
export const API_ROOT = '/local-llm/api';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_MODEL = 'qwen2.5-coder:3b';

/** The three models described by the profile (contract §2.2). */
export const PROFILE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'qwen2.5-coder:3b',
    name: 'qwen2.5-coder:3b',
    contextWindow: 32768,
    maxTokens: 2048,
    tools: true,
    reasoning: false,
    note: 'default chat model: supports tools, ~35 s on the full DSH prompt',
  }),
  Object.freeze({
    id: 'deepseek-r1:8b',
    name: 'deepseek-r1:8b',
    contextWindow: 131072,
    maxTokens: 4096,
    tools: true,
    reasoning: true,
    note: 'quality option: coherent answer, but ~114 s on the full DSH prompt',
  }),
  Object.freeze({
    id: 'qwen:1.8b',
    name: 'qwen:1.8b',
    contextWindow: 32768,
    maxTokens: 2048,
    tools: false,
    reasoning: false,
    note: 'no tools support: cannot be the chat model (400 "does not support tools")',
  }),
]);

export const STATES = Object.freeze(['loading', 'streaming', 'done', 'aborted', 'error']);
export const ACTIVE_STATES = Object.freeze(['loading', 'streaming']);
export const TERMINAL_STATES = Object.freeze(['done', 'aborted', 'error']);

export const DEFAULT_CONFIG = Object.freeze({
  /** FIFO capacity for Host-API prompts (contract §7). */
  queueMax: 5,
  /** Silence between chunks before `error/timeout` (contract §9). */
  streamIdleTimeoutMs: 60_000,
  /** No first chunk for this long -> `error/model_load_failed` (`load-stalled`). */
  firstTokenTimeoutMs: 90_000,
  /** Upper bound for one Host prompt. */
  totalTimeoutMs: 300_000,
  /** Upper bound for one observed DSH chat turn. */
  chatTotalTimeoutMs: 300_000,
  /** `/api/ps` polling cadence while a model is loading (contract §6). */
  psPollMs: 250,
  /** Status snapshot TTL while a generation is active. */
  statusActiveCacheMs: 250,
  /** Status snapshot TTL while idle. */
  statusCacheMs: 2_000,
  /** Timeout for one status/preflight Ollama HTTP request. */
  statusRequestTimeoutMs: 1_500,
  /** A prompt is `warm` when the model is already in `/api/ps` and TTFT < this. */
  warmTtftMs: 500,
  /** Client heartbeat interval expected from the panel. */
  heartbeatIntervalMs: 15_000,
  /** No heartbeat for this long aborts Host prompts owned by that client. */
  clientGoneMs: 60_000,
  heartbeatCheckMs: 5_000,
  historyLimit: 50,
  recordLimit: 200,
  chunkLogLimit: 2_000,
  bodyLimitBytes: 64 * 1024,
  promptMaxChars: 8_000,
  previewChars: 120,
  queuePreviewChars: 80,
});

/** Model + timeout options passed to the Host lifecycle engine. */
export const DEFAULT_ENGINE_CONFIG = Object.freeze({
  streamIdleTimeoutMs: DEFAULT_CONFIG.streamIdleTimeoutMs,
  firstTokenTimeoutMs: DEFAULT_CONFIG.firstTokenTimeoutMs,
  totalTimeoutMs: DEFAULT_CONFIG.totalTimeoutMs,
  psPollMs: DEFAULT_CONFIG.psPollMs,
  statusRequestTimeoutMs: DEFAULT_CONFIG.statusRequestTimeoutMs,
  warmTtftMs: DEFAULT_CONFIG.warmTtftMs,
  chunkLogLimit: DEFAULT_CONFIG.chunkLogLimit,
});

export function nowIso(from) {
  const value = from instanceof Date ? from.getTime() : from ?? Date.now();
  return new Date(value).toISOString();
}
