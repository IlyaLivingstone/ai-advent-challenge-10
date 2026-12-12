/**
 * Deterministic response validator (contract §4).
 *
 * The same hard gates are applied to local and cloud responses. Failure codes
 * are prefixed with the provider (`local_invalid_*` / `cloud_invalid_*`); the
 * routing reason codes stay exactly those frozen in routing.json.
 */
import {
  clamp,
  codePoints,
  degenerateStats,
  hasLetterOrDigit,
  hasUncertaintyMarker,
  normalizeResponseText,
  termCoverage,
} from './text.js';

const FALLBACK_KIND_ENUM = Object.freeze([
  'general',
  'math',
  'code',
  'summary',
  'extraction',
  'analysis',
  'draft',
]);

export function createValidator(config, options = {}) {
  const routing = config.routing;
  const validatorConfig = routing.validator;
  const local = routing.providers.local;
  const cloud = routing.providers.cloud;
  const promptTokenLimit = local.num_ctx - local.num_predict - 128;
  const promptTruncationRatio = 0.98;
  const maxOutputTokens = local.num_predict;
  const weights = validatorConfig.quality_score.weights;
  const defaultThreshold = validatorConfig.default_threshold;
  // `length` means the stream finished but the output was cut; gate 3 owns that
  // failure and must report local_invalid_output_truncated (frozen fixture §4.3).
  const allowedFinish = {
    local: new Set(['stop', 'end_turn', 'length']),
    cloud: new Set(['stop', 'length']),
  };
  const kindEnum = new Set(
    routing.response_schema?.properties?.kind?.enum ?? FALLBACK_KIND_ENUM,
  );

  function failureCode(provider, gate) {
    return `${provider}_invalid_${gate}`;
  }

  function failure(provider, gate, detail, extra = {}) {
    return {
      valid: false,
      failure: { gate, code: failureCode(provider, gate), detail },
      quality: null,
      normalized: null,
      truncated: false,
      prompt_truncated: null,
      finish_reason: null,
      threshold: extra.threshold ?? defaultThreshold,
      ...extra,
    };
  }

  function qualityScore(request, parsed) {
    const answer = String(parsed.answer).trim();
    const target = Math.max(1, Number(request.target_answer_chars) || 1);
    const completeness = Math.min(1, codePoints(answer) / target);
    const certainty = parsed.uncertain ? 0 : clamp((parsed.confidence - 0.4) / 0.6, 0, 1);
    const coverage = termCoverage(answer, request.required_terms ?? []);
    const answerChars = codePoints(answer);
    let form;
    if (answerChars < 80 || /[.!?…]$/u.test(answer)) form = 1;
    else if (/[.!?…]/u.test(answer)) form = 0.5;
    else form = 0;
    const score =
      weights.completeness * completeness
      + weights.certainty * certainty
      + weights.term_coverage * coverage.coverage
      + weights.form * form;
    return {
      completeness,
      certainty,
      term_coverage: coverage.coverage,
      form,
      score,
      matched_terms: coverage.matched,
      missing_terms: coverage.missing,
      answer_chars: answerChars,
    };
  }

  /**
   * @param {{request: object, attempt: object, provider?: 'local'|'cloud', threshold?: number}} input
   */
  /**
   * The threshold is a local-acceptance rule (contract §4.2). Cloud validity is
   * gates-only: the cloud answer is not re-thresholded, its quality score is
   * still reported. Callers may pass an explicit threshold for local runs.
   */
  function validate({ request, attempt, provider = 'local', threshold }) {
    const appliedThreshold = threshold ?? (provider === 'cloud' ? 0 : defaultThreshold);
    const finishAllowed = allowedFinish[provider];
    const base = {
      provider,
      threshold: appliedThreshold,
      token_source: attempt?.token_source ?? null,
    };

    // Gate 1: transport.
    const httpOk = Number.isInteger(attempt?.http_status)
      ? attempt.http_status >= 200 && attempt.http_status < 300
      : attempt?.transport_ok !== false;
    if (attempt?.error || attempt?.transport_ok === false || !httpOk) {
      return failure(provider, 'transport', attempt?.error ?? `http_${attempt?.http_status ?? 'unknown'}`, {
        ...base,
        finish_reason: attempt?.finish_reason ?? null,
        error: attempt?.error ?? null,
      });
    }

    const finishReason = attempt?.finish_reason ?? null;
    const truncated = finishReason === 'length';

    // Gate 2: finished.
    if (!attempt?.final_event || !finishReason || !finishAllowed.has(finishReason)) {
      return failure(provider, 'finish', `finish_reason=${finishReason ?? 'null'}`, {
        ...base,
        finish_reason: finishReason,
        truncated,
      });
    }

    // Gate 3: output truncated.
    const completionTokens = Number.isFinite(attempt?.completion_tokens)
      ? attempt.completion_tokens
      : null;
    if (truncated || (completionTokens !== null && completionTokens >= maxOutputTokens)) {
      return failure(
        provider,
        'output_truncated',
        `finish_reason=${finishReason}, completion_tokens=${completionTokens ?? 'null'}`,
        { ...base, finish_reason: finishReason, truncated: true },
      );
    }

    // Gate 4: prompt truncated.
    const promptTokens = Number.isFinite(attempt?.prompt_tokens) ? attempt.prompt_tokens : null;
    let promptTruncated = null;
    let promptCheck = 'checked';
    if (provider === 'local') {
      if (promptTokens !== null && promptTokens >= promptTruncationRatio * local.num_ctx) {
        return failure(
          provider,
          'prompt_truncated',
          `prompt_eval_count=${promptTokens} >= ${promptTruncationRatio} * ${local.num_ctx}`,
          { ...base, finish_reason: finishReason, prompt_truncated: true },
        );
      }
      if (promptTokens === null) promptCheck = 'prompt_tokens_unavailable';
      promptTruncated = false;
    } else {
      if (promptTokens !== null && promptTokens > cloud.context_window_tokens) {
        return failure(
          provider,
          'prompt_truncated',
          `prompt_tokens=${promptTokens} > ${cloud.context_window_tokens}`,
          { ...base, finish_reason: finishReason, prompt_truncated: true },
        );
      }
      if (promptTokens === null) promptCheck = 'prompt_tokens_unavailable';
      promptTruncated = false;
    }

    // Gate 5: schema.
    const normalization = normalizeResponseText(attempt?.content);
    const parsed = normalization.parsed;
    const schemaFailure = checkSchema(parsed, normalization);
    if (schemaFailure) {
      return failure(provider, 'schema', schemaFailure, {
        ...base,
        finish_reason: finishReason,
        prompt_truncated: promptTruncated,
        prompt_truncation_check: promptCheck,
        truncated,
      });
    }

    const quality = qualityScore(request, parsed);
    const normalized = {
      answer: String(parsed.answer),
      confidence: parsed.confidence,
      uncertain: parsed.uncertain,
      kind: parsed.kind,
      extra_fields: normalization.extraFields,
      unwrapped_answer: normalization.unwrappedAnswer,
    };
    const common = {
      ...base,
      quality,
      normalized,
      finish_reason: finishReason,
      prompt_truncated: promptTruncated,
      prompt_truncation_check: promptCheck,
      truncated,
    };

    // Gate 6: empty.
    const trimmed = normalized.answer.trim();
    const minChars = Number.isFinite(request.min_answer_chars) ? request.min_answer_chars : 1;
    if (codePoints(trimmed) < minChars || !hasLetterOrDigit(trimmed)) {
      return failure(
        provider,
        'empty',
        `answer_chars=${codePoints(trimmed)} < ${minChars} or no letter/digit`,
        common,
      );
    }

    // Gate 7: degenerate.
    const stats = degenerateStats(trimmed);
    if (stats.uniqueRatio < 0.25 || stats.maxRepeated5Gram > 2) {
      return failure(
        provider,
        'degenerate',
        `unique_ratio=${stats.uniqueRatio.toFixed(3)}, max_repeated_5gram=${stats.maxRepeated5Gram}`,
        { ...common, degenerate: stats },
      );
    }

    // Gate 8: uncertain.
    if (normalized.uncertain !== false || normalized.confidence < 0.4) {
      return failure(
        provider,
        'uncertain',
        `uncertain=${normalized.uncertain}, confidence=${normalized.confidence}`,
        common,
      );
    }
    if (hasUncertaintyMarker(normalized.answer)) {
      return failure(provider, 'uncertain', 'uncertainty marker in answer', common);
    }

    // Gate 9: requires live data. This is a local limitation: the cloud
    // fallback exists precisely because the local provider has no live-data tool.
    if (provider === 'local' && request.requires_live_data === true) {
      return failure(provider, 'requires_live_data', 'request requires live data', common);
    }

    const valid = quality.score >= appliedThreshold;
    const thresholdCode = provider === 'cloud' ? 'cloud_below_threshold' : 'local_below_threshold';
    return {
      ...common,
      valid,
      failure: valid
        ? null
        : {
          gate: 'threshold',
          code: thresholdCode,
          detail: `score ${quality.score.toFixed(4)} < threshold ${appliedThreshold}`,
        },
    };
  }

  function checkSchema(parsed, normalization) {
    if (normalization.parseError) return normalization.parseError;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return 'response is not a JSON object';
    }
    if (!Object.hasOwn(parsed, 'answer') || typeof parsed.answer !== 'string') {
      return 'answer missing or not a string';
    }
    const answerChars = codePoints(parsed.answer);
    if (answerChars < 1 || answerChars > 12000) return `answer length ${answerChars} outside 1..12000`;
    if (typeof parsed.confidence !== 'number' || !Number.isFinite(parsed.confidence)) {
      return 'confidence missing or not a number';
    }
    if (parsed.confidence < 0 || parsed.confidence > 1) return 'confidence outside 0..1';
    if (typeof parsed.uncertain !== 'boolean') return 'uncertain missing or not a boolean';
    if (typeof parsed.kind !== 'string' || !kindEnum.has(parsed.kind)) {
      return `kind not in enum: ${String(parsed.kind)}`;
    }
    return null;
  }

  function preflightValidation(provider = 'local') {
    return {
      provider,
      valid: false,
      failure: {
        gate: 'preflight_context_overflow',
        code: failureCode(provider, 'preflight_context_overflow'),
        detail: `estimated prompt tokens > ${promptTokenLimit}`,
      },
      quality: null,
      normalized: null,
      truncated: false,
      prompt_truncated: null,
      finish_reason: null,
      threshold: defaultThreshold,
    };
  }

  return {
    validate,
    preflightValidation,
    promptTokenLimit,
    maxOutputTokens,
    defaultThreshold,
    allowedFinish,
  };
}

export { FALLBACK_KIND_ENUM };
