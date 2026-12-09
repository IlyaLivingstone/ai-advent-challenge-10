/**
 * Host-side observer for the DSH main chat.
 *
 * The DSH engine publishes `agent/assistant-stream` frames (start/chunk/end) for
 * every model attempt, and the session publishes durable `turn/end` reasons.
 * This observer turns those facts into the same lifecycle records as Host
 * prompts, including its own chunk journal: DSH does not retain partial text
 * after a midstream failure (spike S15), so the panel must read our record.
 *
 * It also implements cancellation for the main chat: `agent.cancel({kind:'user'})`
 * aborts the turn signal, the pi-ai adapter closes the HTTP stream and Ollama
 * stops generating (spike S7).
 */

import { mapProviderFailure, mapWatchdogFailure, truncate } from './errors.js';

function sessionIdOf(agent) {
  return agent?.session?.id ?? agent?.id ?? null;
}

function sessionModel(session) {
  if (!session || typeof session !== 'object') return null;
  try {
    const header = typeof session.requestHeader === 'function' ? session.requestHeader() : null;
    const model = header?.config?.model;
    if (typeof model === 'string' && model.length > 0) return model;
  } catch {
    // A disposed/partially restored session may not expose a header.
  }
  try {
    const context = typeof session.requestContext === 'function' ? session.requestContext() : null;
    const model = context?.model;
    if (typeof model === 'string' && model.length > 0) return model;
  } catch {
    // Same: absence is better than a fabricated default.
  }
  return null;
}

function textFromUserMessage(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ');
}

function recordChunkFromStreamChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return null;
  if (chunk.type === 'text-delta') return { type: 'text-delta', text: chunk.text };
  if (chunk.type === 'reasoning-delta') return { type: 'reasoning-delta', text: chunk.text };
  if (chunk.type === 'tool-call-delta') return { type: 'tool-call-delta', text: chunk.argumentsDelta };
  if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
    return { type: 'text-delta', text: chunk.block.text, fromBlock: true };
  }
  return null;
}

export class DshObserver {
  /**
   * @param {object} options
   * @param {import('./service.js').LifecycleService} options.service
   * @param {import('./ollama.js').OllamaClient} options.ollama
   * @param {{get?:Function,list?:Function}|null} [options.agents]
   * @param {object} [options.logger]
   * @param {() => number} [options.now]
   * @param {object} [options.config]
   */
  constructor(options = {}) {
    this.service = options.service;
    this.store = options.service.store;
    this.ollama = options.ollama;
    this.agents = options.agents ?? null;
    this.logger = options.logger ?? console;
    this.now = options.now ?? options.service.now;
    this.config = { ...options.service.config, ...(options.config ?? {}) };
    /** sessionId -> {text, atMs} — best-effort prompt preview for the panel. */
    this.prompts = new Map();
    /** recordId -> timeout handle */
    this.timers = new Map();
    /** `${sessionId}:${attemptId}` -> recordId (chunk/end frames carry no turn). */
    this.attempts = new Map();
    this.clientHeartbeatTimer = null;
  }

  /** Start the client-gone fallback for the main chat. Returns a disposer. */
  start() {
    if (this.clientHeartbeatTimer) return () => this.dispose();
    this.clientHeartbeatTimer = setInterval(() => this.#checkClientGone(), this.config.heartbeatCheckMs);
    this.clientHeartbeatTimer.unref?.();
    return () => this.dispose();
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (this.clientHeartbeatTimer) clearInterval(this.clientHeartbeatTimer);
    this.clientHeartbeatTimer = null;
  }

  /**
   * A panel heartbeat proves a client is still watching a session. It is only
   * meaningful for an already-started main-chat record; a heartbeat that arrived
   * before the generation cannot vouch for it.
   */
  noteClientHeartbeat(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    const now = this.now();
    for (const record of this.store.active('dsh-chat')) {
      if (record.sessionId !== sessionId) continue;
      if (record.startedAtMs <= now) record.clientHeartbeatAtMs = now;
    }
  }

  #checkClientGone() {
    const now = this.now();
    for (const record of this.store.active('dsh-chat')) {
      if (record.cancelRequested) continue;
      if (!Number.isFinite(record.clientHeartbeatAtMs)) continue;
      if (now - record.clientHeartbeatAtMs <= this.config.clientGoneMs) continue;
      this.logger.warn?.(`[local-llm-lab] client-gone: cancelling chat ${record.id}`);
      void this.cancelSession(record.sessionId, 'client-gone');
    }
  }

