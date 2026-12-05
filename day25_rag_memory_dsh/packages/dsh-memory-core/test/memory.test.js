import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MemoryStore,
  MemoryUpdater,
  extractClarified,
  extractConstraints,
  parseMemoryResponse,
} from '../src/memory.js';

const A01 = 'Хочу разобраться с приёмом RC_DR в rc-robot-transport-srv. Объясни по корпусу, '
  + 'со ссылками на источники: что делает правило SftpFileDRInbound и почему приём RC_DR '
  + 'выключен по умолчанию? Отвечай только по корпусу, без выдумок; используй индекс S1 и topK=5.';
const A03 = 'А как его включить? Уточняю: по умолчанию его нет, значит нужен ручной SQL.';
const A06 = 'А по какому шаблону имён он принимает файлы? Уточняю: интересует именно DR, не F.';
const A14 = 'Какие значения file_type разрешены в метриках правила? Уточняю: интересуют только '
  + 'значения словаря, без имён файлов.';
const B05 = 'А что именно измеряет эта метрика? Уточни, что это retrieval-only.';
const B10 = 'А какие у него слабые места? Меня интересуют ограничения, а не метод.';
const B13 = 'Что именно Grounded@k не измеряет?';
const B14 = 'Как нормализуют текст перед проверкой вхождения ответа? Уточняю: интересует именно '
  + 'нормализация для проверки.';

function store(options = {}) {
  return new MemoryStore({ now: () => '2026-12-04T20:30:00.000Z', ...options });
}

test('goal is the normalized first visible user message and constraints are extracted', () => {
  const memory = store();
  const snapshot = memory.applyUserTurn('s1', { turn: 1, text: A01 });
  assert.ok(snapshot.goal);
  assert.equal(snapshot.goal.sourceTurn, 1);
  assert.ok(snapshot.goal.text.length <= 400);
  assert.ok(snapshot.goal.text.startsWith('Хочу разобраться'));
  const kinds = new Set(snapshot.constraints.map((entry) => entry.kind));
  for (const kind of ['corpus_only', 'sources', 'no_invention', 'index', 'topk']) {
    assert.ok(kinds.has(kind), `missing constraint ${kind}`);
  }
  assert.ok(snapshot.constraints.some((entry) => entry.text === 'index S1'));
  assert.ok(snapshot.constraints.some((entry) => entry.text === 'topK=5'));
  assert.equal(snapshot.goalChangedCount, 0);
  assert.deepEqual(memory.serialize('s1'), {
    goal: snapshot.goal.text,
    constraints: snapshot.constraints.map((entry) => entry.text),
    clarified: [],
  });
});

test('explicit clarifications are extracted and "что именно" is not a clarification', () => {
  const memory = store();
  memory.applyUserTurn('s1', { turn: 1, text: A01 });
  const third = memory.applyUserTurn('s1', { turn: 3, text: A03 });
  assert.ok(third.clarified.some((entry) => entry.text.includes('по умолчанию')));
  assert.ok(third.clarified.some((entry) => /SQL/u.test(entry.text)));

  memory.applyUserTurn('s1', { turn: 5, text: A06 });
  const sixth = memory.applyUserTurn('s1', { turn: 6, text: A14 });
  assert.ok(sixth.clarified.some((entry) => /именно DR, не F|DR, не F/u.test(entry.text)));
  assert.ok(sixth.clarified.some((entry) => /значения словаря/u.test(entry.text)));

  const interrogative = extractClarified(B05);
  assert.ok(!interrogative.some((entry) => /измеряет эта метрика/u.test(entry.text)));
  assert.ok(interrogative.some((entry) => /retrieval-only/u.test(entry.text)));
  assert.deepEqual(extractClarified(B13), []);
});

test('interest clauses become both constraints and clarifications', () => {
  const constraints = extractConstraints(B10);
  assert.ok(constraints.some((entry) => entry.kind === 'interest'
    && /ограничения, а не метод/u.test(entry.text)));
  const clarified = extractClarified(B10);
  assert.ok(clarified.some((entry) => /ограничения, а не метод/u.test(entry.text)));
});

