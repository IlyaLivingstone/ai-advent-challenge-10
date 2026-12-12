/**
 * The routing rule lives here, in code (contract §5). The prompt never knows
 * about modes, thresholds, providers or fallback.
 *
 * Order of precedence:
 *   privacy > cloud-only mode > offline/hybrid/local-only local path.
 *
 * Hard invariants:
 *   - at most one local call and at most one cloud call; no retries;
 *   - a private request never reaches the cloud, in any mode;
 *   - offline mode performs zero cloud attempts and zero cloud egress;
 *   - every fallback is visible in route/reason/attempts and is never relabelled.
 */
import { detectPrivacy, compilePrivacyRules } from './privacy.js';
import { buildPrompt } from './prompt.js';
import { createValidator } from './validator.js';
import {
  codePoints,
  estimateTokens,
  round,
  sanitizeErrorMessage,
  sha256,
  truncateContextForLocal,
  utf8Bytes,
} from './text.js';

export const MODES = Object.freeze(['local-only', 'cloud-only', 'hybrid', 'offline']);

export class RoutingError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = 'RoutingError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const CHAT_METADATA = Object.freeze({
  min_answer_chars: 1,
  target_answer_chars: 240,
  required_terms: [],
  requires_live_data: false,
  category: 'chat',
});

const ERROR_HTTP_STATUS = Object.freeze({
  cloud_unavailable: 503,
  cloud_privacy_forbidden: 403,
  privacy_local_failed: 502,
  cloud_invalid: 502,
  cloud_error: 503,
  local_invalid_transport: 502,
  local_invalid_finish: 502,
  local_invalid_output_truncated: 502,
  local_invalid_prompt_truncated: 502,
  local_invalid_schema: 502,
  local_invalid_empty: 502,
  local_invalid_degenerate: 502,
  local_invalid_uncertain: 502,
  local_invalid_requires_live_data: 502,
  cloud_fallback_failed_local_degraded: 502,
  cancelled: 499,
});

function publicValidation(validation) {
  if (!validation) return null;
  const quality = validation.quality
    ? {
      completeness: round(validation.quality.completeness, 6),
      certainty: round(validation.quality.certainty, 6),
      term_coverage: round(validation.quality.term_coverage, 6),
      form: round(validation.quality.form, 6),
      score: round(validation.quality.score, 6),
    }
    : null;
  return {
    provider: validation.provider,
    valid: validation.valid,
    failure: validation.failure,
    quality,
    threshold: validation.threshold,
    truncated: validation.truncated,
    prompt_truncated: validation.prompt_truncated,
    prompt_truncation_check: validation.prompt_truncation_check ?? null,
    finish_reason: validation.finish_reason ?? null,
    token_source: validation.token_source ?? null,
    unwrapped_answer: Boolean(validation.normalized?.unwrapped_answer),
    extra_fields: validation.normalized?.extra_fields ?? [],
  };
}

function publicAttempt(entry) {
  const { attempt, validation } = entry;
  return {
    provider: attempt.provider,
    model: attempt.model,
    requested_model: attempt.requested_model ?? null,
    latency_ms: attempt.latency_ms,
    ttft_ms: attempt.ttft_ms,
    prompt_tokens: attempt.prompt_tokens,
    completion_tokens: attempt.completion_tokens,
    tokens_per_sec: attempt.tokens_per_sec,
    cost_usd: attempt.cost_usd,
    finish_reason: attempt.finish_reason,
    truncated: attempt.truncated,
    error: attempt.error,
    error_message: attempt.error_message ?? null,
    token_source: attempt.token_source,
    native_metrics: attempt.native_metrics ?? null,
    structured_mode: attempt.structured_mode ?? null,
    format_fallback: Boolean(attempt.format_fallback),
    http_status: attempt.http_status ?? null,
    final_event: Boolean(attempt.final_event),
    transport_ok: Boolean(attempt.transport_ok),
    egress_bytes: attempt.egress_bytes ?? null,
    ingress_bytes: attempt.ingress_bytes ?? null,
    prompt_estimated_tokens: attempt.prompt_estimated_tokens ?? null,
    validation: publicValidation(validation),
  };
}

