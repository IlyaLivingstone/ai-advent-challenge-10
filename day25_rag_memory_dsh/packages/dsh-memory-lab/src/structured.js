import { SchemaError } from './errors.js';
import { normalizeStructuredDiagnostic } from './structured-diagnostics.js';
import {
  MAX_ANSWER_CHARS,
  MAX_CLARIFICATION_CHARS,
  MAX_QUOTES,
  MAX_SOURCES,
} from './state.js';
import { WEAK_CONTEXT_CLARIFICATION } from './similarity.js';

export const ABSTAIN_ANSWER = 'Не знаю.';
export const CLARIFICATION_TEMPLATE = WEAK_CONTEXT_CLARIFICATION;
export const STRUCTURED_KEYS = Object.freeze([
  'status',
  'answer',
  'clarification',
  'sources',
  'quotes',
]);
const SOURCE_KEYS = Object.freeze(['source', 'section', 'chunk_id']);
const QUOTE_KEYS = Object.freeze(['chunk_id', 'quote']);
const CHUNK_ID_LIKE = /[0-9a-f]{16}/i;
const CITATION_MARKER = /\[\d+\]/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function schemaError(message, diagnostic = null) {
  return new SchemaError(message, diagnostic);
}

function parseDiagnostic(shape) {
  return { stage: 'parse', shape, field: null };
}

function schemaDiagnostic(shape, field, extra = null) {
  return {
    stage: 'schema',
    shape,
    field,
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
}

function withField(error, field) {
  if (error instanceof SchemaError && !error.diagnostic) {
    error.diagnostic = normalizeStructuredDiagnostic(schemaDiagnostic('schema', field));
  }
  return error;
}

function guard(field, fn) {
  try {
    return fn();
  } catch (error) {
    throw withField(error, field);
  }
}

function exactKeys(value, expected, label, field = 'keys') {
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) {
      throw schemaError(`${label}: отсутствует ключ ${key}`, schemaDiagnostic('missing_key', field));
    }
  }
  for (const key of Object.keys(value)) {
    if (!expected.includes(key)) {
      throw schemaError(`${label}: лишний ключ ${key}`, schemaDiagnostic('unknown_key', field));
    }
  }
}

/** Strip one optional ```json fence around a whole model response. */
export function stripCodeFence(text) {
  let value = String(text).trim();
  if (!value.startsWith('```')) return value;
  value = value.replace(/^```[A-Za-z0-9_-]*\s*\n?/, '');
  value = value.replace(/\n?\s*```\s*$/, '');
  return value.trim();
}

function tryParseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (_) {
    return { ok: false, value: null };
  }
}

/**
 * Find top-level `{...}` spans while ignoring braces inside JSON strings.
 * Nested objects are part of the outer span, not separate candidates.
 */
function scanTopLevelObjects(text) {
  const spans = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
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
    if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          spans.push({ start, end: index });
          start = -1;
        }
      }
    }
  }
  return { spans, unclosed: depth > 0 };
}

function extractionShape(trimmed, span) {
  const before = trimmed.slice(0, span.start);
  const after = trimmed.slice(span.end + 1);
  if (before.includes('```') || after.includes('```')) return 'fenced_object';
  if (before.trim().length > 0 || after.trim().length > 0) return 'prose_wrapped';
  return 'extracted_object';
}

/**
 * Extract exactly one JSON object from a model response.
 *
 * Accepted shapes: a whole JSON object, one markdown-fenced object, or one
 * object with leading/trailing prose. Everything else fails closed: multiple
 * JSON objects, arrays/scalars, invalid JSON, truncated objects. The extracted
 * object still goes through the strict schema below (unknown keys rejected).
 */
