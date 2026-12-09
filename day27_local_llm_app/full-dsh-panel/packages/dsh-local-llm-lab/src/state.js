/**
 * Lifecycle records and their state machine (contract §5).
 *
 * States for one prompt: `loading -> streaming -> done | aborted | error`.
 * `queue` is a separate FIFO entry, not a record state. Transitions are
 * monotonic and validated: a terminal record never moves again, and no record
 * may be created directly in `streaming`.
 */

import { LifecycleStateError, truncate } from './errors.js';
import { ACTIVE_STATES, TERMINAL_STATES } from './constants.js';

const TEXT_DELTA = 'text-delta';
const REASONING_DELTA = 'reasoning-delta';

export class LifecycleRecord {
  /**
   * @param {object} options
   * @param {string} options.id
   * @param {'host'|'dsh-chat'} options.source
   * @param {string} options.model
   * @param {string|null} [options.sessionId]
   * @param {number|null} [options.turn]
   * @param {string} [options.promptPreview]
   * @param {string|null} [options.clientId]
   * @param {number} options.nowMs
   */
  constructor(options) {
    this.id = options.id;
    this.source = options.source;
    this.provider = 'ollama';
    this.model = options.model;
    this.sessionId = options.sessionId ?? null;
    this.turn = options.turn ?? null;
    this.clientId = options.clientId ?? null;
    this.promptPreview = truncate(options.promptPreview ?? '', 120);
    this.state = 'loading';
    this.phase = 'model-load';
    this.startedAtMs = options.nowMs;
    this.startedAt = new Date(options.nowMs).toISOString();
    this.firstChunkAtMs = null;
    this.firstChunkAt = null;
    this.finishedAtMs = null;
    this.finishedAt = null;
    this.loadDetectedAtMs = null;
    this.loadDetectedMs = null;
    this.modelInMemoryAtStart = null;
    this.warm = null;
    this.chunks = 0;
    this.textChunks = 0;
    this.reasoningChunks = 0;
    this.toolCallChunks = 0;
    this.chars = 0;
    this.text = '';
    this.reasoning = '';
    this.chunkLog = [];
    this.finishReason = null;
    this.errorCode = null;
    this.errorMessage = null;
    this.providerText = null;
    this.errorAction = null;
    this.cancelReason = null;
    this.partialText = '';
    this.usage = null;
    this.ollama = null;
    this.attemptIds = new Set();
    this.interrupted = false;
    this.lastEnd = null;
    this.watchdog = null;
    this.cancelRequested = false;
    this.pendingFailure = null;
  }

  get isActive() {
    return ACTIVE_STATES.includes(this.state);
  }

  get isTerminal() {
    return TERMINAL_STATES.includes(this.state);
  }

  get ttftMs() {
    return this.firstChunkAtMs === null ? null : Math.max(0, this.firstChunkAtMs - this.startedAtMs);
  }

  get durationMs() {
    const end = this.finishedAtMs ?? null;
    return end === null ? null : Math.max(0, end - this.startedAtMs);
  }

  /**
   * Record that `/api/ps` already contains the model before the first chunk.
   * This does not end `loading`: prompt prefill may still be running (§6).
   */
  markModelInMemory({ atMs, sizeBytes = null, atStart = false } = {}) {
    const when = Number.isFinite(atMs) ? atMs : Date.now();
    if (this.loadDetectedAtMs === null) {
      this.loadDetectedAtMs = when;
      this.loadDetectedMs = Math.max(0, when - this.startedAtMs);
    }
    if (this.state === 'loading') this.phase = 'prefill';
    if (atStart && this.modelInMemoryAtStart === null) {
      this.modelInMemoryAtStart = true;
      // The model was already loaded before the request; only a fast TTFT makes
      // it a genuinely warm generation (contract §6 threshold 500 ms).
      if (this.firstChunkAtMs !== null) this.warm = this.ttftMs !== null && this.ttftMs < 500;
    }
    if (sizeBytes !== null) this.modelSizeBytes = sizeBytes;
  }