test('constraint and clarification lists dedupe and cap', () => {
  const memory = store();
  memory.applyUserTurn('s1', { turn: 1, text: A01 });
  memory.applyUserTurn('s2', { turn: 2, text: A01 });
  const first = memory.get('s1').constraints.length;
  memory.applyUserTurn('s1', { turn: 2, text: A01 });
  assert.equal(memory.get('s1').constraints.length, first);

  const many = Array.from({ length: 15 }, (_, index) => `Интересует тема номер ${index}.`).join(' ');
  const snapshot = memory.applyUserTurn('s3', { turn: 1, text: many });
  assert.ok(snapshot.constraints.length <= 12);

  const long = `Интересует ${'а'.repeat(300)}`;
  const truncated = memory.applyUserTurn('s4', { turn: 1, text: long });
  const longEntry = truncated.constraints.find((entry) => entry.kind === 'interest');
  assert.ok(longEntry);
  assert.ok(longEntry.text.length <= 200);

  const longClarified = memory.applyUserTurn('s5', {
    turn: 1,
    text: `Уточняю: ${'б'.repeat(400)}`,
  });
  assert.ok(longClarified.clarified[0].text.length <= 300);
});

test('goal persists across turns and changes only on an explicit new goal', () => {
  const memory = store();
  memory.applyUserTurn('s1', { turn: 1, text: A01 });
  const goal = memory.get('s1').goal.text;
  const second = memory.applyUserTurn('s1', { turn: 2, text: 'Какие предпосылки?' });
  assert.equal(second.goal.text, goal);
  assert.equal(second.goalChangedCount, 0);

  const changed = memory.applyUserTurn('s1', {
    turn: 3,
    text: 'Новая цель: разобраться с приёмом RC_F и его правилом.',
  });
  assert.match(changed.goal.text, /приёмом RC_F/u);
  assert.equal(changed.goal.sourceTurn, 3);
  assert.equal(changed.goalChangedCount, 1);
  // Constraints/clarified from previous turns stay with the session.
  assert.ok(changed.constraints.length >= 5);

  const again = memory.applyUserTurn('s1', {
    turn: 4,
    text: 'Новая цель: разобраться с приёмом RC_F и его правилом.',
  });
  assert.equal(again.goalChangedCount, 1);
});

test('goal is truncated to 400 characters', () => {
  const memory = store();
  const snapshot = memory.applyUserTurn('s1', { turn: 1, text: 'а'.repeat(600) });
  assert.equal(snapshot.goal.text.length, 400);
});

test('memory is per session and summary has no text fields', () => {
  const memory = store();
  memory.applyUserTurn('a', { turn: 1, text: A01 });
  memory.applyUserTurn('b', { turn: 1, text: 'Понять, как chunk size влияет на groundedness.' });
  assert.notEqual(memory.get('a').goal.text, memory.get('b').goal.text);
  assert.deepEqual(Object.keys(memory.summary('a')).sort(), [
    'clarifiedCount', 'constraintsCount', 'goalChangedCount', 'goalSet',
  ]);
  assert.equal(memory.summary('missing').goalSet, false);
  memory.reset('a');
  assert.equal(memory.has('a'), false);
});

test('memory rejects missing session, invalid turn and empty text', () => {
  const memory = store();
  assert.throws(() => memory.applyUserTurn('', { turn: 1, text: A01 }), /sessionId/u);
  assert.throws(() => memory.applyUserTurn('s1', { turn: 0, text: A01 }), /turn/u);
  assert.throws(() => memory.applyUserTurn('s1', { turn: 1, text: '  ' }), /пустая/u);
});

test('memory never stores assistant answers (only user turns can be applied)', () => {
  const memory = store();
  memory.applyUserTurn('s1', { turn: 1, text: A01 });
  const serialized = memory.serialize('s1');
  const all = JSON.stringify(serialized);
  assert.ok(!all.includes('Правило SftpFileDRInbound обрабатывает RC_DR-файлы'));
  assert.ok(serialized.goal.startsWith('Хочу разобраться'));
});

/* -------------------------- gated LLM memory -------------------------- */

function fakeLlm(chunks, options = {}) {
  let calls = 0;
  let lastRequest = null;
  return {
    get calls() { return calls; },
    get lastRequest() { return lastRequest; },
    async *stream(request) {
      calls += 1;
      lastRequest = request;
      if (options.error) throw options.error;
      for (const chunk of chunks) yield chunk;
    },
  };
}

