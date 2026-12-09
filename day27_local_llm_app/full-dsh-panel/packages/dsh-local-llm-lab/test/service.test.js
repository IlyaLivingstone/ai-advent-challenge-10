import test from 'node:test';
import assert from 'node:assert/strict';

import { startFakeOllama } from '../../../fixtures/fake-ollama.mjs';
import { InvalidBaseUrlError } from '../src/errors.js';
import { OllamaClient } from '../src/ollama.js';
import { LifecycleService } from '../src/service.js';

const FAST = {
  psPollMs: 20,
  statusRequestTimeoutMs: 500,
  streamIdleTimeoutMs: 1_000,
  firstTokenTimeoutMs: 2_000,
  totalTimeoutMs: 5_000,
};

const QUIET_LOGGER = { info() {}, warn() {}, error() {} };

async function setup(t, { mode = 'ok', config = {}, fakeOptions = {} } = {}) {
  const fake = await startFakeOllama({ mode, ...fakeOptions });
  t.after(() => fake.close());
  const client = new OllamaClient({ baseURL: fake.url });
  const service = new LifecycleService({
    ollama: client,
    model: 'test-model:1b',
    config: { ...FAST, ...config },
    logger: QUIET_LOGGER,
  });
  t.after(() => service.dispose());
  return { fake, client, service };
}

async function waitForState(service, id, states, timeoutMs = 3_000) {
  const expected = Array.isArray(states) ? states : [states];
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const record = service.getRecord(id);
    if (record && expected.includes(record.state)) return record;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const record = service.getRecord(id);
  throw new Error(`record ${id} did not reach ${expected.join('|')}, state=${record?.state}`);
}

async function waitForRecord(service, id, timeoutMs = 3_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const record = service.getRecord(id);
    if (record) return record;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`record ${id} was never created`);
}

test('service: streams chunks incrementally, loading detected by /api/ps, then done', async t => {
  const { service, fake } = await setup(t, {
    mode: 'slowload',
    fakeOptions: { psDelayMs: 120, chunkDelayMs: 30, chunkTexts: ['При', 'вет', '!'] },
  });
  const submitted = await service.submitPrompt({ prompt: 'скажи привет' });
  assert.equal(submitted.state, 'loading');
  const id = submitted.recordId;

  const streaming = await waitForState(service, id, 'streaming');
  assert.ok(streaming.chunks >= 1);
  assert.ok(streaming.chunks < 3, 'the first chunk must be visible before the end');
  assert.ok(streaming.ttftMs !== null && streaming.ttftMs >= 100);
  assert.equal(streaming.loadDetectedMs !== null, true, 'model load detected by /api/ps poll');
  assert.equal(streaming.warm, false);

  const done = await waitForState(service, id, 'done');
  assert.equal(done.text, 'Привет!');
  assert.equal(done.chunks, 3);
  assert.equal(done.chars, 7);
  assert.equal(done.usage.outputTokens, 7);
  assert.equal(done.ollama.loadDurationMs, 120);
  assert.equal(done.partialText, '');
  assert.equal(fake.stats().chatRequests, 1, 'no retry, one provider request');
});

test('service: warm model is marked warm and loading stays under 500 ms', async t => {
  const { service } = await setup(t, { mode: 'ok' });
  const id = (await service.submitPrompt({ prompt: 'hi' })).recordId;
  const record = await waitForState(service, id, 'done');
  assert.equal(record.warm, true);
  assert.ok(record.loadDetectedMs < 500, 'preflight /api/ps marks the model as already loaded');
  assert.ok(record.ttftMs < 500);
});

test('service: second prompt is queued with a position and runs FIFO after the first', async t => {
  const { service, fake } = await setup(t, {
    mode: 'ok',
    fakeOptions: { chunkDelayMs: 60, chunkTexts: ['a', 'b', 'c'] },
  });
  const first = await service.submitPrompt({ prompt: 'first' });
  await waitForState(service, first.recordId, 'streaming');

  const second = await service.submitPrompt({ prompt: 'second' });
  assert.equal(second.status, 'queued');
  assert.equal(second.state, 'queue');
  assert.equal(second.queuePosition, 1);
  assert.equal(service.getQueue()[0].prompt, 'second');

  const firstDone = await waitForState(service, first.recordId, 'done');
  const secondRecord = await waitForRecord(service, second.recordId);
  assert.equal(secondRecord.state, 'loading');
  assert.ok(secondRecord.startedAtMs >= firstDone.startedAtMs);
  const secondDone = await waitForState(service, second.recordId, 'done');
  assert.equal(secondDone.text, 'abc');
  assert.equal(fake.stats().chatRequests, 2);
});

