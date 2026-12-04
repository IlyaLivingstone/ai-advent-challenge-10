import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { RetrievalError } from '../src/errors.js';
import { API, createTestHost, invokeApi, tempHome, waitTerminal } from './helpers.js';

async function setup(overrides = {}) {
  const ctx = await createTestHost(overrides);
  return ctx;
}

test('API rejects non-loopback clients before routing', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      remoteAddress: '10.10.10.10',
      url: `${API}/status`,
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.ok, false);
    assert.equal(response.json.error, 'loopback_only');
  } finally {
    await ctx.cleanup();
  }
});

test('GET status exposes config, datasets, index and service state without private text', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API}/status` });
    assert.equal(response.status, 200);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.equal(payload.app, 'dsh-citation-lab');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.dshHome, ctx.home);
    assert.deepEqual(payload.config, {
      schemaVersion: 1,
      index: 's1',
      topK: 5,
      abstainThreshold: 0.4,
      generator: 'extractive',
      judgeMode: 'deterministic',
      chatQueryMode: 'agent',
    });
    assert.deepEqual(payload.questions.control.ids, [
      'q01', 'q02', 'q03', 'q04', 'q05', 'q06', 'q07', 'q08', 'q09', 'q10',
    ]);
    assert.deepEqual(payload.questions.trap.ids, ['tr01', 'tr02', 'tr03', 'tr04', 'tr05']);
    assert.equal(payload.questions.total, 15);
    assert.equal(payload.indexes.s1.available, true);
    assert.equal(payload.indexes.s1.normalize, 'l2');
    assert.equal(payload.indexes.s2.strategy, 'fixed');
    assert.equal(payload.indexes.s2.normalize, 'l2');
    assert.equal(payload.service.state, 'idle');
    assert.deepEqual(payload.capabilities, {
      retrieval: true,
      generation: true,
      judge: true,
      liveLlmPermitted: false,
      generatorModes: ['extractive', 'llm'],
      judgeModes: ['deterministic', 'llm'],
      chatQueryModes: ['original', 'agent'],
    });
    for (const forbidden of ['СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА', 'СЕКРЕТНЫЙ_ОТВЕТ', 'expected_answer']) {
      assert.equal(response.text.includes(forbidden), false, forbidden);
    }
  } finally {
    await ctx.cleanup();
  }
});

test('GET questions returns metadata only, never question text or expected data', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API}/questions` });
    assert.equal(response.status, 200);
    assert.equal(response.json.count, 15);
    assert.deepEqual(response.json.questions[0], {
      id: 'q01',
      kind: 'control',
      type: 'fixture_fact',
      difficulty: 'easy',
      expectedStatus: 'answered',
    });
    assert.equal(response.json.questions[10].kind, 'trap');
    assert.equal(response.json.questions[10].expectedStatus, 'abstain');
    for (const forbidden of ['question', 'expected_answer', 'required_facts', 'gold']) {
      assert.equal(Object.hasOwn(response.json.questions[0], forbidden), false);
    }
    assert.equal(response.text.includes('СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА'), false);
    assert.equal(response.text.includes('СЕКРЕТНЫЙ_ОТВЕТ'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('config is validated, gated and persisted', async () => {
  const ctx = await setup();
  try {
    const initial = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.equal(initial.status, 200);
    assert.equal(initial.json.config.topK, 5);

    const updated = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2', topK: 9, abstainThreshold: 0.65 },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.json.config.index, 's2');
    assert.equal(updated.json.config.topK, 9);
    assert.equal(updated.json.config.abstainThreshold, 0.65);

    const persisted = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.deepEqual(persisted.json.config, updated.json.config);

    const unknown = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { similarityThreshold: 0.5 },
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, 'config_invalid');

    const invalid = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { topK: 11 },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'config_invalid');

    const gate = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { generator: 'llm' },
    });
    assert.equal(gate.status, 403);
    assert.equal(gate.json.error, 'llm_not_permitted');

    const judgeGate = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { judgeMode: 'llm' },
    });
    assert.equal(judgeGate.status, 403);
    assert.equal(judgeGate.json.error, 'llm_not_permitted');

    const after = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.equal(after.json.config.generator, 'extractive');
    assert.equal(after.json.config.judgeMode, 'deterministic');
  } finally {
    await ctx.cleanup();
  }
});

test('POST config rejects an unavailable index without writing it', async () => {
  const ctx = await setup({
    indexes: {
      s1: { available: true, chunks: 2, strategy: 'structured', embedder: 'hash-256', dim: 8 },
      s2: { available: false, chunks: 0, strategy: null, embedder: null, dim: null, reason: 'нет модели' },
    },
  });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2' },
    });
    assert.equal(response.status, 400);
    assert.equal(response.json.error, 'index_unavailable');
    assert.match(response.json.message, /s2/);

    const current = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.equal(current.json.config.index, 's1');
  } finally {
    await ctx.cleanup();
  }
});

