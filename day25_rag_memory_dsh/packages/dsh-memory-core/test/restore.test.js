import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTHORED_GROUNDED_METRIC,
  RestoreService,
  deterministicRestore,
  findMetricEntity,
} from '../src/restore.js';

const GOAL_A = 'Разобраться, как работает приём RC_DR в rc-robot-transport-srv: что делает '
  + 'правило SftpFileDRInbound, как его включить и выключить, какие нужны предпосылки и как '
  + 'за ним наблюдать; отвечать только по корпусу, с источниками.';
const GOAL_B = 'Понять, как фиксированный размер чанка влияет на retrieval groundedness '
  + 'в исследовании chunk size на SQuAD v1.1; отвечать только по корпусу, с источниками.';

const A01 = 'Хочу разобраться с приёмом RC_DR в rc-robot-transport-srv. Объясни по корпусу, '
  + 'со ссылками на источники: что делает правило SftpFileDRInbound и почему приём RC_DR '
  + 'выключен по умолчанию? Отвечай только по корпусу, без выдумок; используй индекс S1 и topK=5.';
const A02 = 'Какие предпосылки должны быть выполнены, прежде чем включать правило? Перечисли по пунктам.';
const A03 = 'А как его включить? Уточняю: по умолчанию его нет, значит нужен ручной SQL.';
const A04 = 'Как выключить правило и что будет с уже забранными оригиналами, журналом и Kafka-событиями?';
const A05 = 'Какие метрики смотреть после включения?';
const A06 = 'А по какому шаблону имён он принимает файлы? Уточняю: интересует именно DR, не F.';
const A07 = 'Что происходит в BPMN-процессе SftpFileDRInbound после загрузки DR-файлов?';
const A08 = 'А если ready=false?';
const A09 = 'Куда попадают out-of-scope D-файлы и остаются ли они в SORT?';
const A10 = 'А какие именно?';

const B01 = 'Хочу понять, как в исследовании про chunk size влияет фиксированный размер чанка '
  + 'на retrieval groundedness в RAG. Объясни по корпусу, со ссылками на источники, о чём это '
  + 'исследование и какой у него главный вывод. Отвечай только по корпусу, без выдумок; '
  + 'используй index S1 и topK=5.';
const B02 = 'Какие три конфигурации чанков сравнивают и на каком датасете?';
const B03 = 'А сколько в каждой?';
const B04 = 'Какая embedding-модель и какой индекс используются для поиска?';
const B05 = 'А что именно измеряет эта метрика? Уточни, что это retrieval-only.';
const B06 = 'На каком датасете и сколько QA-пар в выборке, как их отбирали?';
const B07 = 'Какие результаты при k=1 для small, medium и large?';
const B08 = 'А если брать больше?';
const B09 = 'Почему большие чанки чуть лучше только при k=1 и почему при k≥2 различия исчезают?';
const B10 = 'А какие у него слабые места? Меня интересуют ограничения, а не метод.';
const B11 = 'Какую практическую рекомендацию дают авторы для коротких контекстов?';
const B12 = 'А что предлагают делать дальше?';
const B13 = 'Что именно Grounded@k не измеряет?';

const ANSWER_A = 'Правило SftpFileDRInbound обрабатывает RC_DR-файлы и не входит в поставку '
  + 'по умолчанию; включается ручным SQL в transport.sftp_rules.';
const ANSWER_B = 'Исследование сравнивает small/medium/large чанки; Grounded@k измеряет '
  + 'retrieval groundedness.';

function memory(goal, extra = {}) {
  return { goal: { text: goal, sourceTurn: 1 }, constraints: [], clarified: [], ...extra };
}

function history(turns) {
  const entries = [];
  for (const [user, assistant] of turns) {
    entries.push({ role: 'user', text: user });
    if (assistant) entries.push({ role: 'assistant', text: assistant });
  }
  return entries;
}

function restore(originalQuestion, turns, goal, extra = {}) {
  return deterministicRestore({
    originalQuestion,
    history: [...history(turns), { role: 'user', text: originalQuestion }],
    memory: memory(goal, extra),
  });
}

test('standalone questions pass through unchanged', () => {
  for (const question of [A01, A02, A04, A07, A09, B01, B02, B04, B06, B07, B09, B11, B13]) {
    const result = restore(question, [[A01, ANSWER_A]], GOAL_A);
    assert.equal(result.question, question, question);
    assert.equal(result.changed, false, question);
    assert.equal(result.reason, 'standalone', question);
    assert.equal(result.fallback, false, question);
  }
});

