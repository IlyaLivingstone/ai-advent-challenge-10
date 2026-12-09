import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { startFakeOllama } from '../../../fixtures/fake-ollama.mjs';
import { createApiHandler, isLoopback } from '../src/api.js';
import { DshObserver } from '../src/observe.js';
import { OllamaClient } from '../src/ollama.js';
import { LifecycleService } from '../src/service.js';

const QUIET = { info() {}, warn() {}, error() {} };

async function setup(t, { fakeOptions = {}, config = {} } = {}) {
  const fake = await startFakeOllama({ mode: 'ok', model: 'qwen2.5-coder:3b', ...fakeOptions });
  const client = new OllamaClient({ baseURL: fake.url });
  const service = new LifecycleService({
    ollama: client,
    model: 'qwen2.5-coder:3b',
    config: {
      psPollMs: 20,
      statusRequestTimeoutMs: 300,
      streamIdleTimeoutMs: 2_000,
      firstTokenTimeoutMs: 3_000,
      totalTimeoutMs: 5_000,
      ...config,
    },
    logger: QUIET,
  });
  const agent = {
    session: { id: 'sess-1' },
    options: { model: 'qwen2.5-coder:3b' },
    cancelled: [],
    cancel(cause) {
      this.cancelled.push(cause);
    },
  };
  const agents = {
    get: id => (id === 'sess-1' ? agent : undefined),
    list: () => [agent],
  };
  const observer = new DshObserver({ service, ollama: client, agents, logger: QUIET });
  const server = http.createServer(createApiHandler({ service, observer, logger: QUIET }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    observer.dispose();
    service.dispose();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await fake.close();
  });
  return { fake, client, service, observer, agents, agent, url };
}

async function request(url, path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }
  return { status: response.status, payload };
}

async function waitForState(service, id, states, timeoutMs = 3_000) {
  const expected = Array.isArray(states) ? states : [states];
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const record = service.getRecord(id);
    if (record && expected.includes(record.state)) return record;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`record ${id} did not reach ${expected.join('|')}`);
}

