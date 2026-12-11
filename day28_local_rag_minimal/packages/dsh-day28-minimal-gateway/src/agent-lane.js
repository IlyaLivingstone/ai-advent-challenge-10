/**
 * Day27-compatible agent lane: one live DSH agent on the local Ollama route,
 * `agents.create` + `agent.followup` + `agent.cancel({kind:'user'})`, with SSE
 * `state`/`delta`/`done`/`cancelled`/`failure` frames.
 *
 * This lane proves the minimal runtime is alive. The RAG tables do not depend
 * on it: if agent creation fails, RAG still serves imported/live tables and
 * `/health.agent.state` reports the error honestly.
 */

import { randomUUID } from 'node:crypto';

const FIRST_TOKEN_TIMEOUT_MS = 120_000;
const TURN_TIMEOUT_MS = 300_000;

function turnStats(turn, fallback) {
  if (!turn) return null;
  const generationMs = turn.firstTokenAt
    ? Math.max(0, (turn.lastTokenAt ?? turn.endedAt ?? Date.now()) - turn.firstTokenAt)
    : null;
  return {
    id: turn.id,
    state: turn.state,
    phase: turn.phase,
    model: turn.model ?? fallback.model,
    provider: fallback.provider,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt ?? null,
    ttftMs: turn.firstTokenAt ? turn.firstTokenAt - turn.startedAt : null,
    generationMs,
    chunks: turn.chunks,
    chars: turn.chars,
    durationMs: (turn.endedAt ?? Date.now()) - turn.startedAt,
    errorCode: turn.errorCode ?? null,
    error: turn.error ?? null,
    cancelReason: turn.cancelReason ?? null,
  };
}

