/**
 * Minimal DSH gateway: one live agent on the local Ollama route, exposed as a
 * tiny HTTP/SSE chat API plus lifecycle metrics for the chat page.
 *
 * The DSH SDK wire protocol has no prompt-cancel method, so cancellation is
 * implemented against the Agent handle directly: `agent.cancel({kind:'user'})`.
 */

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const name = '@ilyalivingstone/dsh-minimal-gateway';
export const inject = ['agents'];

const MAX_BODY_BYTES = 64 * 1024;
const UI_URL = new URL('../../../ui/index.html', import.meta.url);
const OLLAMA_BASE = (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
const OLLAMA_PS = `${OLLAMA_BASE}/api/ps`;
const execFileAsync = promisify(execFile);

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const port = Number(process.env.MINIMAL_PORT ?? config.port ?? 3095);
  const host = config.host ?? '127.0.0.1';
  const provider = config.provider ?? 'ollama';
  const model = process.env.MINIMAL_MODEL ?? config.model ?? 'qwen3.5:4b';
  const scenariosEnabled = process.env.MINIMAL_SCENARIOS === '1' || config.scenarios === true;

  const clients = new Set();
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
  let busyRejects = 0;
  let clientGoneTimer = null;

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try {
        res.write(frame);
      } catch {
        clients.delete(res);
      }
    }
  }

  function ownAgent(agent) {
    const id = agent?.session?.id ?? agent?.id ?? null;
    return id !== null && id === sessionId;
  }

  function statsOf(turn) {
    if (!turn) return null;
    const generationMs = turn.firstTokenAt
      ? Math.max(0, (turn.lastTokenAt ?? turn.endedAt ?? Date.now()) - turn.firstTokenAt)
      : null;
    return {
      id: turn.id,
      state: turn.state,
      phase: turn.phase,
      model: turn.model ?? model,
      provider,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt ?? null,
      loadDetectedMs: turn.loadDetectedMs ?? null,
      modelPresentAtStart: turn.modelPresentAtStart ?? null,
      ttftMs: turn.firstTokenAt ? turn.firstTokenAt - turn.startedAt : null,
      generationMs,
      chunks: turn.chunks,
      chars: turn.chars,
      charsPerSec: generationMs && generationMs > 0
        ? Math.round((turn.chars / generationMs) * 1000 * 10) / 10
        : null,
      durationMs: (turn.endedAt ?? Date.now()) - turn.startedAt,
      errorCode: turn.errorCode ?? null,
      error: turn.error ?? null,
      cancelReason: turn.cancelReason ?? null,
    };
  }

  function turnSnapshot() {
    return statsOf(lastTurn ?? currentTurn);
  }

  function scheduleClientGone() {
    if (clients.size > 0 || state !== 'running' || clientGoneTimer) return;
    clientGoneTimer = setTimeout(() => {
      clientGoneTimer = null;
      if (clients.size > 0 || state !== 'running') return;
      cancelled = true;
      cancelReason = 'client-gone';
      try {
        handle?.agent?.cancel({ kind: 'client-gone' });
      } catch {
        // The turn may already have settled.
      }
    }, 5000);
    clientGoneTimer.unref?.();
  }

  function stopPsPoll(turn) {
    if (turn?.psTimer) {
      clearInterval(turn.psTimer);
      turn.psTimer = null;
    }
    if (turn?.firstTokenTimer) {
      clearTimeout(turn.firstTokenTimer);
      turn.firstTokenTimer = null;
    }
    if (turn?.totalTimer) {
      clearTimeout(turn.totalTimer);
      turn.totalTimer = null;
    }
  }

  function failTurn(turn, code, message) {
    if (!currentTurn || currentTurn.id !== turn.id || turn.endedAt) return;
    currentTurn.errorCode = code;
    currentTurn.error = message;
    try {
      handle?.agent?.cancel({ kind: 'user' });
    } catch {
      // The turn is failed locally even if the agent already settled.
    }
    finishTurn('error', { errorCode: code, error: message });
    state = 'idle';
    cancelled = false;
    broadcast('failure', { message, code, stats: turnSnapshot() });
  }

  function startWatchdogs(turn) {
    turn.firstTokenTimer = setTimeout(() => {
      if (!currentTurn || currentTurn.id !== turn.id || turn.started) return;
      failTurn(turn, 'timeout', 'first token not received in 120 s');
    }, 120000);
    turn.firstTokenTimer.unref?.();
    turn.totalTimer = setTimeout(() => {
      if (!currentTurn || currentTurn.id !== turn.id) return;
      failTurn(turn, 'timeout', 'turn exceeded 300 s');
    }, 300000);
    turn.totalTimer.unref?.();
  }

  function finishTurn(turnState, extra = {}) {
    if (!currentTurn || currentTurn.endedAt) return;
    const turn = currentTurn;
    stopPsPoll(turn);
    turn.phase = turnState;
    turn.state = turnState;
    turn.endedAt = Date.now();
    turn.errorCode = extra.errorCode ?? turn.errorCode ?? null;
    turn.error = extra.error ?? turn.error ?? null;
    lastTurn = turn;
    history.unshift(statsOf(turn));
    if (history.length > 10) history.length = 10;
    currentTurn = null;
  }

  async function modelInPs() {
    try {
      const response = await fetch(OLLAMA_PS, { signal: AbortSignal.timeout(1200) });
      if (!response.ok) return false;
      const data = await response.json();
      const models = Array.isArray(data?.models) ? data.models : [];
      return models.some(entry => entry.name === model || entry.model === model);
    } catch {
      return false;
    }
  }

  function startLoadProbe(turn) {
    void modelInPs().then((present) => {
      if (!currentTurn || currentTurn.id !== turn.id) return;
      turn.modelPresentAtStart = present;
      turn.loadDetectedMs = present ? 0 : null;
      if (present) {
        broadcast('phase', { phase: 'loading', loadDetectedMs: 0, modelPresent: true });
        return;
      }
      turn.psTimer = setInterval(() => {
        void modelInPs().then((loaded) => {
          if (!currentTurn || currentTurn.id !== turn.id || turn.phase === 'streaming') return;
          if (!loaded) return;
          turn.loadDetectedMs = Date.now() - turn.startedAt;
          stopPsPoll(turn);
          broadcast('phase', {
            phase: 'loading',
            loadDetectedMs: turn.loadDetectedMs,
            modelPresent: true,
          });
        });
      }, 300);
      turn.psTimer.unref?.();
    });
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
          stopPsPoll(currentTurn);
          broadcast('phase', {
            phase: 'streaming',
            ttftMs: currentTurn.firstTokenAt - currentTurn.startedAt,
            loadDetectedMs: currentTurn.loadDetectedMs,
          });
        }
        text += chunk.text;
        if (currentTurn) {
          currentTurn.chunks += 1;
          currentTurn.chars += chunk.text.length;
          currentTurn.lastTokenAt = Date.now();
        }
        broadcast('delta', { text: chunk.text });
      }
    } else if (frame.type === 'end' && frame.outcome?.kind && frame.outcome.kind !== 'committed') {
      lastError = `attempt ${frame.outcome.kind}`;
      if (currentTurn) {
        currentTurn.errorCode = 'generation_failed_midstream';
        currentTurn.error = lastError;
      }
      broadcast('failure', { message: lastError, code: 'generation_failed_midstream' });
    }
  }, { global: true });

  ctx.on('agent/error', ({ agent, error }) => {
    if (!ownAgent(agent)) return;
    lastError = error?.message ?? String(error);
    if (currentTurn) {
      // Keep the turn running until the agent goes idle: that terminal signal
      // carries the settled stats, so the UI gets one final error event.
      currentTurn.errorCode = error?.code ?? 'error_unknown';
      currentTurn.error = lastError;
      return;
    }
    state = handle ? 'idle' : 'error';
    broadcast('failure', {
      message: lastError,
      code: error?.code ?? 'error_unknown',
    });
  }, { global: true });

  ctx.on('agent/status', ({ agent, status }) => {
    if (!ownAgent(agent) || status !== 'idle') return;
    if (state !== 'running') return;
    if (cancelled) {
      if (currentTurn) currentTurn.cancelReason = cancelReason;
      finishTurn('cancelled', { error: null });
      state = 'idle';
      broadcast('cancelled', { text, reason: cancelReason, stats: turnSnapshot() });
      return;
    }
    if (lastError) {
      const code = currentTurn?.errorCode ?? 'error_unknown';
      finishTurn('error', { errorCode: code, error: lastError });
      // A failed turn is not a broken runtime: the agent can accept the next prompt.
      state = 'idle';
      broadcast('failure', { message: lastError, code, stats: turnSnapshot() });
      return;
    }
    finishTurn('done');
    state = 'idle';
    broadcast('done', { text, stats: turnSnapshot() });
  }, { global: true });

  async function ensureAgent() {
    if (handle) return handle;
    // agent-loop registers its factory during a later activation tick; retry
    // instead of surfacing a transient "no agent factory" as a chat error.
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
        logger.info?.(`[minimal-gateway] agent ${sessionId} on ${provider}/${model}`);
        broadcast('ready', { sessionId, provider, model });
        return handle;
      } catch (error) {
        lastFailure = error;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    state = 'error';
    lastError = lastFailure?.message ?? String(lastFailure);
    logger.error?.(`[minimal-gateway] agent create failed: ${lastError}`);
    broadcast('failure', { message: lastError, code: 'agent_create_failed' });
    return null;
  }

  ctx.effect(() => {
    void ensureAgent();
    return () => {
      try {
        handle?.dispose?.();
      } catch {
        // Process shutdown already tears the runtime down.
      }
      handle = null;
    };
  }, 'minimal-gateway: agent');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          state,
          sessionId,
          provider,
          model,
          textLength: text.length,
          text,
          error: lastError,
          stats: turnSnapshot(),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/metrics') {
        sendJson(res, 200, {
          ok: true,
          state,
          provider,
          model,
          queuePolicy: 'busy',
          queueLimit: 1,
          busyRejects,
          scenarios: scenariosEnabled,
          current: statsOf(currentTurn),
          last: turnSnapshot(),
          history,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/history/clear') {
        history.length = 0;
        if (!currentTurn) lastTurn = null;
        broadcast('history-cleared', {});
        sendJson(res, 200, { ok: true, cleared: true });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/') {
        let html;
        try {
          html = await readFile(UI_URL, 'utf8');
        } catch {
          sendJson(res, 500, { ok: false, error: 'ui_missing' });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(`event: state\ndata: ${JSON.stringify({ state, sessionId, provider, model })}\n\n`);
        clients.add(res);
        if (clientGoneTimer) {
          clearTimeout(clientGoneTimer);
          clientGoneTimer = null;
        }
        const timer = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            // closed below
          }
        }, 15000);
        timer.unref?.();
        req.on('close', () => {
          clearInterval(timer);
          clients.delete(res);
          scheduleClientGone();
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/chat') {
        if (state === 'starting') {
          sendJson(res, 503, { ok: false, code: 'agent_starting' });
          return;
        }
        if (state === 'running') {
          busyRejects += 1;
          sendJson(res, 409, { ok: false, code: 'busy', queuePolicy: 'busy' });
          return;
        }
        if (!handle) await ensureAgent();
        if (!handle) {
          sendJson(res, 503, { ok: false, code: 'agent_unavailable', error: lastError });
          return;
        }
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { ok: false, code: 'invalid_json' });
          return;
        }
        const prompt = typeof body.text === 'string' ? body.text.trim() : '';
        if (prompt.length === 0 || prompt.length > 8000) {
          sendJson(res, 400, { ok: false, code: 'invalid_prompt' });
          return;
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
          loadDetectedMs: null,
          modelPresentAtStart: null,
          psTimer: null,
          firstTokenTimer: null,
          totalTimer: null,
          errorCode: null,
          error: null,
        };
        startLoadProbe(currentTurn);
        startWatchdogs(currentTurn);
        broadcast('state', { state });
        broadcast('turn', { turn: statsOf(currentTurn) });
        handle.agent.followup({
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'user' },
        });
        sendJson(res, 202, { ok: true, state });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/cancel') {
        if (!handle || state !== 'running') {
          sendJson(res, 200, { ok: true, state });
          return;
        }
        cancelled = true;
        cancelReason = 'user';
        try {
          handle.agent.cancel({ kind: 'user' });
        } catch (error) {
          lastError = error?.message ?? String(error);
        }
        sendJson(res, 200, { ok: true, state: 'cancelling' });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/scenario/unload') {
        if (!scenariosEnabled) {
          sendJson(res, 403, { ok: false, code: 'scenarios_disabled' });
          return;
        }
        try {
          await fetch(`${OLLAMA_BASE}/api/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model, keep_alive: 0 }),
            signal: AbortSignal.timeout(5000),
          });
        } catch { /* the next prompt will show the failure */ }
        sendJson(res, 200, { ok: true, model });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/scenario/kill-runner') {
        if (!scenariosEnabled) {
          sendJson(res, 403, { ok: false, code: 'scenarios_disabled' });
          return;
        }
        try {
          await execFileAsync('pkill', ['-f', 'llama-server']);
          sendJson(res, 200, { ok: true, killed: 'llama-server' });
        } catch (error) {
          sendJson(res, 500, { ok: false, code: 'kill_failed', error: String(error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/scenario/model-missing') {
        if (!scenariosEnabled) {
          sendJson(res, 403, { ok: false, code: 'scenarios_disabled' });
          return;
        }
        const missing = 'qwen3.5:2b';
        const startedAt = Date.now();
        let message = 'model not found';
        let code = 'model_missing';
        try {
          const response = await fetch(`${OLLAMA_BASE}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model: missing,
              stream: false,
              messages: [{ role: 'user', content: 'Привет' }],
            }),
            signal: AbortSignal.timeout(15000),
          });
          const body = await response.text();
          message = `${response.status}: ${body.slice(0, 300)}`;
        } catch (error) {
          message = String(error);
          code = 'provider_unreachable';
        }
        lastError = message;
        state = 'running';
        currentTurn = {
          id: randomUUID(),
          model: missing,
          state: 'running',
          phase: 'loading',
          startedAt,
          firstTokenAt: null,
          lastTokenAt: null,
          endedAt: null,
          started: false,
          chunks: 0,
          chars: 0,
          loadDetectedMs: null,
          modelPresentAtStart: false,
          psTimer: null,
          firstTokenTimer: null,
          totalTimer: null,
          errorCode: code,
          error: message,
          cancelReason: null,
        };
        finishTurn('error', { errorCode: code, error: message });
        state = 'idle';
        broadcast('failure', { code, message, stats: turnSnapshot() });
        sendJson(res, 200, { ok: false, code, message });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/scenario/client-gone') {
        if (!scenariosEnabled) {
          sendJson(res, 403, { ok: false, code: 'scenarios_disabled' });
          return;
        }
        if (state === 'running') {
          cancelled = true;
          cancelReason = 'client-gone';
          try {
            handle?.agent?.cancel({ kind: 'client-gone' });
          } catch { /* already settled */ }
        }
        for (const client of clients) {
          try { client.end(); } catch { /* closed */ }
        }
        clients.clear();
        sendJson(res, 200, { ok: true, state: 'cancelling' });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (error) {
      logger.warn?.(`[minimal-gateway] request failed: ${String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal' });
      else res.end();
    }
  });

  ctx.effect(() => {
    server.listen(port, host, () => {
      logger.info?.(`[minimal-gateway] http://${host}:${port}`);
    });
    return () => {
      for (const res of clients) {
        try { res.end(); } catch { /* already closed */ }
      }
      clients.clear();
      server.close();
    };
  }, 'minimal-gateway: http');
}
