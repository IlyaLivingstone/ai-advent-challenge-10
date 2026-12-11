/**
 * Static `ui/` serving for the gateway. No framework, no bundler: plain files
 * with an MIME map, `no-store`, and a traversal guard.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UI_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'ui',
);

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

export function resolveStatic(pathname, { root = UI_ROOT } = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    return null;
  }
  const relative = decoded.replace(/^\/+/, '');
  if (relative.split('/').some((part) => part === '..' || part === '.')) return null;
  const absolute = path.resolve(root, relative);
  const prefix = `${path.resolve(root)}${path.sep}`;
  if (absolute !== path.resolve(root) && !absolute.startsWith(prefix)) return null;
  return absolute;
}

export async function sendStatic(req, res, pathname, { root = UI_ROOT } = {}) {
  const file = resolveStatic(pathname, { root });
  if (!file) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
    return true;
  }
  let stat;
  try {
    stat = await fs.stat(file);
  } catch (_) {
    return false;
  }
  if (!stat.isFile()) return false;
  const body = await fs.readFile(file);
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

/** Read the optional frontend template once per request (dev-friendly). */
export async function readUiTemplate({ root = UI_ROOT } = {}) {
  try {
    return await fs.readFile(path.join(root, 'index.html'), 'utf8');
  } catch (_) {
    return null;
  }
}

export async function hasUiFile(relative, { root = UI_ROOT } = {}) {
  try {
    const stat = await fs.stat(path.join(root, relative));
    return stat.isFile();
  } catch (_) {
    return false;
  }
}
