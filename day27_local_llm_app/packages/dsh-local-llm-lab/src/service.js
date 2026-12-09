/**
 * Host lifecycle service for local Ollama prompts (contract §5–§10).
 *
 * Responsibilities:
 * - accept a Host prompt immediately, queue a second one (FIFO, visible position),
 * - own the lifecycle record: loading -> streaming -> done|aborted|error,
 * - detect model loading with `/api/ps` polling (not TTFB, spike S5),
 * - enforce the contract watchdogs (first token 90 s, stream idle 60 s, total 300 s),
 * - cancel by aborting the upstream HTTP stream (spike S7),
 * - preserve the partial text in our own journal after abort/error,
 * - map every failure to a stable code and never retry or fall back to a cloud route.
 *
 * The DSH main chat is observed separately by `DshObserver`; this class executes
 * only explicit Host-API probes used by the lifecycle panel and verify.mjs.
 */

import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CONFIG,
  DEFAULT_MODEL,
  PROFILE_CATALOG,
  SCHEMA_VERSION,
  nowIso,
} from './constants.js';
import {
  BusyError,
  LifecycleError,
  QueueFullError,
  ValidationError,
  mapProviderFailure,
  mapWatchdogFailure,
  truncate,
} from './errors.js';
import { OllamaClient, OllamaTransportError } from './ollama.js';
import { PromptQueue } from './queue.js';
import { LifecycleStore } from './state.js';

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,180}$/;
const CONNECTION_ERROR = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|fetch failed|connection error|недоступна|ECONNRESET/i;

function nsToMs(value) {
  return Number.isFinite(value) ? Math.round(value / 1e6) : null;
}


