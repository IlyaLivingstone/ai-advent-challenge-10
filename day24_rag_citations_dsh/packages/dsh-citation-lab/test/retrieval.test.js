import assert from 'node:assert/strict';
import test from 'node:test';

import { RetrievalError } from '../src/errors.js';
import {
  RetrievalClient,
  buildExecArgs,
  EXPECTED_SCORE_SEMANTICS,
  READY_PREFIX,
} from '../src/retrieval.js';

test('buildExecArgs repeats --index and pins an ephemeral port and token', () => {
  const args = buildExecArgs({ indexes: ['s1', 's2'], token: 'a'.repeat(48) });
  assert.match(args, /^"serve"/);
  assert.match(args, /"--index" "s1"/);
  assert.match(args, /"--index" "s2"/);
  assert.match(args, /"--port" "0"/);
  assert.match(args, new RegExp(`"--token" "${'a'.repeat(48)}"`));
  assert.equal(EXPECTED_SCORE_SEMANTICS, 'lucene-cosine');
  assert.equal(READY_PREFIX, 'CITATION_SERVICE_READY ');
});

test('context sends the per-process token and returns chunk text', async () => {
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
      hits: [{
        rank: 1,
        chunk_id: '0000000000000001',
        file: 'docs/fixture-guide.md',
        section: 'Retention',
        lines: '1-3',
        vector_score: 0.8,
        vector_similarity: 0.6,
        text: 'synthetic context',
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const payload = await client.context({ query: 'synthetic', index: 's1', top_k: 5 });
    assert.equal(observed.url, 'http://127.0.0.1:1/context');
    assert.equal(observed.init.headers['x-citation-token'], 'secret-token');
    assert.deepEqual(JSON.parse(observed.init.body), {
      query: 'synthetic',
      index: 's1',
      top_k: 5,
    });
    assert.equal(payload.hits[0].text, 'synthetic context');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('search is the text-free diagnostic route', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  client.active = {
    child: { exitCode: null },
    port: 1,
    token: 't',
    indexes: ['s1'],
  };
  const originalFetch = globalThis.fetch;
  let url;
  globalThis.fetch = async (requestUrl) => {
    url = requestUrl;
    return new Response(JSON.stringify({
      ok: true,
      schema_version: 1,
      hits: [{ rank: 1, chunk_id: '0000000000000001', file: 'x', section: 'y', lines: '1' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const payload = await client.search({ query: 'synthetic', index: 's1', top_k: 1 });
    assert.equal(url, 'http://127.0.0.1:1/search');
    assert.equal(Object.hasOwn(payload.hits[0], 'text'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Java errors map to RetrievalError codes without leaking the request', async () => {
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
      () => client.context({ query: 'secret question', index: 's1', top_k: 5 }),
      (error) => {
        assert.ok(error instanceof RetrievalError);
        assert.equal(error.code, 'invalid_request');
        assert.equal(error.message, 'bad params');
        assert.equal(error.message.includes('secret question'), false);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a response without hits or schema_version fails closed', async () => {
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
    schema_version: 2,
    hits: [],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(
      () => client.context({}),
      (error) => error instanceof RetrievalError && error.code === 'service_error',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a warm superset of indexes serves a subset without a restart', async () => {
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

test('requests without a warm service fail closed', async () => {
  const client = new RetrievalClient({ runnerHome: '/tmp/runner' });
  await assert.rejects(
    () => client.context({}),
    (error) => error instanceof RetrievalError && error.code === 'service_error',
  );
});
