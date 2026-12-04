import assert from 'node:assert/strict';
import test from 'node:test';

import { SchemaError } from '../src/errors.js';
import {
  ABSTAIN_ANSWER,
  CLARIFICATION_TEMPLATE,
  parseStructuredAnswer,
  validateClarification,
  validateStructuredAnswer,
} from '../src/structured.js';

const VALID_ANSWERED = {
  status: 'answered',
  answer: 'Fixture corpus хранит raw evidence 14 дней.',
  clarification: null,
  sources: [{
    source: 'docs/fixture-guide.md',
    section: 'Retention',
    chunk_id: '0000000000000001',
  }],
  quotes: [{
    chunk_id: '0000000000000001',
    quote: 'The fixture corpus keeps raw evidence for 14 days.',
  }],
};

const VALID_ABSTAIN = {
  status: 'abstain',
  answer: 'Не знаю.',
  clarification: 'Уточните, пожалуйста, о каком модуле идёт речь?',
  sources: [],
  quotes: [],
};

test('parseStructuredAnswer accepts a strict answered object', () => {
  const parsed = parseStructuredAnswer(JSON.stringify(VALID_ANSWERED));
  assert.deepEqual(parsed, VALID_ANSWERED);
});

test('parseStructuredAnswer strips exactly one json fence', () => {
  const fenced = `\`\`\`json\n${JSON.stringify(VALID_ANSWERED)}\n\`\`\``;
  assert.deepEqual(parseStructuredAnswer(fenced), VALID_ANSWERED);
});

test('parseStructuredAnswer safely extracts exactly one object from prose or a fence', () => {
  const payload = JSON.stringify(VALID_ANSWERED);
  const cases = [
    `Вот ответ: ${payload}`,
    `${payload}\nГотово.`,
    `Вот ответ:\n\`\`\`json\n${payload}\n\`\`\`\nГотово.`,
  ];
  for (const text of cases) {
    assert.deepEqual(parseStructuredAnswer(text), VALID_ANSWERED);
  }
});

test('parseStructuredAnswer fails closed on multiple objects, arrays and non-JSON', () => {
  const payload = JSON.stringify(VALID_ANSWERED);
  assert.throws(() => parseStructuredAnswer(`${payload}${payload}`), SchemaError);
  assert.throws(() => parseStructuredAnswer(`[${payload}]`), SchemaError);
  assert.throws(() => parseStructuredAnswer(''), SchemaError);
  assert.throws(() => parseStructuredAnswer('Не знаю.'), SchemaError);
  assert.throws(() => parseStructuredAnswer(null), SchemaError);
});

test('schema is strict about extra and missing keys', () => {
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, extra: true }),
    (error) => error instanceof SchemaError && error.code === 'invalid_structured_answer',
  );
  const { quotes, ...withoutQuotes } = VALID_ANSWERED;
  assert.throws(() => validateStructuredAnswer(withoutQuotes), SchemaError);
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, sources: null }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, status: 'maybe' }),
    SchemaError,
  );
});

test('answered requires non-null clarification, non-empty sources and quotes', () => {
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, clarification: 'Уточнить?' }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, sources: [] }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, quotes: [] }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({
      ...VALID_ANSWERED,
      sources: [...VALID_ANSWERED.sources, ...VALID_ANSWERED.sources],
    }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({
      ...VALID_ANSWERED,
      answer: 'x'.repeat(1201),
    }),
    SchemaError,
  );
  assert.throws(
    () => validateStructuredAnswer({ ...VALID_ANSWERED, answer: '```json\n{}\n```' }),
    SchemaError,
  );
});

test('abstain is canonicalized: answer «Не знаю.», clarification fallback, empty citations', () => {
  const parsed = validateStructuredAnswer({
    status: 'abstain',
    answer: 'Я не уверен, но, возможно, 42.',
    clarification: 'Слишком короткий?',
    sources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
    quotes: [{ chunk_id: '0000000000000001', quote: 'x' }],
  });
  assert.deepEqual(parsed, {
    status: 'abstain',
    answer: ABSTAIN_ANSWER,
    clarification: 'Слишком короткий?',
    sources: [],
    quotes: [],
  });
});

test('invalid abstain clarification gets the deterministic template', () => {
  for (const clarification of [
    'Без вопроса',
    '',
    'Вопрос с chunk_id 0000000000000001?',
    'Вопрос с [1] ссылкой?',
    'Вопрос с ```` ``` ````?',
    'x'.repeat(301) + '?',
  ]) {
    const parsed = validateStructuredAnswer({ ...VALID_ABSTAIN, clarification });
    assert.equal(parsed.clarification, CLARIFICATION_TEMPLATE);
  }
});

test('validateClarification rejects numeric claims copied from the answer', () => {
  assert.equal(validateClarification('Уточните, пожалуйста, о каком модуле идёт речь?'), 'Уточните, пожалуйста, о каком модуле идёт речь?');
  assert.equal(validateClarification('Речь о 14 днях?', 'Хранится 14 дней.'), null);
  assert.equal(validateClarification('Речь о retention?', 'Хранится 14 дней.'), 'Речь о retention?');
});