export function createAgentLane({ ctx, hub, config = {}, logger = console }) {
  if (!ctx?.agents) throw new Error('createAgentLane: ctx.agents обязателен');
  const provider = config.provider ?? 'ollama';
  const model = config.model ?? 'qwen3.5:4b';
  const fallback = { provider, model };

  let handle = null;
  let sessionId = null;
  let state = 'starting';
  let text = '';
  let lastError = null;
  let cancelled = false;
  let cancelReason = null;
  let currentTurn = null;
  let lastTurn = null;
  const history = [];
  let clientGoneTimer = null;

  function snapshot() {
    return {
      state,
      sessionId,
      provider,
      model,
      busy: state === 'running',
      turn: turnStats(lastTurn ?? currentTurn, fallback),
      error: lastError,
    };
  }

  function ownAgent(agent) {
    const id = agent?.session?.id ?? agent?.id ?? null;
    return id !== null && id === sessionId;
  }

  function scheduleClientGone() {
    if (hub.size > 0 || state !== 'running' || clientGoneTimer) return;
    clientGoneTimer = setTimeout(() => {
      clientGoneTimer = null;
      if (hub.size > 0 || state !== 'running') return;
      cancelled = true;
      cancelReason = 'client-gone';
      try {
        handle?.agent?.cancel({ kind: 'client-gone' });
      } catch (_) {
        // The turn may already have settled.
      }
    }, 5000);
    if (typeof clientGoneTimer.unref === 'function') clientGoneTimer.unref();
  }

  function stopWatchdogs(turn) {
    if (turn?.firstTokenTimer) clearTimeout(turn.firstTokenTimer);
    if (turn?.totalTimer) clearTimeout(turn.totalTimer);
    turn.firstTokenTimer = null;
    turn.totalTimer = null;
  }

  function finishTurn(status, extra = {}) {
    if (!currentTurn || currentTurn.endedAt) return null;
    const turn = currentTurn;
    stopWatchdogs(turn);
    turn.phase = status;
    turn.state = status;
    turn.endedAt = Date.now();
    turn.errorCode = extra.errorCode ?? turn.errorCode ?? null;
    turn.error = extra.error ?? turn.error ?? null;
    lastTurn = turn;
    history.unshift(turnStats(turn, fallback));
    if (history.length > 10) history.length = 10;
    currentTurn = null;
    return turn;
  }

  function failTurn(turn, code, message) {
    if (!currentTurn || currentTurn.id !== turn.id || turn.endedAt) return;
    currentTurn.errorCode = code;
    currentTurn.error = message;
    try {
      handle?.agent?.cancel({ kind: 'user' });
    } catch (_) {
      // The turn is failed locally even if the agent already settled.
    }
    finishTurn('error', { errorCode: code, error: message });
    state = 'idle';
    cancelled = false;
    hub.broadcast('failure', { message, code, stats: turnStats(turn, fallback) });
  }

  function startWatchdogs(turn) {
    turn.firstTokenTimer = setTimeout(() => {
      if (!currentTurn || currentTurn.id !== turn.id || turn.started) return;
      failTurn(turn, 'timeout', 'first token not received in 120 s');
    }, FIRST_TOKEN_TIMEOUT_MS);
    if (typeof turn.firstTokenTimer.unref === 'function') turn.firstTokenTimer.unref();
    turn.totalTimer = setTimeout(() => {
      if (!currentTurn || currentTurn.id !== turn.id) return;
      failTurn(turn, 'timeout', 'turn exceeded 300 s');
    }, TURN_TIMEOUT_MS);
    if (typeof turn.totalTimer.unref === 'function') turn.totalTimer.unref();
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (!ownAgent(agent) || !frame) return;
    if (frame.type === 'chunk') {
      const chunk = frame.chunk;
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        if (currentTurn && !currentTurn.started) {
          currentTurn.started = true;
          currentTurn.firstTokenAt = Date.now();
          currentTurn.phase = 'streaming';
          stopWatchdogs(currentTurn);
          hub.broadcast('phase', {
            phase: 'streaming',
            ttftMs: currentTurn.firstTokenAt - currentTurn.startedAt,
          });
        }
        text += chunk.text;
        if (currentTurn) {
          currentTurn.chunks += 1;
          currentTurn.chars += chunk.text.length;
          currentTurn.lastTokenAt = Date.now();
        }
        hub.broadcast('delta', { text: chunk.text });
      }
    } else if (frame.type === 'end' && frame.outcome?.kind && frame.outcome.kind !== 'committed') {
      lastError = `attempt ${frame.outcome.kind}`;
      if (currentTurn) {
        currentTurn.errorCode = 'generation_failed_midstream';
        currentTurn.error = lastError;
      }
      hub.broadcast('failure', { message: lastError, code: 'generation_failed_midstream' });
    }
  }, { global: true });

  ctx.on('agent/error', ({ agent, error }) => {
    if (!ownAgent(agent)) return;
    lastError = error?.message ?? String(error);
    if (currentTurn) {
      currentTurn.errorCode = error?.code ?? 'error_unknown';
      currentTurn.error = lastError;
      return;
    }
    state = handle ? 'idle' : 'error';
    hub.broadcast('failure', { message: lastError, code: error?.code ?? 'error_unknown' });
  }, { global: true });

  ctx.on('agent/status', ({ agent, status }) => {
    if (!ownAgent(agent) || status !== 'idle') return;
    if (state !== 'running') return;
    if (cancelled) {
      if (currentTurn) currentTurn.cancelReason = cancelReason;
      const turn = finishTurn('cancelled', { error: null });
      state = 'idle';
      hub.broadcast('cancelled', { text, reason: cancelReason, stats: turnStats(turn, fallback) });
      return;
    }
    if (lastError) {
      const code = currentTurn?.errorCode ?? 'error_unknown';
      const turn = finishTurn('error', { errorCode: code, error: lastError });
      state = 'idle';
      hub.broadcast('failure', { message: lastError, code, stats: turnStats(turn, fallback) });
      return;
    }
    const turn = finishTurn('done');
    state = 'idle';
    hub.broadcast('done', { text, stats: turnStats(turn, fallback) });
  }, { global: true });

  async function ensureAgent() {
    if (handle) return handle;
    let lastFailure = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        sessionId = sessionId ?? randomUUID();
        handle = await ctx.agents.create({
          sessionId,
          meta: { cwd: process.cwd() },
          agentOptions: { provider, model },
        });
        state = 'idle';
        lastError = null;
        logger.info?.(`[day28-minimal-gateway] agent ${sessionId} on ${provider}/${model}`);
        hub.broadcast('ready', { sessionId, provider, model });
        return handle;
      } catch (error) {
        lastFailure = error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    state = 'error';
    lastError = lastFailure?.message ?? String(lastFailure);
    logger.error?.(`[day28-minimal-gateway] agent create failed: ${lastError}`);
    hub.broadcast('failure', { message: lastError, code: 'agent_create_failed' });
    return null;
  }

  return {
    ensureAgent,
    snapshot,
    history: () => [...history],

    async chat(prompt) {
      if (state === 'starting') {
        const error = new Error('agent_starting');
        error.status = 503;
        error.code = 'agent_starting';
        throw error;
      }
      if (state === 'running') {
        const error = new Error('busy');
        error.status = 409;
        error.code = 'busy';
        throw error;
      }
      if (!handle) await ensureAgent();
      if (!handle) {
        const error = new Error('agent_unavailable');
        error.status = 503;
        error.code = 'agent_unavailable';
        throw error;
      }
      text = '';
      lastError = null;
      cancelled = false;
      cancelReason = null;
      state = 'running';
      currentTurn = {
        id: randomUUID(),
        state: 'running',
        phase: 'loading',
        startedAt: Date.now(),
        firstTokenAt: null,
        lastTokenAt: null,
        endedAt: null,
        started: false,
        chunks: 0,
        chars: 0,
        errorCode: null,
        error: null,
        cancelReason: null,
        firstTokenTimer: null,
        totalTimer: null,
      };
      startWatchdogs(currentTurn);
      hub.broadcast('state', { state });
      hub.broadcast('turn', { turn: turnStats(currentTurn, fallback) });
      handle.agent.followup({
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user' },
      });
      return { ok: true, state, turn: turnStats(currentTurn, fallback) };
    },

    async cancel() {
      if (!handle || state !== 'running') return { ok: true, state };
      cancelled = true;
      cancelReason = 'user';
      try {
        handle.agent.cancel({ kind: 'user' });
      } catch (error) {
        lastError = error?.message ?? String(error);
      }
      return { ok: true, state: 'cancelling' };
    },

    onSseAttach() {
      if (clientGoneTimer) {
        clearTimeout(clientGoneTimer);
        clientGoneTimer = null;
      }
    },

    onSseClose() {
      scheduleClientGone();
    },

    dispose() {
      try {
        handle?.dispose?.();
      } catch (_) {
        // Process shutdown already tears the runtime down.
      }
      handle = null;
      if (clientGoneTimer) clearTimeout(clientGoneTimer);
    },
  };
}
