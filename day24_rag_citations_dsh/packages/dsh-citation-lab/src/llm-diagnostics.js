/**
 * Privacy-safe diagnostics for LLM failures (review F5 / t10).
 *
 * Only closed-list facts are retained: the finish kind reported by the model
 * stream, an optional provider error code (sanitized machine code), and the
 * HTTP status class. Provider messages, prompts, answers, quotes, chunk text,
 * request ids and credentials never enter this structure.
 */
export const FINISH_KINDS = Object.freeze([
  'stop',
  'tool-calls',
  'max-tokens',
  'aborted',
  'error',
  'none',
]);

export const HTTP_CLASSES = Object.freeze([
  'none',
  '2xx',
  '3xx',
  '4xx',
  '5xx',
  'timeout',
  'network',
  'unknown',
]);

const PROVIDER_CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export function httpClassFromStatus(status) {
  if (typeof status !== 'number' || !Number.isInteger(status)) return 'none';
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'unknown';
}

/** Keep only a short machine-code-shaped provider code; drop anything else. */
export function sanitizeProviderCode(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!PROVIDER_CODE.test(trimmed)) return null;
  return trimmed;
}

/** Normalize to exactly {finish, providerCode, httpClass} or null. */
export function normalizeLlmDiagnostic(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  return {
    finish: FINISH_KINDS.includes(input.finish) ? input.finish : 'none',
    providerCode: sanitizeProviderCode(input.providerCode),
    httpClass: HTTP_CLASSES.includes(input.httpClass) ? input.httpClass : 'unknown',
  };
}

/** Diagnostic for a non-`stop` finish chunk. */
export function diagnosticFromFinish(reason) {
  const kind = reason?.kind;
  return normalizeLlmDiagnostic({
    finish: FINISH_KINDS.includes(kind) ? kind : 'none',
    providerCode: reason?.failure?.code ?? null,
    httpClass: httpClassFromStatus(reason?.failure?.status),
  });
}

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
]);

function isNetworkError(error) {
  if (!error) return false;
  if (typeof error.code === 'string' && NETWORK_CODES.has(error.code)) return true;
  return error.name === 'TypeError';
}

/** Diagnostic for a timeout or transport error during stream consumption. */
export function diagnosticFromStreamError(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    return normalizeLlmDiagnostic({
      finish: 'none',
      providerCode: null,
      httpClass: 'timeout',
    });
  }
  // DSH provider errors can be thrown instead of arriving as a finish chunk
  // (`HarnessError` carries a structured `failure`). Keep only its machine
  // code/status class, never its message.
  if (error?.failure && typeof error.failure === 'object') {
    return normalizeLlmDiagnostic({
      finish: 'none',
      providerCode: error.failure.code ?? error.code ?? null,
      httpClass: httpClassFromStatus(error.failure.status),
    });
  }
  const transportCode = typeof error?.code === 'string' ? error.code : null;
  return normalizeLlmDiagnostic({
    finish: 'none',
    providerCode: transportCode && !NETWORK_CODES.has(transportCode) ? transportCode : null,
    httpClass: isNetworkError(error) ? 'network' : 'unknown',
  });
}
