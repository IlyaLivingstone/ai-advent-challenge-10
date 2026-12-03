import assert from 'node:assert/strict';
import test from 'node:test';

import { createApiHandler, API_ROOT } from '../src/api.js';
import {
  createFakeRetrieval,
  createTestHost,
  invokeApi,
  makeBatchResponse,
  waitFor,
} from './helpers.js';

const RUN_ID = '3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f';

async function setup(overrides = {}) {
  const ctx = await createTestHost(overrides);
  const handler = createApiHandler(ctx.service);
  return { ...ctx, handler };
}

async function waitTerminal(handler, runId) {
  return waitFor(async () => {
    const response = await invokeApi(handler, {
      url: `${API_ROOT}/run/${runId}`,
    });
    if (response.status !== 200) return null;
    return response.json.status === 'completed' || response.json.status === 'failed'
      || response.json.status === 'cancelled'
      ? response.json
      : null;
  });
}

test('API rejects non-loopback clients before routing', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      remoteAddress: '10.10.10.10',
      url: `${API_ROOT}/status`,
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.code, 'loopback_only');
  } finally {
    await ctx.cleanup();
  }
});

test('GET status exposes config, index availability and privacy-safe questions', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API_ROOT}/status` });
    assert.equal(response.status, 200);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.equal(payload.app, 'dsh-rerank-lab');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.dshHome, ctx.home);
    assert.deepEqual(payload.config.indexes, ['s1', 's2']);
    assert.deepEqual(payload.config.variants, ['vector', 'vector-filter-rerank', 'hybrid-bm25']);
    assert.equal(payload.config.candidatePool, 50);
    assert.equal(payload.config.preTopK, 10);
    assert.equal(payload.config.postTopK, 5);
    assert.equal(payload.config.similarityThreshold, 0.35);
    assert.equal(payload.config.chatVariant, 'vector');
    assert.equal(payload.config.chatIndex, 's1');
    assert.equal(payload.config.chatQueryMode, 'agent');
    assert.equal(payload.questions.count, 2);
    assert.deepEqual(payload.questions.ids, ['q01', 'q02']);
    assert.equal(payload.indexes.s1.available, true);
    assert.equal(payload.indexes.s2.strategy, 'fixed');
    assert.deepEqual(payload.capabilities, {
      retrieval: true,
      matrix: true,
      rewrite: true,
      chat: true,
      liveLlmPermitted: false,
    });
    assert.doesNotMatch(response.text, /СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА/);
    assert.doesNotMatch(response.text, /СЕКРЕТНЫЙ_ОТВЕТ/);
  } finally {
    await ctx.cleanup();
  }
});

test('warmup opens all available indexes once and reports readiness', async () => {
  const ctx = await setup();
  try {
    const warmup = await ctx.service.warmupNow();
    assert.equal(warmup.state, 'ready');
    assert.deepEqual(warmup.indexes, ['s1', 's2']);
    assert.deepEqual(ctx.retrieval.state.ensured.at(-1), ['s1', 's2']);
    const status = await invokeApi(ctx.handler, { url: `${API_ROOT}/status` });
    assert.equal(status.json.warmup.state, 'ready');
    assert.deepEqual(status.json.warmup.indexes, ['s1', 's2']);
  } finally {
    await ctx.cleanup();
  }
});

test('GET questions returns metadata and gold counters only', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API_ROOT}/questions` });
    assert.equal(response.status, 200);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.count, 2);
    assert.deepEqual(payload.questions[0], {
      id: 'q01',
      type: 'readme_fact',
      difficulty: 'easy',
      gold: {
        s1: { chunks: 1, required: 1 },
        s2: { chunks: 2, required: 1 },
      },
    });
    for (const forbidden of ['question', 'expected_answer', 'required_facts', 'answer_documents', 'locator']) {
      assert.equal(Object.hasOwn(payload.questions[0], forbidden), false);
    }
    assert.doesNotMatch(response.text, /СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА/);
    assert.doesNotMatch(response.text, /СЕКРЕТНЫЙ_ОТВЕТ/);
  } finally {
    await ctx.cleanup();
  }
});

test('config is validated, gated and persisted', async () => {
  const ctx = await setup();
  try {
    const initial = await invokeApi(ctx.handler, { url: `${API_ROOT}/config` });
    assert.equal(initial.status, 200);
    assert.equal(initial.json.config.preTopK, 10);

    const updated = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: {
        indexes: ['s2'],
        preTopK: 8,
        postTopK: 4,
        candidatePool: 40,
        similarityThreshold: null,
      },
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.json.config.indexes, ['s2']);
    assert.equal(updated.json.config.preTopK, 8);
    assert.equal(updated.json.config.postTopK, 4);
    assert.equal(updated.json.config.candidatePool, 40);
    assert.equal(updated.json.config.similarityThreshold, null);

    const persisted = await invokeApi(ctx.handler, { url: `${API_ROOT}/config` });
    assert.deepEqual(persisted.json.config, updated.json.config);

    const invalid = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: { preTopK: 4, postTopK: 5 },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.code, 'config_invalid');

    const coupled = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: { variants: ['vector-rewrite'] },
    });
    assert.equal(coupled.status, 400);
    assert.equal(coupled.json.code, 'rewrite_required_for_variant');

    const gated = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: { variants: ['vector-rewrite'], rewriteEnabled: true },
    });
    assert.equal(gated.status, 403);
    assert.equal(gated.json.code, 'rewrite_not_permitted');

    const after = await invokeApi(ctx.handler, { url: `${API_ROOT}/config` });
    assert.deepEqual(after.json.config.variants, ['vector', 'vector-filter-rerank', 'hybrid-bm25']);
    assert.equal(after.json.config.rewriteEnabled, false);
  } finally {
    await ctx.cleanup();
  }
});

