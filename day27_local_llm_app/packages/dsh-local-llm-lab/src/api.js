/**
 * Loopback Host API consumed by the right-sidebar panel and scripts/verify.mjs.
 *
 * Routes are same-origin (registered on the DSH webServer under `/local-llm/api`)
 * and reject non-loopback callers. They expose only local Ollama facts and our
 * own lifecycle records — no cloud provider, no arbitrary URL from a request.
 */

import { API_ROOT, DEFAULT_CONFIG, SCHEMA_VERSION } from './constants.js';
import { LifecycleError, ValidationError, truncate } from './errors.js';

export const ROUTES = Object.freeze({
  health: `${API_ROOT}/health`,
  status: `${API_ROOT}/status`,
  state: `${API_ROOT}/state`,
  models: `${API_ROOT}/models`,
  records: `${API_ROOT}/records`,
  prompt: `${API_ROOT}/prompt`,
  cancel: `${API_ROOT}/cancel`,
  heartbeat: `${API_ROOT}/heartbeat`,
  unload: `${API_ROOT}/unload`,
  queueRemove: `${API_ROOT}/queue/remove`,
});

export function isLoopback(address) {
  if (typeof address !== 'string' || address.length === 0) return false;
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

function readJson(req, limit = DEFAULT_CONFIG.bodyLimitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new LifecycleError(`тело запроса больше ${limit} байт`, 'payload_too_large', { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text.length === 0) return resolve({});
      try {
        return resolve(JSON.parse(text));
      } catch (error) {
        return reject(new ValidationError(`невалидный JSON: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}


function headerValue(req, name) {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Resolve the session scope from `?sessionId=` or a `x-dsh-session-id` /
 * `x-session-id` header. No scope means aggregate-only responses: the panel is
 * session-scoped, so unscoped details of another session must not leak.
 */
function requestSessionId(req, url) {
  const query = url.searchParams.get('sessionId');
  const header = headerValue(req, 'x-dsh-session-id') ?? headerValue(req, 'x-session-id');
  const value = String(query ?? header ?? '').trim();
  if (value.length === 0) return null;
  if (value.length > 180) throw new ValidationError('sessionId длиннее 180 символов');
  if (/[\u0000-\u001f]/.test(value)) throw new ValidationError('sessionId содержит управляющие символы');
  return value;
}

function requireJson(req) {
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new LifecycleError('нужен Content-Type: application/json', 'unsupported_media_type', { status: 415 });
  }
}

function asString(value, name, limit = 180) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${name} должен быть непустой строкой`);
  }
  if (value.length > limit) throw new ValidationError(`${name} длиннее ${limit} символов`);
  return value;
}

/**
 * @param {object} options
 * @param {import('./service.js').LifecycleService} options.service
 * @param {import('./observe.js').DshObserver|null} [options.observer]
 * @param {object} [options.logger]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createApiHandler(options) {
  const { service, observer = null } = options;
  const logger = options.logger ?? console;

  return async function handle(req, res) {
    if (!isLoopback(req.socket?.remoteAddress)) {
      sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Local LLM API доступен только с loopback' });
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const route = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    try {
      if (route === ROUTES.health) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        sendJson(res, 200, {
          ok: true,
          schemaVersion: SCHEMA_VERSION,
          provider: 'ollama',
          model: service.model,
          baseURL: service.ollama.baseURL,
          time: new Date(service.now()).toISOString(),
        });
        return;
      }

      if (route === ROUTES.status) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        const status = await service.getStatus({
          sessionId: requestSessionId(req, url),
          force: ['1', 'true', 'yes'].includes(String(url.searchParams.get('refresh') ?? '').toLowerCase()),
        });
        sendJson(res, 200, status);
        return;
      }

      if (route === ROUTES.state) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        const sessionId = requestSessionId(req, url);
        const status = await service.getStatus({
          sessionId,
          force: ['1', 'true', 'yes'].includes(String(url.searchParams.get('refresh') ?? '').toLowerCase()),
        });
        sendJson(res, 200, {
          ...status,
          records: sessionId ? service.getRecords({ limit: 20, sessionId }) : [],
          activeChat: sessionId && observer ? observer.listActive(sessionId) : [],
        });
        return;
      }

      if (route === ROUTES.models) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        const status = await service.getStatus({});
        sendJson(res, 200, {
          ok: true,
          schemaVersion: SCHEMA_VERSION,
          provider: 'ollama',
          baseURL: service.ollama.baseURL,
          model: service.model,
          models: status.models,
          ollama: status.ollama,
        });
        return;
      }

      if (route === ROUTES.records) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        const source = url.searchParams.get('source');
        if (source !== null && source !== 'host' && source !== 'dsh-chat') {
          throw new ValidationError('source должен быть host или dsh-chat');
        }
        const sessionId = requestSessionId(req, url);
        sendJson(res, 200, {
          ok: true,
          schemaVersion: SCHEMA_VERSION,
          sessionId,
          records: service.getRecords({
            limit: url.searchParams.get('limit') ?? 20,
            source,
            sessionId,
          }),
        });
        return;
      }

      if (route.startsWith(`${ROUTES.records}/`)) {
        if (method !== 'GET') return sendEmpty(res, 405, { allow: 'GET' });
        const id = decodeURIComponent(route.slice(ROUTES.records.length + 1));
        const record = service.getRecord(id);
        if (!record) {
          sendJson(res, 404, { ok: false, code: 'not_found', message: `Запись ${id} не найдена` });
          return;
        }
        sendJson(res, 200, { ok: true, schemaVersion: SCHEMA_VERSION, record });
        return;
      }

      if (route === ROUTES.prompt) {
        if (method !== 'POST') return sendEmpty(res, 405, { allow: 'POST' });
        requireJson(req);
        const body = await readJson(req);
        const result = await service.submitPrompt({
          prompt: body.prompt,
          model: body.model ?? service.model,
          sessionId: body.sessionId ?? null,
          clientId: body.clientId ?? null,
          sync: url.searchParams.get('mode') === 'sync',
        });
        const status = result.status === 'done' || result.status === 'aborted' || result.status === 'error'
          ? 200
          : 202;
        sendJson(res, status, result);
        return;
      }

      if (route === ROUTES.cancel) {
        if (method !== 'POST') return sendEmpty(res, 405, { allow: 'POST' });
        requireJson(req);
        const body = await readJson(req);
        const reason = typeof body.reason === 'string' && body.reason.length > 0
          ? truncate(body.reason, 80)
          : 'user';
        let cancelled = 0;
        const records = [];
        const sessions = [];
        let found = false;

        if (typeof body.recordId === 'string' && body.recordId.length > 0) {
          const result = await service.cancelRecord(body.recordId, reason);
          found = result.ok === true;
          if (result.ok) {
            cancelled += 1;
            if (result.recordId) records.push(result.recordId);
          }
        }

        if (typeof body.sessionId === 'string' && body.sessionId.length > 0) {
          const result = observer
            ? await observer.cancelSession(body.sessionId, reason)
            : { ok: true, found: false, cancelled: 0, records: [] };
          found = found || result.found === true;
          cancelled += result.cancelled ?? 0;
          records.push(...(result.records ?? []));
          sessions.push({ sessionId: body.sessionId, found: result.found === true, cancelled: result.cancelled ?? 0 });
        }

        if (body.all === true) {
          const hostResult = await service.cancelAll(reason);
          cancelled += hostResult.cancelled ?? 0;
          records.push(...(hostResult.records ?? []));
          if (observer) {
            const chatResult = await observer.cancelAll(reason);
            cancelled += chatResult.cancelled ?? 0;
            sessions.push(...(chatResult.sessions ?? []));
          }
        }

        if (!body.recordId && !body.sessionId && body.all !== true) {
          const hostResult = await service.cancelAll(reason);
          cancelled += hostResult.cancelled ?? 0;
          records.push(...(hostResult.records ?? []));
        }

        sendJson(res, 200, {
          ok: true,
          found,
          cancelled,
          records: [...new Set(records)],
          sessions,
          reason,
        });
        return;
      }

      if (route === ROUTES.heartbeat) {
        if (method !== 'POST') return sendEmpty(res, 405, { allow: 'POST' });
        requireJson(req);
        const body = await readJson(req);
        const clientId = asString(body.clientId, 'clientId', 120);
        const sessionId = body.sessionId === undefined || body.sessionId === null
          ? null
          : asString(body.sessionId, 'sessionId', 180);
        const heartbeat = service.heartbeat({ clientId, sessionId });
        if (observer && sessionId !== null) observer.noteClientHeartbeat(sessionId);
        sendJson(res, 200, heartbeat);
        return;
      }

      if (route === ROUTES.unload) {
        if (method !== 'POST') return sendEmpty(res, 405, { allow: 'POST' });
        requireJson(req);
        const body = await readJson(req);
        const model = body.model === undefined ? service.model : asString(body.model, 'model', 180);
        const result = await service.unload(model);
        sendJson(res, 200, {
          ...result,
          ollama: {
            reachable: result.inMemory !== undefined,
            checkedAt: new Date(service.now()).toISOString(),
          },
        });
        return;
      }

      if (route === ROUTES.queueRemove) {
        if (method !== 'POST') return sendEmpty(res, 405, { allow: 'POST' });
        requireJson(req);
        const body = await readJson(req);
        const itemId = asString(body.itemId, 'itemId', 180);
        sendJson(res, 200, service.removeFromQueue(itemId));
        return;
      }

      sendJson(res, 404, { ok: false, code: 'not_found', message: 'Неизвестный endpoint Local LLM Lab' });
    } catch (error) {
      if (error instanceof LifecycleError) {
        sendJson(res, error.status ?? 400, {
          ok: false,
          code: error.code,
          message: error.message,
          ...(error.providerText ? { providerText: error.providerText } : {}),
        });
        return;
      }
      logger.error?.('[local-llm-lab] API error:', error);
      sendJson(res, 500, {
        ok: false,
        code: 'internal_error',
        message: 'Внутренняя ошибка Local LLM Lab',
      });
    }
  };
}
