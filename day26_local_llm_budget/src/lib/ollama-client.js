import {
  API_BASE_URL,
  BIN,
  CRITERIA,
} from './constants.js';
import { runCommand } from './exec.js';
import { computeRunMetrics } from './metrics.js';
import { sleep } from './util.js';

export class OllamaError extends Error {
  constructor(message, { code = 'ollama-error', status = null } = {}) {
    super(message);
    this.name = 'OllamaError';
    this.code = code;
    this.status = status;
  }
}

export class OllamaHttpError extends OllamaError {
  constructor(status, message) {
    super(message, { code: 'http', status });
    this.name = 'OllamaHttpError';
  }
}

export class OllamaTimeoutError extends OllamaError {
  constructor(message = 'request timed out') {
    super(message, { code: 'timeout' });
    this.name = 'OllamaTimeoutError';
  }
}

export class OllamaAbortError extends OllamaError {
  constructor(message = 'request aborted') {
    super(message, { code: 'aborted' });
    this.name = 'OllamaAbortError';
  }
}

function shorten(value, max = 300) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Minimal Ollama HTTP client (stdlib fetch only). Streaming is used because the
 * contract needs time-to-first-token; the final NDJSON chunk carries all timings.
 */
export class OllamaClient {
  constructor({
    baseUrl = API_BASE_URL,
    timeoutMs = CRITERIA.requestTimeoutMs,
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  url(pathname) {
    return `${this.baseUrl}${pathname}`;
  }

  async #requestJson(pathname, { method = 'GET', body, timeoutMs = 10_000, signal } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort(signal?.reason ?? 'external');
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort('timeout');
    }, timeoutMs);