  markModelAbsentAtStart() {
    if (this.modelInMemoryAtStart === null) {
      this.modelInMemoryAtStart = false;
      this.warm = false;
    }
  }

  /**
   * Feed one stream chunk. The first chunk ends `loading` and starts
   * `streaming`; `firstChunkAt` is the TTFT point.
   * @param {{type:string,text?:string,time?:number}} chunk
   */
  addChunk(chunk) {
    if (this.isTerminal) {
      throw new LifecycleStateError(`record ${this.id} is already ${this.state}`);
    }
    const when = Number.isFinite(chunk.time) ? Math.max(this.startedAtMs, chunk.time) : Date.now();
    if (this.state === 'loading') {
      this.state = 'streaming';
      this.firstChunkAtMs = when;
      this.firstChunkAt = new Date(when).toISOString();
      if (this.warm === null) {
        this.warm = this.modelInMemoryAtStart === true
          ? this.ttftMs !== null && this.ttftMs < 500
          : false;
      }
    }
    this.phase = 'generate';
    this.chunks += 1;

    let text = '';
    if (chunk.type === TEXT_DELTA) {
      this.textChunks += 1;
      text = String(chunk.text ?? '');
      this.text += text;
      this.chars = this.text.length;
    } else if (chunk.type === REASONING_DELTA) {
      this.reasoningChunks += 1;
      text = String(chunk.text ?? '');
      this.reasoning += text;
    } else if (chunk.type === 'tool-call-delta') {
      this.toolCallChunks += 1;
      text = String(chunk.text ?? chunk.argumentsDelta ?? '');
    }

    this.chunkLog.push({
      index: this.chunkLog.length,
      atMs: when,
      at: new Date(when).toISOString(),
      type: chunk.type,
      chars: text.length,
      text: truncate(text, 500),
    });
    if (this.chunkLog.length > 2_000) this.chunkLog.splice(0, this.chunkLog.length - 2_000);
    return this;
  }

  /** Successful terminal transition. */
  finish({ finishReason = 'stop', usage = null, ollama = null, atMs } = {}) {
    if (this.isTerminal) {
      throw new LifecycleStateError(`record ${this.id} is already ${this.state}`);
    }
    if (this.state !== 'streaming') {
      throw new LifecycleStateError(`record ${this.id} cannot finish from ${this.state}`);
    }
    this.state = 'done';
    this.phase = 'done';
    this.finishReason = finishReason;
    this.usage = usage;
    this.ollama = ollama;
    this._settle(atMs);
    this.partialText = '';
    return this;
  }

  /** User/close cancellation: partial text is retained and marked incomplete. */
  abort(reason = 'user', atMs) {
    if (this.isTerminal) {
      throw new LifecycleStateError(`record ${this.id} is already ${this.state}`);
    }
    this.state = 'aborted';
    this.phase = 'aborted';
    this.cancelReason = reason;
    this.partialText = this.text;
    this._settle(atMs);
    return this;
  }

  /** Failure transition with an already-mapped lifecycle failure. */
  fail(failure, atMs) {
    if (this.isTerminal) {
      throw new LifecycleStateError(`record ${this.id} is already ${this.state}`);
    }
    this.state = 'error';
    this.phase = 'error';
    this.errorCode = failure.code;
    this.errorMessage = truncate(failure.message, 200);
    this.providerText = failure.providerText ? truncate(failure.providerText, 300) : null;
    this.errorAction = failure.action ?? null;
    this.rawErrorCode = failure.rawCode ?? null;
    this.partialText = this.text;
    this._settle(atMs);
    return this;
  }

  _settle(atMs) {
    const when = Number.isFinite(atMs) ? atMs : Date.now();
    this.finishedAtMs = Math.max(this.startedAtMs, when);
    this.finishedAt = new Date(this.finishedAtMs).toISOString();
  }

