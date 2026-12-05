import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  extractAgentHistory,
  extractHistory,
  historyEntryFromEvent,
  latestHumanQuestion,
  latestHumanQuestionFromEvents,
  messageText,
} from '../src/history.js';

function userEvent(text, sourceKind = 'user') {
  return {
    type: 'user/message',
    data: { message: { role: 'user', source: { kind: sourceKind }, content: [{ type: 'text', text }] } },
  };
}

function assistantEvent(text, sourceKind = 'agent') {
  return {
    type: 'assistant/message',
    data: { message: { role: 'assistant', source: { kind: sourceKind }, content: [{ type: 'text', text }] } },
  };
}

function agentWith(events) {
  return { id: 'session-1', session: { snapshotEvents: () => events } };
}

test('history keeps visible user/assistant turns and drops tool/system/injected events', () => {
  const events = [
    userEvent('Первый вопрос'),
    assistantEvent('Первый ответ'),
    { type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'system text' }] } } },
    userEvent('Инжект', 'injected'),
    userEvent('Инструмент', 'tool'),
    assistantEvent('Внутренний ответ', 'agent-inject'),
    assistantEvent('Инструментальный ответ', 'tool'),
    { type: 'tool/result', data: { result: 'x' } },
    userEvent('Второй вопрос'),
    assistantEvent('Второй ответ'),
  ];
  assert.deepEqual(extractHistory(events), [
    { role: 'user', text: 'Первый вопрос' },
    { role: 'assistant', text: 'Первый ответ' },
    { role: 'user', text: 'Второй вопрос' },
    { role: 'assistant', text: 'Второй ответ' },
  ]);
});

test('history accepts direct message payloads and string content blocks', () => {
  const events = [
    { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: 'прямой текст' } },
    {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          source: { kind: 'agent' },
          content: [{ type: 'text', text: 'часть 1' }, { type: 'tool-call' }, { type: 'text', text: 'часть 2' }],
        },
      },
    },
  ];
  assert.deepEqual(extractHistory(events), [
    { role: 'user', text: 'прямой текст' },
    { role: 'assistant', text: 'часть 1\nчасть 2' },
  ]);
});

test('assistant messages without visible text are skipped', () => {
  const events = [
    userEvent('Вопрос'),
    {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          source: { kind: 'agent' },
          content: [{ type: 'tool-call', name: 'memory_search' }],
        },
      },
    },
    assistantEvent('Ответ'),
  ];
  assert.deepEqual(extractHistory(events), [
    { role: 'user', text: 'Вопрос' },
    { role: 'assistant', text: 'Ответ' },
  ]);
});

test('history is capped at the newest 12 messages', () => {
  const events = [];
  for (let index = 1; index <= 20; index += 1) events.push(userEvent(`сообщение ${index}`));
  const history = extractHistory(events);
  assert.equal(history.length, 12);
  assert.equal(history[0].text, 'сообщение 9');
  assert.equal(history.at(-1).text, 'сообщение 20');
});

test('history character cap truncates the oldest kept message and preserves order', () => {
  const events = [];
  for (let index = 1; index <= 9; index += 1) events.push(userEvent(String(index).repeat(800)));
  const history = extractHistory(events);
  const total = history.reduce((sum, entry) => sum + entry.text.length, 0);
  assert.ok(total <= 6000, `total ${total}`);
  assert.equal(history.length, 8);
  assert.equal(history.at(-1).text, '9'.repeat(800));
  assert.equal(history[0].text.length, 400);
});

test('empty and malformed event lists produce empty history', () => {
  assert.deepEqual(extractHistory([]), []);
  assert.deepEqual(extractHistory(null), []);
  assert.deepEqual(extractHistory([{ type: 'user/message' }, null, {}, { type: 'x' }]), []);
});

test('latest human question ignores assistant and injected messages', () => {
  const events = [
    userEvent('Первый'),
    assistantEvent('Ответ'),
    userEvent('Инжект', 'injected'),
    assistantEvent('Ещё ответ'),
  ];
  assert.equal(latestHumanQuestionFromEvents(events), 'Первый');
  assert.equal(latestHumanQuestion(agentWith(events)), 'Первый');
  assert.equal(latestHumanQuestion({}), null);
});

test('agent history reads snapshotEvents and tolerates a missing session', () => {
  const events = [userEvent('Вопрос'), assistantEvent('Ответ')];
  assert.deepEqual(extractAgentHistory(agentWith(events)), [
    { role: 'user', text: 'Вопрос' },
    { role: 'assistant', text: 'Ответ' },
  ]);
  assert.deepEqual(extractAgentHistory(null), []);
  assert.deepEqual(extractAgentHistory({ session: {} }), []);
});

test('messageText and historyEntryFromEvent handle invalid input', () => {
  assert.equal(messageText(null), '');
  assert.equal(historyEntryFromEvent(null), null);
  assert.equal(historyEntryFromEvent({ type: 'user/message', data: { message: { role: 'system' } } }), null);
});
