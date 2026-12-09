import test from 'node:test';
import assert from 'node:assert/strict';

import { LifecycleRecord, LifecycleStore } from '../src/state.js';
import { LifecycleStateError } from '../src/errors.js';

function makeRecord(overrides = {}) {
  return new LifecycleRecord({
    id: 'r1',
    source: 'host',
    model: 'qwen2.5-coder:3b',
    sessionId: 's1',
    nowMs: 1_000,
    ...overrides,
  });
}

test('state machine: loading -> streaming -> done', () => {
  const record = makeRecord();
  assert.equal(record.state, 'loading');
  assert.equal(record.phase, 'model-load');

  record.markModelInMemory({ atMs: 1_250, sizeBytes: 123 });
  assert.equal(record.state, 'loading', 'model in /api/ps is not the end of loading');
  assert.equal(record.phase, 'prefill');
  assert.equal(record.loadDetectedMs, 250);

  assert.equal(record.addChunk({ type: 'text-delta', text: 'При', time: 1_800 }), record);
  assert.equal(record.state, 'streaming');
  assert.equal(record.phase, 'generate');
  assert.equal(record.firstChunkAtMs, 1_800);
  assert.equal(record.ttftMs, 800);

  record.addChunk({ type: 'text-delta', text: 'вет', time: 1_900 });
  assert.equal(record.chunks, 2);
  assert.equal(record.chars, 6);
  assert.equal(record.text, 'Привет');

  record.finish({ finishReason: 'stop', atMs: 2_500 });
  assert.equal(record.state, 'done');
  assert.equal(record.phase, 'done');
  assert.equal(record.durationMs, 1_500);
  assert.equal(record.partialText, '');
});

test('state machine: loading -> error and streaming -> aborted', () => {
  const failed = makeRecord({ id: 'r2' });
  failed.fail({ code: 'model_missing', message: 'Модель не установлена', providerText: '404', action: 'retry' }, 1_500);
  assert.equal(failed.state, 'error');
  assert.equal(failed.phase, 'error');
  assert.equal(failed.errorCode, 'model_missing');
  assert.equal(failed.durationMs, 500);

  const aborted = makeRecord({ id: 'r3' });
  aborted.addChunk({ type: 'text-delta', text: 'частичный', time: 1_400 });
  aborted.abort('user', 1_600);
  assert.equal(aborted.state, 'aborted');
  assert.equal(aborted.cancelReason, 'user');
  assert.equal(aborted.partialText, 'частичный');
  assert.equal(aborted.text, 'частичный', 'full visible text stays available for the panel');
});

test('state machine rejects illegal transitions', () => {
  const record = makeRecord();
  assert.throws(() => record.finish({ atMs: 1_100 }), LifecycleStateError);
  record.addChunk({ type: 'text-delta', text: 'x', time: 1_200 });
  record.finish({ atMs: 1_300 });
  assert.throws(() => record.abort('user', 1_400), LifecycleStateError);
  assert.throws(() => record.addChunk({ type: 'text-delta', text: 'late' }), LifecycleStateError);
});

test('chunk journal keeps every chunk and caps its projection', () => {
  const record = makeRecord();
  for (let index = 0; index < 5; index += 1) {
    record.addChunk({ type: 'text-delta', text: String(index), time: 1_100 + index });
  }
  assert.equal(record.chunks, 5);
  assert.equal(record.chunkLog.length, 5);
  assert.deepEqual(record.chunkLog.map(entry => entry.index), [0, 1, 2, 3, 4]);
  assert.equal(record.chunkLog[4].text, '4');
  assert.equal(record.toJSON().chunkLog.length, 5);
});

test('reasoning and tool-call chunks stream without polluting visible text', () => {
  const record = makeRecord();
  record.addChunk({ type: 'reasoning-delta', text: 'думаю', time: 1_200 });
  assert.equal(record.state, 'streaming');
  assert.equal(record.text, '');
  assert.equal(record.reasoning, 'думаю');
  record.addChunk({ type: 'tool-call-delta', text: '{"a":1}', time: 1_300 });
  assert.equal(record.toolCallChunks, 1);
  assert.equal(record.textChunks, 0);
  record.addChunk({ type: 'text-delta', text: 'ok', time: 1_400 });
  assert.equal(record.text, 'ok');
});

test('store tracks active records and recency without losing history', () => {
  const store = new LifecycleStore({ historyLimit: 2, recordLimit: 10, now: () => 2_000 });
  const first = store.create({ id: 'a', source: 'host', model: 'm', nowMs: 1_000 });
  const second = store.create({ id: 'b', source: 'dsh-chat', model: 'm', sessionId: 's', turn: 1, nowMs: 1_100 });
  assert.equal(store.active().length, 2);
  first.addChunk({ type: 'text-delta', text: 'x', time: 1_200 });
  first.finish({ atMs: 1_300 });
  store.finish(first);
  assert.equal(store.active().length, 1);
  assert.equal(store.active('host').length, 0);
  assert.equal(store.latest('host').id, 'a');
  assert.equal(store.recent(10)[0].id, 'b');
  second.addChunk({ type: 'text-delta', text: 'y', time: 1_300 });
  second.fail({ code: 'error_unknown', message: 'x' }, 1_400);
  store.finish(second);
  assert.equal(store.history.length, 2);
  assert.equal(store.get('missing'), null);
});