const SUCCESS_CHUNKS = [
  {
    type: 'text-delta',
    text: JSON.stringify({
      goal: 'Разобраться с правилом SftpFileDRInbound и приёмом RC_DR.',
      constraints_add: ['index S2', 'topK=7'],
      clarified_add: ['это retrieval-only'],
      goal_changed: false,
    }),
  },
  { type: 'finish', reason: { kind: 'stop' } },
];

test('MemoryUpdater deterministic mode does not call the LLM', async () => {
  const llm = fakeLlm(SUCCESS_CHUNKS);
  const memory = store();
  const updater = new MemoryUpdater({ llm, allowLiveLlm: true });
  const result = await updater.update(memory, { sessionId: 's1', turn: 1, text: A01 });
  assert.equal(result.mode, 'deterministic');
  assert.equal(llm.calls, 0);
  assert.ok(result.memory.goal);
});

test('MemoryUpdater LLM mode is refused without the live gate', async () => {
  const llm = fakeLlm(SUCCESS_CHUNKS);
  const memory = store();
  const updater = new MemoryUpdater({ llm, allowLiveLlm: false });
  await assert.rejects(
    () => updater.update(memory, { sessionId: 's1', turn: 1, text: A01, mode: 'llm' }),
    (error) => error.code === 'llm_not_permitted',
  );
  assert.equal(llm.calls, 0);
  assert.equal(memory.has('s1'), false);
});

test('MemoryUpdater LLM mode adds validated constraints/clarifications', async () => {
  const llm = fakeLlm(SUCCESS_CHUNKS);
  const memory = store();
  const updater = new MemoryUpdater({ llm, allowLiveLlm: true });
  const result = await updater.update(memory, {
    sessionId: 's1',
    turn: 1,
    text: A01,
    mode: 'llm',
  });
  assert.equal(result.mode, 'llm');
  assert.equal(result.degraded, undefined);
  assert.ok(result.memory.constraints.some((entry) => entry.text === 'index S2'));
  assert.ok(result.memory.constraints.some((entry) => entry.text === 'topK=7'));
  assert.ok(result.memory.clarified.some((entry) => entry.text === 'это retrieval-only'));
  assert.equal(llm.calls, 1);
  assert.equal(llm.lastRequest.temperature, 0);
  assert.equal(llm.lastRequest.maxTokens, 1000);
  assert.match(llm.lastRequest.system, /ТОЛЬКО JSON/u);
});

test('MemoryUpdater falls back on invalid model JSON with a safe diagnostic', async () => {
  const llm = fakeLlm([
    { type: 'text-delta', text: '{"goal": 42}' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]);
  const memory = store();
  const updater = new MemoryUpdater({ llm, allowLiveLlm: true });
  const result = await updater.update(memory, {
    sessionId: 's1',
    turn: 1,
    text: A01,
    mode: 'llm',
  });
  assert.equal(result.degraded, true);
  assert.equal(result.diagnostic.stage, 'schema');
  assert.ok(result.memory.goal);
  assert.ok(!JSON.stringify(result.diagnostic).includes('42'));
});

test('parseMemoryResponse enforces the strict schema', () => {
  assert.deepEqual(parseMemoryResponse(JSON.stringify({
    goal: null,
    constraints_add: ['index S1'],
    clarified_add: [],
    goal_changed: false,
  })), {
    goal: null,
    constraintsAdd: ['index S1'],
    clarifiedAdd: [],
    goalChanged: false,
  });
  const invalid = [
    'not json',
    JSON.stringify({ goal: 1, constraints_add: [], clarified_add: [], goal_changed: false }),
    JSON.stringify({ goal: null, constraints_add: 'x', clarified_add: [], goal_changed: false }),
    JSON.stringify({ goal: null, constraints_add: [], clarified_add: [], goal_changed: 'no' }),
    JSON.stringify({ goal: 'а'.repeat(401), constraints_add: [], clarified_add: [], goal_changed: false }),
  ];
  for (const text of invalid) {
    assert.throws(() => parseMemoryResponse(text), /невалидный ответ модели/u);
  }
});