test('api: health and status expose local Ollama facts and all three profile models', async t => {
  const { url } = await setup(t);
  const health = await request(url, '/local-llm/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.payload.ok, true);
  assert.equal(health.payload.provider, 'ollama');
  assert.match(health.payload.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);

  const status = await request(url, '/local-llm/api/status');
  assert.equal(status.status, 200);
  const body = status.payload;
  assert.equal(body.ok, true);
  assert.equal(body.provider, 'ollama');
  assert.equal(body.model, 'qwen2.5-coder:3b', 'profile default model');
  assert.equal(body.models.length, 3);
  const coder = body.models.find(model => model.id === 'qwen2.5-coder:3b');
  assert.equal(coder.tools, true);
  assert.equal(coder.inMemory, true);
  assert.equal(typeof coder.sizeBytes, 'number');
  assert.equal(body.models.find(model => model.id === 'qwen:1.8b').tools, false);
  assert.equal(body.ollama.reachable, true);
  assert.deepEqual(body.queue, []);
  assert.equal(body.lifecycle.state, 'idle');
  assert.ok(Array.isArray(body.history));
});

test('api: POST /prompt starts a lifecycle record and records are readable', async t => {
  const { url, service } = await setup(t, { fakeOptions: { chunkDelayMs: 20 } });
  const started = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: 'привет' } });
  assert.equal(started.status, 202);
  assert.equal(started.payload.ok, true);
  assert.equal(started.payload.state, 'loading');
  const id = started.payload.recordId;
  assert.ok(id);

  const record = await waitForState(service, id, 'done');
  assert.equal(record.source, 'host');
  assert.equal(record.text, 'Привет!');
  const fetched = await request(url, `/local-llm/api/records/${encodeURIComponent(id)}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.payload.record.state, 'done');
  assert.equal(fetched.payload.record.chunks, 3);
  assert.ok(Array.isArray(fetched.payload.record.chunkLog));

  const list = await request(url, '/local-llm/api/records?source=host');
  assert.equal(list.status, 200);
  assert.equal(list.payload.records[0].id, id);
});

test('api: second prompt is queued, removable, and queue_full is a visible 409', async t => {
  const { url, fake } = await setup(t, { fakeOptions: { chunkDelayMs: 70, chunkTexts: ['a', 'b', 'c', 'd'] } });
  const first = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: 'first' } });
  assert.equal(first.status, 202);

  const second = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: 'second' } });
  assert.equal(second.status, 202);
  assert.equal(second.payload.state, 'queue');
  assert.equal(second.payload.queuePosition, 1);
  const itemId = second.payload.recordId;

  const removed = await request(url, '/local-llm/api/queue/remove', { method: 'POST', body: { itemId } });
  assert.equal(removed.status, 200);
  assert.equal(removed.payload.removed, true);

  for (let index = 0; index < 5; index += 1) {
    const queued = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: `q${index}` } });
    assert.equal(queued.payload.queuePosition, index + 1);
  }
  const overflow = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: 'overflow' } });
  assert.equal(overflow.status, 409);
  assert.equal(overflow.payload.code, 'queue_full');
  assert.match(overflow.payload.message, /Очередь заполнена \(5\)/);
  assert.equal(fake.stats().chatRequests, 1);
  await request(url, '/local-llm/api/cancel', { method: 'POST', body: { all: true } });
});

test('api: cancel by recordId aborts upstream and preserves partial text', async t => {
  const { url, service, fake } = await setup(t, { fakeOptions: { chunkDelayMs: 160, chunkTexts: ['one', 'two', 'three'] } });
  const started = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: 'slow' } });
  const id = started.payload.recordId;
  await waitForState(service, id, 'streaming');
  const cancelled = await request(url, '/local-llm/api/cancel', {
    method: 'POST',
    body: { recordId: id, reason: 'user' },
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.payload.ok, true);
  assert.equal(cancelled.payload.cancelled, 1);
  const record = service.getRecord(id);
  assert.equal(record.state, 'aborted');
  assert.ok(record.partialText.length > 0);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.ok(fake.stats().abortedRequests >= 1);
});

test('api: cancel by sessionId calls agent.cancel for the DSH main chat', async t => {
  const { url, observer, agent, service } = await setup(t);
  observer.onAssistantStream(agent, { type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 0 });
  observer.onAssistantStream(agent, {
    type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: Date.now(),
    chunk: { type: 'text-delta', index: 0, text: 'x' },
  });
  assert.equal(service.store.active('dsh-chat').length, 1);

  const cancelled = await request(url, '/local-llm/api/cancel', {
    method: 'POST',
    body: { sessionId: 'sess-1', reason: 'beacon', clientId: 'c1' },
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.payload.ok, true);
  assert.equal(cancelled.payload.found, true);
  assert.equal(cancelled.payload.cancelled, 1);
  assert.deepEqual(agent.cancelled, [{ kind: 'user' }]);

  const unknown = await request(url, '/local-llm/api/cancel', {
    method: 'POST',
    body: { sessionId: 'missing', reason: 'beacon' },
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.payload.found, false);
});

test('api: heartbeat, unload and state projection', async t => {
  const { url, fake } = await setup(t);
  const heartbeat = await request(url, '/local-llm/api/heartbeat', {
    method: 'POST',
    body: { clientId: 'panel-1', sessionId: 'sess-1' },
  });
  assert.equal(heartbeat.status, 200);
  assert.equal(heartbeat.payload.ok, true);

  const unload = await request(url, '/local-llm/api/unload', {
    method: 'POST',
    body: { model: 'qwen2.5-coder:3b' },
  });
  assert.equal(unload.status, 200);
  assert.equal(unload.payload.ok, true);
  assert.equal(unload.payload.inMemory, false);
  assert.equal(fake.stats().unloads.length, 1);

  const state = await request(url, '/local-llm/api/state');
  assert.equal(state.status, 200);
  assert.ok(Array.isArray(state.payload.records));
  assert.ok(Array.isArray(state.payload.activeChat));
});

test('api: validation errors are explicit, unknown routes/records are 404', async t => {
  const { url } = await setup(t);
  const empty = await request(url, '/local-llm/api/prompt', { method: 'POST', body: { prompt: '  ' } });
  assert.equal(empty.status, 400);
  assert.equal(empty.payload.code, 'invalid_request');

  const wrongType = await request(url, '/local-llm/api/prompt', {
    method: 'POST',
    body: { prompt: 'hi' },
    headers: { 'content-type': 'text/plain' },
  });
  assert.equal(wrongType.status, 415);

  const badJson = await fetch(`${url}/local-llm/api/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  });
  assert.equal(badJson.status, 400);

  const missing = await request(url, '/local-llm/api/records/nope');
  assert.equal(missing.status, 404);
  const unknown = await request(url, '/local-llm/api/nope');
  assert.equal(unknown.status, 404);
  const removed = await request(url, '/local-llm/api/queue/remove', {
    method: 'POST',
    body: { itemId: 'missing' },
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.payload.removed, false);
});