function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class LifecycleService {
  /**
   * @param {object} options
   * @param {OllamaClient} options.ollama
   * @param {string} [options.model]
   * @param {ReadonlyArray<object>} [options.catalog]
   * @param {object} [options.config]
   * @param {() => number} [options.now]
   * @param {object} [options.logger]
   */
  constructor(options = {}) {
    if (!(options.ollama instanceof OllamaClient)) {
      throw new TypeError('LifecycleService requires an OllamaClient');
    }
    this.ollama = options.ollama;
    this.model = options.model ?? DEFAULT_MODEL;
    this.catalog = options.catalog ?? PROFILE_CATALOG;
    this.config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? console;
    this.store = new LifecycleStore({
      now: this.now,
      historyLimit: this.config.historyLimit,
      recordLimit: this.config.recordLimit,
    });
    this.queue = new PromptQueue({
      max: this.config.queueMax,
      now: this.now,
      previewChars: this.config.queuePreviewChars,
      idFactory: options.idFactory ?? (() => `host-${randomUUID()}`),
    });
    /** @type {string|null} */
    this.activeHostId = null;
    /** @type {Map<string, AbortController>} */
    this.controllers = new Map();
    /** @type {Map<string, Promise<object>>} */
    this.runs = new Map();
    /** @type {Map<string, {lastSeenMs:number, sessionId:string|null}>} */
    this.heartbeats = new Map();
    this.statusCache = null;
    this.statusInFlight = null;
    this.disposed = false;
    this.heartbeatTimer = null;
  }

  /** Start the client-gone watchdog. Returns a disposer. */
  start() {
    if (this.heartbeatTimer) return () => this.dispose();
    this.heartbeatTimer = setInterval(() => this.#checkHeartbeats(), this.config.heartbeatCheckMs);
    this.heartbeatTimer.unref?.();
    return () => this.dispose();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    for (const controller of this.controllers.values()) {
      try {
        controller.abort(new Error('service disposed'));
      } catch {
        // ignore
      }
    }
    this.controllers.clear();
    this.queue.clear();
  }

  #checkHeartbeats() {
    const now = this.now();
    const gone = this.store.active('host').filter(record => {
      if (!record.clientId) return false;
      const heartbeat = this.heartbeats.get(record.clientId);
      const lastSeen = heartbeat?.lastSeenMs ?? record.startedAtMs;
      return now - lastSeen > this.config.clientGoneMs;
    });
    for (const record of gone) {
      this.logger.warn?.(`[local-llm-lab] client-gone: cancelling ${record.id}`);
      void this.cancelRecord(record.id, 'client-gone');
    }
    for (const [clientId, heartbeat] of this.heartbeats) {
      if (now - heartbeat.lastSeenMs > this.config.clientGoneMs * 4) this.heartbeats.delete(clientId);
    }
  }

  heartbeat({ clientId, sessionId = null } = {}) {
    if (typeof clientId !== 'string' || clientId.trim().length === 0) {
      throw new ValidationError('clientId должен быть непустой строкой');
    }
    this.heartbeats.set(clientId, { lastSeenMs: this.now(), sessionId });
    return { ok: true, clientId, sessionId, lastSeenAt: nowIso(this.now()) };
  }

  #validatePrompt(prompt) {
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new ValidationError('prompt должен быть непустой строкой');
    }
    if (prompt.length > this.config.promptMaxChars) {
      throw new ValidationError(`prompt длиннее ${this.config.promptMaxChars} символов`);
    }
    return prompt;
  }

  #validateModel(model) {
    if (typeof model !== 'string' || !MODEL_PATTERN.test(model)) {
      throw new ValidationError('model должен быть именем локальной модели');
    }
    return model;
  }

  /**
   * Accept one Host prompt. While a generation is active the prompt is queued
   * (FIFO, position visible); a full queue fails with `queue_full`.
   */
  async submitPrompt({
    prompt,
    model = this.model,
    sessionId = null,
    clientId = null,
    sync = false,
  } = {}) {
    if (this.disposed) throw new LifecycleError('сервис остановлен', 'service_disposed', { status: 503 });
    this.#validatePrompt(prompt);
    this.#validateModel(model);
    if (clientId !== null && typeof clientId !== 'string') {
      throw new ValidationError('clientId должен быть строкой или null');
    }
    if (clientId !== null) this.heartbeats.set(clientId, { lastSeenMs: this.now(), sessionId });

    if (this.activeHostId !== null) {
      if (sync) throw new BusyError();
      const { item, position } = this.queue.enqueue({ prompt, model, sessionId, clientId, source: 'host' });
      return {
        ok: true,
        status: 'queued',
        state: 'queue',
        recordId: item.id,
        queuePosition: position,
        queue: this.queue.list(),
      };
    }

    const { record, run } = this.#begin({ id: this.queue.idFactory(), prompt, model, sessionId, clientId });
    if (sync) {
      await run.catch(error => {
        if (!record.isTerminal) throw error;
      });
      return { ok: true, status: record.state, state: record.state, recordId: record.id, record: record.toJSON() };
    }
    return {
      ok: true,
      status: 'loading',
      state: record.state,
      recordId: record.id,
      record: record.summary(),
    };
  }

  #begin({ id, prompt, model, sessionId, clientId }) {
    const record = this.store.create({
      id,
      source: 'host',
      model,
      sessionId,
      clientId,
      promptPreview: truncate(prompt, this.config.previewChars),
    });
    this.activeHostId = record.id;
    const run = this.#run(record, prompt).finally(() => {
      this.store.finish(record);
      this.runs.delete(record.id);
    });
    this.runs.set(record.id, run);
    return { record, run };
  }

  #startNext() {
    if (this.disposed || this.activeHostId !== null) return;
    const next = this.queue.shift();
    if (!next) return;
    const { run } = this.#begin({
      id: next.id,
      prompt: next.prompt,
      model: next.model,
      sessionId: next.sessionId,
      clientId: next.clientId,
    });
    // The queue pump must not produce an unhandled rejection: #run settles the
    // record and resolves; a throw here is a programming error, so log it.
    run.catch(error => this.logger.error?.('[local-llm-lab] queued run failed:', error));
  }

  async #run(record, prompt) {
    const controller = new AbortController();
    this.controllers.set(record.id, controller);
    const timers = new Map();
    let watchdogReason = null;
    let psTimer = null;
    let psBusy = false;

    const clearTimer = name => {
      const timer = timers.get(name);
      if (timer) clearTimeout(timer);
      timers.delete(name);
    };
    const armIdle = () => {
      clearTimer('idle');
      const timer = setTimeout(() => {
        watchdogReason = 'stream-idle';
        record.watchdog = 'stream-idle';
        controller.abort(new Error('stream idle timeout'));
      }, this.config.streamIdleTimeoutMs);
      timer.unref?.();
      timers.set('idle', timer);
    };
    const armFirstToken = () => {
      const timer = setTimeout(() => {
        watchdogReason = 'model-load-stalled';
        record.watchdog = 'model-load-stalled';
        controller.abort(new Error('first token timeout'));
      }, this.config.firstTokenTimeoutMs);
      timer.unref?.();
      timers.set('first-token', timer);
    };
    const armTotal = () => {
      const timer = setTimeout(() => {
        watchdogReason = 'total-timeout';
        record.watchdog = 'total-timeout';
        controller.abort(new Error('total timeout'));
      }, this.config.totalTimeoutMs);
      timer.unref?.();
      timers.set('total', timer);
    };

    const pollPs = async () => {
      if (psBusy || !record.isActive || record.state !== 'loading') return;
      psBusy = true;
      try {
        const ps = await this.ollama.listPs({ timeoutMs: this.config.statusRequestTimeoutMs });
        if (!ps.ok) return;
        const found = ps.models.find(model =>
          model.name === record.model || model.model === record.model);
        if (found) {
          record.markModelInMemory({ atMs: this.now(), sizeBytes: found.sizeBytes });
        }
      } finally {
        psBusy = false;
      }
    };

    armIdle();
    armFirstToken();
    armTotal();
    psTimer = setInterval(() => void pollPs(), this.config.psPollMs);
    psTimer.unref?.();
    void pollPs();

    try {
      // Preflight `/api/ps`: authoritative model state and a fast, unambiguous
      // "Ollama is down" error instead of waiting for the chat fetch.
      const preflight = await this.ollama.listPs({
        signal: controller.signal,
        timeoutMs: this.config.statusRequestTimeoutMs,
      });
      if (!preflight.ok) {
        if (CONNECTION_ERROR.test(preflight.error ?? '')) {
          throw new OllamaTransportError(preflight.error ?? 'Ollama недоступна');
        }
        record.preflightWarning = preflight.error ?? null;
      } else {
        const inMemory = preflight.models.find(model =>
          model.name === record.model || model.model === record.model);
        if (inMemory) {
          record.markModelInMemory({ atMs: this.now(), sizeBytes: inMemory.sizeBytes, atStart: true });
        } else {
          record.markModelAbsentAtStart();
        }
      }

      controller.signal.throwIfAborted();
      let final = null;
      const stream = this.ollama.streamChat({
        model: record.model,
        messages: [{ role: 'user', content: prompt }],
        signal: controller.signal,
      });

      for await (const event of stream) {
        if (controller.signal.aborted) break;
        const content = event?.message?.content;
        if (typeof content === 'string' && content.length > 0) {
          record.addChunk({ type: 'text-delta', text: content, time: this.now() });
          clearTimer('first-token');
          armIdle();
        }
        const thinking = event?.message?.thinking;
        if (typeof thinking === 'string' && thinking.length > 0) {
          record.addChunk({ type: 'reasoning-delta', text: thinking, time: this.now() });
          clearTimer('first-token');
          armIdle();
        }
        if (event?.done === true) final = event;
      }

      if (watchdogReason !== null) throw new Error('watchdog');
      if (record.isTerminal) return;

      if (final && record.chunks > 0) {
        const evalCount = Number.isFinite(final.eval_count) ? final.eval_count : null;
        const promptEvalCount = Number.isFinite(final.prompt_eval_count) ? final.prompt_eval_count : null;
        const evalDurationMs = nsToMs(final.eval_duration);
        record.finish({
          finishReason: final.done_reason ?? 'stop',
          usage: (evalCount === null && promptEvalCount === null)
            ? null
            : {
                inputTokens: promptEvalCount,
                outputTokens: evalCount,
                totalTokens: (promptEvalCount ?? 0) + (evalCount ?? 0),
              },
          ollama: {
            loadDurationMs: nsToMs(final.load_duration),
            promptEvalCount,
            evalCount,
            evalDurationMs,
            tokensPerSecond: evalDurationMs && evalCount ? Math.round((evalCount / (evalDurationMs / 1000)) * 10) / 10 : null,
            doneReason: final.done_reason ?? null,
            totalDurationMs: nsToMs(final.total_duration),
          },
          atMs: this.now(),
        });
        return;
      }

      if (record.chunks === 0) {
        record.fail(mapProviderFailure({
          code: 'EMPTY_RESPONSE',
          message: 'empty response',
          chunkCount: 0,
          model: record.model,
          baseURL: this.ollama.baseURL,
        }), this.now());
        return;
      }

      record.fail(mapProviderFailure({
        code: 'TRANSPORT',
        message: 'stream ended without a finish chunk',
        chunkCount: record.chunks,
        phase: record.state,
        model: record.model,
        baseURL: this.ollama.baseURL,
      }), this.now());
    } catch (error) {
      if (record.isTerminal) return;
      if (record.cancelRequested) {
        record.abort(record.cancelReason ?? 'user', this.now());
      } else if (watchdogReason !== null) {
        record.fail(mapWatchdogFailure(watchdogReason, {
          firstTokenTimeoutMs: this.config.firstTokenTimeoutMs,
          idleTimeoutMs: this.config.streamIdleTimeoutMs,
          totalTimeoutMs: this.config.totalTimeoutMs,
        }), this.now());
      } else {
        record.fail(mapProviderFailure({
          code: error?.code ?? 'UNKNOWN',
          message: error?.message ?? String(error),
          chunkCount: record.chunks,
          phase: record.state,
          model: record.model,
          baseURL: this.ollama.baseURL,
          idleTimeoutMs: this.config.streamIdleTimeoutMs,
        }), this.now());
      }
    } finally {
      clearTimer('idle');
      clearTimer('first-token');
      clearTimer('total');
      if (psTimer) clearInterval(psTimer);
      try {
        controller.abort(new Error('upstream closed'));
      } catch {
        // already aborted
      }
      this.controllers.delete(record.id);
      if (this.activeHostId === record.id) this.activeHostId = null;
      this.#startNext();
    }
  }

  /** Cancel one active/queued Host prompt by record id. */
  async cancelRecord(id, reason = 'user') {
    const record = this.store.get(id);
    if (!record) {
      const removed = this.queue.remove(id);
      if (removed) return { ok: true, removed: true, queued: true, recordId: id, record: null };
      return { ok: false, code: 'not_found', recordId: id, message: `Запись ${id} не найдена` };
    }
    if (record.isTerminal) {
      return { ok: false, code: 'not_active', recordId: id, record: record.summary() };
    }
    record.cancelRequested = true;
    record.cancelReason = reason;
    const controller = this.controllers.get(id);
    try {
      controller?.abort(new Error(`cancelled:${reason}`));
    } catch {
      // ignore
    }
    const run = this.runs.get(id);
    if (run) await Promise.race([run.catch(() => {}), delay(1_500)]);
    return { ok: true, removed: false, queued: false, recordId: id, record: record.summary() };
  }

  /** Cancel the active Host prompt (or remove a queued one) by id; `all` is explicit. */
  async cancelAll(reason = 'user') {
    const cancelled = [];
    // Drop the FIFO first: cancelling the active run settles its promise and
    // would otherwise immediately start the next queued prompt.
    for (const item of [...this.queue.items]) {
      this.queue.remove(item.id);
      cancelled.push(item.id);
    }
    if (this.activeHostId !== null) {
      const result = await this.cancelRecord(this.activeHostId, reason);
      if (result.ok) cancelled.push(result.recordId);
    }
    return { ok: true, cancelled: cancelled.length, records: cancelled };
  }

  /** `keep_alive: 0` for the model, so the next prompt honestly shows `loading`. */
  async unload(model = this.model) {
    this.#validateModel(model);
    try {
      await this.ollama.unload(model, { timeoutMs: 5_000 });
    } catch (error) {
      throw new LifecycleError(
        `Не удалось выгрузить ${model}: ${error?.message ?? error}`,
        'ollama_unreachable',
        { status: 502, providerText: truncate(error?.message, 300) },
      );
    }
    const ps = await this.ollama.listPs({ timeoutMs: this.config.statusRequestTimeoutMs });
    return {
      ok: true,
      model,
      inMemory: ps.ok && ps.models.some(entry => entry.name === model || entry.model === model),
      ps: ps.models,
    };
  }

  async refreshStatus({ force = false } = {}) {
    const active = this.store.active();
    const ttl = active.length > 0 ? this.config.statusActiveCacheMs : this.config.statusCacheMs;
    if (!force && this.statusCache && this.now() - this.statusCache.atMs < ttl) {
      return this.statusCache;
    }
    if (this.statusInFlight) return this.statusInFlight;
    this.statusInFlight = (async () => {
      const [version, ps, tags] = await Promise.all([
        this.ollama.version({ timeoutMs: this.config.statusRequestTimeoutMs }),
        this.ollama.listPs({ timeoutMs: this.config.statusRequestTimeoutMs }),
        this.ollama.listTags({ timeoutMs: this.config.statusRequestTimeoutMs }),
      ]);
      const value = { version, ps, tags, atMs: this.now() };
      this.statusCache = value;
      return value;
    })().finally(() => {
      this.statusInFlight = null;
    });
    return this.statusInFlight;
  }

  #models(snapshot) {
    const tags = new Map((snapshot.tags.models ?? []).map(model => [model.name, model]));
    const ps = new Map((snapshot.ps.models ?? []).map(model => [model.name, model]));
    return this.catalog.map(entry => {
      const tag = tags.get(entry.id) ?? null;
      const loaded = ps.get(entry.id) ?? null;
      return {
        id: entry.id,
        name: entry.name,
        inMemory: loaded !== null,
        sizeBytes: tag?.sizeBytes ?? loaded?.sizeBytes ?? null,
        inMemorySizeBytes: loaded?.sizeBytes ?? null,
        contextWindow: entry.contextWindow,
        maxTokens: entry.maxTokens,
        tools: entry.tools,
        reasoning: entry.reasoning,
        note: entry.note,
      };
    });
  }

  #idleLifecycle() {
    return {
      id: null,
      source: null,
      model: this.model,
      sessionId: null,
      turn: null,
      state: 'idle',
      phase: 'idle',
      startedAt: null,
      startedAtMs: null,
      firstChunkAt: null,
      finishedAt: null,
      chunks: 0,
      chars: 0,
      warm: null,
      ttftMs: null,
      loadDetectedMs: null,
      durationMs: null,
      errorCode: null,
      errorMessage: null,
      cancelReason: null,
      promptPreview: '',
    };
  }

  #recordsForSession(sessionId) {
    return this.store.all().filter(record => record.sessionId === sessionId);
  }

  #lifecycleForSession(sessionId) {
    const records = this.#recordsForSession(sessionId);
    const active = records
      .filter(record => record.isActive)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)[0] ?? null;
    if (active) return { ...active.summary(), idle: false };
    const latest = records.sort((a, b) => b.startedAtMs - a.startedAtMs)[0] ?? null;
    if (latest) return { ...latest.summary(), idle: true };
    return { ...this.#idleLifecycle(), idle: true };
  }

  /**
   * Unscoped `/status` is an aggregate only: it must never leak another
   * session's prompt, model, record id or error text. The panel is session
   * scoped and passes `sessionId`; callers that omit it get counts and a
   * generic lifecycle state.
   */
  #aggregateLifecycle() {
    const active = this.store.active().sort((a, b) => b.startedAtMs - a.startedAtMs);
    if (active.length === 0) {
      return {
        ...this.#idleLifecycle(),
        model: null,
        idle: true,
        aggregate: true,
        activeCount: 0,
      };
    }
    const latest = active[0];
    return {
      id: null,
      source: null,
      provider: 'ollama',
      model: null,
      sessionId: null,
      turn: null,
      state: latest.state,
      phase: latest.phase,
      startedAt: null,
      startedAtMs: null,
      firstChunkAt: null,
      finishedAt: null,
      chunks: active.reduce((sum, record) => sum + record.chunks, 0),
      chars: 0,
      warm: null,
      ttftMs: null,
      loadDetectedMs: null,
      durationMs: null,
      errorCode: null,
      errorMessage: null,
      providerText: null,
      cancelReason: null,
      promptPreview: '',
      partialText: '',
      idle: false,
      aggregate: true,
      activeCount: active.length,
    };
  }

  async getStatus({ sessionId = null, force = false } = {}) {
    const snapshot = await this.refreshStatus({ force });
    const models = this.#models(snapshot);
    const scoped = typeof sessionId === 'string' && sessionId.length > 0;
    const scopedRecords = scoped ? this.#recordsForSession(sessionId) : [];
    const scopedQueue = scoped
      ? this.queue.list().filter(item => item.sessionId === sessionId)
      : [];
    const active = scoped
      ? scopedRecords
          .filter(record => record.isActive)
          .sort((a, b) => b.startedAtMs - a.startedAtMs)[0]?.summary() ?? null
      : null;
    const history = scoped
      ? scopedRecords
          .sort((a, b) => b.startedAtMs - a.startedAtMs)
          .slice(0, 20)
          .map(record => record.summary())
      : [];
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      provider: 'ollama',
      baseURL: this.ollama.baseURL,
      model: this.model,
      sessionId: scoped ? sessionId : null,
      scope: {
        scoped,
        sessionId: scoped ? sessionId : null,
        activeCount: scoped
          ? scopedRecords.filter(record => record.isActive).length
          : this.store.active().length,
        historyCount: scoped ? scopedRecords.length : this.store.all().length,
        queueCount: scoped ? scopedQueue.length : this.queue.size,
      },
      models,
      ollama: {
        reachable: snapshot.version.ok,
        version: snapshot.version.version,
        error: snapshot.version.error,
        checkedAt: snapshot.version.checkedAt,
        psReachable: snapshot.ps.ok,
        tagsReachable: snapshot.tags.ok,
      },
      queue: scoped ? scopedQueue : [],
      lifecycle: scoped ? this.#lifecycleForSession(sessionId) : this.#aggregateLifecycle(),
      active,
      history,
      config: {
        queueMax: this.config.queueMax,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        firstTokenTimeoutMs: this.config.firstTokenTimeoutMs,
        totalTimeoutMs: this.config.totalTimeoutMs,
        psPollMs: this.config.psPollMs,
        clientGoneMs: this.config.clientGoneMs,
      },
    };
  }

  getRecord(id) {
    const record = this.store.get(id);
    return record ? record.toJSON() : null;
  }

  getRecords({ limit = 20, source = null, sessionId = null } = {}) {
    const bounded = Math.max(1, Math.min(100, Number(limit) || 20));
    const records = this.store.all()
      .filter(record => source === null || record.source === source)
      .filter(record => sessionId === null || record.sessionId === sessionId)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, bounded)
      .map(record => record.summary());
    return records;
  }

  getQueue() {
    return this.queue.list();
  }

  removeFromQueue(itemId) {
    const removed = this.queue.remove(itemId);
    return { ok: true, removed: removed !== null, itemId };
  }

  waitFor(id) {
    const run = this.runs.get(id);
    if (run) return run;
    const record = this.store.get(id);
    if (!record) return Promise.reject(new LifecycleError(`Запись ${id} не найдена`, 'not_found', { status: 404 }));
    return Promise.resolve(record);
  }
}

export { QueueFullError };