export function extractStructuredObject(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length === 0) {
    throw schemaError('пустой ответ модели', parseDiagnostic('empty'));
  }

  const direct = tryParseJson(trimmed);
  if (direct.ok) {
    if (!isPlainObject(direct.value)) {
      throw schemaError('ответ модели не является JSON-объектом', parseDiagnostic('not_object'));
    }
    return { value: direct.value, shape: 'whole_object' };
  }

  const stripped = stripCodeFence(trimmed);
  if (stripped !== trimmed) {
    const fenced = tryParseJson(stripped);
    if (fenced.ok) {
      if (!isPlainObject(fenced.value)) {
        throw schemaError('ответ модели не является JSON-объектом', parseDiagnostic('not_object'));
      }
      return { value: fenced.value, shape: 'fenced_object' };
    }
  }

  const { spans, unclosed } = scanTopLevelObjects(trimmed);
  // More than one balanced top-level brace span is ambiguous even when only
  // one of them parses as JSON: fail closed instead of guessing.
  if (spans.length > 1) {
    throw schemaError(
      'ответ модели содержит несколько JSON-объектов',
      parseDiagnostic('multiple_objects'),
    );
  }
  const objects = [];
  for (const span of spans) {
    const parsed = tryParseJson(trimmed.slice(span.start, span.end + 1));
    if (parsed.ok && isPlainObject(parsed.value)) {
      objects.push({ ...span, value: parsed.value });
    }
  }
  if (objects.length === 1) {
    return {
      value: objects[0].value,
      shape: extractionShape(trimmed, objects[0]),
    };
  }
  if (unclosed) {
    throw schemaError(
      'ответ модели содержит незакрытый JSON-объект',
      parseDiagnostic('truncated_object'),
    );
  }
  throw schemaError(
    spans.length > 0 ? 'ответ модели содержит невалидный JSON' : 'ответ модели не JSON',
    parseDiagnostic(spans.length > 0 ? 'invalid_json' : 'non_json'),
  );
}

/**
 * Validate one clarification value. Invalid values are not repaired with
 * facts: the caller falls back to the fixed template. Numeric values already
 * present in `answer` are rejected to keep the question free of claims.
 */
export function validateClarification(value, answer = null) {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0 || collapsed.length > MAX_CLARIFICATION_CHARS) return null;
  if (!collapsed.endsWith('?')) return null;
  if (collapsed.includes('```')) return null;
  if (CHUNK_ID_LIKE.test(collapsed)) return null;
  if (CITATION_MARKER.test(collapsed)) return null;
  if (typeof answer === 'string') {
    const numbers = new Set(answer.match(/\d+/g) ?? []);
    for (const number of numbers) {
      if (new RegExp(`(^|\\D)${number}(\\D|$)`).test(collapsed)) return null;
    }
  }
  return collapsed;
}

export function canonicalAbstain(clarification = null) {
  const valid = validateClarification(clarification);
  return {
    status: 'abstain',
    answer: ABSTAIN_ANSWER,
    clarification: valid ?? CLARIFICATION_TEMPLATE,
    sources: [],
    quotes: [],
  };
}

function normalizeSources(value, status) {
  if (!Array.isArray(value)) {
    throw schemaError('sources должен быть массивом', schemaDiagnostic('invalid_type', 'sources'));
  }
  if (value.length > MAX_SOURCES) {
    throw schemaError(
      `sources: не больше ${MAX_SOURCES} записей`,
      schemaDiagnostic('invalid_value', 'sources'),
    );
  }
  if (status === 'answered' && value.length === 0) {
    throw schemaError(
      'answered: sources не может быть пустым',
      schemaDiagnostic('required_empty', 'sources'),
    );
  }
  const seen = new Set();
  return guard('sources', () => value.map((entry) => {
    if (!isPlainObject(entry)) {
      throw schemaError(
        'sources: запись должна быть объектом',
        schemaDiagnostic('invalid_type', 'sources'),
      );
    }
    exactKeys(entry, SOURCE_KEYS, 'sources', 'sources');
    if (typeof entry.chunk_id !== 'string' || entry.chunk_id.length === 0) {
      throw schemaError(
        'sources: chunk_id должен быть непустой строкой',
        schemaDiagnostic('invalid_value', 'sources'),
      );
    }
    if (typeof entry.source !== 'string' || typeof entry.section !== 'string') {
      throw schemaError(
        'sources: source и section должны быть строками',
        schemaDiagnostic('invalid_type', 'sources'),
      );
    }
    if (seen.has(entry.chunk_id)) {
      throw schemaError(
        'sources: повторяющийся chunk_id',
        schemaDiagnostic('duplicate', 'sources'),
      );
    }
    seen.add(entry.chunk_id);
    return {
      source: entry.source,
      section: entry.section,
      chunk_id: entry.chunk_id,
    };
  }));
}

