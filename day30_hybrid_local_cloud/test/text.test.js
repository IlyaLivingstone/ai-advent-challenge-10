import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import {
  codePoints,
  degenerateStats,
  estimateTokens,
  matchedTerms,
  normalizeResponseText,
  normalizeTerm,
  percentile,
  truncateContextForLocal,
  utf8Bytes,
} from '../src/text.js';

const config = loadConfig();
const truncation = config.routing.providers.local.context_overflow_policy.truncation;

test('text: code points, UTF-8 bytes and 2.5 chars/token estimate', () => {
  assert.equal(codePoints('Привет'), 6);
  assert.equal(codePoints('😀a'), 2);
  assert.equal(utf8Bytes('Привет'), 12);
  assert.equal(estimateTokens('a'.repeat(25)), 10);
  assert.equal(estimateTokens('a'.repeat(26)), 11);
});

test('text: term normalization matches the frozen examples', () => {
  assert.equal(normalizeTerm('13 010 112'), '13010112');
  assert.equal(normalizeTerm('13,010,112'), '13010112');
  assert.equal(normalizeTerm('process.env'), 'processenv');
  assert.equal(normalizeTerm('R-1'), 'r1');
  assert.equal(normalizeTerm('Канберра'), 'канберра');
  assert.deepEqual(matchedTerms('Население: 13,010,112 человек', ['13010112']).matched, ['13010112']);
  assert.deepEqual(matchedTerms('нет числа', ['391']).missing, ['391']);
});

test('text: deterministic local context truncation keeps 60/40 and a marker', () => {
  const input = 'abcdefghij'.repeat(4000); // 40 000 chars
  const result = truncateContextForLocal(input, truncation);
  assert.equal(result.truncated, true);
  assert.equal(result.originalChars, 40000);
  assert.equal(result.keptChars, truncation.budget_chars);
  assert.ok(result.text.includes(truncation.marker));
  assert.ok([...result.text].length <= truncation.budget_chars + [...truncation.marker].length);
  assert.ok(result.text.startsWith('abcdefghij'));
  assert.ok(result.text.endsWith('abcdefghij'));
  const small = truncateContextForLocal('short context', truncation);
  assert.equal(small.truncated, false);
  assert.equal(small.text, 'short context');
});

test('text: degenerate statistics detect repetition', () => {
  const repeated = degenerateStats('да да да да да да да да да да');
  assert.ok(repeated.uniqueRatio < 0.25);
  assert.ok(repeated.maxRepeated5Gram >= 2);
  const normal = degenerateStats('Это обычный ответ с достаточным разнообразием слов и чисел 391.');
  assert.ok(normal.uniqueRatio > 0.25);
});

test('text: response normalization handles fences, prose and double-encoded JSON', () => {
  const payload = '{"answer":"391","confidence":0.95,"uncertain":false,"kind":"math"}';
  const fenced = normalizeResponseText(`\uFEFF\`\`\`json\n${payload}\n\`\`\``);
  assert.equal(fenced.parsed.answer, '391');
  const prose = normalizeResponseText(`Вот ответ: ${payload} Спасибо.`);
  assert.equal(prose.parsed.answer, '391');
  const double = normalizeResponseText(JSON.stringify(payload));
  assert.equal(double.unwrappedAnswer, true);
  assert.equal(double.parsed.answer, '391');
  const invalid = normalizeResponseText('not json at all');
  assert.equal(invalid.parsed, null);
  assert.equal(invalid.parseError, 'invalid_json');
  const extra = normalizeResponseText(
    '{"answer":"ok","confidence":0.9,"uncertain":false,"kind":"general","note":"x"}',
  );
  assert.deepEqual(extra.extraFields, ['note']);
});

test('text: deterministic percentile', () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 95), 4);
  assert.equal(percentile([], 50), null);
});
