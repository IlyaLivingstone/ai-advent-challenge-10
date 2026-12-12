/**
 * DeepSeek chat-completions provider reached only by the server-side proxy.
 *
 * The API key comes from the gateway process environment and is never logged,
 * never returned to the browser and never written to the repository. One call =
 * one attempt, no retries.
 */
import { estimateTokens, round, sanitizeErrorMessage, utf8Bytes } from './text.js';

function combineSignals(externalSignal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return { signal: timeoutSignal, timeoutSignal };
  return { signal: AbortSignal.any([externalSignal, timeoutSignal]), timeoutSignal };
}

function parseRate(value, fallback) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function createCloudProvider({ config, env = process.env, fetchImpl = globalThis.fetch }) {
  const cloud = config.routing.providers.cloud;
  const apiKey = env[cloud.api_key_env];
  const baseUrl = (env[cloud.base_url_env] || cloud.default_base_url).replace(/\/+$/u, '');
  const model = cloud.model;
  const timeoutMs = cloud.timeout_ms;
  const inputRate = parseRate(env[cloud.cost_override_env[0]], cloud.cost_usd_per_1m_input);
  const outputRate = parseRate(env[cloud.cost_override_env[1]], cloud.cost_usd_per_1m_output);
  const maxTokens = cloud.max_tokens;

  function costFor(promptTokens, completionTokens) {
    // Full precision in raw records; tables round to 6 decimals at render time.
    return (promptTokens / 1e6) * inputRate + (completionTokens / 1e6) * outputRate;
  }

  async function call({ messages, signal: externalSignal, onDelta }) {
    const dispatchStarted = performance.now();
    let ttftMs = null;
    let content = '';
    let finalEvent = false;
    let sawDone = false;
    let finishReason = null;
    let modelReturned = model;
    let promptTokens = null;
    let completionTokens = null;
    let httpStatus = null;
    let streamError = null;
    let responseBytes = 0;
    const egressBytes = utf8Bytes(JSON.stringify(messages));

    const requestBody = {
      model,
      messages,
      stream: true,
      stream_options: cloud.stream_options,
      response_format: cloud.response_format,
      max_tokens: maxTokens,
      temperature: cloud.temperature,
    };

    try {
      const { signal, timeoutSignal } = combineSignals(externalSignal, timeoutMs);
      const response = await fetchImpl(`${baseUrl}${cloud.chat_path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal,
      });
      httpStatus = response.status;

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        streamError = `http_${response.status}: ${sanitizeErrorMessage(errorBody, 200)}`;
      } else if (!response.body) {
        streamError = 'empty_response_body';
      } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let pendingData = [];

        const handlePayload = (payload) => {
          if (payload === '[DONE]') {
            sawDone = true;
            finalEvent = true;
            return;
          }
          let chunk;
          try {
            chunk = JSON.parse(payload);
          } catch {
            streamError = 'invalid_sse_json';
            return;
          }
          if (chunk?.error) {
            streamError = sanitizeErrorMessage(chunk.error.message ?? chunk.error);
            return;
          }
          if (typeof chunk?.model === 'string' && chunk.model) modelReturned = chunk.model;
          const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : null;
          const delta = choice?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            if (ttftMs === null) ttftMs = performance.now() - dispatchStarted;
            content += delta;
            onDelta?.(delta);
          }
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
            finalEvent = true;
          }
          if (chunk?.usage) {
            if (Number.isFinite(chunk.usage.prompt_tokens)) promptTokens = chunk.usage.prompt_tokens;
            if (Number.isFinite(chunk.usage.completion_tokens)) {
              completionTokens = chunk.usage.completion_tokens;
            }
          }
        };

        const flushPending = () => {
          if (pendingData.length > 0) {
            handlePayload(pendingData.join('\n'));
            pendingData = [];
          }
        };

        const handleLine = (line) => {
          const trimmed = line.replace(/\r$/u, '');
          if (trimmed === '') {
            // A blank line terminates one SSE event.
            flushPending();
            return;
          }
          if (trimmed.startsWith(':')) return; // comment / keepalive
          if (trimmed.startsWith('data:')) {
            pendingData.push(trimmed.slice(5).trimStart());
            return;
          }
          if (trimmed.startsWith('event:')) return;
          flushPending();
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          responseBytes += value.byteLength;
          buffer += decoder.decode(value, { stream: true });
          let newlineIndex;
          while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newlineIndex).replace(/\r$/u, '');
            buffer = buffer.slice(newlineIndex + 1);
            handleLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleLine(buffer);
        flushPending();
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
    const costUsd = costFor(promptTokens, completionTokens);

    return {
      provider: 'cloud',
      model: modelReturned,
      requested_model: model,
      latency_ms: round(latencyMs, 1),
      ttft_ms: ttftMs === null ? null : round(ttftMs, 1),
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      tokens_per_sec: latencyMs > 0 ? round((completionTokens / latencyMs) * 1000, 2) : null,
      cost_usd: costUsd,
      finish_reason: finishReason,
      truncated: finishReason === 'length',
      error: streamError,
      error_message: streamError,
      token_source: tokenSource,
      transport_ok: httpStatus !== null && httpStatus >= 200 && httpStatus < 300 && !streamError,
      final_event: finalEvent,
      http_status: httpStatus,
      content,
      structured_mode: 'json_object',
      format_fallback: false,
      native_metrics: null,
      prompt_estimated_tokens: estimateTokens(promptText),
      response_bytes: responseBytes,
      egress_bytes: egressBytes,
      ingress_bytes: responseBytes,
      saw_done: sawDone,
    };
  }

  return {
    name: 'cloud',
    model,
    expectedReturnedModel: cloud.expected_returned_model,
    available: true,
    unavailable_reason: null,
    rates: { input_usd_per_1m: inputRate, output_usd_per_1m: outputRate },
    costFor,
    call,
  };
}
