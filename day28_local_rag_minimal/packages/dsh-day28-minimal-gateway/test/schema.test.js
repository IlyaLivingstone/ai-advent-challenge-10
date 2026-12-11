import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  ABSTAIN_ANSWER,
  CLARIFICATION_TEMPLATE,
  extractStructuredObject,
  parseStructuredAnswer,
  validateStructuredAnswer,
} from '../src/rag/structured.js';
import { LLM_SYSTEM_PROMPT, REPAIR_TEMPLATE } from '../src/rag/generation.js';
import { answeredDraft, abstainDraft } from './helpers.js';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

test('schema: fixed system prompt and repair line are pinned', () => {
  assert.equal(
    sha256(LLM_SYSTEM_PROMPT),
    '97e3754b469de2d946af2a121135c58b8d86c11a71cdf63454b10385e0d82a95',
  );
  assert.equal(
    sha256(REPAIR_TEMPLATE),
    '7cbb6c8e7ea6b8fa656af7f0b42c4cac46311c7b755378e8240f4de6578db7eb',
  );
  assert.match(LLM_SYSTEM_PROMPT, /Отвечай ТОЛЬКО по предоставленным/);
  assert.match(LLM_SYSTEM_PROMPT, /20–400 символов/);
});

test('schema: valid answered and abstain answers normalize', () => {
  const answered = validateStructuredAnswer(answeredDraft());
  assert.equal(answered.status, 'answered');
  assert.equal(answered.sources.length, 1);
  assert.equal(answered.quotes.length, 1);
  assert.equal(answered.clarification, null);

  const abstain = validateStructuredAnswer(abstainDraft());
  assert.equal(abstain.status, 'abstain');
  assert.equal(abstain.answer, ABSTAIN_ANSWER);
  assert.equal(abstain.sources.length, 0);
  assert.equal(abstain.quotes.length, 0);
  assert.equal(abstain.clarification, CLARIFICATION_TEMPLATE);
});

test('schema: invalid clarification falls back to the canonical template', () => {
  const draft = abstainDraft({ clarification: 'нет вопроса без знака' });
  const abstain = validateStructuredAnswer(draft);
  assert.equal(abstain.clarification, CLARIFICATION_TEMPLATE);
  const withMarker = abstainDraft({ clarification: 'Это про [1] модуль?' });
  assert.equal(validateStructuredAnswer(withMarker).clarification, CLARIFICATION_TEMPLATE);
  const withChunkId = abstainDraft({ clarification: 'Речь про 0000000000000001?' });
  assert.equal(validateStructuredAnswer(withChunkId).clarification, CLARIFICATION_TEMPLATE);
});

test('schema: strict keys and types are not repaired silently', () => {
  assert.throws(
    () => validateStructuredAnswer({ ...answeredDraft(), extra: true }),
    /лишний ключ/,
  );
  const missing = answeredDraft();
  delete missing.quotes;
  assert.throws(() => validateStructuredAnswer(missing), /отсутствует ключ/);
  assert.throws(() => validateStructuredAnswer({ ...answeredDraft(), sources: null }), /sources/);
  assert.throws(() => validateStructuredAnswer({ ...answeredDraft(), status: 'error' }), /status/);
  assert.throws(
    () => validateStructuredAnswer({ ...answeredDraft(), clarification: 'почему?' }),
    /clarification/,
  );
  assert.throws(() => validateStructuredAnswer({ ...answeredDraft(), answer: '' }), /answer/);
});

test('schema: exactly one JSON object is extracted from fence or prose', () => {
  const text = JSON.stringify(answeredDraft());
  const fenced = extractStructuredObject(`\`\`\`json\n${text}\n\`\`\``);
  assert.equal(fenced.shape, 'fenced_object');
  const prose = extractStructuredObject(`Ответ: ${text} Готово.`);
  assert.equal(prose.shape, 'prose_wrapped');
  assert.throws(
    () => extractStructuredObject(`${text}\n${text}`),
    /несколько JSON-объектов/,
  );
  assert.throws(() => extractStructuredObject('не json'), /не JSON/);
  assert.throws(() => extractStructuredObject('{"status":'), /незакрытый/);
  assert.throws(() => parseStructuredAnswer('[1,2,3]'), /не является JSON-объектом/);
});