    try {
      const response = await this.fetchImpl(this.url(pathname), {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new OllamaHttpError(response.status, shorten(text));
      }
      return await response.json();
    } catch (error) {
      if (error instanceof OllamaError) throw error;
      if (timedOut) throw new OllamaTimeoutError(`timeout after ${timeoutMs} ms`);
      if (signal?.aborted) throw new OllamaAbortError('aborted by caller');
      throw new OllamaError(shorten(error?.message ?? String(error)), { code: 'network' });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async getVersion({ timeoutMs = 3_000 } = {}) {
    const data = await this.#requestJson('/api/version', { timeoutMs });
    if (!data?.version) throw new OllamaError('missing version field', { code: 'protocol' });
    return data.version;
  }

  async listTags({ timeoutMs = 15_000 } = {}) {
    const data = await this.#requestJson('/api/tags', { timeoutMs });
    return Array.isArray(data?.models) ? data.models : [];
  }

  async ps({ timeoutMs = 5_000 } = {}) {
    const data = await this.#requestJson('/api/ps', { timeoutMs });
    return Array.isArray(data?.models) ? data.models : [];
  }

  /** Model metadata (family, context length). Reads metadata only, does not load weights. */
  async show(model, { timeoutMs = 20_000 } = {}) {
    return this.#requestJson('/api/show', { method: 'POST', body: { model }, timeoutMs });
  }

  /**
   * POST /api/generate with stream=true.
   * Fixed options are always explicit: temperature 0, seed 42, num_ctx, num_predict.
   */
  async generate({
    model,
    prompt,
    numCtx = 4096,
    numPredict = 128,
    keepAlive = '5m',
    temperature = 0,
    seed = 42,
    topP = 1.0,
    repeatPenalty = 1.0,
    extraOptions = {},
    signal,
    timeoutMs = this.timeoutMs,
    onFirstToken = null,
  }) {
    if (!model) throw new OllamaError('model is required', { code: 'usage' });
    if (typeof prompt !== 'string' || prompt.length === 0) {
      throw new OllamaError('prompt is required', { code: 'usage' });
    }

    const payload = {
      model,
      prompt,
      stream: true,
      options: {
        temperature,
        seed,
        top_p: topP,
        repeat_penalty: repeatPenalty,
        num_ctx: numCtx,
        num_predict: numPredict,
        ...extraOptions,
      },
      keep_alive: keepAlive,
    };

    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort(signal?.reason ?? 'external');
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort('timeout');
    }, timeoutMs);

    const startedAt = performance.now();
    let firstTokenAt = null;
    let responseText = '';
    let thinkingLength = 0;
    let finalChunk = null;
    let chunkCount = 0;

    const handleChunk = (chunk) => {
      chunkCount += 1;
      const visible = typeof chunk.response === 'string' ? chunk.response : '';
      const thinking = typeof chunk.thinking === 'string' ? chunk.thinking : '';
      if (firstTokenAt === null && (visible.length > 0 || thinking.length > 0)) {
        firstTokenAt = performance.now();
        onFirstToken?.();
      }
      if (visible) responseText += visible;
      if (thinking) thinkingLength += thinking.length;
      if (chunk.done) finalChunk = chunk;
    };

    try {
      const response = await this.fetchImpl(this.url('/api/generate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new OllamaHttpError(response.status, shorten(text));
      }
      if (!response.body) throw new OllamaError('empty response body', { code: 'protocol' });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) handleChunk(JSON.parse(line));
          newline = buffer.indexOf('\n');
        }
      }
      const tail = buffer.trim();
      if (tail) handleChunk(JSON.parse(tail));
    } catch (error) {
      if (error instanceof OllamaError) throw error;
      if (timedOut) throw new OllamaTimeoutError(`timeout after ${timeoutMs} ms`);
      if (signal?.aborted) throw new OllamaAbortError(String(signal.reason ?? 'aborted by caller'));
      throw new OllamaError(shorten(error?.message ?? String(error)), { code: 'network' });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    if (!finalChunk) {
      throw new OllamaError('stream finished without a final chunk', { code: 'protocol' });
    }

    const wallMs = performance.now() - startedAt;
    const metrics = computeRunMetrics(finalChunk, {
      ttftMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
      wallMs,
    });

    return {
      ...metrics,
      model,
      numCtx,
      numPredict,
      responseText,
      responseLength: responseText.length,
      thinkingLength,
      chunkCount,
      firstTokenAtMs: firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
    };
  }

  /** Unload a model. keep_alive=0 is the documented API form of `ollama stop`. */
  async unload(model, { timeoutMs = 60_000 } = {}) {
    return this.#requestJson('/api/generate', {
      method: 'POST',
      body: { model, keep_alive: 0 },
      timeoutMs,
    });
  }

  /** Poll /api/ps and pgrep until the model and its runner are gone (or timeout). */
  async waitUnloaded(model, { timeoutMs = 30_000, intervalMs = 500 } = {}) {
    const { findRunnerPids } = await import('./process.js');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const [models, pids] = await Promise.all([
        this.ps().catch(() => null),
        findRunnerPids().catch(() => []),
      ]);
      const modelGone = models ? !models.some((entry) => entry.name === model) : false;
      if (modelGone && pids.length === 0) return true;
      await sleep(intervalMs);
    }
    return false;
  }
}

/**
 * CLI check (`ollama run MODEL PROMPT`). Only length/exit code/timing are kept;
 * the response text never leaves this function.
 */
export async function runCliGenerate({
  model,
  prompt,
  timeoutMs = CRITERIA.requestTimeoutMs,
  bin = BIN.ollama,
} = {}) {
  const result = await runCommand(bin, ['run', model, prompt], { timeoutMs });
  return {
    ok: result.code === 0 && !result.timedOut && result.stdout.trim().length > 0,
    exitCode: result.code,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    answerLength: result.stdout.trim().length,
    stderrLength: result.stderr.trim().length,
  };
}

/** `ollama stop MODEL`; fallback when the API unload is unavailable. */
export async function runCliStop(model, { timeoutMs = 60_000, bin = BIN.ollama } = {}) {
  const result = await runCommand(bin, ['stop', model], { timeoutMs });
  return { ok: result.code === 0, exitCode: result.code, timedOut: result.timedOut };
}
