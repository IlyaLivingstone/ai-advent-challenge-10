/**
 * Privacy-safe diagnostics for gated LLM failures (contract §7.3, §8.3).
 *
 * Only closed-list facts are kept: pipeline stage, finish kind, a sanitized
 * machine provider code and the HTTP status class. Prompt text, model text,
 * history, questions and memory text never enter this structure.
 */

export const STAGES = Object.freeze(['request', 'stream', 'parse', 'schema', 'timeout']);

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
  return PROVIDER_CODE.test(trimmed) ? trimmed : null;
}

/** Normalize to exactly {stage, finish, providerCode, httpClass}. */
export function normalizeDiagnostic(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  return {
    stage: STAGES.includes(input.stage) ? input.stage : 'request',
    finish: FINISH_KINDS.includes(input.finish) ? input.finish : 'none',
    providerCode: sanitizeProviderCode(input.providerCode),
    httpClass: HTTP_CLASSES.includes(input.httpClass) ? input.httpClass : 'unknown',
  };
}

export function diagnosticFromFinish(reason) {
  const kind = reason?.kind;
  return normalizeDiagnostic({
    stage: 'stream',
    finish: FINISH_KINDS.includes(kind) ? kind : 'none',
    providerCode: reason?.failure?.code ?? null,
    httpClass: httpClassFromStatus(reason?.failure?.status),
  });
}

function isNetworkError(error) {
  if (!error) return false;
  if (typeof error.code === 'string' && NETWORK_CODES.has(error.code)) return true;
  return error.name === 'TypeError';
}

export function diagnosticFromStreamError(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    return normalizeDiagnostic({
      stage: 'timeout',
      finish: 'none',
      providerCode: null,
      httpClass: 'timeout',
    });
  }
  if (error?.failure && typeof error.failure === 'object') {
    return normalizeDiagnostic({
      stage: 'request',
      finish: 'none',
      providerCode: error.failure.code ?? error.code ?? null,
      httpClass: httpClassFromStatus(error.failure.status),
    });
  }
  const transportCode = typeof error?.code === 'string' ? error.code : null;
  return normalizeDiagnostic({
    stage: 'request',
    finish: 'none',
    providerCode: transportCode && !NETWORK_CODES.has(transportCode) ? transportCode : null,
    httpClass: isNetworkError(error) ? 'network' : 'unknown',
  });
}