test('service: queue remove drops a pending prompt without side effects', async t => {
  const { service } = await setup(t, {
    mode: 'ok',
    fakeOptions: { chunkDelayMs: 60 },
  });
  const first = await service.submitPrompt({ prompt: 'first' });
  await waitForState(service, first.recordId, 'streaming');
  const second = await service.submitPrompt({ prompt: 'second' });
  const removed = service.removeFromQueue(second.recordId);
  assert.equal(removed.removed, true);
  assert.equal(service.getQueue().length, 0);
  assert.equal(service.removeFromQueue('nope').removed, false);
  await waitForState(service, first.recordId, 'done');
  assert.equal(service.getRecord(second.recordId), null, 'removed prompt never starts');
});

test('service: sixth prompt fails with queue_full, not silence', async t => {
  const { service } = await setup(t, {
    mode: 'ok',
    fakeOptions: { chunkDelayMs: 80, chunkTexts: ['a', 'b', 'c', 'd'] },
  });
  const first = await service.submitPrompt({ prompt: 'first' });
  await waitForState(service, first.recordId, 'streaming');
  for (let index = 0; index < 5; index += 1) {
    const queued = await service.submitPrompt({ prompt: `q${index}` });
    assert.equal(queued.queuePosition, index + 1);
  }
  await assert.rejects(
    () => service.submitPrompt({ prompt: 'overflow' }),
    error => {
      assert.equal(error.code, 'queue_full');
      assert.match(error.message, /Очередь заполнена \(5\)/);
      return true;
    },
  );
  assert.equal(service.getQueue().length, 5);
  await service.cancelRecord(first.recordId, 'test-cleanup');
  await service.cancelAll('test-cleanup');
});

test('service: cancel aborts the upstream stream and keeps partial text', async t => {
  const { service, fake } = await setup(t, {
    mode: 'ok',
    config: { streamIdleTimeoutMs: 5_000 },
    fakeOptions: { chunkDelayMs: 150, chunkTexts: ['one', 'two', 'three', 'four'] },
  });
  const submitted = await service.submitPrompt({ prompt: 'slow' });
  const streaming = await waitForState(service, submitted.recordId, 'streaming');
  assert.equal(streaming.chunks, 1);

  const cancelled = await service.cancelRecord(submitted.recordId, 'user');
  assert.equal(cancelled.ok, true);
  const record = service.getRecord(submitted.recordId);
  assert.equal(record.state, 'aborted');
  assert.equal(record.cancelReason, 'user');
  assert.ok(record.partialText.length > 0, 'our journal keeps the partial answer');
  assert.equal(record.chunks, 1);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(fake.stats().abortedRequests >= 1, 'upstream HTTP stream was aborted');
  assert.equal(fake.stats().chatRequests, 1);
});

test('service: midstream failure surfaces generation_failed_midstream with partial text', async t => {
  const { service, fake } = await setup(t, {
    mode: 'midstream',
    fakeOptions: { chunkDelayMs: 20, chunkTexts: ['a', 'b', 'c'], midChunks: 2 },
  });
  const id = (await service.submitPrompt({ prompt: 'break' })).recordId;
  const record = await waitForState(service, id, ['error', 'aborted']);
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'generation_failed_midstream');
  assert.match(record.errorMessage, /Ответ неполный/);
  assert.ok(record.partialText.length > 0);
  assert.equal(fake.stats().chatRequests, 1, 'no hidden retry');
});

test('service: provider error codes map to model_missing / oom / model_load_failed', async t => {
  for (const [mode, expected] of [
    ['http404', 'model_missing'],
    ['oom', 'oom'],
    ['loadfail', 'model_load_failed'],
  ]) {
    const fake = await startFakeOllama({ mode });
    const service = new LifecycleService({
      ollama: new OllamaClient({ baseURL: fake.url }),
      model: 'test-model:1b',
      config: { ...FAST },
      logger: QUIET_LOGGER,
    });
    try {
      const id = (await service.submitPrompt({ prompt: 'x' })).recordId;
      const record = await waitForState(service, id, 'error');
      assert.equal(record.errorCode, expected, mode);
      assert.ok(record.providerText && record.providerText.length > 0);
      assert.equal(fake.stats().chatRequests, 1, `${mode}: no retry`);
    } finally {
      service.dispose();
      await fake.close();
    }
  }
});