test('api: loopback guard is explicit', () => {
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('10.0.0.5'), false);
  assert.equal(isLoopback('192.168.1.10'), false);
  assert.equal(isLoopback(''), false);
  assert.equal(isLoopback(undefined), false);
});

test('api: /status and /state are session-scoped; unscoped has no foreign details', async t => {
  const { url, service, observer, agent } = await setup(t);
  const s1 = service.store.create({
    id: 'chat:s1:1', source: 'dsh-chat', model: 'secret-model-one', sessionId: 's1', turn: 1, nowMs: 1_000,
  });
  s1.addChunk({ type: 'text-delta', text: 'secret prompt one', time: 1_100 });
  const s2 = service.store.create({
    id: 'chat:s2:1', source: 'dsh-chat', model: 'secret-model-two', sessionId: 's2', turn: 1, nowMs: 1_200,
  });
  s2.addChunk({ type: 'text-delta', text: 'secret prompt two', time: 1_300 });

  const one = await request(url, '/local-llm/api/status?sessionId=s1');
  assert.equal(one.status, 200);
  assert.equal(one.payload.sessionId, 's1');
  assert.equal(one.payload.lifecycle.id, 'chat:s1:1');
  assert.equal(one.payload.lifecycle.sessionId, 's1');
  assert.equal(one.payload.lifecycle.model, 'secret-model-one');
  assert.equal(one.payload.active.id, 'chat:s1:1');
  assert.deepEqual(one.payload.history.map(record => record.id), ['chat:s1:1']);
  assert.equal(JSON.stringify(one.payload).includes('secret-model-two'), false);
  assert.equal(JSON.stringify(one.payload).includes('secret prompt two'), false);

  const two = await request(url, '/local-llm/api/status', {
    headers: { 'x-dsh-session-id': 's2' },
  });
  assert.equal(two.status, 200);
  assert.equal(two.payload.sessionId, 's2');
  assert.equal(two.payload.lifecycle.id, 'chat:s2:1');
  assert.equal(two.payload.lifecycle.model, 'secret-model-two');
  assert.equal(JSON.stringify(two.payload).includes('secret-model-one'), false);

  const unscoped = await request(url, '/local-llm/api/status');
  assert.equal(unscoped.status, 200);
  assert.equal(unscoped.payload.sessionId, null);
  assert.equal(unscoped.payload.scope.scoped, false);
  assert.equal(unscoped.payload.active, null);
  assert.deepEqual(unscoped.payload.history, []);
  assert.deepEqual(unscoped.payload.queue, []);
  assert.equal(unscoped.payload.lifecycle.aggregate, true);
  assert.equal(unscoped.payload.lifecycle.sessionId, null);
  assert.equal(unscoped.payload.lifecycle.model, null);
  assert.equal(JSON.stringify(unscoped.payload).includes('secret-model'), false);
  assert.equal(JSON.stringify(unscoped.payload).includes('secret prompt'), false);

  const state = await request(url, '/local-llm/api/state?sessionId=s1');
  assert.equal(state.status, 200);
  assert.deepEqual(state.payload.records.map(record => record.id), ['chat:s1:1']);
  assert.deepEqual(state.payload.activeChat.map(record => record.id), ['chat:s1:1']);

  const stateUnscoped = await request(url, '/local-llm/api/state');
  assert.deepEqual(stateUnscoped.payload.records, []);
  assert.deepEqual(stateUnscoped.payload.activeChat, []);

  const records = await request(url, '/local-llm/api/records?sessionId=s2');
  assert.deepEqual(records.payload.records.map(record => record.id), ['chat:s2:1']);
});