test('run lifecycle exposes counters only and terminal cancellation is rejected', async () => {
  const ctx = await setup();
  try {
    const created = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/run`,
      body: { config: { index: 's1', topK: 5 } },
    });
    assert.equal(created.status, 202, created.text);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.schemaVersion, 1);
    assert.equal(created.json.status, 'starting');
    assert.equal(created.json.totalItems, 15);
    assert.match(created.json.runId, /^[0-9a-f-]{36}$/);

    const snapshot = await waitTerminal(ctx.handler, created.json.runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.progress.completedItems, 15);
    assert.equal(snapshot.items.length, 15);
    assert.equal(snapshot.gates.pass, true);
    assert.equal(snapshot.aggregates.evaluated, 15);
    assert.equal(snapshot.errors.length, 0);
    const serialized = JSON.stringify(snapshot);
    for (const forbidden of [
      'СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА',
      'СЕКРЕТНЫЙ_ОТВЕТ',
      'The fixture corpus keeps',
      'The synthetic index stores',
    ]) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }

    const detail = await invokeApi(ctx.handler, {
      url: `${API}/run/${created.json.runId}/item/q01`,
    });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.questionId, 'q01');
    assert.equal(typeof detail.json.question, 'string');
    assert.equal(typeof detail.json.answer, 'string');
    assert.ok(detail.json.sources.length > 0);
    assert.ok(detail.json.quotes.length > 0);
    assert.equal(detail.text.includes('expected_answer'), false);

    const cancelTerminal = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/run/${created.json.runId}/cancel`,
    });
    assert.equal(cancelTerminal.status, 409);
    assert.equal(cancelTerminal.json.error, 'run_terminal');

    const invalidId = await invokeApi(ctx.handler, {
      url: `${API}/run/not-a-uuid`,
    });
    assert.equal(invalidId.status, 400);
    assert.equal(invalidId.json.error, 'run_id_invalid');

    const missing = await invokeApi(ctx.handler, {
      url: `${API}/run/3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f`,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'run_not_found');
  } finally {
    await ctx.cleanup();
  }
});