test('resolves an object pronoun to the salient rule from history', () => {
  const result = restore(A03, [[A01, ANSWER_A], [A02, 'Сначала проверь предпосылки.']], GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_pronoun');
  assert.match(result.question, /Как включить правило SftpFileDRInbound\?/u);
  assert.ok(result.question.includes('SQL'));
  assert.ok(!result.question.includes('transport.sftp_rules'));
});

test('resolves a subject pronoun without inventing a new rule', () => {
  const result = restore(A06, [[A05, 'Метрики наблюдаемости.'], [A04, ANSWER_A]], GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_pronoun');
  assert.match(result.question, /правило SftpFileDRInbound принимает файлы/u);
  assert.ok(result.question.includes('именно DR, не F'));
});

test('completes a metric ellipsis with the rule from task memory', () => {
  const result = restore(A05, [[A03, ANSWER_A], [A04, ANSWER_A]], GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /после включения правила SftpFileDRInbound\?/u);
});

test('resolves a condition ellipsis with the BPMN process topic', () => {
  const result = restore(A08, [[A06, ANSWER_A], [A07, 'BPMN-процесс SftpFileDRInbound ...']], GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /Как ведёт себя BPMN-процесс SftpFileDRInbound при ready=false\?/u);
});

test('resolves "какие именно" to the previous out-of-scope focus', () => {
  const result = restore(A10, [[A09, 'Out-of-scope D-файлы остаются в SORT.']], GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /Какие именно out-of-scope D-файлы\?/u);
});

test('completes "сколько в каждой" from the previous configuration question', () => {
  const result = restore(B03, [[B01, ANSWER_B], [B02, 'Три конфигурации.']], GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /Сколько в каждой из трёх конфигураций чанков\?/u);
});

test('resolves a demonstrative reference to the metric from task memory', () => {
  const result = restore(B05, [[B03, 'Размеры 200/400/800 слов.'], [B04, ANSWER_B]], GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_reference');
  assert.match(result.question, /Что именно измеряет метрика Grounded@k\?/u);
  assert.ok(result.question.includes('retrieval-only'));
});

// t5 F1 regression: the smoke history has user turns plus neutral assistant
// placeholders, so the only metric wording is "retrieval groundedness" from
// the goal. Restore must still use the authored @k metric form.
test('b05 resolves the authored @k metric when history only has generic groundedness', () => {
  const neutral = 'Ответ по источникам.';
  const turns = [
    [B01, neutral],
    [B02, neutral],
    [B03, neutral],
    [B04, neutral],
  ];
  const result = restore(B05, turns, GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_reference');
  assert.match(result.question, /метрика Grounded@k \/ Answer-in-Context@k\?/u);
  assert.ok(!result.question.includes('retrieval groundedness'));
});

test('b05 finds an @k metric name introduced several assistant turns earlier', () => {
  const neutral = 'Ответ по источникам.';
  const turns = [
    [B01, 'Главная метрика исследования — Answer-in-Context@k (evidence recall).'],
    [B02, neutral],
    [B03, neutral],
    [B04, neutral],
  ];
  const result = restore(B05, turns, GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_reference');
  assert.match(result.question, /метрика Answer-in-Context@k\?/u);
});

test('b05 keeps both authored @k metric names when both are visible', () => {
  const turns = [
    [B01, 'Определение: Grounded@k / Answer-in-Context@k измеряет evidence recall.'],
    [B02, 'Ответ.'],
    [B03, 'Ответ.'],
    [B04, 'Ответ.'],
  ];
  const result = restore(B05, turns, GOAL_B);
  assert.match(result.question, /метрика Grounded@k \/ Answer-in-Context@k\?/u);
});

test('b05 supports numeric @k forms and mixed case/spacing', () => {
  const numeric = restore(B05, [[B01, 'Результаты: Grounded@4 = 95.0%.']], GOAL_B);
  assert.match(numeric.question, /метрика Grounded@4\?/u);

  const spaced = restore(B05, [[B01, 'Метрика grounded @ K определена ниже.']], GOAL_B);
  assert.match(spaced.question, /метрика Grounded@k\?/u);

  const aicNumeric = restore(B05, [[B01, 'Answer in Context @ 2 = 91.0%.']], GOAL_B);
  assert.match(aicNumeric.question, /метрика Answer-in-Context@2\?/u);
});

test('findMetricEntity normalizes authored metric forms', () => {
  assert.equal(
    findMetricEntity(['Grounded@k / Answer-in-Context@k']),
    'Grounded@k / Answer-in-Context@k',
  );
  assert.equal(findMetricEntity(['grounded @ K']), 'Grounded@k');
  assert.equal(findMetricEntity(['Grounded@1']), 'Grounded@1');
  assert.equal(findMetricEntity(['Answer in Context @ 2']), 'Answer-in-Context@2');
  assert.equal(findMetricEntity(['retrieval groundedness']), AUTHORED_GROUNDED_METRIC);
  assert.equal(findMetricEntity(['ответ без метрики']), null);
  assert.equal(findMetricEntity(null), null);
});

test('completes "если брать больше" with k and the configuration list', () => {
  const result = restore(B08, [[B05, ANSWER_B], [B06, '300 QA-пар.'], [B07, '84.3/84.7%.']], GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /при большем k для small, medium и large\?/u);
});

test('resolves "у него" to the study, not to a corpus fact', () => {
  const result = restore(B10, [[B09, 'Различия исчезают при k≥2.']], GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_pronoun');
  assert.match(result.question, /слабые места у исследования chunk size\?/u);
  assert.ok(result.question.includes('ограничения, а не метод'));
});

test('resolves "что предлагают делать дальше" to the study authors', () => {
  const result = restore(B12, [[B10, ANSWER_B], [B11, 'Для коротких контекстов — large.']], GOAL_B);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_ellipsis');
  assert.match(result.question, /авторы исследования chunk size\?/u);
});

test('empty history cannot resolve a follow-up and reports insufficientHistory', () => {
  const result = deterministicRestore({ originalQuestion: A03, history: [], memory: null });
  assert.equal(result.question, A03);
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'fallback');
  assert.equal(result.fallback, true);
  assert.equal(result.insufficientHistory, true);
});

test('invalid and oversized input falls back to the original question', () => {
  for (const value of ['', 'ok', null, undefined, 'x'.repeat(1001)]) {
    const result = deterministicRestore({ originalQuestion: value, history: [], memory: null });
    assert.equal(result.changed, false);
    assert.equal(result.reason, 'fallback');
    assert.equal(result.fallback, true);
  }
});

test('restore is deterministic and uses at most the caps', () => {
  const input = {
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
  };
  const first = deterministicRestore(input);
  const second = deterministicRestore(input);
  assert.deepEqual(first, second);
  assert.ok(first.question.length <= 1000);
});

test('only recent history matters for pronoun resolution', () => {
  const turns = [];
  for (let index = 1; index <= 18; index += 1) {
    turns.push([`Старое сообщение ${index} про что-то другое.`, 'Ответ.']);
  }
  turns.push(['Обсудили правило SftpFileDRInbound.', 'Хорошо.']);
  const result = restore(A03, turns, GOAL_A);
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_pronoun');
  assert.match(result.question, /SftpFileDRInbound/u);
});

test('questionHint cannot introduce an entity absent from history', () => {
  const result = deterministicRestore({
    originalQuestion: A03,
    history: [{ role: 'user', text: 'Обсудим что-нибудь другое.' }],
    memory: null,
    questionHint: 'SftpFileDRInbound',
  });
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'fallback');
  assert.ok(!result.question.includes('SftpFileDRInbound'));
});

/* -------------------------- gated LLM restore -------------------------- */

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

const LLM_SUCCESS_CHUNKS = [
  {
    type: 'text-delta',
    text: '{"question":"Как включить правило SftpFileDRInbound?","changed":true,"reason":"resolved_pronoun"}',
  },
  { type: 'finish', reason: { kind: 'stop' } },
];

test('LLM restore is refused without the live gate', async () => {
  const llm = fakeLlm(LLM_SUCCESS_CHUNKS);
  const service = new RestoreService({ llm, allowLiveLlm: false });
  await assert.rejects(
    () => service.restore({ originalQuestion: A03, history: [], memory: null, mode: 'llm' }),
    (error) => error.code === 'llm_not_permitted',
  );
  assert.equal(llm.calls, 0);
});

test('LLM restore uses temperature 0, maxTokens 1000 and the strict prompt', async () => {
  const llm = fakeLlm(LLM_SUCCESS_CHUNKS);
  const service = new RestoreService({ llm, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
    mode: 'llm',
  });
  assert.equal(result.mode, 'llm');
  assert.equal(result.changed, true);
  assert.equal(result.reason, 'resolved_pronoun');
  assert.match(result.question, /SftpFileDRInbound/u);
  assert.equal(llm.calls, 1);
  assert.equal(llm.lastRequest.temperature, 0);
  assert.equal(llm.lastRequest.maxTokens, 1000);
  assert.match(llm.lastRequest.system, /ТОЛЬКО JSON/u);
  assert.ok(!llm.lastRequest.system.includes('gold'));
});

test('LLM restore failure degrades to deterministic with a safe diagnostic', async () => {
  const llm = fakeLlm([], { error: Object.assign(new Error('boom prompt text'), { code: 'ETIMEDOUT' }) });
  const service = new RestoreService({ llm, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
    mode: 'llm',
  });
  assert.equal(result.mode, 'llm');
  assert.equal(result.degraded, true);
  assert.equal(result.changed, true);
  assert.match(result.question, /SftpFileDRInbound/u);
  assert.deepEqual(Object.keys(result.diagnostic).sort(), ['finish', 'httpClass', 'providerCode', 'stage']);
  assert.equal(result.diagnostic.stage, 'request');
  assert.equal(result.diagnostic.httpClass, 'network');
  assert.ok(!JSON.stringify(result.diagnostic).includes('prompt text'));
});

test('invalid LLM JSON falls back and keeps the diagnostic text-free', async () => {
  const llm = fakeLlm([
    { type: 'text-delta', text: 'not json at all' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]);
  const service = new RestoreService({ llm, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
    mode: 'llm',
  });
  assert.equal(result.degraded, true);
  assert.equal(result.diagnostic.stage, 'parse');
  assert.ok(!JSON.stringify(result).includes('not json at all'));
});

test('finish=max-tokens is treated as an LLM error', async () => {
  const llm = fakeLlm([
    { type: 'text-delta', text: '{"question":"…"' },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]);
  const service = new RestoreService({ llm, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
    mode: 'llm',
  });
  assert.equal(result.degraded, true);
  assert.equal(result.diagnostic.finish, 'max-tokens');
});

test('LLM answer must satisfy the restore schema', async () => {
  const cases = [
    ['}', 'parse'],
    ['{"question":"x","changed":true,"reason":"resolved_pronoun"}', 'schema'],
    ['{"question":"Как включить правило SftpFileDRInbound?","changed":"yes","reason":"resolved_pronoun"}', 'schema'],
    ['{"question":"Как включить правило SftpFileDRInbound?","changed":true,"reason":"unknown"}', 'schema'],
  ];
  for (const [text, stage] of cases) {
    const llm = fakeLlm([
      { type: 'text-delta', text },
      { type: 'finish', reason: { kind: 'stop' } },
    ]);
    const service = new RestoreService({ llm, allowLiveLlm: true });
    const result = await service.restore({
      originalQuestion: A03,
      history: history([[A01, ANSWER_A]]),
      memory: memory(GOAL_A),
      mode: 'llm',
    });
    assert.equal(result.degraded, true, text);
    assert.equal(result.diagnostic.stage, stage, text);
  }
});

test('LLM restore degrades safely when no LLM client is configured', async () => {
  const service = new RestoreService({ llm: null, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A03,
    history: history([[A01, ANSWER_A]]),
    memory: memory(GOAL_A),
    mode: 'llm',
  });
  assert.equal(result.degraded, true);
  assert.equal(result.diagnostic.providerCode, 'llm_unavailable');
  assert.equal(result.changed, true);
  assert.match(result.question, /SftpFileDRInbound/u);
});

test('deterministic mode never calls the LLM even when it is configured', async () => {
  const llm = fakeLlm(LLM_SUCCESS_CHUNKS);
  const service = new RestoreService({ llm, allowLiveLlm: true });
  const result = await service.restore({
    originalQuestion: A01,
    history: [],
    memory: null,
    mode: 'deterministic',
  });
  assert.equal(result.mode, 'deterministic');
  assert.equal(llm.calls, 0);
});
