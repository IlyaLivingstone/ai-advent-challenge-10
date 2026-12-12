/**
 * Deterministic fake providers for tests and checks. No network, no model, no key.
 *
 * Handlers receive the provider call context and may return:
 *   - undefined: a valid answer built from the frozen request metadata;
 *   - a string: raw JSON content with default transport metadata;
 *   - an object of attempt overrides (content, finish_reason, error, ...).
 */
import { estimateTokens, round, utf8Bytes } from '../../src/text.js';

const CLOUD_RATES = { input: 0.3, output: 1.2 };

function fallbackRequest(config, requestId) {
  const frozen = config.requestsById.get(requestId);
  if (frozen) return frozen;
  return {
    id: requestId,
    category: 'chat',
    min_answer_chars: 1,
    target_answer_chars: 240,
    required_terms: [],
    requires_live_data: false,
  };
}

export function validAnswerFor(request) {
  const terms = request.required_terms ?? [];
  const target = Math.max(
    Number(request.target_answer_chars) || 120,
    Number(request.min_answer_chars) || 1,
    120,
  );
  const lead = terms.length > 0 ? `${terms.join('. ')}. ` : '';
  let text = `${lead}Детерминированный тестовый ответ без обращения к модели содержит нужные элементы и заканчивается точкой. `;
  let index = 0;
  while (text.length < target) {
    index += 1;
    text += `Дополнение ${index}: уникальный маркер ${index} подтверждает проверку. `;
  }
  return {
    answer: text.trim(),
    confidence: 0.92,
    uncertain: false,
    kind: request.category === 'simple' ? 'math' : 'general',
  };
}

export function makeAttempt(provider, ctx, spec = {}) {
  const content = spec.content ?? '';
  const promptTokens = spec.prompt_tokens ?? estimateTokens(ctx.messages.map((m) => m.content).join('\n'));
  const completionTokens = spec.completion_tokens ?? Math.max(1, estimateTokens(content));
  const costUsd = provider === 'cloud'
    ? round((promptTokens / 1e6) * CLOUD_RATES.input + (completionTokens / 1e6) * CLOUD_RATES.output, 8)
    : 0;
  return {
    provider,
    model: provider === 'local' ? 'qwen3.5:4b' : 'deepseek-chat',
    requested_model: provider === 'local' ? 'qwen3.5:4b' : 'deepseek-chat',
    latency_ms: spec.latency_ms ?? (provider === 'local' ? 820 : 410),
    ttft_ms: spec.ttft_ms ?? (provider === 'local' ? 210 : 160),
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    tokens_per_sec: spec.tokens_per_sec ?? (provider === 'local' ? 42.5 : 55.1),
    cost_usd: spec.cost_usd ?? costUsd,
    finish_reason: spec.finish_reason ?? 'stop',
    truncated: (spec.finish_reason ?? 'stop') === 'length',
    error: spec.error ?? null,
    error_message: spec.error_message ?? spec.error ?? null,
    token_source: spec.token_source ?? 'native',
    transport_ok: spec.transport_ok ?? true,
    final_event: spec.final_event ?? true,
    http_status: spec.http_status ?? 200,
    content,
    structured_mode: provider === 'local' ? 'json_schema' : 'json_object',
    format_fallback: Boolean(spec.format_fallback),
    native_metrics: provider === 'local'
      ? { eval_count: completionTokens, prompt_eval_count: promptTokens }
      : null,
    prompt_estimated_tokens: estimateTokens(ctx.messages.map((m) => m.content).join('\n')),
    response_bytes: utf8Bytes(content),
    egress_bytes: provider === 'cloud' ? utf8Bytes(JSON.stringify(ctx.messages)) : null,
    ingress_bytes: provider === 'cloud' ? utf8Bytes(content) + 200 : null,
  };
}

async function invoke(handler, provider, ctx) {
  const request = fallbackRequest(ctx.config, ctx.meta?.request_id);
  const spec = handler
    ? await handler({ ...ctx, request })
    : { content: JSON.stringify(validAnswerFor(request)) };
  let attempt;
  if (spec === undefined || spec === null) {
    attempt = makeAttempt(provider, ctx, { content: JSON.stringify(validAnswerFor(request)) });
  } else if (typeof spec === 'string') {
    attempt = makeAttempt(provider, ctx, { content: spec });
  } else if (typeof spec.content !== 'string') {
    const content = JSON.stringify(spec.answerPayload ?? validAnswerFor(request));
    attempt = makeAttempt(provider, ctx, { ...spec, content });
  } else {
    attempt = makeAttempt(provider, ctx, spec);
  }
  // Simulate token streaming so SSE/chat tests see delta events.
  if (attempt.content && !attempt.error && typeof ctx.onDelta === 'function') {
    ctx.onDelta(attempt.content);
  }
  return attempt;
}

export function createFakeProviders({
  config,
  localHandler = null,
  cloudHandler = null,
  cloudAvailable = true,
  cloudReason = 'no_api_key',
  envOffline = false,
  localHealth = null,
} = {}) {
  const calls = { local: [], cloud: [] };
  const local = {
    name: 'local',
    model: 'qwen3.5:4b',
    expectedDigest: config.routing.providers.local.expected_digest,
    baseUrl: 'http://127.0.0.1:11434',
    available: true,
    async health() {
      return localHealth ?? {
        reachable: true,
        model: 'qwen3.5:4b',
        model_present: true,
        digest: config.routing.providers.local.expected_digest,
        expected_digest: config.routing.providers.local.expected_digest,
        model_count: 1,
      };
    },
    async call(ctx) {
      calls.local.push(ctx);
      const full = { ...ctx, config };
      return invoke(localHandler, 'local', full);
    },
  };
  const cloud = {
    name: 'cloud',
    model: 'deepseek-chat',
    expectedReturnedModel: 'deepseek-flash',
    available: cloudAvailable && !envOffline,
    unavailable_reason: envOffline ? 'offline_env' : cloudAvailable ? null : cloudReason,
    unavailable_message: envOffline
      ? 'offline mode: cloud transport is hard-closed'
      : cloudAvailable
        ? null
        : 'the cloud API key is not set in the gateway environment; cloud is disabled',
    rates: { input_usd_per_1m: CLOUD_RATES.input, output_usd_per_1m: CLOUD_RATES.output },
    async call(ctx) {
      if (envOffline) {
        const error = new Error('offline mode: cloud transport is hard-closed');
        error.code = 'cloud_unavailable';
        throw error;
      }
      calls.cloud.push(ctx);
      const full = { ...ctx, config };
      return invoke(cloudHandler, 'cloud', full);
    },
  };
  return {
    local,
    cloud,
    envOffline,
    cloudConfigured: cloudAvailable && !envOffline,
    cloudConstructed: false,
    calls,
  };
}