test('chat-search applies the saved panel settings without rewriting V2', async () => {
  const ctx = await setup();
  try {
    const saved = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: {
        chatVariant: 'vector-filter-rerank',
        chatIndex: 's2',
        candidatePool: 40,
        preTopK: 8,
        postTopK: 4,
        similarityThreshold: 0.65,
      },
    });
    assert.equal(saved.status, 200, saved.text);

    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: { question: 'ручной synthetic вопрос' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.variant, 'vector-filter-rerank');
    assert.equal(response.json.index, 's2');
    assert.equal(response.json.rewritten, false);
    assert.equal(response.json.hits[0].text, 'synthetic context');
    assert.deepEqual(ctx.retrieval.state.ensured.at(-1), ['s2']);
    const request = ctx.retrieval.state.contexts[0];
    assert.equal(request.query, 'ручной synthetic вопрос');
    assert.equal(request.candidatePool, 40);
    assert.equal(request.preTopK, 8);
    assert.equal(request.postTopK, 4);
    assert.equal(request.similarityThreshold, 0.65);
    assert.equal(request.include_text, true);
    assert.equal(Object.hasOwn(request, 'rewritten_query'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('chat-search original mode ignores the model query argument', async () => {
  const ctx = await setup();
  try {
    const saved = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: {
        chatQueryMode: 'original',
        chatVariant: 'vector',
        chatIndex: 's1',
      },
    });
    assert.equal(saved.status, 200, saved.text);

    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: {
        question: 'переформулированный агентом запрос',
        originalQuestion: 'исходный вопрос пользователя',
      },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(ctx.retrieval.state.contexts[0].query, 'исходный вопрос пользователя');
    assert.doesNotMatch(response.text, /исходный вопрос пользователя/);
  } finally {
    await ctx.cleanup();
  }
});

test('agent mode falls back to originalQuestion when query is absent', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: { originalQuestion: 'исходный вопрос без query' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(ctx.retrieval.state.contexts[0].query, 'исходный вопрос без query');
  } finally {
    await ctx.cleanup();
  }
});

test('chat-search rewrites V4 through the Host LLM and hides the rewritten query', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const saved = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      body: {
        variants: ['vector', 'vector-rewrite'],
        rewriteEnabled: true,
        chatVariant: 'vector-rewrite',
        chatIndex: 's1',
      },
    });
    assert.equal(saved.status, 200, saved.text);
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: { question: 'q01 ручной вопрос' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.rewritten, true);
    assert.equal(response.json.model, 'deepseek-flash');
    assert.deepEqual(ctx.rewrite.state.calls, ['q01 ручной вопрос']);
    assert.match(ctx.retrieval.state.contexts[0].rewritten_query, /^переформулировано/);
    assert.doesNotMatch(response.text, /переформулировано/);
  } finally {
    await ctx.cleanup();
  }
});

