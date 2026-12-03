import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ConfigError, RetrievalError } from '../src/errors.js';
import { loadQuestionSet } from '../src/questions.js';
import { RunManager, isTerminal } from '../src/run.js';
import { RerankStore } from '../src/state.js';
import {
  FIXTURE_QUESTIONS,
  TEST_STARTED_AT,
  cleanupHome,
  createFakeRetrieval,
  createFakeRewrite,
  fakeIndexes,
  makeBatchResponse,
  tempHome,
  waitFor,
} from './helpers.js';

async function createManager(overrides = {}) {
  const home = overrides.home ?? await tempHome('rerank-lab-run-');
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const rewrite = overrides.rewrite ?? createFakeRewrite(overrides.rewriteOptions);
  const store = overrides.store ?? new RerankStore(home, () => TEST_STARTED_AT);
  const manager = new RunManager({
    store,
    loadQuestions: overrides.loadQuestions ?? (() => loadQuestionSet(FIXTURE_QUESTIONS)),
    inspectIndexes: overrides.inspectIndexes ?? (async () => fakeIndexes()),
    retrieval,
    rewrite,
    allowLiveLlm: overrides.allowLiveLlm ?? false,
    now: overrides.now ?? (() => TEST_STARTED_AT),
    persistRuns: overrides.persistRuns ?? false,
    batchSize: overrides.batchSize,
    runIdFactory: overrides.runIdFactory,
  });
  return {
    manager,
    home,
    retrieval,
    rewrite,
    cleanup: () => cleanupHome(home),
  };
}

async function waitTerminal(manager, runId) {
  return waitFor(async () => {
    const snapshot = await manager.getRun(runId);
    return isTerminal(snapshot.status) ? snapshot : null;
  });
}

test('run completes the matrix with monotone progress and merged aggregates', async () => {
  const ctx = await createManager();
  try {
    const started = await ctx.manager.start();
    assert.equal(started.totalItems, 12); // 2 questions × 3 variants × 2 indexes
    assert.equal(started.status, 'starting');

    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.progress.totalItems, 12);
    assert.equal(snapshot.progress.completedItems, 12);
    assert.equal(snapshot.aggregates.length, 6);
    for (const row of snapshot.aggregates) {
      assert.equal(row.planned, 2);
      assert.equal(row.evaluated, 2);
      assert.equal(row.errors, 0);
      assert.equal(row.strategy, row.index === 's1' ? 'structured' : 'fixed');
    }
    assert.equal(snapshot.winner.overall, 's1');
    assert.equal(snapshot.errors.length, 0);
    assert.equal(snapshot.service.indexes.join(','), 's1,s2');
  } finally {
    await ctx.cleanup();
  }
});

test('run chunks questions and merges mrr_sum across batches', async () => {
  const ctx = await createManager({ batchSize: 1 });
  try {
    const started = await ctx.manager.start();
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(ctx.retrieval.state.batches.length, 2);
    assert.equal(snapshot.aggregates.length, 6);
    for (const row of snapshot.aggregates) {
      assert.equal(row.planned, 2);
      assert.equal(row.mrr_sum, 1);
      assert.equal(row.mrr, 0.5);
    }
    assert.equal(snapshot.progress.completedItems, 12);
  } finally {
    await ctx.cleanup();
  }
});

