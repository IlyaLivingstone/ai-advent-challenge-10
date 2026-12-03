import assert from 'node:assert/strict';
import test from 'node:test';

import { RetrievalError } from '../src/errors.js';
import { RetrievalClient, buildExecArgs } from '../src/retrieval.js';

test('buildExecArgs repeats --index and pins the ephemeral port and token', () => {
  const args = buildExecArgs({
    indexes: ['s1', 's2'],
    token: 'a'.repeat(48),
    modelPath: '/models/bge m3',
  });
  assert.match(args, /^"serve"/);
  assert.match(args, /"--index" "s1"/);
  assert.match(args, /"--index" "s2"/);
  assert.match(args, /"--port" "0"/);
  assert.match(args, new RegExp(`"--token" "${'a'.repeat(48)}"`));
  assert.match(args, /"--embedding-model" "\/models\/bge m3"/);

  const withoutModel = buildExecArgs({ indexes: ['s2'], token: 't'.repeat(16), modelPath: null });
  assert.doesNotMatch(withoutModel, /--embedding-model/);
});

test('RetrievalClient.batch maps the Java error object to a RetrievalError code', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  client.active = {
    child: { exitCode: null },
    port: 1,
    token: 't',
    indexes: ['s1'],
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: false,
    schema_version: 1,
    error: { code: 'invalid_request', message: 'bad params' },
    error_code: 'invalid_request',
    message: 'bad params',
  }), { status: 400, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(
      () => client.batch({}),
      (error) => {
        assert.ok(error instanceof RetrievalError);
        assert.equal(error.code, 'invalid_request');
        assert.equal(error.message, 'bad params');
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RetrievalClient.batch rejects a response without items/aggregates', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  client.active = {
    child: { exitCode: null },
    port: 1,
    token: 't',
    indexes: ['s1'],
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    schema_version: 1,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(
      () => client.batch({}),
      (error) => error instanceof RetrievalError && error.code === 'service_error',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RetrievalClient.context uses the token-protected Java /context route', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  client.active = {
    child: { exitCode: null },
    port: 1,
    token: 'secret-token',
    indexes: ['s1'],
  };
  const originalFetch = globalThis.fetch;
  let observed;
  globalThis.fetch = async (url, init) => {
    observed = { url, init };
    return new Response(JSON.stringify({
      ok: true,
      schema_version: 1,
      variant: 'vector',
      hits: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const payload = await client.context({ query: 'synthetic', include_text: true });
    assert.equal(observed.url, 'http://127.0.0.1:1/context');
    assert.equal(observed.init.headers['x-rerank-token'], 'secret-token');
    assert.equal(payload.variant, 'vector');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a warm superset of indexes serves a subset without restart', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  client.active = {
    child: { exitCode: null },
    port: 1,
    token: 't',
    indexes: ['s1', 's2'],
    startedAt: '2026-12-03T00:00:00.000Z',
    details: [],
    scoreSemantics: 'lucene-cosine',
  };
  const described = await client.ensure(['s1']);
  assert.deepEqual(described.indexes, ['s1', 's2']);
});

test('batch without a warm service fails closed', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  await assert.rejects(
    () => client.batch({}),
    (error) => error instanceof RetrievalError && error.code === 'service_error',
  );
});
