import assert from 'node:assert/strict';
import test from 'node:test';

import { SchemaError } from '../src/errors.js';
import {
  extractStructuredObject,
  parseStructuredAnswer,
  validateStructuredAnswer,
} from '../src/structured.js';

const LONG_ANSWER = {
  status: 'answered',
  answer: 'SftpInboundPaths.typeTokenOf берёт basename, проверяет .csv, делит по «_», проверяет префикс, дату и направление; для DX возвращает null.',
  clarification: null,
  sources: [
    { source: 'docs/a.md', section: 'A', chunk_id: '0000000000000001' },
    { source: 'docs/b.md', section: 'B', chunk_id: '0000000000000002' },
    { source: 'docs/c.md', section: 'C', chunk_id: '0000000000000003' },
    { source: 'docs/d.md', section: 'D', chunk_id: '0000000000000004' },
  ],
  quotes: [
    { chunk_id: '0000000000000001', quote: 'Record {A} keeps raw evidence for 14 days.' },
    { chunk_id: '0000000000000002', quote: 'Record {B} keeps raw evidence for 14 days.' },
    { chunk_id: '0000000000000003', quote: 'Record {C} keeps raw evidence for 14 days.' },
    { chunk_id: '0000000000000004', quote: 'Record {D} keeps raw evidence for 14 days.' },
  ],
};

function capture(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a SchemaError');
}

function diagnosticOf(fn) {
  const error = capture(fn);
  assert.ok(error instanceof SchemaError);
  return error.diagnostic;
}

test('a q07-like long answer with braces inside quotes survives fence + prose', () => {
  const payload = JSON.stringify(LONG_ANSWER);
  const texts = [
    `Вот ответ:\n\`\`\`json\n${payload}\n\`\`\`\nГотово.`,
    `Пояснение до JSON.\n${payload}\nПояснение после JSON.`,
    payload,
  ];
  for (const text of texts) {
    assert.deepEqual(parseStructuredAnswer(text), LONG_ANSWER);
  }
  assert.equal(extractStructuredObject(`До: ${payload} После`).shape, 'prose_wrapped');
  assert.equal(
    extractStructuredObject(`\`\`\`json\n${payload}\n\`\`\``).shape,
    'fenced_object',
  );
});

test('extraction fails closed for multiple objects, arrays, invalid and truncated JSON', () => {
  const payload = JSON.stringify(LONG_ANSWER);
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer(`${payload}\n${payload}`)),
    { stage: 'parse', shape: 'multiple_objects', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer(`${payload}\n{not json}`)),
    { stage: 'parse', shape: 'multiple_objects', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer(`[${payload}]`)),
    { stage: 'parse', shape: 'not_object', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer('Это не JSON')),
    { stage: 'parse', shape: 'non_json', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer('{"status":"answered"')),
    { stage: 'parse', shape: 'truncated_object', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer('{bad json}')),
    { stage: 'parse', shape: 'invalid_json', field: null },
  );
  assert.deepEqual(
    diagnosticOf(() => parseStructuredAnswer('')),
    { stage: 'parse', shape: 'empty', field: null },
  );
});

test('strict schema diagnostics carry stage/shape/field without answer text', () => {
  const secret = 'SECRET_MODEL_TEXT_123';
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, secret })),
    { stage: 'schema', shape: 'unknown_key', field: 'keys' },
  );
  const { quotes, ...missingQuotes } = LONG_ANSWER;
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer(missingQuotes)),
    { stage: 'schema', shape: 'missing_key', field: 'keys' },
  );
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, status: 'maybe' })),
    { stage: 'schema', shape: 'invalid_value', field: 'status' },
  );
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, sources: 'nope' })),
    { stage: 'schema', shape: 'invalid_type', field: 'sources' },
  );
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, quotes: [] })),
    { stage: 'schema', shape: 'required_empty', field: 'quotes' },
  );
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({
      ...LONG_ANSWER,
      sources: [LONG_ANSWER.sources[0], LONG_ANSWER.sources[0]],
      quotes: [LONG_ANSWER.quotes[0]],
    })),
    { stage: 'schema', shape: 'duplicate', field: 'sources' },
  );
  assert.deepEqual(
    diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, answer: 'x'.repeat(1201) })),
    { stage: 'schema', shape: 'invalid_value', field: 'answer' },
  );
  const diagnostic = diagnosticOf(() => validateStructuredAnswer({ ...LONG_ANSWER, secret }));
  assert.equal(JSON.stringify(diagnostic).includes(secret), false);
});

test('unknown keys inside an extracted object are still rejected', () => {
  const payload = JSON.stringify({ ...LONG_ANSWER, extra: 'SECRET_VALUE' });
  const diagnostic = diagnosticOf(() => parseStructuredAnswer(`До ${payload} После`));
  assert.deepEqual(diagnostic, { stage: 'schema', shape: 'unknown_key', field: 'keys' });
  assert.equal(JSON.stringify(diagnostic).includes('SECRET_VALUE'), false);
});

test('a single nested object is not mistaken for multiple top-level objects', () => {
  const payload = JSON.stringify(LONG_ANSWER);
  assert.deepEqual(parseStructuredAnswer(payload), LONG_ANSWER);
  assert.equal(extractStructuredObject(payload).shape, 'whole_object');
});