test('a second start is rejected with 409 while a run is active', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const retrieval = createFakeRetrieval({
    handler: async (request) => {
      await gate;
      return makeBatchResponse(request);
    },
  });
  const ctx = await createManager({ retrieval });
  try {
    const started = await ctx.manager.start();
    await assert.rejects(
      () => ctx.manager.start(),
      (error) => error.status === 409 && error.code === 'run_active',
    );
    release();
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'completed');
    await assert.rejects(
      () => ctx.manager.cancel(started.runId),
      (error) => error.status === 409 && error.code === 'run_terminal',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('cancel terminates the run without merging the in-flight batch', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const retrieval = createFakeRetrieval({
    handler: async (request) => {
      await gate;
      return makeBatchResponse(request);
    },
  });
  const ctx = await createManager({ retrieval });
  try {
    const started = await ctx.manager.start();
    await waitFor(() => ctx.retrieval.state.batches.length === 1);
    const cancelled = await ctx.manager.cancel(started.runId);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.winner, null);
    assert.equal(cancelled.progress.completedItems, 0);
    assert.equal(cancelled.aggregates.length, 6);
    for (const row of cancelled.aggregates) {
      assert.equal(row.evaluated, 0);
      assert.equal(row.planned, 2);
    }

    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const snapshot = await ctx.manager.getRun(started.runId);
    assert.equal(snapshot.status, 'cancelled');
    assert.equal(snapshot.progress.completedItems, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('run without evaluated items finishes as failed with error codes', async () => {
  const ctx = await createManager({ retrievalOptions: { failAll: true } });
  try {
    const started = await ctx.manager.start();
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.winner, null);
    assert.equal(snapshot.progress.completedItems, 12);
    assert.equal(snapshot.errors.length, 12);
    assert.ok(snapshot.errors.every((entry) => entry.code === 'index_error'));
  } finally {
    await ctx.cleanup();
  }
});

test('a service start failure is recorded as service_error and failed', async () => {
  const retrieval = createFakeRetrieval({
    ensureError: new RetrievalError('service_error', 'java did not start'),
  });
  const ctx = await createManager({ retrieval });
  try {
    const started = await ctx.manager.start();
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.progress.completedItems, 12);
    assert.equal(snapshot.errors.length, 12);
    assert.ok(snapshot.errors.every((entry) => entry.code === 'service_error'));
  } finally {
    await ctx.cleanup();
  }
});

test('rewrite failures become rewrite_failed instead of rewrite_missing', async () => {
  const retrieval = createFakeRetrieval({
    handler: (request) => {
      const payload = makeBatchResponse(request);
      for (const item of payload.items) {
        if (item.variant !== 'vector-rewrite') continue;
        if (request.rewritten_queries[item.question_id]) continue;
        item.status = 'error';
        item.error_code = 'rewrite_missing';
      }
      return payload;
    },
  });
  const ctx = await createManager({
    retrieval,
    allowLiveLlm: true,
    rewriteOptions: { failures: new Set(['q02']) },
  });
  try {
    const started = await ctx.manager.start({
      indexes: ['s1'],
      variants: ['vector', 'vector-rewrite'],
      rewriteEnabled: true,
    });
    assert.equal(started.totalItems, 4);
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.rewrite.enabled, true);
    assert.equal(snapshot.rewrite.completed, 1);
    assert.equal(snapshot.rewrite.failed, 1);
    const rewriteErrors = snapshot.errors.filter(
      (entry) => entry.question_id === 'q02' && entry.variant === 'vector-rewrite',
    );
    assert.equal(rewriteErrors.length, 1);
    assert.equal(rewriteErrors[0].code, 'rewrite_failed');
    assert.ok(!snapshot.errors.some((entry) => entry.code === 'rewrite_missing'));
  } finally {
    await ctx.cleanup();
  }
});

test('rewrite requires the live-LLM gate and a valid config', async () => {
  const ctx = await createManager({ allowLiveLlm: false });
  try {
    await assert.rejects(
      () => ctx.manager.start({ variants: ['vector-rewrite'], rewriteEnabled: true }),
      (error) => error.status === 403 && error.code === 'rewrite_not_permitted',
    );
    await assert.rejects(
      () => ctx.manager.start({ preTopK: 4, postTopK: 5 }),
      ConfigError,
    );
    await assert.rejects(
      () => ctx.manager.start({ indexes: ['s3'] }),
      ConfigError,
    );
  } finally {
    await ctx.cleanup();
  }
});

test('unavailable index rejects the run before starting Java', async () => {
  const indexes = fakeIndexes();
  indexes.s2 = { ...indexes.s2, available: false, reason: 'нет модели' };
  const ctx = await createManager({ inspectIndexes: async () => indexes });
  try {
    await assert.rejects(
      () => ctx.manager.start(),
      (error) => error.status === 400 && error.code === 'index_unavailable' && /s2/.test(error.message),
    );
    assert.equal(ctx.retrieval.state.ensured.length, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('terminal summary is persisted without raw questions or rewrites', async () => {
  const home = await tempHome('rerank-lab-summary-');
  const ctx = await createManager({
    home,
    persistRuns: true,
    allowLiveLlm: true,
    rewriteOptions: {},
  });
  try {
    const started = await ctx.manager.start({
      indexes: ['s1'],
      variants: ['vector', 'vector-rewrite'],
      rewriteEnabled: true,
    });
    const snapshot = await waitTerminal(ctx.manager, started.runId);
    assert.equal(snapshot.status, 'completed');

    const summaryPath = path.join(home, 'rerank-lab', 'runs', `${started.runId}.json`);
    const raw = await fs.readFile(summaryPath, 'utf8');
    const summary = JSON.parse(raw);
    assert.equal(summary.runId, started.runId);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.progress.totalItems, 4);
    assert.equal(summary.aggregates.length, 2);
    assert.equal(summary.winner.overall, 's1');
    assert.deepEqual(summary.errorCodes, []);
    assert.match(raw, /schemaVersion/);
    assert.doesNotMatch(raw, /СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА/);
    assert.doesNotMatch(raw, /СЕКРЕТНЫЙ_ОТВЕТ/);
    assert.doesNotMatch(raw, /переформулировано/);

    const reloaded = new RunManager({
      store: new RerankStore(home, () => TEST_STARTED_AT),
      loadQuestions: () => loadQuestionSet(FIXTURE_QUESTIONS),
      inspectIndexes: async () => fakeIndexes(),
      retrieval: createFakeRetrieval(),
      rewrite: createFakeRewrite(),
      now: () => TEST_STARTED_AT,
      persistRuns: false,
    });
    const restored = await reloaded.getRun(started.runId);
    assert.equal(restored.status, 'completed');
    assert.equal(restored.runId, started.runId);
  } finally {
    await ctx.cleanup();
  }
});

test('unknown and invalid run ids are reported precisely', async () => {
  const ctx = await createManager();
  try {
    await assert.rejects(
      () => ctx.manager.getRun('not-a-uuid'),
      (error) => error.status === 400 && error.code === 'run_id_invalid',
    );
    await assert.rejects(
      () => ctx.manager.getRun('3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f'),
      (error) => error.status === 404 && error.code === 'run_not_found',
    );
  } finally {
    await ctx.cleanup();
  }
});