function normalizeQuotes(value, status) {
  if (!Array.isArray(value)) {
    throw schemaError(
      'quotes должен быть массивом',
      schemaDiagnostic('invalid_type', 'quotes', { reason: 'not_array', count: 0 }),
    );
  }
  if (status === 'answered' && value.length === 0) {
    throw schemaError(
      'answered: quotes не может быть пустым',
      schemaDiagnostic('required_empty', 'quotes'),
    );
  }
  // Contract v5: maxQuotes=5 is a normalization cap, not a protocol failure.
  // Every submitted entry is still strictly validated first (a malformed 6th
  // entry is not hidden); only then the deterministic prefix of 5 is kept.
  const normalized = guard('quotes', () => value.map((entry, index) => {
    const position = index + 1;
    if (!isPlainObject(entry)) {
      throw schemaError(
        'quotes: запись должна быть объектом',
        schemaDiagnostic('invalid_type', 'quotes', {
          reason: 'entry_not_object',
          count: position,
        }),
      );
    }
    exactKeys(entry, QUOTE_KEYS, 'quotes', 'quotes');
    if (typeof entry.chunk_id !== 'string' || entry.chunk_id.length === 0) {
      throw schemaError(
        'quotes: chunk_id должен быть непустой строкой',
        schemaDiagnostic('invalid_value', 'quotes', {
          reason: 'chunk_id_not_string',
          count: position,
        }),
      );
    }
    if (typeof entry.quote !== 'string' || entry.quote.trim().length === 0) {
      throw schemaError(
        'quotes: quote должен быть непустой строкой',
        schemaDiagnostic('invalid_value', 'quotes', {
          reason: 'quote_empty',
          count: position,
        }),
      );
    }
    return { chunk_id: entry.chunk_id, quote: entry.quote };
  }));
  return normalized.slice(0, MAX_QUOTES);
}

function validateAnsweredAnswer(value) {
  if (typeof value !== 'string') {
    throw schemaError('answer должен быть строкой', schemaDiagnostic('invalid_type', 'answer'));
  }
  const answer = value.trim();
  if (answer.length === 0 || answer.length > MAX_ANSWER_CHARS) {
    throw schemaError(
      `answer должен быть длиной 1..${MAX_ANSWER_CHARS}`,
      schemaDiagnostic('invalid_value', 'answer', {
        reason: answer.length === 0 ? 'answer_empty' : 'answer_too_long',
      }),
    );
  }
  if (answer.includes('```')) {
    throw schemaError(
      'answer не должен содержать markdown-обёртку',
      schemaDiagnostic('invalid_value', 'answer', { reason: 'answer_code_fence' }),
    );
  }
  if (answer.startsWith('{') || answer.startsWith('[')) {
    throw schemaError(
      'answer не должен быть JSON-обёрткой',
      schemaDiagnostic('invalid_value', 'answer', { reason: 'answer_json_wrapper' }),
    );
  }
  return answer;
}

/**
 * Strict structured-answer validator (contract §6). It does not repair the
 * model: extra/missing keys, wrong types and `null` arrays are schema errors.
 * The only normalization allowed is the canonical abstain answer and the
 * deterministic clarification fallback.
 */
export function validateStructuredAnswer(value) {
  if (!isPlainObject(value)) {
    throw schemaError(
      'structured answer должен быть JSON-объектом',
      schemaDiagnostic('not_object', null),
    );
  }
  exactKeys(value, STRUCTURED_KEYS, 'structured answer', 'keys');
  if (value.status !== 'answered' && value.status !== 'abstain') {
    throw schemaError(
      'status должен быть answered или abstain',
      schemaDiagnostic('invalid_value', 'status'),
    );
  }
  if (value.status === 'abstain') {
    guard('sources', () => normalizeSources(value.sources, 'abstain'));
    guard('quotes', () => normalizeQuotes(value.quotes, 'abstain'));
    return canonicalAbstain(value.clarification);
  }
  if (value.clarification !== null) {
    throw schemaError(
      'answered: clarification должен быть null',
      schemaDiagnostic('invalid_value', 'clarification'),
    );
  }
  const answer = guard('answer', () => validateAnsweredAnswer(value.answer));
  const sources = guard('sources', () => normalizeSources(value.sources, 'answered'));
  const quotes = guard('quotes', () => normalizeQuotes(value.quotes, 'answered'));
  return {
    status: 'answered',
    answer,
    clarification: null,
    sources,
    quotes,
  };
}

/**
 * Parse the model response text into one strict structured answer.
 *
 * Contract v3 allows exactly one safe extraction step: one markdown-fenced
 * JSON object or one object with leading/trailing prose. The extracted object
 * is still validated strictly (five keys, types, values); multiple objects,
 * arrays/scalars, invalid or truncated JSON and unknown keys are rejected.
 */
export function parseStructuredAnswer(text) {
  if (typeof text !== 'string') {
    throw schemaError(
      'ответ модели не является текстом',
      parseDiagnostic('not_object'),
    );
  }
  const extraction = extractStructuredObject(text);
  return validateStructuredAnswer(extraction.value);
}

/** Extract the `sources` ids without exposing paths to metric code. */
export function sourceChunkIds(structured) {
  return structured.sources.map((entry) => entry.chunk_id);
}
