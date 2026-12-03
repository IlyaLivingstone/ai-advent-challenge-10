/**
 * One error type for every Host API failure: HTTP status, closed-list code,
 * and a human-readable message that never contains corpus text, prompts, or
 * rewritten queries.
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

/** Questions file is missing, unreadable, or invalid (HTTP 503). */
export class QuestionsError extends ApiError {
  constructor(message) {
    super(503, 'questions_unavailable', message);
    this.name = 'QuestionsError';
  }
}

/** Query rewrite failure. The message names the reason, never the raw answer. */
export class RewriteError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RewriteError';
    this.code = 'rewrite_failed';
  }
}

/** Retrieval service failure. */
export class RetrievalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RetrievalError';
    this.code = code;
  }
}