function summarizeForEvent(validation) {
  if (!validation) return null;
  return {
    provider: validation.provider,
    valid: validation.valid,
    failure: validation.failure,
    score: validation.quality ? round(validation.quality.score, 4) : null,
    threshold: validation.threshold,
  };
}

export function createRouter({ config, providers, clock = () => new Date() }) {
  const routing = config.routing.routing;
  const validator = createValidator(config);
  const rules = compilePrivacyRules(config.routing);
  const defaultThreshold = config.routing.validator.default_threshold;
  const promptTokenLimit = validator.promptTokenLimit;
  const truncation = config.routing.providers.local.context_overflow_policy.truncation;
  const offlineEnv = providers.envOffline;
  let chatCounter = 0;

  function nextChatId() {
    chatCounter += 1;
    return `chat-${Date.now().toString(36)}-${chatCounter}`;
  }

  function requestMetadata(request) {
    const supplied = request.metadata ?? {};
    return {
      ...CHAT_METADATA,
      id: request.id ?? null,
      ...supplied,
      required_terms: Array.isArray(supplied.required_terms) ? supplied.required_terms : [],
      requires_live_data: supplied.requires_live_data === true,
    };
  }

  function finalize({
    id,
    mode,
    offline,
    privacy,
    threshold,
    route,
    reason,
    attempts,
    localValidation = null,
    selectedValidation = null,
    context,
    contextInfo,
    originalPrompt,
    error = null,
    fallback = false,
    privacyBlocked = false,
    cancelled = false,
    httpStatus = 200,
    category,
    promptEstimateTokens,
  }) {
    const selected = selectedValidation;
    const selectedAttemptEntry = selected
      ? [...attempts].reverse().find((entry) => entry.validation === selected) ?? null
      : null;
    const selectedAttempt = selectedAttemptEntry?.attempt ?? null;
    const normalized = selected?.normalized ?? null;
    const answer = normalized?.answer ?? null;
    const cloudEntry = attempts.find((entry) => entry.attempt.provider === 'cloud') ?? null;
    const cloudEgressBytes = attempts
      .filter((entry) => entry.attempt.provider === 'cloud')
      .reduce((sum, entry) => sum + (entry.attempt.egress_bytes ?? 0), 0);
    const cloudIngressBytes = attempts
      .filter((entry) => entry.attempt.provider === 'cloud')
      .reduce((sum, entry) => sum + (entry.attempt.ingress_bytes ?? 0), 0);
    const cloudCost = attempts
      .filter((entry) => entry.attempt.provider === 'cloud')
      .reduce((sum, entry) => sum + (entry.attempt.cost_usd ?? 0), 0);
    const answerText = answer ?? '';
    const deviceRetainedBytes =
      route === 'local' && answerText.length > 0
        ? utf8Bytes(originalPrompt.composed) + utf8Bytes(answerText)
        : 0;
    const answerSha256 = answerText.length > 0 ? sha256(answerText) : null;
    const contextSha256 =
      contextInfo?.context_sha256
      ?? (context ? sha256(context) : null);
    const validatorTop = localValidation ?? selected ?? null;
    const degraded =
      !error
      && route === 'local'
      && (!localValidation?.valid || Boolean(contextInfo?.context_truncated_for_local));
    const cloudAttempted = Boolean(cloudEntry);
    const publicAttempts = attempts.map(publicAttempt);
    const metrics = {
      cloud_egress_bytes: cloudEgressBytes,
      cloud_ingress_bytes: cloudIngressBytes,
      device_retained_bytes: deviceRetainedBytes,
      cloud_cost_usd: cloudCost,
      total_cost_usd: cloudCost,
      answer_sha256: answerSha256,
      answer_chars: answerText.length > 0 ? codePoints(answerText) : 0,
    };
    const errorBlock = error
      ? {
        code: error.code,
        message: sanitizeErrorMessage(error.message),
        http_status: error.httpStatus ?? ERROR_HTTP_STATUS[error.code] ?? 500,
      }
      : null;

    const record = {
      id,
      category: category ?? null,
      mode,
      route,
      reason,
      degraded,
      privacy,
      validator: publicValidation(validatorTop),
      validator_source: validatorTop?.provider ?? null,
      attempts: publicAttempts,
      metrics,
      cloud_egress_bytes: cloudEgressBytes,
      cloud_ingress_bytes: cloudIngressBytes,
      device_retained_bytes: deviceRetainedBytes,
      cloud_cost_usd: cloudCost,
      total_cost_usd: cloudCost,
      answer_sha256: answerSha256,
      answer_chars: answerText.length > 0 ? codePoints(answerText) : 0,
      context_truncated_for_local: Boolean(contextInfo?.context_truncated_for_local),
      context_sha256: contextSha256,
      context_original_chars: contextInfo?.context_original_chars ?? null,
      context_kept_chars: contextInfo?.context_kept_chars ?? null,
      finish_reason_source:
        selectedAttempt?.provider === 'local'
          ? 'done_reason'
          : selectedAttempt?.provider === 'cloud'
            ? 'finish_reason'
            : null,
      prompt_estimate_tokens: promptEstimateTokens,
      threshold,
      fallback,
      privacy_blocks: privacyBlocked ? 1 : 0,
      local_attempts: attempts.filter((entry) => entry.attempt.provider === 'local').length,
      cloud_attempts: attempts.filter((entry) => entry.attempt.provider === 'cloud').length,
      cloud_attempted: cloudAttempted,
      cancelled,
      error: errorBlock,
      finished_at: clock().toISOString(),
    };

    const envelope = {
      id,
      mode,
      route,
      reason,
      degraded,
      privacy,
      validator: record.validator,
      validator_source: record.validator_source,
      attempts: publicAttempts,
      metrics,
      answer: answer ?? null,
      kind: normalized?.kind ?? null,
      confidence: normalized?.confidence ?? null,
      uncertain: normalized?.uncertain ?? null,
      context_truncated_for_local: record.context_truncated_for_local,
      context_sha256: contextSha256,
      offline,
      threshold,
      fallback,
      error: errorBlock,
      cancelled,
      finished_at: record.finished_at,
    };

    return {
      envelope,
      record,
      httpStatus: errorBlock?.http_status ?? httpStatus,
      cancelled,
    };
  }

  function cancelledResult(partial) {
    return finalize({
      ...partial,
      route: 'none',
      reason: 'cancelled',
      selectedValidation: null,
      error: { code: 'cancelled', message: 'request cancelled', httpStatus: 499 },
      cancelled: true,
    });
  }

  /**
   * @param {object} request {id?, mode, question, context?, history?, private?, metadata?}
   * @param {{signal?: AbortSignal, onEvent?: Function, threshold?: number}} options
   */
  async function route(request, options = {}) {
    const onEvent = options.onEvent ?? (() => {});
    const signal = options.signal;
    const threshold = options.threshold ?? defaultThreshold;
    const mode = request.mode ?? routing.chat_default_mode;
    if (!MODES.includes(mode)) {
      throw new RoutingError('invalid_request', `mode must be one of ${MODES.join(', ')}`, 400);
    }
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new RoutingError('invalid_request', 'threshold must be a number in [0,1]', 400);
    }
    const question = String(request.question ?? '');
    if (question.trim().length === 0) {
      throw new RoutingError('invalid_request', 'question text is required', 400);
    }
    const context = request.context === null || request.context === undefined
      ? null
      : String(request.context);
    const history = Array.isArray(request.history) ? request.history.slice(-8) : [];
    const metadata = requestMetadata(request);
    const id = request.id ?? nextChatId();
    const emit = (event, data) => {
      try {
        onEvent(event, data);
      } catch {
        // A closed SSE connection must not break routing.
      }
    };

    const originalPrompt = buildPrompt({ config, question, context, history });
    const privacy = detectPrivacy(originalPrompt.composed, {
      // Only the user toggle/field is an explicit flag. `metadata.private`
      // (the frozen dataset flag) is not a second toggle: the detector must be
      // able to prove q06-q09 private on its own.
      explicitFlag: request.private === true,
      rules,
    });
    const offline = mode === 'offline' || offlineEnv;
    const overflow = estimateTokens(originalPrompt.composed) > promptTokenLimit;
    // Privacy-block counter: a private request in a mode whose policy includes
    // the cloud (cloud-only or hybrid) is counted once, because the privacy
    // boundary denied that mode its cloud path (cloud_attempts stays 0).
    const privacyBlocked =
      privacy.private && (mode === 'cloud-only' || mode === 'hybrid');

    emit('routing', {
      id,
      mode,
      offline,
      private: privacy.private,
      privacy_source: privacy.source,
      privacy_rules: privacy.rules,
      overflow,
      threshold,
      prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
    });

    if (signal?.aborted) {
      return cancelledResult({
        id,
        mode,
        offline,
        privacy,
        threshold,
        attempts: [],
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
      });
    }

    const cloudUnavailable = () => {
      const reason = providers.cloud.available ? null : providers.cloud.unavailable_reason ?? 'cloud_unavailable';
      return {
        code: 'cloud_unavailable',
        message: providers.cloud.unavailable_message ?? `cloud is unavailable (${reason})`,
        reason,
      };
    };

    // ---- Local-only path: private, offline (non cloud-only), or local-only. ----
    if (privacy.private || (offline && mode !== 'cloud-only') || mode === 'local-only') {
      let usedPrompt = originalPrompt;
      let contextInfo = {};
      if (overflow && context !== null) {
        const truncated = truncateContextForLocal(context, truncation);
        if (truncated.truncated) {
          usedPrompt = buildPrompt({ config, question, context: truncated.text, history });
          contextInfo = {
            context_truncated_for_local: true,
            context_original_chars: truncated.originalChars,
            context_kept_chars: truncated.keptChars,
            context_sha256: metadata.context_sha256 ?? sha256(context),
          };
        }
      }
      const usedEstimate = estimateTokens(usedPrompt.composed);
      emit('local-start', {
        id,
        prompt_estimate_tokens: usedEstimate,
        context_truncated_for_local: Boolean(contextInfo.context_truncated_for_local),
      });
      const attempt = await providers.local.call({
        messages: usedPrompt.messages,
        signal,
        onDelta: (text) => emit('delta', { provider: 'local', text }),
        meta: {
          request_id: id,
          mode,
          phase: 'local',
          prompt_estimate_tokens: usedEstimate,
          context_truncated_for_local: Boolean(contextInfo.context_truncated_for_local),
        },
      });
      const validation = validator.validate({
        request: metadata,
        attempt,
        provider: 'local',
        threshold,
      });
      emit('local-validation', {
        id,
        validation: summarizeForEvent(validation),
        latency_ms: attempt.latency_ms,
        prompt_tokens: attempt.prompt_tokens,
        completion_tokens: attempt.completion_tokens,
      });
      const entries = [{ attempt, validation }];
      if (signal?.aborted || attempt.error === 'cancelled') {
        return cancelledResult({
          id,
          mode,
          offline,
          privacy,
          threshold,
          attempts: entries,
          localValidation: validation,
          context,
          contextInfo,
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
        });
      }
      if (!validation.normalized) {
        const code = privacy.private
          ? 'privacy_local_failed'
          : validation.failure?.code ?? 'local_invalid_transport';
        emit('error', { id, code, failure: validation.failure });
        return finalize({
          id,
          mode,
          offline,
          privacy,
          threshold,
          route: 'none',
          reason: code,
          attempts: entries,
          localValidation: validation,
          context,
          contextInfo,
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
          privacyBlocked,
          error: {
            code,
            message: `local answer is unusable: ${validation.failure?.detail ?? 'no normalized answer'}`,
          },
        });
      }
      const result = finalize({
        id,
        mode,
        offline,
        privacy,
        threshold,
        route: 'local',
        reason: privacy.private
          ? 'privacy_local_only'
          : offline
            ? 'mode_offline'
            : 'mode_local_only',
        attempts: entries,
        localValidation: validation,
        selectedValidation: validation,
        context,
        contextInfo,
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
        privacyBlocked,
      });
      emit('final', result.envelope);
      return result;
    }

    // ---- Cloud-only path (non-private). ----
    if (mode === 'cloud-only') {
      if (offline || !providers.cloud.available) {
        const unavailable = cloudUnavailable();
        const code = 'cloud_unavailable';
        const message = offline
          ? 'offline mode: cloud transport is hard-closed; cloud-only is unavailable'
          : unavailable.message;
        emit('error', { id, code, message });
        return finalize({
          id,
          mode,
          offline,
          privacy,
          threshold,
          route: 'none',
          reason: code,
          attempts: [],
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
          error: { code, message },
        });
      }
      emit('cloud-start', {
        id,
        model: providers.cloud.model,
        prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
      });
      const attempt = await providers.cloud.call({
        messages: originalPrompt.messages,
        signal,
        onDelta: (text) => emit('delta', { provider: 'cloud', text }),
        meta: {
          request_id: id,
          mode,
          phase: 'cloud',
          prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
        },
      });
      const validation = validator.validate({ request: metadata, attempt, provider: 'cloud' });
      emit('cloud-validation', {
        id,
        validation: summarizeForEvent(validation),
        latency_ms: attempt.latency_ms,
        prompt_tokens: attempt.prompt_tokens,
        completion_tokens: attempt.completion_tokens,
      });
      const entries = [{ attempt, validation }];
      if (signal?.aborted || attempt.error === 'cancelled') {
        return cancelledResult({
          id,
          mode,
          offline,
          privacy,
          threshold,
          attempts: entries,
          selectedValidation: null,
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
        });
      }
      if (!validation.valid || !validation.normalized) {
        const code = attempt.error || attempt.transport_ok === false ? 'cloud_error' : 'cloud_invalid';
        emit('error', { id, code, failure: validation.failure });
        return finalize({
          id,
          mode,
          offline,
          privacy,
          threshold,
          route: 'none',
          reason: code,
          attempts: entries,
          selectedValidation: null,
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
          error: {
            code,
            message: `cloud answer is unusable: ${validation.failure?.detail ?? 'no normalized answer'}`,
          },
        });
      }
      const result = finalize({
        id,
        mode,
        offline,
        privacy,
        threshold,
        route: 'cloud',
        reason: 'cloud_ok',
        attempts: entries,
        selectedValidation: validation,
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
      });
      emit('final', result.envelope);
      return result;
    }

    // ---- Hybrid path (non-private, cloud enabled or unavailable). ----
    const entries = [];
    let localValidation = null;
    let localFailureCode = null;
    if (overflow) {
      localValidation = validator.preflightValidation('local');
      localFailureCode = localValidation.failure.code;
    } else {
      emit('local-start', {
        id,
        prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
        context_truncated_for_local: false,
      });
      const localAttempt = await providers.local.call({
        messages: originalPrompt.messages,
        signal,
        onDelta: (text) => emit('delta', { provider: 'local', text }),
        meta: {
          request_id: id,
          mode,
          phase: 'local',
          prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
        },
      });
      localValidation = validator.validate({
        request: metadata,
        attempt: localAttempt,
        provider: 'local',
        threshold,
      });
      emit('local-validation', {
        id,
        validation: summarizeForEvent(localValidation),
        latency_ms: localAttempt.latency_ms,
        prompt_tokens: localAttempt.prompt_tokens,
        completion_tokens: localAttempt.completion_tokens,
      });
      entries.push({ attempt: localAttempt, validation: localValidation });
      if (signal?.aborted || localAttempt.error === 'cancelled') {
        return cancelledResult({
          id,
          mode,
          offline,
          privacy,
          threshold,
          attempts: entries,
          localValidation,
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
        });
      }
      if (localValidation.valid) {
        const result = finalize({
          id,
          mode,
          offline,
          privacy,
          threshold,
          route: 'local',
          reason: 'local_ok',
          attempts: entries,
          localValidation,
          selectedValidation: localValidation,
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
        });
        emit('final', result.envelope);
        return result;
      }
      localFailureCode = localValidation.failure?.code ?? 'local_invalid_transport';
    }

    if (!providers.cloud.available) {
      const unavailable = cloudUnavailable();
      const localAnswer = localValidation?.normalized;
      if (localAnswer) {
        const result = finalize({
          id,
          mode,
          offline,
          privacy,
          threshold,
          route: 'local',
          reason: 'cloud_unavailable',
          attempts: entries,
          localValidation,
          selectedValidation: localValidation,
          context,
          contextInfo: {},
          originalPrompt,
          category: metadata.category,
          promptEstimateTokens: estimateTokens(originalPrompt.composed),
          fallback: false,
        });
        emit('final', result.envelope);
        return result;
      }
      emit('error', { id, code: 'cloud_unavailable', message: unavailable.message });
      return finalize({
        id,
        mode,
        offline,
        privacy,
        threshold,
        route: 'none',
        reason: 'cloud_unavailable',
        attempts: entries,
        localValidation,
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
        error: { code: 'cloud_unavailable', message: unavailable.message },
      });
    }

    emit('cloud-start', {
      id,
      model: providers.cloud.model,
      local_failure: localFailureCode,
      prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
    });
    const cloudAttempt = await providers.cloud.call({
      messages: originalPrompt.messages,
      signal,
      onDelta: (text) => emit('delta', { provider: 'cloud', text }),
      meta: {
        request_id: id,
        mode,
        phase: 'cloud',
        prompt_estimate_tokens: estimateTokens(originalPrompt.composed),
      },
    });
    const cloudValidation = validator.validate({ request: metadata, attempt: cloudAttempt, provider: 'cloud' });
    entries.push({ attempt: cloudAttempt, validation: cloudValidation });
    emit('cloud-validation', {
      id,
      validation: summarizeForEvent(cloudValidation),
      latency_ms: cloudAttempt.latency_ms,
      prompt_tokens: cloudAttempt.prompt_tokens,
      completion_tokens: cloudAttempt.completion_tokens,
    });
    if (signal?.aborted || cloudAttempt.error === 'cancelled') {
      return cancelledResult({
        id,
        mode,
        offline,
        privacy,
        threshold,
        attempts: entries,
        localValidation,
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
      });
    }
    if (cloudValidation.valid && cloudValidation.normalized) {
      const result = finalize({
        id,
        mode,
        offline,
        privacy,
        threshold,
        route: 'cloud',
        reason: 'cloud_fallback_success',
        attempts: entries,
        localValidation,
        selectedValidation: cloudValidation,
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
        fallback: true,
      });
      emit('final', result.envelope);
      return result;
    }

    // Cloud failed after a local failure: return the best local answer, degraded.
    if (localValidation?.normalized) {
      const result = finalize({
        id,
        mode,
        offline,
        privacy,
        threshold,
        route: 'local',
        reason: 'cloud_fallback_failed_local_degraded',
        attempts: entries,
        localValidation,
        selectedValidation: localValidation,
        context,
        contextInfo: {},
        originalPrompt,
        category: metadata.category,
        promptEstimateTokens: estimateTokens(originalPrompt.composed),
        fallback: true,
      });
      emit('final', result.envelope);
      return result;
    }
    const errorCode = cloudAttempt.error ? 'cloud_error' : 'cloud_fallback_failed_local_degraded';
    emit('error', { id, code: errorCode, message: 'local failed and cloud did not return a usable answer' });
    return finalize({
      id,
      mode,
      offline,
      privacy,
      threshold,
      route: 'none',
      reason: errorCode,
      attempts: entries,
      localValidation,
      context,
      contextInfo: {},
      originalPrompt,
      category: metadata.category,
      promptEstimateTokens: estimateTokens(originalPrompt.composed),
      fallback: true,
      error: {
        code: errorCode,
        message: 'local failed and cloud did not return a usable answer',
      },
    });
  }

  return {
    route,
    validator,
    defaultThreshold,
    config,
    providers,
    MODES,
  };
}

export { publicValidation, CHAT_METADATA };