  #recordId(sessionId, turn) {
    return `chat:${sessionId}:${turn}`;
  }

  #attemptKey(sessionId, attemptId) {
    return `${sessionId}:${attemptId}`;
  }

  #recordForAttempt(agent, frame) {
    const sessionId = sessionIdOf(agent);
    if (sessionId === null) return null;
    const key = this.#attemptKey(sessionId, frame.attemptId);
    const mapped = this.attempts.get(key);
    if (mapped) return this.store.get(mapped);
    // Fallback for a missed start frame: use the newest active record of the session.
    return this.store.active('dsh-chat')
      .filter(record => record.sessionId === sessionId)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)[0] ?? null;
  }

  #schedule(key, callback, delayMs) {
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      try {
        callback();
      } catch (error) {
        this.logger.warn?.(`[local-llm-lab] observer timer failed: ${String(error)}`);
      }
    }, delayMs);
    timer.unref?.();
    this.timers.set(key, timer);
    return timer;
  }

  #clearTimer(key) {
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer);
    this.timers.delete(key);
  }

  #resolveModel(agent) {
    const direct = agent?.options?.model;
    if (typeof direct === 'string' && direct.trim().length > 0) return direct;
    const session = agent?.session ?? (agent?.id ? agent : null);
    const fromSession = sessionModel(session);
    if (fromSession !== null) return fromSession;
    // A live agent still holds the selected route even before the first
    // request/header event (e.g. the turn failed before the attempt).
    try {
      const live = typeof session?.id === 'string' ? this.agents?.get?.(session.id) : null;
      const model = live?.options?.model;
      if (typeof model === 'string' && model.trim().length > 0) return model;
    } catch {
      // Agent lookup is best-effort attribution only.
    }
    return null;
  }

  #ensureRecord(agent, turn, startedAtMs = this.now()) {
    const sessionId = sessionIdOf(agent);
    if (sessionId === null || !Number.isFinite(turn)) return null;
    const id = this.#recordId(sessionId, turn);
    const existing = this.store.get(id);
    if (existing) return existing;
    const prompt = this.prompts.get(sessionId)?.text ?? '';
    const record = this.store.create({
      id,
      source: 'dsh-chat',
      // Never fabricate the profile default: a turn that failed before its
      // attempt may have used a different model. `null` means unknown.
      model: this.#resolveModel(agent),
      sessionId,
      turn,
      promptPreview: truncate(prompt, this.config.previewChars),
      nowMs: startedAtMs,
    });
    this.#scheduleTotal(record);
    return record;
  }

  #scheduleTotal(record) {
    this.#schedule(`total:${record.id}`, () => {
      if (!record.isActive) return;
      record.watchdog = 'total-timeout';
      record.fail(mapWatchdogFailure('total-timeout', {
        totalTimeoutMs: this.config.chatTotalTimeoutMs,
        idleTimeoutMs: this.config.streamIdleTimeoutMs,
      }), this.now());
      this.store.finish(record);
    }, this.config.chatTotalTimeoutMs);
  }

  #finalize(record, action) {
    if (!record || !record.isActive) return false;
    this.#clearTimer(`finalize:${record.id}`);
    this.#clearTimer(`total:${record.id}`);
    try {
      action(record);
    } catch (error) {
      this.logger.warn?.(`[local-llm-lab] observer finalize failed: ${String(error)}`);
      if (record.isActive) {
        record.fail(mapProviderFailure({ code: 'UNKNOWN', message: String(error), model: record.model }), this.now());
      }
    }
    if (record.isTerminal) this.store.finish(record);
    return record.isTerminal;
  }

  #finalizeFromEnd(record) {
    const end = record.lastEnd;
    if (!end) return;
    if (record.interrupted || record.cancelRequested) {
      record.abort(record.cancelReason ?? 'user', this.now());
      return;
    }
    if (record.pendingFailure) {
      record.fail(mapProviderFailure({
        code: record.pendingFailure.code,
        message: record.pendingFailure.message,
        chunkCount: record.chunks,
        phase: record.state,
        model: record.model,
        baseURL: this.ollama.baseURL,
        idleTimeoutMs: this.config.streamIdleTimeoutMs,
      }), this.now());
      return;
    }
    if (end.outcome?.kind === 'committed' && end.outcome.eventType === 'assistant/message') {
      record.finish({ finishReason: 'stop', atMs: this.now() });
      return;
    }
    // A committed `assistant/attempt` with no interrupt marker means the attempt
    // streamed (or tried to) but produced no surface message.
    if (record.chunks > 0) {
      record.fail(mapProviderFailure({
        code: 'TRANSPORT',
        message: 'assistant/attempt settled without a message (terminated)',
        chunkCount: record.chunks,
        phase: record.state,
        model: record.model,
        baseURL: this.ollama.baseURL,
      }), this.now());
    } else {
      record.fail(mapProviderFailure({
        code: 'EMPTY_RESPONSE',
        message: 'assistant attempt produced no visible content',
        chunkCount: 0,
        phase: record.state,
        model: record.model,
        baseURL: this.ollama.baseURL,
      }), this.now());
    }
  }

  onAssistantStream(agent, frame) {
    const sessionId = sessionIdOf(agent);
    if (sessionId === null || !frame) return;
    if (frame.type === 'start') {
      const record = this.#ensureRecord(agent, frame.turn, this.now());
      if (!record || record.isTerminal) return;
      this.attempts.set(this.#attemptKey(sessionId, frame.attemptId), record.id);
      record.attemptIds.add(frame.attemptId);
      if (record.attemptIds.size === 1) {
        // One `/api/ps` probe at attempt start distinguishes a cold load from a
        // warm generation; the DSH frame itself carries no timing for `start`.
        void this.ollama.listPs({ timeoutMs: this.config.statusRequestTimeoutMs }).then(ps => {
          if (!record.isActive || !ps.ok) return;
          const found = ps.models.find(model =>
            model.name === record.model || model.model === record.model);
          if (found) record.markModelInMemory({ atMs: this.now(), sizeBytes: found.sizeBytes, atStart: true });
          else record.markModelAbsentAtStart();
        }).catch(() => {});
      }
      return;
    }

    if (frame.type === 'chunk') {
      const record = this.#recordForAttempt(agent, frame);
      if (!record || record.isTerminal) return;
      const mapped = recordChunkFromStreamChunk(frame.chunk);
      if (!mapped) return;
      // Count a block-end text only when no delta streamed any content (some
      // adapters emit complete blocks instead of deltas).
      if (mapped.fromBlock && record.text.length > 0) return;
      try {
        record.addChunk({ type: mapped.type, text: mapped.text, time: frame.time });
      } catch {
        // The attempt settled between the frame and our handling; nothing to add.
      }
      return;
    }

    if (frame.type === 'end') {
      const record = this.#recordForAttempt(agent, frame);
      if (!record || record.isTerminal) return;
      this.attempts.delete(this.#attemptKey(sessionId, frame.attemptId));
      record.lastEnd = { outcome: frame.outcome, index: frame.index, atMs: this.now() };
      // Do not finalize here: a completed attempt may be one step of a tool loop,
      // and the authoritative end of the prompt is `turn/end` (or agent idle).
    }
  }

  onSessionEvent(session, event) {
    const sessionId = session?.id;
    if (!sessionId || !event) return;

    if (event.type === 'user/message') {
      // Runtime context (AGENTS.md, file-change notices, …) is also a user/message;
      // only a human prompt (source kind `user`) is a good panel preview.
      const sourceKind = event.data?.source?.kind;
      if (sourceKind !== undefined && sourceKind !== 'user') return;
      const text = textFromUserMessage(event.data);
      if (text.length > 0) this.prompts.set(sessionId, { text, atMs: event.time ?? this.now() });
      return;
    }

    if (event.type === 'assistant/message') {
      const record = this.store.get(this.#recordId(sessionId, event.data?.turn));
      if (record && event.data?.interrupted === true) record.interrupted = true;
      return;
    }

    if (event.type !== 'turn/end') return;
    const data = event.data ?? {};
    const turn = data.turn;
    const record = this.#ensureRecord(
      { session },
      turn,
      event.time ?? this.now(),
    );
    if (!record || record.isTerminal) return;
    this.#clearTimer(`finalize:${record.id}`);
    const reason = data.reason ?? { kind: 'error', error: { code: 'UNKNOWN', message: 'turn ended without reason' } };
    this.#finalize(record, r => {
      switch (reason.kind) {
        case 'completed':
          if (r.chunks > 0) {
            r.finish({ finishReason: 'stop', atMs: event.time ?? this.now() });
          } else {
            r.fail(mapProviderFailure({
              code: 'EMPTY_RESPONSE',
              message: 'turn completed without visible content',
              chunkCount: 0,
              phase: r.state,
              model: r.model,
              baseURL: this.ollama.baseURL,
            }), event.time ?? this.now());
          }
          break;
        case 'max-tokens':
          if (r.chunks > 0) {
            r.finish({ finishReason: 'max-tokens', atMs: event.time ?? this.now() });
          } else {
            r.fail(mapProviderFailure({
              code: 'EMPTY_RESPONSE',
              message: 'turn hit max tokens without visible content',
              chunkCount: 0,
              phase: r.state,
              model: r.model,
              baseURL: this.ollama.baseURL,
            }), event.time ?? this.now());
          }
          break;
        case 'aborted': {
          const cause = reason.reason?.kind ?? 'user';
          // Preserve the panel-provided reason (navigated-away, beacon, client-gone).
          r.abort(
            r.cancelRequested && r.cancelReason
              ? r.cancelReason
              : (cause === 'user' ? 'user' : `cancel-${cause}`),
            event.time ?? this.now(),
          );
          break;
        }
        case 'error':
          r.fail(mapProviderFailure({
            code: reason.error?.code ?? 'UNKNOWN',
            message: reason.error?.message ?? 'turn failed',
            chunkCount: r.chunks,
            phase: r.state,
            model: r.model,
            baseURL: this.ollama.baseURL,
            idleTimeoutMs: this.config.streamIdleTimeoutMs,
          }), event.time ?? this.now());
          break;
        case 'blocked':
          r.fail({
            code: 'error_unknown',
            message: 'Ход заблокирован до вызова модели',
            providerText: 'turn/end reason: blocked',
            rawCode: 'BLOCKED',
            action: 'retry',
          }, event.time ?? this.now());
          break;
        default:
          r.fail(mapProviderFailure({
            code: 'UNKNOWN',
            message: `turn/end reason: ${String(reason.kind)}`,
            chunkCount: r.chunks,
            phase: r.state,
            model: r.model,
          }), event.time ?? this.now());
      }
    });
  }

  onAgentError(payload) {
    const agent = payload?.agent;
    const sessionId = sessionIdOf(agent);
    if (sessionId === null) return;
    const record = this.store.get(this.#recordId(sessionId, payload.turn));
    if (!record || record.isTerminal) return;
    const error = payload.error;
    record.pendingFailure = {
      code: error?.code ?? 'UNKNOWN',
      message: error?.message ?? String(error),
    };
    // `turn/end` (or the agent going idle) is the terminal signal; a failure
    // inside a tool loop must not close the prompt lifecycle early.
  }

  onAgentStatus(payload) {
    const agent = payload?.agent;
    const sessionId = sessionIdOf(agent);
    if (sessionId === null || payload.status !== 'idle') return;
    const active = this.store.active('dsh-chat').filter(record => record.sessionId === sessionId);
    for (const record of active) {
      this.#schedule(`idle:${record.id}`, () => {
        if (!record.isActive) return;
        if (record.cancelRequested) {
          this.#finalize(record, r => r.abort(r.cancelReason ?? 'user', this.now()));
          return;
        }
        if (record.lastEnd) {
          this.#finalize(record, r => this.#finalizeFromEnd(r));
          return;
        }
        if (record.pendingFailure) {
          this.#finalize(record, r => this.#finalizeFromEnd(r));
          return;
        }
        // The turn went idle without any settlement frame: a real interruption.
        this.#finalize(record, r => r.fail({
          code: r.chunks > 0 ? 'generation_failed_midstream' : 'error_unknown',
          message: r.chunks > 0
            ? `Генерация прервалась на ${r.chunks} чанках. Ответ неполный`
            : 'Ход завершился без ответа модели',
          providerText: 'agent/status idle without a settlement frame',
          rawCode: 'INTERRUPTED',
          action: 'retry',
        }, this.now()));
      }, 300);
    }
  }

  /** Stop one live DSH chat generation (main chat or another session). */
  async cancelSession(sessionId, reason = 'user') {
    let agent = null;
    try {
      agent = this.agents?.get?.(sessionId) ?? null;
      if (!agent && typeof this.agents?.list === 'function') {
        agent = this.agents.list().find(candidate => sessionIdOf(candidate) === sessionId) ?? null;
      }
    } catch (error) {
      this.logger.warn?.(`[local-llm-lab] agent lookup failed: ${String(error)}`);
    }
    const records = this.store.active('dsh-chat').filter(record => record.sessionId === sessionId);
    for (const record of records) {
      record.cancelRequested = true;
      record.cancelReason = reason;
    }
    if (!agent) return { ok: true, found: false, sessionId, cancelled: 0, records: records.map(r => r.id) };
    try {
      agent.cancel({ kind: 'user' });
    } catch (error) {
      this.logger.warn?.(`[local-llm-lab] agent.cancel failed: ${String(error)}`);
      return { ok: false, found: true, sessionId, cancelled: 0, records: records.map(r => r.id), message: String(error) };
    }
    return { ok: true, found: true, sessionId, cancelled: records.length, records: records.map(r => r.id) };
  }

  async cancelAll(reason = 'user') {
    const sessions = new Set(this.store.active('dsh-chat').map(record => record.sessionId).filter(Boolean));
    const results = [];
    for (const sessionId of sessions) results.push(await this.cancelSession(sessionId, reason));
    return {
      ok: results.every(result => result.ok !== false),
      cancelled: results.reduce((sum, result) => sum + (result.cancelled ?? 0), 0),
      sessions: results,
    };
  }

  listActive(sessionId = null) {
    return this.store.active('dsh-chat')
      .filter(record => sessionId === null || record.sessionId === sessionId)
      .map(record => record.summary());
  }
}
