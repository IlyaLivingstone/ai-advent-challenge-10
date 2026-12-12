import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { buildPrompt, renderHistory } from '../src/prompt.js';

const config = loadConfig();
const forbidden = config.routing.prompt.forbidden_terms;

test('prompt: format-only system prompt has no routing terms', () => {
  const lower = config.prompt.toLowerCase();
  for (const term of forbidden) {
    assert.equal(lower.includes(term.toLowerCase()), false, `prompt must not contain "${term}"`);
  }
  assert.ok(!config.prompt.includes('0.75'), 'prompt must not contain the frozen threshold');
});

test('prompt: required terms and expected routes never enter the prompt', () => {
  const q01 = config.requestsById.get('q01');
  const built = buildPrompt({
    config,
    question: q01.question,
    context: null,
    history: [],
  });
  assert.equal(built.system, config.prompt);
  assert.equal(built.messages.length, 2);
  assert.equal(built.messages[0].role, 'system');
  assert.equal(built.messages[1].role, 'user');
  assert.ok(!built.user.includes('391'), 'required term leaked into the prompt');
  assert.ok(!built.user.includes('local_ok'), 'expected reason leaked into the prompt');
  assert.ok(!built.user.includes('threshold'));
});

test('prompt: context block and history are assembled from the shared template', () => {
  const built = buildPrompt({
    config,
    question: 'Вопрос?',
    context: 'КОНТЕКСТ',
    history: [
      { role: 'user', content: 'первый' },
      { role: 'assistant', content: 'ответ' },
    ],
  });
  assert.ok(built.user.includes('user: первый\nassistant: ответ\n'));
  assert.ok(built.user.includes('Вопрос?'));
  assert.ok(built.user.includes('<context>\nКОНТЕКСТ\n</context>'));
});

test('prompt: history is capped at the last four turns', () => {
  const history = Array.from({ length: 8 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `turn-${index}`,
  }));
  const rendered = renderHistory(history, { maxTurns: 4 });
  assert.ok(rendered.includes('turn-4'));
  assert.ok(rendered.includes('turn-7'));
  assert.ok(!rendered.includes('turn-3'));
  assert.equal(rendered.trim().split('\n').length, 4);
});
