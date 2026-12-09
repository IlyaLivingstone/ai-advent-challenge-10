/**
 * In-process Ollama stand-in for offline lifecycle tests (contract §12 T1–T17).
 * No external dependencies, binds an ephemeral loopback port.
 *
 * Modes:
 *  - `ok`         stream `chunkTexts` with `chunkDelayMs` delays, then a done event;
 *  - `slowload`   `/api/ps` is empty for `psDelayMs`, chat waits, then streams;
 *  - `midstream`  stream `midChunks` chunks and destroy the socket without done;
 *  - `hang`       send one chunk and keep the stream open (client watchdog test);
 *  - `http404`    404 `model '...' not found`;
 *  - `oom`        500 `failed to allocate memory`;
 *  - `loadfail`   500 `failed to load model: invalid gguf`;
 *  - `error`      immediate 500 with `errorText`.
 */

import http from 'node:http';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readBody(req) {
  return new Promise(resolve => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({ raw: text });
      }
    });
    req.on('error', () => resolve({}));
  });
}

export async function startFakeOllama(options = {}) {
  const state = {
    mode: options.mode ?? 'ok',
    model: options.model ?? 'test-model:1b',
    chunkTexts: options.chunkTexts ?? ['При', 'вет', '!'],
    chunkDelayMs: options.chunkDelayMs ?? 25,
    midChunks: options.midChunks ?? 2,
    psDelayMs: options.psDelayMs ?? 0,
    psLoaded: options.psLoaded ?? true,
    loadStartedAtMs: 0,
    sizeBytes: options.sizeBytes ?? 123_456_789,
    version: options.version ?? 'fake-0.0.0',
    errorText: options.errorText ?? 'fake provider error',
    requestCount: 0,
    chatRequests: 0,
    psRequests: 0,
    abortedRequests: 0,
    midstreamDrops: 0,
    unloads: [],
    lastChatBody: null,
    startedAtMs: Date.now(),
  };
  const active = new Set();

  const server = http.createServer(async (req, res) => {
    state.requestCount += 1;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/api/version') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: state.version }));
      return;
    }

    if (url.pathname === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        models: [{
          name: state.model,
          model: state.model,
          size: state.sizeBytes,
          modified_at: new Date().toISOString(),
          digest: 'sha256:fake',
        }],
      }));
      return;
    }

    if (url.pathname === '/api/ps') {
      state.psRequests += 1;
      const loaded = state.mode === 'slowload'
        ? state.loadStartedAtMs > 0 && Date.now() - state.loadStartedAtMs >= state.psDelayMs
        : state.psLoaded && (Date.now() - state.startedAtMs >= state.psDelayMs);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        models: loaded ? [{
          name: state.model,
          model: state.model,
          size: state.sizeBytes,
          size_vram: 0,
          digest: 'sha256:fake',
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }] : [],
      }));
      return;
    }

    if (url.pathname === '/api/generate') {
      const body = await readBody(req);
      state.unloads.push(body);
      state.psLoaded = false;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ done: true, response: '', model: body.model }));
      return;
    }

    if (url.pathname !== '/api/chat') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    state.chatRequests += 1;
    const body = await readBody(req);
    state.lastChatBody = body;
    const model = body.model ?? state.model;

    if (state.mode === 'http404') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `model '${model}' not found` }));
      return;
    }
    if (state.mode === 'oom') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'failed to allocate memory for model' }));
      return;
    }
    if (state.mode === 'loadfail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'failed to load model: invalid gguf header' }));
      return;
    }
    if (state.mode === 'error') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: state.errorText }));
      return;
    }

    const record = { req, res, closed: false, ended: false };
    active.add(record);
    const markClosed = () => {
      if (record.ended) return;
      record.closed = true;
      state.abortedRequests += 1;
      active.delete(record);
    };
    res.on('close', markClosed);
    req.on('close', markClosed);

    res.writeHead(200, {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });

    const writeEvent = payload => {
      if (record.closed || res.writableEnded || res.destroyed) return false;
      res.write(`${JSON.stringify(payload)}\n`);
      return true;
    };

    try {
      if (state.mode === 'hang') {
        writeEvent({ model, message: { role: 'assistant', content: 'Начало…' }, done: false });
        // Keep the connection open until the client aborts.
        await new Promise(resolve => {
          const timer = setTimeout(resolve, options.hangTimeoutMs ?? 5_000);
          timer.unref?.();
          res.on('close', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        return;
      }

      if (state.mode === 'slowload') {
        state.loadStartedAtMs = Date.now();
        if (state.psDelayMs > 0) await sleep(state.psDelayMs);
      }

      for (let index = 0; index < state.chunkTexts.length; index += 1) {
        if (state.mode === 'midstream' && index >= state.midChunks) {
          state.midstreamDrops += 1;
          record.ended = true;
          state.abortedRequests += 1;
          res.destroy();
          return;
        }
        await sleep(state.chunkDelayMs);
        if (record.closed) return;
        const written = writeEvent({
          model,
          message: { role: 'assistant', content: state.chunkTexts[index] },
          done: false,
        });
        if (!written) return;
      }

      if (state.mode === 'midstream') {
        state.midstreamDrops += 1;
        record.ended = true;
        state.abortedRequests += 1;
        res.destroy();
        return;
      }

      const promptEvalCount = 12;
      const evalCount = state.chunkTexts.join('').length;
      writeEvent({
        model,
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: options.doneReason ?? 'stop',
        total_duration: 90_000_000,
        load_duration: state.mode === 'slowload' ? state.psDelayMs * 1e6 : 4_000_000,
        prompt_eval_count: promptEvalCount,
        prompt_eval_duration: 20_000_000,
        eval_count: evalCount,
        eval_duration: 40_000_000,
      });
      record.ended = true;
      active.delete(record);
      res.end();
    } catch (error) {
      if (!record.closed) {
        try {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(error) }));
        } catch {
          // socket already gone
        }
      }
    }
  });

  server.keepAliveTimeout = 1;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    state,
    stats: () => ({ ...state, active: active.size }),
    setMode(mode) {
      state.mode = mode;
    },
    setLoaded(loaded) {
      state.psLoaded = loaded;
    },
    setPsDelay(ms) {
      state.psDelayMs = ms;
      state.loadStartedAtMs = 0;
      state.startedAtMs = Date.now();
    },
    resetStats() {
      state.requestCount = 0;
      state.chatRequests = 0;
      state.psRequests = 0;
      state.abortedRequests = 0;
      state.midstreamDrops = 0;
      state.unloads = [];
      state.lastChatBody = null;
      state.loadStartedAtMs = 0;
      state.startedAtMs = Date.now();
    },
    async close() {
      for (const record of active) {
        try {
          record.ended = true;
          record.res.destroy();
        } catch {
          // ignore
        }
      }
      active.clear();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
