/**
 * Deterministic text helpers shared by the gateway.
 *
 * Everything here is pure: no network, no model, no environment.
 */
import crypto from 'node:crypto';

export function codePoints(text) {
  return [...String(text ?? '')].length;
}

export function utf8Bytes(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8');
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

/**
 * Conservative prompt-size estimate frozen by the contract: ceil(code points / 2.5).
 */
export function estimateTokens(text) {
  return Math.ceil(codePoints(text) / 2.5);
}

/**
 * Normalization used for required-term matching: NFKC, lowercase, keep only
 * Unicode letters and digits, then substring search.
 */
export function normalizeTerm(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd}]/gu, '');
}

export function matchedTerms(answer, requiredTerms) {
  const haystack = normalizeTerm(answer);
  const matched = [];
  const missing = [];
  for (const term of requiredTerms ?? []) {
    const needle = normalizeTerm(term);
    if (needle.length === 0) continue;
    if (haystack.includes(needle)) matched.push(term);
    else missing.push(term);
  }
  return { matched, missing };
}

export function termCoverage(answer, requiredTerms) {
  const terms = requiredTerms ?? [];
  if (terms.length === 0) return { coverage: 1, matched: [], missing: [] };
  const { matched, missing } = matchedTerms(answer, terms);
  return { coverage: matched.length / terms.length, matched, missing };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function round(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  // nearest-rank (ceil) percentile; deterministic for small n
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[clamp(rank, 0, sorted.length - 1)];
}

/**
 * Deterministic local-context truncation for offline/local-only/private overflow.
 * Keeps the first 60% and the last 40% of the char budget and joins them with the
 * configured marker. The system prompt and the question are never truncated.
 */
export function truncateContextForLocal(context, truncation) {
  const original = String(context ?? '');
  const originalChars = codePoints(original);
  if (originalChars <= truncation.budget_chars) {
    return {
      text: original,
      truncated: false,
      originalChars,
      keptChars: originalChars,
    };
  }
  const chars = [...original];
  const headCount = Math.floor(truncation.budget_chars * truncation.keep_head_ratio);
  const tailCount = Math.floor(truncation.budget_chars * truncation.keep_tail_ratio);
  const head = chars.slice(0, headCount).join('');
  const tail = chars.slice(-tailCount).join('');
  return {
    text: `${head}${truncation.marker}${tail}`,
    truncated: true,
    originalChars,
    keptChars: headCount + tailCount,
  };
}

/**
 * Degenerate-output statistics: unique token ratio and the maximum count of any
 * repeated 5-gram. Tokens are lowercase word/number runs.
 */
export function degenerateStats(answer) {
  const tokens = String(answer ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const total = tokens.length;
  const unique = new Set(tokens).size;
  const counts = new Map();
  let maxRepeated = 0;
  for (let index = 0; index + 5 <= total; index += 1) {
    const gram = tokens.slice(index, index + 5).join(' ');
    const next = (counts.get(gram) ?? 0) + 1;
    counts.set(gram, next);
    if (next > maxRepeated) maxRepeated = next;
  }
  return {
    tokens: total,
    unique,
    uniqueRatio: total === 0 ? 0 : unique / total,
    maxRepeated5Gram: maxRepeated,
  };
}

function firstBalancedObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

const REQUIRED_FIELDS = ['answer', 'confidence', 'uncertain', 'kind'];

function hasAllRequiredFields(value) {
  return (
    value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && REQUIRED_FIELDS.every((field) => Object.hasOwn(value, field))
  );
}

/**
 * Deterministic response normalization from contract §3.1: trim/BOM, one
 * markdown fence, first balanced object, one-level double-encoded JSON unwrap.
 * It never repairs or invents field values.
 */
export function normalizeResponseText(rawText) {
  let value = String(rawText ?? '').replace(/^\uFEFF/, '').trim();
  const result = {
    parsed: null,
    parseError: null,
    unwrappedAnswer: false,
    extraFields: [],
    rawChars: codePoints(value),
  };
  if (value.length === 0) {
    result.parseError = 'empty_response';
    return result;
  }

  const fence = value.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i);
  if (fence) value = fence[1].trim();

  let parsed;
  let parseError = null;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    const candidate = firstBalancedObject(value);
    if (candidate) {
      try {
        parsed = JSON.parse(candidate);
      } catch (nestedError) {
        parseError = 'invalid_json';
      }
    } else {
      parseError = 'invalid_json';
    }
  }
  if (parsed === undefined) {
    result.parseError = parseError ?? 'invalid_json';
    return result;
  }

  if (typeof parsed === 'string') {
    try {
      const inner = JSON.parse(parsed);
      if (hasAllRequiredFields(inner)) {
        parsed = inner;
        result.unwrappedAnswer = true;
      }
    } catch {
      // A plain string is not an object; schema validation will report it.
    }
  }

  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    result.extraFields = Object.keys(parsed).filter((key) => !REQUIRED_FIELDS.includes(key));
  }
  result.parsed = parsed;
  return result;
}

export function hasLetterOrDigit(text) {
  return /[\p{L}\p{Nd}]/u.test(String(text ?? ''));
}

export const UNCERTAINTY_MARKERS = new RegExp(
  String.raw`(не знаю|не уверен|затрудняюсь|недостаточно\s+(данных|информации)|не могу\s+(ответить|проверить|подтвердить)|unknown|i\s+do\s+not\s+know|i\s+don['’]t\s+know|not\s+sure|cannot\s+verify|no\s+reliable)`,
  'iu',
);

export function hasUncertaintyMarker(text) {
  return UNCERTAINTY_MARKERS.test(String(text ?? ''));
}

/** Removes credentials and caps length in provider error messages. */
export function sanitizeErrorMessage(message, limit = 300) {
  let text = String(message ?? '');
  text = text.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
  text = text.replace(/(api[_-]?key|token|password)\s*[:=]\s*\S+/gi, '$1=***');
  if (text.length > limit) text = `${text.slice(0, limit)}…`;
  return text;
}

export function formatDurationMs(ms) {
  if (!Number.isFinite(ms)) return 'n/a';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}
