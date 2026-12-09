/**
 * Minimal Ollama client for the Host lifecycle service.
 *
 * Uses Ollama's native API (`/api/version`, `/api/ps`, `/api/tags`,
 * `/api/chat` NDJSON, `/api/generate`) so the lifecycle gets authoritative
 * load/eval facts, and stays on loopback only — no cloud endpoint can be
 * configured through this client.
 */

import { InvalidBaseUrlError, truncate } from './errors.js';
import { DEFAULT_BASE_URL } from './constants.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export class OllamaTransportError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'OllamaTransportError';
    this.code = 'TRANSPORT';
  }
}

export class OllamaTimeoutError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'OllamaTimeoutError';
    this.code = 'TIMEOUT';
  }
}

export class OllamaHttpError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'OllamaHttpError';
    this.code = options.code ?? 'PI_AI_ERROR';
    this.status = options.status ?? 500;
    this.body = options.body ?? '';
  }
}

/**
 * Reject anything that is not a loopback HTTP(S) origin. This is the cloud
 * guard for the Host probe path; the profile's only LLM route is local too.
 * @param {string} value
 * @returns {string} normalized base URL without a trailing slash
 */
export function assertLoopbackBaseURL(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new InvalidBaseUrlError(`baseURL не является URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidBaseUrlError(`baseURL должен быть http(s): ${value}`);
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new InvalidBaseUrlError(
      `разрешён только loopback (Ollama на 127.0.0.1), получено: ${url.hostname}`,
    );
  }
  return value.replace(/\/+$/, '');
}

function combineSignals(signal, timeoutMs) {
  const timeoutSignal = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? AbortSignal.timeout(timeoutMs)
    : null;
  if (!signal && !timeoutSignal) return { signal: undefined, timeoutSignal: null };
  if (!signal) return { signal: timeoutSignal, timeoutSignal };
  if (!timeoutSignal) return { signal, timeoutSignal: null };
  return { signal: AbortSignal.any([signal, timeoutSignal]), timeoutSignal };
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorTextFromBody(body) {
  const parsed = parseJsonSafe(body);
  if (parsed && typeof parsed.error === 'string') return parsed.error;
  if (parsed && typeof parsed.message === 'string') return parsed.message;
  return body;
}

function normalizePs(payload) {
  const models = Array.isArray(payload?.models) ? payload.models : [];
  return models.map(model => ({
    name: model.name ?? model.model ?? '',
    model: model.model ?? model.name ?? '',
    sizeBytes: Number.isFinite(model.size) ? model.size : null,
    sizeVramBytes: Number.isFinite(model.size_vram) ? model.size_vram : null,
    digest: model.digest ?? null,
    expiresAt: model.expires_at ?? null,
    details: model.details ?? null,
  }));
}

function normalizeTags(payload) {
  const models = Array.isArray(payload?.models) ? payload.models : [];
  return models.map(model => ({
    name: model.name ?? model.model ?? '',
    model: model.model ?? model.name ?? '',
    sizeBytes: Number.isFinite(model.size) ? model.size : null,
    digest: model.digest ?? null,
    modifiedAt: model.modified_at ?? null,
    details: model.details ?? null,
  }));
}

export class OllamaClient {
  /**
   * @param {object} [options]
   * @param {string} [options.baseURL] loopback Ollama origin
   * @param {typeof fetch} [options.fetchImpl] injectable transport for tests
   * @param {() => number} [options.now]
   */
  constructor(options = {}) {
    this.baseURL = assertLoopbackBaseURL(options.baseURL ?? DEFAULT_BASE_URL);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    if (typeof this.fetchImpl !== 'function') {
      throw new TypeError('OllamaClient requires a fetch implementation');
    }
  }

  async _request(path, { method = 'GET', body = null, signal, timeoutMs = 1_500 } = {}) {
    const { signal: combined, timeoutSignal } = combineSignals(signal, timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(`${this.baseURL}${path}`, {
        method,
        headers: body === null ? undefined : { 'content-type': 'application/json' },
        body: body === null ? undefined : JSON.stringify(body),
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeoutSignal?.aborted) {
        throw new OllamaTimeoutError(`Ollama не ответила за ${timeoutMs} мс: ${path}`);
      }
      throw new OllamaTransportError(`Ollama недоступна (${this.baseURL}): ${error?.message ?? error}`, { cause: error });
    }

    if (!response.ok) {
      const text = truncate(await response.text().catch(() => ''), 4_000);
      throw new OllamaHttpError(errorTextFromBody(text) || `HTTP ${response.status}`, {
        status: response.status,
        body: text,
      });
    }
    return response;
  }

  /** `{ok, version, error}` — never throws for an unreachable server. */
  async version({ signal, timeoutMs } = {}) {
    try {
      const response = await this._request('/api/version', { signal, timeoutMs });
      const payload = await response.json();
      return { ok: true, version: payload?.version ?? null, error: null, checkedAt: new Date(this.now()).toISOString() };
    } catch (error) {
      return { ok: false, version: null, error: error?.message ?? String(error), checkedAt: new Date(this.now()).toISOString() };
    }
  }

  /** Authoritative "is the model in memory" source (contract §6). */
  async listPs({ signal, timeoutMs } = {}) {
    try {
      const response = await this._request('/api/ps', { signal, timeoutMs });
      const payload = await response.json();
      return { ok: true, models: normalizePs(payload), error: null, checkedAt: new Date(this.now()).toISOString() };
    } catch (error) {
      return { ok: false, models: [], error: error?.message ?? String(error), checkedAt: new Date(this.now()).toISOString() };
    }
  }

  /** Models present on disk (sizes for the panel; no downloads). */
  async listTags({ signal, timeoutMs } = {}) {
    try {
      const response = await this._request('/api/tags', { signal, timeoutMs });
      const payload = await response.json();
      return { ok: true, models: normalizeTags(payload), error: null, checkedAt: new Date(this.now()).toISOString() };
    } catch (error) {
      return { ok: false, models: [], error: error?.message ?? String(error), checkedAt: new Date(this.now()).toISOString() };
    }
  }

  /** Explicit unload: `keep_alive: 0` (contract §6). */
  async unload(model, { signal, timeoutMs = 5_000 } = {}) {
    const response = await this._request('/api/generate', {
      method: 'POST',
      body: { model, keep_alive: 0 },
      signal,
      timeoutMs,
    });
    return response.json();
  }

  /**
   * Stream one native `/api/chat` response as parsed NDJSON events.
   * Aborting the signal closes the HTTP stream, which stops the Ollama runner
   * (spike S7 measure: next generation starts in ~369 ms).
   */
  async *streamChat({ model, messages, options = null, signal } = {}) {
    if (typeof model !== 'string' || model.length === 0) {
      throw new OllamaHttpError('model is required', { status: 400, code: 'INVALID_REQUEST' });
    }
    const response = await this._request('/api/chat', {
      method: 'POST',
      body: { model, messages, stream: true, ...(options ? { options } : {}) },
      signal,
      timeoutMs: null,
    });
    if (!response.body) {
      throw new OllamaTransportError('Ollama response has no body stream');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length === 0) continue;
          const payload = parseJsonSafe(line);
          if (!payload) continue;
          if (typeof payload.error === 'string') {
            throw new OllamaHttpError(payload.error, { status: 500, code: 'PI_AI_ERROR', body: line });
          }
          yield payload;
        }
      }
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail.length > 0) {
        const payload = parseJsonSafe(tail);
        if (payload) yield payload;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The upstream is already gone after an abort; nothing to release.
      }
    }
  }
}
