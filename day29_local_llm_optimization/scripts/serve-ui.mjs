#!/usr/bin/env node
/**
 * Tiny read-only UI server for Day 29.
 *
 * It serves the interactive report and the saved JSON only. It never starts
 * Ollama, Java retrieval, a run or a model; "scenarios" are saved reports.
 */

import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const UI_DIR = path.join(ROOT, 'ui', 'interactive');
const STATIC_REPORT = path.join(ROOT, 'ui', 'index.html');
const REPORT = path.join(ROOT, 'reports', 'day29-table.json');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(body);
}

function safePath(relative) {
  const absolute = path.resolve(UI_DIR, `.${relative}`);
  return absolute.startsWith(`${UI_DIR}${path.sep}`) ? absolute : null;
}

export function createDay29UiServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, 'text/plain; charset=utf-8', 'method not allowed\n');
      }
      if (url.pathname === '/api/report') {
        const body = await fs.readFile(REPORT);
        return send(res, 200, MIME['.json'], body);
      }
      if (url.pathname === '/api/health') {
        return send(res, 200, MIME['.json'], JSON.stringify({ ok: true, mode: 'saved-reports' }));
      }
      if (url.pathname === '/report') {
        const body = await fs.readFile(STATIC_REPORT);
        return send(res, 200, MIME['.html'], body);
      }
      if (url.pathname === '/favicon.ico') return send(res, 204, 'text/plain', '');
      const relative = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = safePath(relative);
      if (!file) return send(res, 404, 'text/plain; charset=utf-8', 'not found\n');
      const body = await fs.readFile(file);
      return send(res, 200, MIME[path.extname(file)] ?? 'application/octet-stream', body);
    } catch (error) {
      const status = error?.code === 'ENOENT' ? 404 : 500;
      send(res, status, 'text/plain; charset=utf-8', `${status === 404 ? 'not found' : 'server error'}\n`);
    }
  });
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const port = Number(process.env.DAY29_UI_PORT ?? 8090);
  const host = process.env.DAY29_UI_HOST ?? '127.0.0.1';
  const server = createDay29UiServer();
  server.listen(port, host, () => {
    console.log(`[day29-ui] http://${host}:${server.address().port}`);
    console.log('[day29-ui] saved reports only; no model/run is started');
  });
}