test('a second run while one is active is rejected with run_active', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pipeline = {
    async ensureIndex() {
      return { indexes: ['s1'] };
    },
    async evaluateQuestion({ question }) {
      await gate;
      return {
        item: {
          questionId: question.id,
          kind: question.kind,
          status: 'abstain',
          expectedStatus: question.expectedStatus,
          abstainReason: 'generator_abstain',
          sourceCount: 0,
          draftQuoteCount: 0,
          verifiedQuoteCount: 0,
          quoteCount: 0,
          unsupportedQuoteCount: 0,
          quoteVerification: 'none',
          semanticMatch: question.kind === 'control' ? 0 : null,
          semanticMatchPass: false,
          clarificationPresent: true,
          durationMs: 1,
          errorCode: null,
        },
        private: {},
      };
    },
  };
  const ctx = await setup({ pipeline });
  try {
    const first = await invokeApi(ctx.handler, { method: 'POST', url: `${API}/run`, body: {} });
    assert.equal(first.status, 202);
    const second = await invokeApi(ctx.handler, { method: 'POST', url: `${API}/run`, body: {} });
    assert.equal(second.status, 409);
    assert.equal(second.json.error, 'run_active');
    const cancelled = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/run/${first.json.runId}/cancel`,
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.status, 'cancelled');
    release();
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer returns the structured answer and does not persist it', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(response.status, 200, response.text);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.structured.status, 'answered');
    assert.equal(payload.structured.clarification, null);
    assert.equal(payload.structured.sources.length, 1);
    assert.equal(payload.structured.sources[0].source, 'docs/fixture-guide.md');
    assert.equal(payload.structured.quotes.length, 1);
    assert.equal(payload.verification.quoteVerification, 'ok');
    assert.equal(payload.verification.unsupportedQuoteCount, 0);
    assert.equal(payload.verification.finalUnsupportedQuoteCount, 0);
    assert.deepEqual(payload.retrieval, {
      index: 's1',
      topK: 5,
      contextSimilarity: 0.6,
    });
    assert.equal(payload.generator.mode, 'extractive');
    assert.equal(typeof payload.durationMs, 'number');
    assert.equal(response.text.includes('synthetic context'), false);

    const runsDir = path.join(ctx.home, 'citation-lab', 'runs');
    await assert.rejects(() => fs.access(runsDir));
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer accepts originalQuestion for the direct-retrieval chat mode', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { originalQuestion: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.structured.status, 'answered');
    assert.equal(response.json.generator.mode, 'extractive');
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer opens the saved index after an S1→S2 config switch', async () => {
  const ctx = await setup({
    retrievalOptions: { enforceEnsure: true },
  });
  try {
    const warmup = await ctx.service.warmupNow();
    assert.equal(warmup.state, 'ready');
    assert.equal(warmup.index, 's1');
    assert.deepEqual(ctx.retrieval.state.ensured.at(-1), ['s1']);

    const first = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(first.status, 200, first.text);

    const switched = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2' },
    });
    assert.equal(switched.status, 200, switched.text);
    assert.equal(switched.json.config.index, 's2');

    const second = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(second.status, 200, second.text);
    assert.equal(second.json.ok, true);
    assert.equal(second.json.structured.status === 'answered', true);
    assert.deepEqual(ctx.retrieval.state.ensured.at(-1), ['s2']);
    assert.deepEqual(
      ctx.retrieval.state.contexts.map((request) => request.index),
      ['s1', 's2'],
    );
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer returns 503 index_unavailable while retrieval is not ready', async () => {
  const ctx = await setup({
    retrievalOptions: {
      enforceEnsure: true,
      ensureError: new RetrievalError('service_error', 'java service is not ready'),
    },
  });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.ok, false);
    assert.equal(response.json.error, 'index_unavailable');
    assert.equal(response.json.code, 'index_unavailable');
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer maps a runtime retrieval failure to 503, not a generic 500', async () => {
  const ctx = await setup({
    retrievalOptions: {
      enforceEnsure: true,
      contextError: new RetrievalError('service_error', 'java service died'),
    },
  });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.error, 'index_unavailable');
  } finally {
    await ctx.cleanup();
  }
});

test('POST answer enforces question validation, the LLM gate and index availability', async () => {
  const invalid = await setup();
  try {
    for (const question of ['', '   ', 'x'.repeat(1001), 42]) {
      const response = await invokeApi(invalid.handler, {
        method: 'POST',
        url: `${API}/answer`,
        body: { question },
      });
      assert.equal(response.status, 400, String(question));
      assert.equal(response.json.error, 'question_invalid');
    }
  } finally {
    await invalid.cleanup();
  }

  const home = await tempHome('citation-lab-answer-gate-');
  await fs.mkdir(path.join(home, 'citation-lab'), { recursive: true });
  await fs.writeFile(
    path.join(home, 'citation-lab', 'config.json'),
    JSON.stringify({
      schemaVersion: 1,
      index: 's1',
      topK: 5,
      abstainThreshold: 0.4,
      generator: 'llm',
      judgeMode: 'deterministic',
    }),
    'utf8',
  );
  const gated = await setup({ home, allowLiveLlm: false });
  try {
    const response = await invokeApi(gated.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'Сколько дней fixture corpus хранит raw evidence?' },
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.error, 'llm_not_permitted');
  } finally {
    await gated.cleanup();
  }

  const noIndex = await setup({
    indexes: {
      s1: { available: false, chunks: 0, strategy: null, embedder: null, dim: null, reason: 'нет модели' },
      s2: { available: true, chunks: 2, strategy: 'fixed', embedder: 'hash-256', dim: 8 },
    },
  });
  try {
    const response = await invokeApi(noIndex.handler, {
      method: 'POST',
      url: `${API}/answer`,
      body: { question: 'вопрос' },
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.error, 'index_unavailable');
  } finally {
    await noIndex.cleanup();
  }
});

test('HTTP framing: 405, 415, 413, 404 and JSON content type', async () => {
  const ctx = await setup();
  try {
    const method = await invokeApi(ctx.handler, { url: `${API}/run` });
    assert.equal(method.status, 405);
    assert.match(method.headers.allow, /POST/);

    const media = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      headers: { 'content-type': 'text/plain' },
      body: '{"topK":5}',
    });
    assert.equal(media.status, 415);
    assert.equal(media.json.error, 'unsupported_media_type');

    const huge = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { pad: 'x'.repeat(70 * 1024) },
    });
    assert.equal(huge.status, 413);
    assert.equal(huge.json.error, 'body_too_large');

    const missing = await invokeApi(ctx.handler, { url: `${API}/nope` });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'not_found');

    const emptyConfig = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
    });
    assert.equal(emptyConfig.status, 400);
    assert.equal(emptyConfig.json.error, 'config_invalid');

    const emptyAnswer = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/answer`,
    });
    assert.equal(emptyAnswer.status, 400);
    assert.equal(emptyAnswer.json.error, 'question_invalid');
  } finally {
    await ctx.cleanup();
  }
});
