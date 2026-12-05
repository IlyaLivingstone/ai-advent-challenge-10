import { normalizeLlmDiagnostic } from './llm-diagnostics.js';
import { normalizeStructuredDiagnostic } from './structured-diagnostics.js';

/**
 * Typed errors for the Memory Lab Host. Messages must never contain corpus
 * text, prompts, generated answers, restored questions or credentials.
 */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class ConfigError extends ApiError {
  constructor(code, message) {
    super(400, code, message);
    this.name = 'ConfigError';
  }
}

export class ScenarioError extends ApiError {
  constructor(code, message, status = 503) {
    super(status, code, message);
    this.name = 'ScenarioError';
  }
}

export class RetrievalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RetrievalError';
    this.code = code;
  }
}

/** Strict structured-answer schema violation. */
export class SchemaError extends Error {
  constructor(message, diagnostic = null) {
    super(message);
    this.name = 'SchemaError';
    this.code = 'invalid_structured_answer';
    this.diagnostic = normalizeStructuredDiagnostic(diagnostic);
  }
}

/** One LLM generation call failed; provider output is never echoed. */
export class LlmError extends Error {
  constructor(message, diagnostic = null) {
    super(message);
    this.name = 'LlmError';
    this.code = 'llm_error';
    this.diagnostic = normalizeLlmDiagnostic(diagnostic);
  }
}