  /** Stable summary for lists and the `lifecycle` block. */
  summary() {
    return {
      id: this.id,
      source: this.source,
      provider: this.provider,
      model: this.model,
      sessionId: this.sessionId,
      turn: this.turn,
      state: this.state,
      phase: this.phase,
      startedAt: this.startedAt,
      startedAtMs: this.startedAtMs,
      firstChunkAt: this.firstChunkAt,
      finishedAt: this.finishedAt,
      chunks: this.chunks,
      textChunks: this.textChunks,
      reasoningChunks: this.reasoningChunks,
      toolCallChunks: this.toolCallChunks,
      chars: this.chars,
      warm: this.warm,
      ttftMs: this.ttftMs,
      loadDetectedMs: this.loadDetectedMs,
      durationMs: this.durationMs,
      finishReason: this.finishReason,
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
      providerText: this.providerText,
      errorAction: this.errorAction,
      cancelReason: this.cancelReason,
      cancelRequested: this.cancelRequested,
      promptPreview: this.promptPreview,
      partialText: truncate(this.partialText, 500),
      usage: this.usage,
    };
  }

  /** Full record for `GET /records/:id` (includes the chunk journal). */
  toJSON() {
    return {
      ...this.summary(),
      promptPreview: this.promptPreview,
      text: this.text,
      reasoning: this.reasoning,
      partialText: this.partialText,
      providerText: this.providerText,
      rawErrorCode: this.rawErrorCode ?? null,
      modelInMemoryAtStart: this.modelInMemoryAtStart,
      loadDetectedAt: this.loadDetectedAtMs === null ? null : new Date(this.loadDetectedAtMs).toISOString(),
      chunkLog: this.chunkLog,
      attemptIds: [...this.attemptIds],
      ollama: this.ollama,
      watchdog: this.watchdog,
      interrupted: this.interrupted,
    };
  }
}

export class LifecycleStore {
  /**
   * @param {object} [options]
   * @param {() => number} [options.now]
   * @param {number} [options.historyLimit]
   * @param {number} [options.recordLimit]
   */
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now());
    this.historyLimit = options.historyLimit ?? 50;
    this.recordLimit = options.recordLimit ?? 200;
    /** @type {Map<string, LifecycleRecord>} */
    this.records = new Map();
    /** @type {string[]} terminal ids, oldest first */
    this.history = [];
  }

  create(options) {
    if (this.records.has(options.id)) {
      throw new LifecycleStateError(`record ${options.id} already exists`);
    }
    const record = new LifecycleRecord({ ...options, nowMs: options.nowMs ?? this.now() });
    this.records.set(record.id, record);
    this._prune();
    return record;
  }

  get(id) {
    return this.records.get(id) ?? null;
  }

  all() {
    return [...this.records.values()];
  }

  active(source = null) {
    const active = this.all().filter(record => record.isActive);
    const filtered = source === null ? active : active.filter(record => record.source === source);
    return filtered.sort((a, b) => b.startedAtMs - a.startedAtMs);
  }

  latest(source = null) {
    const records = source === null ? this.all() : this.all().filter(record => record.source === source);
    return records.sort((a, b) => b.startedAtMs - a.startedAtMs)[0] ?? null;
  }

  recent(limit = 20, source = null) {
    const records = source === null ? this.all() : this.all().filter(record => record.source === source);
    return records
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, limit)
      .map(record => record.summary());
  }

  finish(record) {
    record.__terminalSeen = true;
    this.history.push(record.id);
    if (this.history.length > this.historyLimit) {
      this.history.splice(0, this.history.length - this.historyLimit);
    }
  }

  _prune() {
    if (this.records.size <= this.recordLimit) return;
    const candidates = this.all()
      .filter(record => record.isTerminal)
      .sort((a, b) => a.startedAtMs - b.startedAtMs);
    const excess = this.records.size - this.recordLimit;
    for (const record of candidates.slice(0, excess)) this.records.delete(record.id);
  }
}