test('chat-search rejects an empty question and enforces the live rewrite gate', async () => {
  const ctx = await setup();
  try {
    const empty = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: { question: '  ' },
    });
    assert.equal(empty.status, 400);

    // Simulate a previously permitted config after the process gate was closed.
    await ctx.service.store.saveConfig({
      variants: ['vector', 'vector-rewrite'],
      rewriteEnabled: true,
      chatVariant: 'vector-rewrite',
    });
    const denied = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/chat-search`,
      body: { question: 'q01' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'rewrite_not_permitted');
  } finally {
    await ctx.cleanup();
  }
});

test('HTTP framing rejects wrong methods, media types, JSON and oversized bodies', async () => {
  const ctx = await setup();
  try {
    const wrongMethod = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/status`,
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, 'GET');

    const wrongRunMethod = await invokeApi(ctx.handler, {
      method: 'GET',
      url: `${API_ROOT}/run`,
    });
    assert.equal(wrongRunMethod.status, 405);
    assert.equal(wrongRunMethod.headers.allow, 'POST');

    const wrongType = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(wrongType.status, 415);

    const badJson = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.code, 'invalid_request');

    const huge = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/config`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(huge.status, 413);
    assert.equal(huge.json.code, 'body_too_large');

    const missing = await invokeApi(ctx.handler, { url: `${API_ROOT}/nope` });
    assert.equal(missing.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('run lifecycle: 202, live snapshot, aggregates and terminal cancel rejection', async () => {
  const ctx = await setup();
  try {
    const created = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: { config: { indexes: ['s1', 's2'] } },
    });
    assert.equal(created.status, 202);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.status, 'starting');
    assert.equal(created.json.totalItems, 12);
    assert.match(created.json.runId, /^[0-9a-f-]{36}$/);
    const runId = created.json.runId;

    const snapshot = await waitTerminal(ctx.handler, runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.progress.completedItems, 12);
    assert.equal(snapshot.aggregates.length, 6);
    assert.equal(snapshot.winner.overall, 's1');
    assert.equal(snapshot.config.indexes.length, 2);
    assert.doesNotMatch(JSON.stringify(snapshot), /СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА/);

    const cancelTerminal = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run/${runId}/cancel`,
    });
    assert.equal(cancelTerminal.status, 409);
    assert.equal(cancelTerminal.json.code, 'run_terminal');

    const invalidId = await invokeApi(ctx.handler, {
      url: `${API_ROOT}/run/not-a-uuid`,
    });
    assert.equal(invalidId.status, 400);
    assert.equal(invalidId.json.code, 'run_id_invalid');

    const missingRun = await invokeApi(ctx.handler, {
      url: `${API_ROOT}/run/${RUN_ID}`,
    });
    assert.equal(missingRun.status, 404);
    assert.equal(missingRun.json.code, 'run_not_found');
  } finally {
    await ctx.cleanup();
  }
});

test('a second active run is rejected with run_active and can be cancelled', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const retrieval = createFakeRetrieval({
    handler: async (request) => {
      await gate;
      return makeBatchResponse(request);
    },
  });
  const ctx = await setup({ retrieval });
  try {
    const first = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: {},
    });
    assert.equal(first.status, 202);

    const second = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: {},
    });
    assert.equal(second.status, 409);
    assert.equal(second.json.code, 'run_active');

    const cancelled = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run/${first.json.runId}/cancel`,
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.status, 'cancelled');
    release();
  } finally {
    await ctx.cleanup();
  }
});

test('missing questions are reported as questions_unavailable', async () => {
  const ctx = await setup({ questionsFile: '/nonexistent/day23/questions.json' });
  try {
    const status = await invokeApi(ctx.handler, { url: `${API_ROOT}/status` });
    assert.equal(status.status, 200);
    assert.equal(status.json.questions.count, 0);
    assert.deepEqual(status.json.questions.ids, []);

    const questions = await invokeApi(ctx.handler, { url: `${API_ROOT}/questions` });
    assert.equal(questions.status, 503);
    assert.equal(questions.json.code, 'questions_unavailable');

    const run = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: {},
    });
    assert.equal(run.status, 503);
    assert.equal(run.json.code, 'questions_unavailable');
  } finally {
    await ctx.cleanup();
  }
});

test('run rejects invalid config and unavailable indexes', async () => {
  const indexes = {
    s1: { available: true, chunks: 2, strategy: 'structured', embedder: 'hash-256', dim: 8 },
    s2: { available: false, chunks: 0, strategy: null, embedder: null, dim: null, reason: 'нет модели' },
  };
  const ctx = await setup({ indexes });
  try {
    const invalid = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: { config: { indexes: [] } },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.code, 'config_invalid');

    const unavailable = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API_ROOT}/run`,
      body: { config: { indexes: ['s2'] } },
    });
    assert.equal(unavailable.status, 400);
    assert.equal(unavailable.json.code, 'index_unavailable');
    assert.match(unavailable.json.error, /s2/);
  } finally {
    await ctx.cleanup();
  }
});

test('rewrite diagnostic is gated and returns only the loopback query', async () => {
  const denied = await setup({ allowLiveLlm: false });
  try {
    const response = await invokeApi(denied.handler, {
      method: 'POST',
      url: `${API_ROOT}/rewrite`,
      body: { questionId: 'q01' },
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.code, 'rewrite_not_permitted');
  } finally {
    await denied.cleanup();
  }

  const allowed = await setup({ allowLiveLlm: true });
  try {
    const response = await invokeApi(allowed.handler, {
      method: 'POST',
      url: `${API_ROOT}/rewrite`,
      body: { questionId: 'q01' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.json.questionId, 'q01');
    assert.match(response.json.rewrittenQuery, /переформулировано/);
    assert.equal(response.json.provider, 'deepseek-official');
    assert.equal(response.json.model, 'deepseek-flash');
    assert.equal(typeof response.json.durationMs, 'number');

    const unknown = await invokeApi(allowed.handler, {
      method: 'POST',
      url: `${API_ROOT}/rewrite`,
      body: { questionId: 'q99' },
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.code, 'invalid_request');

    const missing = await invokeApi(allowed.handler, {
      method: 'POST',
      url: `${API_ROOT}/rewrite`,
      body: {},
    });
    assert.equal(missing.status, 400);
  } finally {
    await allowed.cleanup();
  }
});