test('service: unreachable Ollama fails fast as provider_unreachable', async t => {
  const fake = await startFakeOllama({ mode: 'ok' });
  const url = fake.url;
  await fake.close();
  const service = new LifecycleService({
    ollama: new OllamaClient({ baseURL: url }),
    model: 'test-model:1b',
    config: { ...FAST },
    logger: QUIET_LOGGER,
  });
  t.after(() => service.dispose());
  const id = (await service.submitPrompt({ prompt: 'x' })).recordId;
  const record = await waitForState(service, id, 'error', 3_000);
  assert.equal(record.errorCode, 'provider_unreachable');
  assert.match(record.errorMessage, /Ollama недоступна/);
});

test('service: stream idle watchdog surfaces timeout and aborts upstream', async t => {
  const { service, fake } = await setup(t, {
    mode: 'hang',
    config: { streamIdleTimeoutMs: 150, totalTimeoutMs: 5_000 },
    fakeOptions: { hangTimeoutMs: 5_000 },
  });
  const id = (await service.submitPrompt({ prompt: 'hang' })).recordId;
  const record = await waitForState(service, id, 'error', 3_000);
  assert.equal(record.errorCode, 'timeout');
  assert.match(record.errorMessage, /> 0\.15|> 1 с/);
  assert.ok(fake.stats().abortedRequests >= 1);
});

test('service: total watchdog bounds a slow response', async t => {
  const { service } = await setup(t, {
    mode: 'ok',
    config: { totalTimeoutMs: 200, firstTokenTimeoutMs: 5_000, streamIdleTimeoutMs: 5_000 },
    fakeOptions: { chunkDelayMs: 400, chunkTexts: ['a'] },
  });
  const id = (await service.submitPrompt({ prompt: 'slow' })).recordId;
  const record = await waitForState(service, id, 'error', 3_000);
  assert.equal(record.errorCode, 'timeout');
});

test('service: sync mode returns the terminal record, busy mode is explicit', async t => {
  const { service } = await setup(t, {
    mode: 'ok',
    fakeOptions: { chunkDelayMs: 30, chunkTexts: ['ok'] },
  });
  const result = await service.submitPrompt({ prompt: 'sync', sync: true });
  assert.equal(result.record.state, 'done');
  assert.equal(result.record.text, 'ok');
});

test('service: unload uses keep_alive 0 and reports the memory state', async t => {
  const { service, fake } = await setup(t, { mode: 'ok' });
  const result = await service.unload('test-model:1b');
  assert.equal(result.ok, true);
  assert.equal(result.inMemory, false);
  assert.equal(fake.stats().unloads.length, 1);
  assert.deepEqual(fake.stats().unloads[0], { model: 'test-model:1b', keep_alive: 0 });
});

test('service: rejects empty prompts and non-local base URLs (cloud guard)', async t => {
  const { service } = await setup(t, { mode: 'ok' });
  await assert.rejects(() => service.submitPrompt({ prompt: '   ' }), /prompt должен быть непустой/);
  assert.throws(() => new OllamaClient({ baseURL: 'http://api.deepseek.com/v1' }), InvalidBaseUrlError);
  assert.throws(() => new OllamaClient({ baseURL: 'https://api.openai.com/v1' }), InvalidBaseUrlError);
  assert.throws(() => new OllamaClient({ baseURL: 'http://10.0.0.5:11434' }), InvalidBaseUrlError);
  const local = new OllamaClient({ baseURL: 'http://localhost:11434/' });
  assert.equal(local.baseURL, 'http://localhost:11434');
});

test('service: cancelAll drops the FIFO before cancelling the active run', async t => {
  const { service } = await setup(t, {
    mode: 'ok',
    fakeOptions: { chunkDelayMs: 80, chunkTexts: ['a', 'b', 'c', 'd'] },
  });
  const first = await service.submitPrompt({ prompt: 'first' });
  await waitForState(service, first.recordId, 'streaming');
  const second = await service.submitPrompt({ prompt: 'second' });
  const third = await service.submitPrompt({ prompt: 'third' });
  const cancelled = await service.cancelAll('test');
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, 3);
  assert.equal(service.getQueue().length, 0);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(service.activeHostId, null, 'no queued prompt may start after cancelAll');
  assert.equal(service.getRecord(second.recordId), null);
  assert.equal(service.getRecord(third.recordId), null);
});

