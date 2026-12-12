/**
 * Native Ollama /api/chat streaming provider (local, on the gateway host).
 *
 * One call = one attempt. There is no answer retry: the only extra request is a
 * one-time structured-output format downgrade from JSON schema to `format:"json"`
 * when the installed Ollama rejects the schema before producing any content.
 * That is capability negotiation, not a second model attempt, and it is recorded
 * as `format_fallback=true` with `structured_mode="json"`.
 */
import { estimateTokens, round, sanitizeErrorMessage } from './text.js';

function schemaForOllama(responseSchema) {
  return {
    type: responseSchema.type,
    additionalProperties: responseSchema.additionalProperties,
    required: responseSchema.required,
    properties: responseSchema.properties,
  };
}

function combineSignals(externalSignal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return { signal: timeoutSignal, timeoutSignal };
  return { signal: AbortSignal.any([externalSignal, timeoutSignal]), timeoutSignal };
}

export function createLocalProvider({ config, env = process.env, fetchImpl = globalThis.fetch }) {
  const local = config.routing.providers.local;
  const baseUrl = (env[local.base_url_env] || local.default_base_url).replace(/\/+$/u, '');
  const model = local.model;
  const timeoutMs = local.timeout_ms;
  const structuredModeEnv = env.DAY30_OLLAMA_FORMAT; // "json_schema" (default) | "json"
  const requestedFormat = structuredModeEnv === 'json' ? 'json' : 'json_schema';
  const schema = schemaForOllama(config.routing.response_schema);

  async function health() {
    const { signal } = combineSignals(null, 3000);
    try {
      const response = await fetchImpl(`${baseUrl}/api/tags`, { method: 'GET', signal });
      if (!response.ok) {
        return { reachable: false, error: `http_${response.status}`, base_url: baseUrl, model };
      }
      const payload = await response.json();
      const models = Array.isArray(payload?.models) ? payload.models : [];
      const found = models.find((entry) => entry?.name === model || entry?.model === model);
      return {
        reachable: true,
        base_url: baseUrl,
        model,
        model_present: Boolean(found),
        digest: found?.digest ?? null,
        expected_digest: local.expected_digest,
        model_count: models.length,
      };
    } catch (error) {
      return {
        reachable: false,
        base_url: baseUrl,
        model,
        error: sanitizeErrorMessage(error.message),
      };
    }
  }

  async function call({ messages, signal: externalSignal, onDelta, meta }) {
    const dispatchStarted = performance.now();
    let ttftMs = null;
    let content = '';
    let finalEvent = false;
    let finishReason = null;
    let modelReturned = model;
    let promptTokens = null;
    let completionTokens = null;
    let nativeMetrics = null;
    let httpStatus = null;
    let structuredMode = requestedFormat;
    let formatFallback = false;
    let streamError = null;
    let responseBytes = 0;

    const body = (format) => ({
      model,
      messages,
      stream: true,
      think: local.think,
      keep_alive: local.keep_alive,
      format,
      options: {
        num_ctx: local.num_ctx,
        num_predict: local.num_predict,
        temperature: local.temperature,
        top_p: local.top_p,
        seed: local.seed,
      },
    });

    const send = async (format) => {
      const { signal, timeoutSignal } = combineSignals(externalSignal, timeoutMs);
      const response = await fetchImpl(`${baseUrl}${local.chat_path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body(format)),
        signal,
      });
      return { response, timeoutSignal };
    };

    try {
      let { response, timeoutSignal } = await send(requestedFormat === 'json_schema' ? schema : 'json');
      httpStatus = response.status;

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        const canDowngrade =
          requestedFormat === 'json_schema'
          && !formatFallback
          && response.status === 400
          && /format|schema|json/iu.test(errorBody);
        if (canDowngrade) {
          // The first request produced no content; re-send with the documented
          // fallback format. Never applied after a token was received.
          formatFallback = true;
          structuredMode = 'json';
          ({ response, timeoutSignal } = await send('json'));
          httpStatus = response.status;
        }
      }

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        streamError = `http_${response.status}: ${sanitizeErrorMessage(errorBody, 200)}`;
      } else if (!response.body) {
        streamError = 'empty_response_body';
      } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const handleLine = (line) => {
          if (!line) return;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            streamError = 'invalid_ndjson_line';
            return;
          }
          if (event?.error) {
            streamError = sanitizeErrorMessage(event.error);
            return;
          }
          if (typeof event?.model === 'string' && event.model) modelReturned = event.model;
          const delta = event?.message?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            if (ttftMs === null) ttftMs = performance.now() - dispatchStarted;
            content += delta;
            onDelta?.(delta);
          }
          if (event?.done === true) {
            finalEvent = true;
            finishReason = event.done_reason ?? null;
            promptTokens = Number.isFinite(event.prompt_eval_count) ? event.prompt_eval_count : null;
            completionTokens = Number.isFinite(event.eval_count) ? event.eval_count : null;
            nativeMetrics = {
              total_duration_ms: Number.isFinite(event.total_duration)
                ? round(event.total_duration / 1e6, 1)
                : null,
              load_duration_ms: Number.isFinite(event.load_duration)
                ? round(event.load_duration / 1e6, 1)
                : null,
              prompt_eval_duration_ms: Number.isFinite(event.prompt_eval_duration)
                ? round(event.prompt_eval_duration / 1e6, 1)
                : null,
              eval_duration_ms: Number.isFinite(event.eval_duration)
                ? round(event.eval_duration / 1e6, 1)
                : null,
              eval_count: completionTokens,
              prompt_eval_count: promptTokens,
              tokens_per_sec: Number.isFinite(event.eval_duration) && event.eval_duration > 0
                && Number.isFinite(event.eval_count)
                ? round(event.eval_count / (event.eval_duration / 1e9), 2)
                : null,
            };
          }
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          responseBytes += value.byteLength;
          buffer += decoder.decode(value, { stream: true });
          let newlineIndex;
          while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newlineIndex).trim();
            buffer = buffer.slice(newlineIndex + 1);
            handleLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleLine(buffer.trim());
        if (timeoutSignal.aborted) streamError = 'timeout';
        else if (externalSignal?.aborted) streamError = 'cancelled';
      }
    } catch (error) {
      if (externalSignal?.aborted) streamError = 'cancelled';
      else if (error?.name === 'TimeoutError' || error?.name === 'AbortError') streamError = 'timeout';
      else streamError = `transport: ${sanitizeErrorMessage(error.message)}`;
    }

    const latencyMs = performance.now() - dispatchStarted;
    const promptText = messages.map((message) => message.content).join('\n');
    let tokenSource = 'native';
    if (promptTokens === null) {
      promptTokens = estimateTokens(promptText);
      tokenSource = 'estimated';
    }
    if (completionTokens === null) {
      completionTokens = estimateTokens(content);
      tokenSource = 'estimated';
    }
    const tokensPerSec =
      nativeMetrics?.tokens_per_sec
      ?? (latencyMs > 0 ? round((completionTokens / latencyMs) * 1000, 2) : null);

    return {
      provider: 'local',
      model: modelReturned,
      requested_model: model,
      latency_ms: round(latencyMs, 1),
      ttft_ms: ttftMs === null ? null : round(ttftMs, 1),
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      tokens_per_sec: tokensPerSec,
      cost_usd: 0,
      finish_reason: finishReason,
      truncated: finishReason === 'length',
      error: streamError,
      error_message: streamError,
      token_source: tokenSource,
      transport_ok: httpStatus !== null && httpStatus >= 200 && httpStatus < 300 && !streamError,
      final_event: finalEvent,
      http_status: httpStatus,
      content,
      structured_mode: structuredMode,
      format_fallback: formatFallback,
      native_metrics: nativeMetrics,
      prompt_estimated_tokens: meta?.prompt_estimate_tokens ?? estimateTokens(promptText),
      response_bytes: responseBytes,
      egress_bytes: null,
      ingress_bytes: null,
    };
  }

  return {
    name: 'local',
    model,
    baseUrl: baseUrlForDisplay(baseUrl),
    expectedDigest: local.expected_digest,
    available: true,
    health,
    call,
  };
}

function baseUrlForDisplay(baseUrl) {
  // The local URL is not a secret, but keep it path-free for status output.
  try {
    const parsed = new URL(baseUrl);
    return parsed.origin;
  } catch {
    return baseUrl;
  }
}
