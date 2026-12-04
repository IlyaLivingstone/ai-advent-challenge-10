import assert from 'node:assert/strict';
import test from 'node:test';

import { SchemaError } from '../src/errors.js';
import { normalizeStructuredDiagnostic } from '../src/structured-diagnostics.js';
import { parseStructuredAnswer, validateStructuredAnswer } from '../src/structured.js';

function base(overrides = {}) {
  return {
    status: 'answered',
    answer: 'Fixture corpus хранит raw evidence 14 дней.',
    clarification: null,
    sources: [
      { source: 'docs/a.md', section: 'A', chunk_id: '0000000000000001' },
      { source: 'docs/b.md', section: 'B', chunk_id: '0000000000000002' },
    ],
    quotes: [
      { chunk_id: '0000000000000001', quote: 'The fixture corpus keeps raw evidence for 14 days.' },
      { chunk_id: '0000000000000002', quote: 'Retention applies to synthetic evidence only.' },
    ],
    ...overrides,
  };
}

function diagnosticOf(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof SchemaError);
    return error.diagnostic;
  }
  throw new Error('expected SchemaError');
}

function quote(id, index) {
  return {
    chunk_id: String(id).padStart(16, '0'),
    quote: `Synthetic quote number ${index} is long enough for validation.`,
  };
}

test('more than five valid quotes are deterministically capped to the first five', () => {
  const quotes = Array.from({ length: 7 }, (_, index) => quote(index + 1, index + 1));
  const parsed = parseStructuredAnswer(JSON.stringify(base({ quotes })));
  assert.equal(parsed.quotes.length, 5);
  assert.deepEqual(parsed.quotes, quotes.slice(0, 5));
  const validated = validateStructuredAnswer(base({ quotes }));
  assert.equal(validated.quotes.length, 5);
});

test('a malformed sixth quote is not hidden by the cap', () => {
  const quotes = Array.from({ length: 6 }, (_, index) => quote(index + 1, index + 1));
  quotes[5] = { chunk_id: '0000000000000006', quote: '   ' };
  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({ quotes }))), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'quote_empty',
    count: 6,
  });
});

test('non-array quotes keep an explicit count-aware diagnostic', () => {
  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({ quotes: 'nope' }))), {
    stage: 'schema',
    shape: 'invalid_type',
    field: 'quotes',
    reason: 'not_array',
    count: 0,
  });
});

test('bad quote entries expose closed reason/count without their values', () => {
  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({
    quotes: [
      quote(1, 1),
      'SECRET_ENTRY',
    ],
  }))), {
    stage: 'schema',
    shape: 'invalid_type',
    field: 'quotes',
    reason: 'entry_not_object',
    count: 2,
  });

  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({
    quotes: [
      quote(1, 1),
      { chunk_id: '', quote: 'Synthetic quote number 2 is long enough.' },
    ],
  }))), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'chunk_id_not_string',
    count: 2,
  });

  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({
    quotes: [
      quote(1, 1),
      { chunk_id: '0000000000000002', quote: '   ' },
    ],
  }))), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'quote_empty',
    count: 2,
  });
});

test('quote diagnostics never include the submitted values', () => {
  const diagnostic = diagnosticOf(() => validateStructuredAnswer(base({
    quotes: [{ chunk_id: '', quote: 'SECRET_QUOTE_TEXT' }],
  })));
  const serialized = JSON.stringify(diagnostic);
  assert.equal(serialized.includes('SECRET_QUOTE_TEXT'), false);
  assert.deepEqual(diagnostic, {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'chunk_id_not_string',
    count: 1,
  });
});

test('sources keep the strict five-entry limit (no silent cap)', () => {
  const sources = Array.from({ length: 6 }, (_, index) => ({
    source: `docs/${index}.md`,
    section: 'S',
    chunk_id: String(index + 1).padStart(16, '0'),
  }));
  assert.deepEqual(diagnosticOf(() => validateStructuredAnswer(base({ sources }))), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'sources',
  });
});

test('structured diagnostic normalizer accepts only the closed reason/count shape', () => {
  assert.deepEqual(normalizeStructuredDiagnostic({
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'max_quotes',
    count: 7,
    message: 'SECRET',
  }), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'max_quotes',
    count: 7,
  });
  assert.deepEqual(normalizeStructuredDiagnostic({
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
    reason: 'made_up',
    count: -1,
  }), {
    stage: 'schema',
    shape: 'invalid_value',
    field: 'quotes',
  });
});
