/**
 * JSON API for the minimal Day 28 gateway.
 *
 * API root: `/day28-minimal/api` (health/metrics/events live at the root, like
 * Day 27). Loopback-only; every error carries a closed-list `error` code.
 * No question, answer, quote, prompt or chunk text ever leaves this layer.
 */

import { ApiError } from './rag/errors.js';
import { API_ROOT } from './service.js';

export { API_ROOT };
export const MAX_BODY_BYTES = 64 * 1024;

function isLoopback(address) {
  if (!address) return false;
  return address === '::1'
    || address.startsWith('127.')
    || address.startsWith('::ffff:127.');
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendEmpty(res, status, extraHeaders = {}) {
  res.writeHead(status, { 'cache-control': 'no-store', ...extraHeaders });
  res.end();
}

function sendError(res, error) {
  const code = error.code ?? 'internal';
  sendJson(res, error.status ?? 500, {
    ok: false,
    error: code,
    code,
    message: error.message,
  });
}

function methodNotAllowed(res, allow) {
  sendEmpty(res, 405, { allow });
}

function hasRequestBody(req) {
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length > 0) return true;
  return Boolean(req.headers['transfer-encoding']);
}

function readBody(req, { optional = false } = {}) {
  return new Promise((resolve, reject) => {
    if (optional && !hasRequestBody(req)) {
      resolve(null);
      return;
    }
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (hasRequestBody(req) && !contentType.includes('application/json')) {
      req.resume();
      reject(new ApiError(415, 'unsupported_media_type', 'нужен Content-Type: application/json'));
      return;
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        req.resume();
        reject(new ApiError(413, 'body_too_large', `тело запроса больше ${MAX_BODY_BYTES} байт`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw.length === 0) {
        if (optional) resolve(null);
        else reject(new ApiError(400, 'question_invalid', 'тело запроса пустое'));
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new ApiError(400, 'question_invalid', `невалидный JSON: ${error.message}`));
      }
    });
    req.on('error', (error) => {
      if (failed) return;
      failed = true;
      reject(new ApiError(400, 'question_invalid', `ошибка чтения тела: ${error.message}`));
    });
  });
}

function partsOf(rest) {
  return rest.split('/').filter((part) => part.length > 0).map((part) => decodeURIComponent(part));
}

export function createApiHandler(service) {
  if (!service) throw new Error('createApiHandler: service обязателен');

  return async function handle(req, res) {
    try {
      if (!isLoopback(req.socket?.remoteAddress)) {
        sendJson(res, 403, {
          ok: false,
          error: 'loopback_only',
          code: 'loopback_only',
          message: 'Day 28 minimal API доступен только с loopback',
        });
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const route = url.pathname;

      if (route === `${API_ROOT}/status`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, await service.status());
        return;
      }

      if (route === `${API_ROOT}/config`) {
        if (req.method === 'GET') {
          sendJson(res, 200, await service.getConfig());
          return;
        }
        if (req.method === 'POST') {
          const patch = await readBody(req, { optional: true });
          sendJson(res, 200, await service.saveConfig(patch));
          return;
        }
        return methodNotAllowed(res, 'GET, POST');
      }

      if (route === `${API_ROOT}/questions`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, await service.getQuestions());
        return;
      }

      if (route === `${API_ROOT}/scenarios`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, await service.scenarios());
        return;
      }

      if (route === `${API_ROOT}/results`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        const view = url.searchParams.get('view') ?? 'auto';
        sendJson(res, 200, await service.results({ view }));
        return;
      }

      if (route === `${API_ROOT}/runs`) {
        if (req.method === 'POST') {
          const body = await readBody(req, { optional: true });
          sendJson(res, 202, await service.startRun(body));
          return;
        }
        if (req.method === 'GET') {
          sendJson(res, 200, await service.listRuns());
          return;
        }
        return methodNotAllowed(res, 'GET, POST');
      }

      if (route.startsWith(`${API_ROOT}/runs/`)) {
        const parts = partsOf(route.slice(`${API_ROOT}/runs/`.length));
        if (parts.length === 2 && parts[1] === 'cancel') {
          if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
          sendJson(res, 200, await service.cancelRun(parts[0]));
          return;
        }
        if (parts.length === 3 && (parts[1] === 'detail' || parts[1] === 'item')) {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          sendJson(res, 200, await service.getRunItem(parts[0], parts[2]));
          return;
        }
        if (parts.length === 1) {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          sendJson(res, 200, await service.getRun(parts[0]));
          return;
        }
      }

      if (route === `${API_ROOT}/rag/ask`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req);
        sendJson(res, 200, await service.askRag(body ?? {}));
        return;
      }

      if (route === `${API_ROOT}/rag/ask/stream`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req);
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        let closed = false;
        const send = (event, payload) => {
          if (closed || res.writableEnded) return;
          try {
            res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
          } catch (_) {
            closed = true;
          }
        };
        const heartbeat = setInterval(() => send('ping', { at: Date.now() }), 15000);
        try {
          send('hello', { schemaVersion: 1 });
          const result = await service.askRag({
            ...(body ?? {}),
            onEvent: (entry) => send(entry.type, entry),
          });
          send('final', result);
        } catch (error) {
          send('error', {
            code: error?.code ?? 'internal',
            message: String(error?.message ?? error),
          });
        } finally {
          clearInterval(heartbeat);
          closed = true;
          try { res.end(); } catch (_) { /* already closed */ }
        }
        return;
      }

      if (route === `${API_ROOT}/smoke`) {
        if (req.method === 'POST') {
          const body = await readBody(req, { optional: true });
          sendJson(res, 202, await service.startSmoke(body));
          return;
        }
        return methodNotAllowed(res, 'POST');
      }

      if (route.startsWith(`${API_ROOT}/smoke/`)) {
        const parts = partsOf(route.slice(`${API_ROOT}/smoke/`.length));
        if (parts.length === 2 && parts[1] === 'detail') {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          sendJson(res, 200, await service.getSmokeDetail(parts[0]));
          return;
        }
        if (parts.length === 2 && parts[1] === 'cancel') {
          if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
          sendJson(res, 200, await service.cancelSmoke());
          return;
        }
        if (parts.length === 1) {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          sendJson(res, 200, await service.getSmoke(parts[0]));
          return;
        }
      }

      if (route === `${API_ROOT}/import`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req, { optional: true });
        sendJson(res, 200, await service.importNow({ force: body?.force === true }));
        return;
      }

      if (route === `${API_ROOT}/manual-review`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req);
        sendJson(res, 200, await service.manualReview(body ?? {}));
        return;
      }

      if (route === `${API_ROOT}/clear`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req, { optional: true });
        sendJson(res, 200, await service.clear({ all: body?.all === true }));
        return;
      }

      if (route === `${API_ROOT}/events`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        service.attachEvents(req, res);
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: 'not_found',
        code: 'not_found',
        message: 'неизвестный endpoint',
      });
    } catch (error) {
      if (error instanceof ApiError) {
        sendError(res, error);
        return;
      }
      // Never log the request body: a detail call could carry text.
      console.error('[day28-minimal] API error:', error?.name ?? 'Error', error?.message ?? '');
      sendError(res, new ApiError(500, 'internal', 'внутренняя ошибка Day 28 minimal'));
    }
  };
}