test('service: client-gone watchdog aborts a host prompt without heartbeat', async t => {
  const { service, fake } = await setup(t, {
    mode: 'ok',
    config: { clientGoneMs: 80, heartbeatCheckMs: 20, streamIdleTimeoutMs: 5_000 },
    fakeOptions: { chunkDelayMs: 200, chunkTexts: ['a', 'b', 'c'] },
  });
  service.start();
  const id = (await service.submitPrompt({ prompt: 'slow', clientId: 'panel-1' })).recordId;
  await new Promise(resolve => setTimeout(resolve, 300));
  const record = service.getRecord(id);
  assert.equal(record.state, 'aborted');
  assert.equal(record.cancelReason, 'client-gone');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(fake.stats().abortedRequests >= 1);
});

test('service: /status is session-scoped; unscoped response has no foreign details', async t => {
  const { service } = await setup(t, { mode: 'ok' });
  const s1 = service.store.create({
    id: 'chat:s1:1', source: 'dsh-chat', model: 'model-one', sessionId: 's1', turn: 1, nowMs: 1_000,
  });
  s1.addChunk({ type: 'text-delta', text: 'secret one', time: 1_100 });
  const s1b = service.store.create({
    id: 'chat:s1:2', source: 'dsh-chat', model: 'model-one', sessionId: 's1', turn: 2, nowMs: 1_200,
  });
  s1b.addChunk({ type: 'text-delta', text: 'done one', time: 1_300 });
  s1b.finish({ atMs: 1_400 });
  service.store.finish(s1b);
  const s2 = service.store.create({
    id: 'chat:s2:1', source: 'dsh-chat', model: 'model-two', sessionId: 's2', turn: 1, nowMs: 1_500,
  });
  s2.addChunk({ type: 'text-delta', text: 'secret two', time: 1_600 });
  service.queue.enqueue({ prompt: 'queued one', model: 'model-one', sessionId: 's1' });
  service.queue.enqueue({ prompt: 'queued two', model: 'model-two', sessionId: 's2' });

  const one = await service.getStatus({ sessionId: 's1' });
  assert.equal(one.sessionId, 's1');
  assert.equal(one.scope.scoped, true);
  assert.equal(one.lifecycle.id, 'chat:s1:1');
  assert.equal(one.lifecycle.model, 'model-one');
  assert.equal(one.active.id, 'chat:s1:1');
  assert.deepEqual(one.history.map(record => record.id), ['chat:s1:2', 'chat:s1:1']);
  assert.deepEqual(one.queue.map(item => item.prompt), ['queued one']);

  const two = await service.getStatus({ sessionId: 's2' });
  assert.equal(two.lifecycle.id, 'chat:s2:1');
  assert.equal(two.lifecycle.model, 'model-two');
  assert.equal(two.active.id, 'chat:s2:1');
  assert.deepEqual(two.history.map(record => record.id), ['chat:s2:1']);
  assert.deepEqual(two.queue.map(item => item.prompt), ['queued two']);

  const unscoped = await service.getStatus();
  assert.equal(unscoped.sessionId, null);
  assert.equal(unscoped.scope.scoped, false);
  assert.equal(unscoped.active, null);
  assert.deepEqual(unscoped.history, []);
  assert.deepEqual(unscoped.queue, []);
  assert.equal(unscoped.lifecycle.aggregate, true);
  assert.equal(unscoped.lifecycle.sessionId, null);
  assert.equal(unscoped.lifecycle.model, null);
  assert.equal(unscoped.lifecycle.id, null);
  assert.equal(unscoped.scope.activeCount, 2);
  assert.equal(unscoped.scope.historyCount, 3);
  assert.equal(unscoped.scope.queueCount, 2);
  assert.equal(JSON.stringify(unscoped).includes('secret'), false);
  assert.equal(JSON.stringify(unscoped).includes('model-one'), false);
  assert.equal(JSON.stringify(unscoped).includes('model-two'), false);
});
