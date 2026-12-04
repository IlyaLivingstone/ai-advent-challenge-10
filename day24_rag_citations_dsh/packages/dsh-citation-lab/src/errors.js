import { normalizeLlmDiagnostic } from './llm-diagnostics.js';
import { normalizeStructuredDiagnostic } from './structured-diagnostics.js';

function normalizeAnyDiagnostic(diagnostic) {
  if (!diagnostic || typeof diagnostic !== 'object') return null;
  if (Object.hasOwn(diagnostic, 'stage')
      || Object.hasOwn(diagnostic, 'shape')
      || Object.hasOwn(diagnostic, 'field')) {
    return normalizeStructuredDiagnostic(diagnostic);
  }
  return normalizeLlmDiagnostic(diagnostic);
}

/**
 * One error type for every Host API failure: HTTP status, closed-list code,
 * and a human-readable message that never contains corpus text, prompts,
 * generated answers, or quotes.
 */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Configuration validation failure (HTTP 400). */
export class ConfigError extends ApiError {
  constructor(code, message) {
    super(400, code, message);
    this.name = 'ConfigError';
  }
}

/** Control or trap dataset is missing/unreadable (HTTP 503). */
export class QuestionsError extends ApiError {
  constructor(message) {
    super(503, 'questions_unavailable', message);
    this.name = 'QuestionsError';
  }
}

/** Trap dataset violates the fixed 5-question contract (HTTP 400). */
export class TrapSetError extends ApiError {
  constructor(code, message) {
    super(400, code ?? 'trap_set_invalid', message);
    this.name = 'TrapSetError';
  }
}

/** Strict structured-answer schema violation (internal, not HTTP by itself). */
export class SchemaError extends Error {
  constructor(message, diagnostic = null) {
    super(message);
    this.name = 'SchemaError';
    this.code = 'invalid_structured_answer';
    this.diagnostic = normalizeStructuredDiagnostic(diagnostic);
  }
}

/** One LLM generation call failed. The message never echoes model output. */
export class LlmError extends Error {
  constructor(message, diagnostic = null) {
    super(message);
    this.name = 'LlmError';
    this.code = 'llm_error';
    this.diagnostic = normalizeLlmDiagnostic(diagnostic);
  }
}

/** Semantic judge failed; the item becomes `status=error`, never a guess. */
export class JudgeError extends Error {
  constructor(message, diagnostic = null) {
    super(message);
    this.name = 'JudgeError';
    this.code = 'judge_error';
    this.diagnostic = normalizeAnyDiagnostic(diagnostic);
  }
}

/** Retrieval service failure (Java process or transport). */
export class RetrievalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RetrievalError';
    this.code = code;
  }
}
