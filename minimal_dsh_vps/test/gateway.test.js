import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../packages/dsh-minimal-gateway/src/index.js';

function makeCtx() {
  const handlers = new Map();
  const disposers = [];
  const calls = { followup: [], cancel: 0, dispose: 0 };
  let sessionId = null;
  const handle = {
    agent: {
      followup(input) { calls.followup.push(input); },
      cancel(cause) { calls.cancel += 1; assert.equal(cause.kind, 'user'); },
    },
    dispose() { calls.dispose += 1; },
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    agents: {
      async create(options) {
        sessionId = options.sessionId;
        assert.equal(options.agentOptions.provider, 'ollama');
        return handle;
      },
    },
    on(name, fn) { handlers.set(name, fn); },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose);
    },
  };
  return { ctx, handlers, calls, handle, disposers, get sessionId() { return sessionId; } };
}

async function waitFor(fn, timeoutMs = 5000) {
  const started = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - started > timeoutMs) throw new Error('timeout');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test('gateway exposes health, streams chunks, rejects a second prompt and cancels', async () => {
  const fake = makeCtx();
  const port = 3200 + Math.floor(Math.random() * 300);
  apply(fake.ctx, { port, provider: 'ollama', model: 'test-model' });

  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    try {
      const response = await fetch(`${base}/health`);
      const body = await response.json();
      return body.state === 'idle';
    } catch {
      return false;
    }
  });

  const chat = await fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'привет' }),
  });
  assert.equal(chat.status, 202);
  assert.equal(fake.calls.followup.length, 1);
  assert.equal(fake.calls.followup[0].content[0].text, 'привет');

  const busy = await fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'ещё' }),
  });
  assert.equal(busy.status, 409);

  const agent = { session: { id: fake.sessionId } };
  fake.handlers.get('agent/assistant-stream')({
    agent,
    frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'ответ' } },
  });
  fake.handlers.get('agent/status')({ agent, status: 'idle' });
  const done = await (await fetch(`${base}/health`)).json();
  assert.equal(done.state, 'idle');
  assert.equal(done.text, 'ответ');
  assert.equal(done.stats.chunks, 1);
  assert.equal(done.stats.chars, 5);
  assert.equal(typeof done.stats.ttftMs, 'number');

  const metrics = await (await fetch(`${base}/metrics`)).json();
  assert.equal(metrics.history.length, 1);
  assert.equal(metrics.last.state, 'done');
  assert.equal(metrics.queuePolicy, 'busy');

  const cleared = await fetch(`${base}/history/clear`, { method: 'POST' });
  assert.equal(cleared.status, 200);
  const afterClear = await (await fetch(`${base}/metrics`)).json();
  assert.equal(afterClear.history.length, 0);
  assert.equal(afterClear.last, null);

  const chat2 = await fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'второй' }),
  });
  assert.equal(chat2.status, 202);
  const cancelled = await fetch(`${base}/cancel`, { method: 'POST' });
  assert.equal(cancelled.status, 200);
  assert.equal(fake.calls.cancel, 1);

  for (const dispose of fake.disposers) dispose();
});

test('gateway rejects an empty prompt', async () => {
  const fake = makeCtx();
  const port = 3500 + Math.floor(Math.random() * 300);
  apply(fake.ctx, { port, provider: 'ollama', model: 'test-model' });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    try {
      const body = await (await fetch(`${base}/health`)).json();
      return body.state === 'idle';
    } catch {
      return false;
    }
  });
  const response = await fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(response.status, 400);
  for (const dispose of fake.disposers) dispose();
});

test('fault-injection endpoints are disabled unless scenarios are enabled', async () => {
  const fake = makeCtx();
  const port = 3800 + Math.floor(Math.random() * 300);
  apply(fake.ctx, { port, provider: 'ollama', model: 'test-model' });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    try {
      const body = await (await fetch(`${base}/health`)).json();
      return body.state === 'idle';
    } catch {
      return false;
    }
  });
  const metrics = await (await fetch(`${base}/metrics`)).json();
  assert.equal(metrics.scenarios, false);
  const response = await fetch(`${base}/scenario/unload`, { method: 'POST' });
  assert.equal(response.status, 403);
  for (const dispose of fake.disposers) dispose();
});
