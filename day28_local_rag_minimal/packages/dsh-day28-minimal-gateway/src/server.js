/**
 * Own HTTP/SSE server for the minimal gateway: health/metrics/events at the
 * root (Day27-compatible), the Day28 JSON API under `/day28-minimal/api`, the
 * Day27 agent lane, static `ui/` and the server-rendered result page.
 */

import http from 'node:http';

import { API_ROOT } from './service.js';
import { readUiTemplate, sendStatic } from './static.js';
import { renderPage } from './render.js';

const MAX_AGENT_BODY_BYTES = 64 * 1024;

function sendJson(res, status, payload) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}

function isLoopback(address) {
  if (!address) return false;
  return address === '::1'
    || address.startsWith('127.')
    || address.startsWith('::ffff:127.');
}

function readAgentBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_AGENT_BODY_BYTES) {
        reject(Object.assign(new Error('body_too_large'), { status: 413, code: 'body_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(Object.assign(new Error(`invalid_json: ${error.message}`), { status: 400, code: 'invalid_json' }));
      }
    });
    req.on('error', reject);
  });
}

function errorCodeOf(error) {
  return error?.code ?? 'internal';
}

export function createGatewayServer({
  gateway,
  agentLane,
  apiHandler,
  logger = console,
} = {}) {
  if (!gateway) throw new Error('createGatewayServer: gateway обязателен');
  if (!apiHandler) throw new Error('createGatewayServer: apiHandler обязателен');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${gateway.host}:${gateway.port}`);
    const route = url.pathname;
    try {
      if (!isLoopback(req.socket?.remoteAddress)) {
        sendJson(res, 403, {
          ok: false,
          error: 'loopback_only',
          code: 'loopback_only',
          message: 'gateway доступен только с loopback',
        });
        return;
      }

      if (route === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        if (agentLane) gateway.setAgentStatus(agentLane.snapshot());
        const payload = await gateway.health();
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }
        sendJson(res, 200, payload);
        return;
      }

      if (route === '/metrics') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        sendJson(res, 200, await gateway.metrics());
        return;
      }

      if (route === '/events') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        if (agentLane) gateway.setAgentStatus(agentLane.snapshot());
        agentLane?.onSseAttach?.();
        req.on('close', () => agentLane?.onSseClose?.());
        gateway.attachEvents(req, res);
        return;
      }

      if (route === `${API_ROOT}/events`) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        gateway.attachEvents(req, res);
        return;
      }

      if (route === '/agent/chat') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'POST' });
          return;
        }
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.includes('application/json')) {
          sendJson(res, 415, { ok: false, error: 'unsupported_media_type' });
          return;
        }
        const body = await readAgentBody(req);
        const prompt = typeof body.text === 'string' ? body.text.trim() : '';
        if (prompt.length === 0 || prompt.length > 8000) {
          sendJson(res, 400, { ok: false, error: 'invalid_prompt' });
          return;
        }
        let result;
        try {
          result = await agentLane.chat(prompt);
        } catch (error) {
          if (error?.status === 409) gateway.counters.busyRejects += 1;
          throw error;
        }
        gateway.setAgentStatus(agentLane.snapshot());
        sendJson(res, 202, result);
        return;
      }

      if (route === '/agent/cancel') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'POST' });
          return;
        }
        const result = await agentLane.cancel();
        gateway.setAgentStatus(agentLane.snapshot());
        sendJson(res, 200, result);
        return;
      }

      if (route === '/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        const model = await gateway.results({ view: 'auto' });
        const template = await readUiTemplate();
        const html = renderPage(model, { template });
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end();
          return;
        }
        sendText(res, 200, html, 'text/html; charset=utf-8');
        return;
      }

      if (route.startsWith('/ui/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        // Static root is already `<project>/ui`; strip the public `/ui` prefix
        // so `/ui/app.js` maps to `ui/app.js`, not `ui/ui/app.js`. The traversal
        // guard stays in resolveStatic().
        const assetPath = route.slice('/ui'.length);
        if (await sendStatic(req, res, assetPath)) return;
        sendJson(res, 404, { ok: false, error: 'not_found' });
        return;
      }

      if (route.startsWith(API_ROOT)) {
        await apiHandler(req, res);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const code = errorCodeOf(error);
      logger.warn?.(`[day28-minimal] request failed: ${code}`);
      if (!res.headersSent) {
        sendJson(res, status, {
          ok: false,
          error: code,
          code,
          message: status === 500 ? 'внутренняя ошибка gateway' : error.message,
        });
      } else {
        res.end();
      }
    }
  });

  return server;
}
