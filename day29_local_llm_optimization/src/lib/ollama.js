import { HarnessError } from './errors.js';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
export const STATUS_TIMEOUT_MS = 5_000;
export const UNLOAD_TIMEOUT_MS = 30_000;

/**
 * One failed Ollama interaction. `kind` is a closed transport classification
 * used by the pipeline to map the failure to a Day 29 error code:
 *
 *  - `timeout`     — the request or the stream exceeded the deadline;
 *  - `transport`   — network/protocol failure, no valid NDJSON stream;
 *  - `provider`    — Ollama answered with an HTTP error or `{"error": ...}`;
 *  - `model_missing` — the model tag is not known to this Ollama server;
 *  - `aborted`     — the caller cancelled the run.
 *
 * Messages never echo prompt, question or answer text.
 */
export class OllamaError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'OllamaError';
    this.code = 'ollama_error';
    this.kind = kind;
    this.status = Number.isInteger(details.status) ? details.status : null;
    this.providerCode = typeof details.providerCode === 'string' ? details.providerCode : null;
    this.contextOverflow = details.contextOverflow === true;
    this.retryable = details.retryable === true;
  }
}

function isAbortError(error) {
  return error?.name === 'AbortError' || error?.name === 'TimeoutError';
}

function combineSignals(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function nsToMs(value) {
  return Number.isFinite(value) ? Math.round(value / 1_000_000) : null;
}

function parseJsonLine(line) {
  try {
    return JSON.parse(line);
  } catch (_) {
    return null;
  }
}

/**
 * Native Ollama client. The native `/api/chat` route is required (the
 * OpenAI-compatible route ignores `options.num_ctx`), and it is the only place
 * where native token counts and durations are exposed.
 */
export class OllamaClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl
      || process.env.DAY29_OLLAMA_BASE_URL
      || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.statusTimeoutMs = options.statusTimeoutMs ?? STATUS_TIMEOUT_MS;
    this.unloadTimeoutMs = options.unloadTimeoutMs ?? UNLOAD_TIMEOUT_MS;
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async requestJson(pathName, { method = 'GET', body = null, timeoutMs = this.statusTimeoutMs } = {}) {
    if (typeof this.fetchImpl !== 'function') {
      throw new OllamaError('transport', 'fetch недоступен: native Ollama transport не работает');
    }
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${pathName}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new OllamaError('timeout', `Ollama ${pathName}: превышено время ожидания`);
      }
      throw new OllamaError(
        'transport',
        `Ollama ${pathName}: ${error?.code ?? error?.name ?? 'network'}`,
      );
    }
    if (!response.ok) {
      throw new OllamaError(
        response.status === 404 ? 'model_missing' : 'provider',
        `Ollama ${pathName}: HTTP ${response.status}`,
        { status: response.status },
      );
    }
    if (typeof response.json !== 'function') {
      throw new OllamaError('transport', `Ollama ${pathName}: ответ не JSON`);
    }
    try {
      return await response.json();
    } catch (error) {
      if (isAbortError(error)) {
        throw new OllamaError('timeout', `Ollama ${pathName}: превышено время ожидания`);
      }
      throw new OllamaError('transport', `Ollama ${pathName}: ответ не JSON (${error?.message ?? error})`);
    }
  }

  async version() {
    const payload = await this.requestJson('/api/version');
    return typeof payload?.version === 'string' ? payload.version : null;
  }

  async tags() {
    const payload = await this.requestJson('/api/tags');
    const models = Array.isArray(payload?.models) ? payload.models : [];
    return models
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({
        name: typeof entry.name === 'string' ? entry.name : null,
        model: typeof entry.model === 'string' ? entry.model : null,
        digest: typeof entry.digest === 'string' ? entry.digest : null,
        size: Number.isFinite(entry.size) ? entry.size : null,
        modifiedAt: typeof entry.modified_at === 'string' ? entry.modified_at : null,
        details: entry.details && typeof entry.details === 'object' ? { ...entry.details } : null,
      }));
  }

  async show(model) {
    const payload = await this.requestJson('/api/show', {
      method: 'POST',
      body: { model },
    });
    return {
      model,
      template: typeof payload?.template === 'string' ? payload.template : null,
      parameters: typeof payload?.parameters === 'string' ? payload.parameters : null,
      modelfile: typeof payload?.modelfile === 'string' ? payload.modelfile : null,
      details: payload?.details && typeof payload.details === 'object' ? { ...payload.details } : null,
      modelInfo: payload?.model_info && typeof payload.model_info === 'object'
        ? { ...payload.model_info }
        : null,
      capabilities: Array.isArray(payload?.capabilities) ? [...payload.capabilities] : null,
    };
  }

  async ps() {
    const payload = await this.requestJson('/api/ps');
    const models = Array.isArray(payload?.models) ? payload.models : [];
    return models
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({
        name: typeof entry.name === 'string' ? entry.name : null,
        model: typeof entry.model === 'string' ? entry.model : null,
        size: Number.isFinite(entry.size) ? entry.size : null,
        sizeVram: Number.isFinite(entry.size_vram) ? entry.size_vram : null,
        expiresAt: typeof entry.expires_at === 'string' ? entry.expires_at : null,
      }));
  }

  /** `/api/ps` entry for one tag, with the GPU-offload percentage. */
  async psEntry(model) {
    const models = await this.ps();
    const entry = models.find((item) => item.name === model || item.model === model) ?? null;
    if (!entry) return null;
    const offloadPct = entry.size && entry.sizeVram !== null
      ? Math.round((1000 * entry.sizeVram) / entry.size) / 10
      : null;
    return { ...entry, offloadPct };
  }

  /**
   * Ask Ollama to drop the model (`keep_alive: 0`) and wait until `/api/ps`
   * stops listing it. Unloading between configs is part of the frozen protocol:
   * the next VRAM baseline must not include the previous model.
   */
  async unload(model) {
    if (!model) throw new HarnessError('usage', 'unload: не задан model tag');
    const started = this.now();
    try {
      await this.requestJson('/api/generate', {
        method: 'POST',
        timeoutMs: this.unloadTimeoutMs,
        body: { model, prompt: '', keep_alive: 0, stream: false },
      });
    } catch (error) {
      // A missing/unloaded model is not an error for a cleanup call.
      if (error instanceof OllamaError && (error.kind === 'model_missing' || error.kind === 'provider')) {
        return { unloaded: false, waitedMs: 0, stillLoaded: null, error: error.kind };
      }
      throw error;
    }
    const deadline = this.now() + this.unloadTimeoutMs;
    for (;;) {
      let entry = null;
      try {
        entry = await this.psEntry(model);
      } catch (_) {
        return {
          unloaded: null,
          waitedMs: Math.round(this.now() - started),
          stillLoaded: null,
          error: 'ps_unavailable',
        };
      }
      if (!entry) return { unloaded: true, waitedMs: Math.round(this.now() - started), stillLoaded: false };
      if (this.now() >= deadline) {
        return {
          unloaded: false,
          waitedMs: Math.round(this.now() - started),
          stillLoaded: true,
          error: null,
        };
      }
      // eslint-disable-next-line no-await-in-loop
      await this.sleep(250);
    }
  }

  /**
   * One native streaming chat completion. The caller (ChatGenerator) owns the
   * retry loop; this method performs exactly one HTTP request.
   */
  async chatStream({
    model,
    system,
    user,
    options,
    keepAlive = '5m',
    think = false,
    signal,
    onDelta,
    timeoutMs = this.timeoutMs,
  }) {
    if (typeof this.fetchImpl !== 'function') {
      throw new OllamaError('transport', 'fetch недоступен: native Ollama transport не работает');
    }
    const body = {
      model,
      stream: true,
      think,
      keep_alive: keepAlive,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      options: { ...options },
    };
    const started = this.now();
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: combineSignals(signal, timeoutMs),
      });
    } catch (error) {
      if (isAbortError(error)) {
        if (signal?.aborted) throw new OllamaError('aborted', 'запрос отменён');
        throw new OllamaError('timeout', 'превышено время ожидания локальной модели');
      }
      throw new OllamaError(
        'transport',
        `ошибка транспорта Ollama (${error?.code ?? error?.name ?? 'network'})`,
      );
    }
    if (!response.ok) {
      // Read the body only to classify a context-length failure; the text is
      // never stored or logged because it can echo the prompt.
      let contextOverflow = false;
      try {
        const bodyText = await response.text();
        contextOverflow = /context (length|window)|input length exceeds|too many tokens|n_ctx/i
          .test(bodyText);
      } catch (_) {
        contextOverflow = false;
      }
      throw new OllamaError(
        response.status === 404 ? 'model_missing' : 'provider',
        `Ollama HTTP ${response.status}`,
        { status: response.status, contextOverflow },
      );
    }
    if (!response.body) {
      throw new OllamaError('transport', 'Ollama: пустой stream');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state = {
      text: '',
      thinkingChars: 0,
      ttftMs: null,
      final: null,
    };
    let buffer = '';
    const handleLine = (line) => {
      if (line.length === 0) return;
      const parsed = parseJsonLine(line);
      if (!parsed) {
        throw new OllamaError('transport', 'native stream: строка не JSON');
      }
      if (typeof parsed.error === 'string' && parsed.error.length > 0) {
        throw new OllamaError('provider', 'Ollama вернула error', {
          contextOverflow: /context (length|window)|input length exceeds|too many tokens|n_ctx/i
            .test(parsed.error),
        });
      }
      if (typeof parsed.message?.thinking === 'string' && parsed.message.thinking.length > 0) {
        state.thinkingChars += parsed.message.thinking.length;
      }
      if (typeof parsed.message?.content === 'string' && parsed.message.content.length > 0) {
        if (state.ttftMs === null) state.ttftMs = this.now() - started;
        state.text += parsed.message.content;
        onDelta?.(parsed.message.content);
      }
      if (parsed.done === true) state.final = parsed;
    };

    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          handleLine(line);
          newline = buffer.indexOf('\n');
        }
      }
      const tail = buffer.trim();
      if (tail.length > 0) handleLine(tail);
    } catch (error) {
      if (error instanceof OllamaError) throw error;
      if (isAbortError(error)) {
        if (signal?.aborted) throw new OllamaError('aborted', 'запрос отменён');
        throw new OllamaError('timeout', 'превышено время ожидания локальной модели');
      }
      throw new OllamaError(
        'transport',
        `ошибка чтения native stream (${error?.code ?? error?.name ?? 'stream'})`,
      );
    }

    if (!state.final) {
      throw new OllamaError('transport', 'native stream завершился без done');
    }
    const final = state.final;
    const doneReason = typeof final.done_reason === 'string' ? final.done_reason : null;
    const finishKind = doneReason === 'length'
      ? 'length'
      : (typeof doneReason === 'string' && doneReason.length > 0 ? doneReason : 'stop');
    return {
      text: state.text,
      thinkingChars: state.thinkingChars,
      ttftMs: state.ttftMs,
      promptTokens: Number.isInteger(final.prompt_eval_count) ? final.prompt_eval_count : null,
      completionTokens: Number.isInteger(final.eval_count) ? final.eval_count : null,
      promptTokensSource: 'native',
      loadDurationMs: nsToMs(final.load_duration),
      totalDurationMs: nsToMs(final.total_duration),
      promptEvalDurationMs: nsToMs(final.prompt_eval_duration),
      evalDurationMs: nsToMs(final.eval_duration),
      doneReason,
      finishKind,
      request: {
        model,
        stream: true,
        think,
        keep_alive: keepAlive,
        options: { ...options },
      },
    };
  }
}
