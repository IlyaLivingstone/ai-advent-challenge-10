import { ApiError } from './errors.js';

export const API_ROOT = '/memory-lab/api';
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

/**
 * Error payload: `error` is the closed-list code (contract §11.10), `code` is
 * a compatibility duplicate, `message` is the human-readable reason. No body,
 * prompt, answer, restored question or chunk text ever reaches this path.
 */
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
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text.length === 0) {
        if (optional) resolve(null);
        else reject(new ApiError(400, 'invalid_request', 'тело запроса пустое'));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(new ApiError(400, 'invalid_request', `невалидный JSON: ${error.message}`));
      }
    });
    req.on('error', (error) => {
      if (failed) return;
      failed = true;
      reject(new ApiError(400, 'invalid_request', `ошибка чтения тела: ${error.message}`));
    });
  });
}

/**
 * Loopback-only HTTP handler for `/memory-lab/api`. Every success carries
 * `ok:true` and `schemaVersion:1`; errors carry `ok:false` and a closed-list
 * `error` code. No run response ever includes question/answer/restored/memory
 * text; only `/memory-search` returns chunk text for the scoped chat tool.
 */
export function createApiHandler(service) {
  if (!service) throw new Error('createApiHandler: service обязателен');

  return async function handle(req, res) {
    try {
      if (!isLoopback(req.socket?.remoteAddress)) {
        sendJson(res, 403, {
          ok: false,
          error: 'loopback_only',
          code: 'loopback_only',
          message: 'Memory Lab API доступен только с loopback',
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

      if (route === `${API_ROOT}/scenarios`) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, await service.getScenarios());
        return;
      }

      if (route === `${API_ROOT}/run`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req, { optional: true });
        sendJson(res, 202, await service.startRun(body));
        return;
      }

      if (route.startsWith(`${API_ROOT}/run/`)) {
        const rest = route.slice(`${API_ROOT}/run/`.length);
        const parts = rest.split('/').filter((part) => part.length > 0);
        if (parts.length === 2) {
          const runId = decodeURIComponent(parts[0]);
          const action = parts[1];
          if (action === 'bind') {
            if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
            sendJson(res, 200, await service.bind(runId, await readBody(req, { optional: true })));
            return;
          }
          if (action === 'turn') {
            if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
            sendJson(res, 200, await service.turn(runId, await readBody(req, { optional: true })));
            return;
          }
          if (action === 'goal-check') {
            if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
            sendJson(res, 200, await service.goalCheck(runId, await readBody(req, { optional: true })));
            return;
          }
          if (action === 'cancel') {
            if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
            sendJson(res, 200, await service.cancelRun(runId));
            return;
          }
          if (action === 'interrupt') {
            if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
            sendJson(res, 200, await service.interruptRun(runId));
            return;
          }
        }
        if (parts.length === 3 && parts[1] === 'item') {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          const runId = decodeURIComponent(parts[0]);
          const messageId = decodeURIComponent(parts[2]);
          sendJson(res, 200, await service.getRunItem(runId, messageId));
          return;
        }
        if (parts.length === 1) {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
          const runId = decodeURIComponent(parts[0]);
          sendJson(res, 200, await service.getRun(runId));
          return;
        }
      }

      if (route === `${API_ROOT}/memory-search`) {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        const body = await readBody(req, { optional: true });
        sendJson(res, 200, await service.memorySearch(body));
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
      // Never log the request body: it can contain a manual question.
      console.error('[memory-lab] API error:', error?.name ?? 'Error', error?.message ?? '');
      sendError(res, new ApiError(500, 'internal', 'внутренняя ошибка Memory Lab'));
    }
  };
}
