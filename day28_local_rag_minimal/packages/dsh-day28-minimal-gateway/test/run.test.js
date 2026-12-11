import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { LlmError } from '../src/rag/errors.js';
import {
  API,
  CHUNK_ONE_TEXT,
  answeredDraft,
  createFakeGenerators,
  createFakeRetrieval,
  createTestHost,
  invokeApi,
  waitFor,
  waitTerminal,
} from './helpers.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import { RunManager } from '../src/rag/run.js';
import { Day28Store } from '../src/rag/state.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function startRun(handler, scenario, extra = {}) {
  const response = await invokeApi(handler, {
    method: 'POST',
    url: `${API}/runs`,
    body: { scenario, ...extra },
  });
  return response;
}

test('run: local-control evaluates ten items in order and completes', async () => {
  const host = await createTestHost();
  try {
    const started = await startRun(host.handler, 'local-control');
    assert.equal(started.status, 202);
    assert.equal(started.json.ok, true);
    assert.equal(started.json.totalItems, 10);
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.items.length, 10);
    assert.deepEqual(snapshot.items.map((item) => item.itemId), [
      'q01', 'q02', 'q03', 'q04', 'q05', 'q06', 'q07', 'q08', 'q09', 'q10',
    ]);
    assert.equal(snapshot.aggregates.control.evaluated, 10);
    assert.equal(snapshot.gates.allLocalEvaluated, true);
    assert.equal(snapshot.gates.contextIntegrity, null);
    assert.equal(snapshot.aggregates.formatOkRate, 1);
    assert.equal(snapshot.progress.completedItems, 10);
  } finally {
    await host.cleanup();
  }
});

test('run: a second run during an active one is 409 run_active', async () => {
  const gate = deferred();
  const host = await createTestHost({
    generatorOptions: { localOptions: { gate: gate.promise } },
  });
  try {
    const first = await startRun(host.handler, 'local-control');
    assert.equal(first.status, 202);
    const second = await startRun(host.handler, 'local-traps');
    assert.equal(second.status, 409);
    assert.equal(second.json.error, 'run_active');
    gate.resolve();
    const snapshot = await waitTerminal(host.handler, first.json.runId);
    assert.equal(snapshot.status, 'completed');
  } finally {
    gate.resolve();
    await host.cleanup();
  }
});

test('run: local-traps evaluates five traps and reports fabrication', async () => {
  const host = await createTestHost();
  try {
    const started = await startRun(host.handler, 'local-traps');
    assert.equal(started.json.totalItems, 5);
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.items.length, 5);
    assert.deepEqual(snapshot.items.map((item) => item.itemId), [
      'tr01', 'tr02', 'tr03', 'tr04', 'tr05',
    ]);
    assert.equal(snapshot.aggregates.trap.evaluated, 5);
    assert.equal(snapshot.aggregates.trap.trapFabricationRate, 1);
    assert.equal(snapshot.gates.trapIntegrity, true);
  } finally {
    await host.cleanup();
  }
});

test('run: context-variants runs 4x10 in strategy order with per-strategy aggregates', async () => {
  const host = await createTestHost();
  try {
    const started = await startRun(host.handler, 'context-variants');
    assert.equal(started.json.totalItems, 40);
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.items.length, 40);
    assert.equal(snapshot.items[0].itemId, 'full:q01');
    assert.equal(snapshot.items[10].itemId, 'topk3:q01');
    assert.equal(snapshot.items[20].itemId, 'truncate:q01');
    assert.equal(snapshot.items[30].itemId, 'extractive:q01');
    assert.ok(snapshot.variants);
    assert.deepEqual(Object.keys(snapshot.variants.strategies), [
      'full', 'topk3', 'truncate', 'extractive',
    ]);
    assert.equal(snapshot.variants.strategies.topk3.evaluated, 10);
    assert.equal(snapshot.variants.strategies.topk3.droppedChunksTotal, 20);
    assert.equal(snapshot.aggregates.byStrategy.topk3.evaluated, 10);
    assert.equal(snapshot.gates.contextIntegrity, true);
  } finally {
    await host.cleanup();
  }
});

test('run: cloud is gated and runs 15 items only with the gate open', async () => {
  const closed = await createTestHost();
  try {
    const denied = await startRun(closed.handler, 'cloud');
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error, 'cloud_not_permitted');
  } finally {
    await closed.cleanup();
  }
  const open = await createTestHost({ allowCloud: true });
  try {
    const started = await startRun(open.handler, 'cloud');
    assert.equal(started.status, 202);
    assert.equal(started.json.totalItems, 15);
    const snapshot = await waitTerminal(open.handler, started.json.runId);
    assert.equal(snapshot.items.length, 15);
    assert.equal(snapshot.items[0].scenario, 'cloud');
    assert.ok(snapshot.comparison);
    assert.equal(snapshot.comparison.manualStatus, 'provisional');
    assert.equal(snapshot.gates.cloudComparison, true);
  } finally {
    await open.cleanup();
  }
});

test('run: cancellation stops after the current call and keeps partial aggregates', async () => {
  const gate = deferred();
  const host = await createTestHost({
    generatorOptions: { localOptions: { gate: gate.promise } },
  });
  try {
    const started = await startRun(host.handler, 'local-control');
    const running = await waitFor(async () => {
      const response = await invokeApi(host.handler, { url: `${API}/runs/${started.json.runId}` });
      return response.json.status === 'running' ? response.json : null;
    });
    assert.ok(running);
    const cancelled = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs/${started.json.runId}/cancel`,
    });
    assert.equal(cancelled.status, 200);
    gate.resolve();
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.status, 'cancelled');
    assert.equal(snapshot.items.length, 0);
    assert.equal(snapshot.gates.allLocalEvaluated, false);
  } finally {
    gate.resolve();
    await host.cleanup();
  }
});

test('run: all-error local run finishes as failed with visible errors', async () => {
  const host = await createTestHost({
    generatorOptions: { localOptions: { error: new LlmError('offline', null, 'transport') } },
  });
  try {
    const started = await startRun(host.handler, 'local-control');
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.items.length, 10);
    assert.equal(snapshot.aggregates.evaluated, 0);
    assert.equal(snapshot.aggregates.errors, 10);
    assert.equal(snapshot.errors.length, 10);
    assert.equal(snapshot.errors[0].code, 'llm_error');
  } finally {
    await host.cleanup();
  }
});

test('run: synthetic abstain is flagged in the public summary', async () => {
  const crossSource = answeredDraft({
    chunkId: '0000000000000001',
    quote: 'The synthetic index stores 98 chunks in structured mode.',
    answer: 'Synthetic index stores 98 chunks.',
  });
  const host = await createTestHost({
    generatorOptions: { localOptions: { responses: [crossSource, crossSource, crossSource] } },
  });
  try {
    const started = await startRun(host.handler, 'local-control');
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    const first = snapshot.items.find((item) => item.itemId === 'q01');
    assert.equal(first.status, 'abstain');
    assert.equal(first.abstainReason, 'no_sources');
    assert.equal(first.formatOk, true);
    assert.equal(first.generatorFormatFailures, true);
    assert.equal(first.retryCount, 2);
    assert.equal(snapshot.aggregates.generatorFormatFailures, 1);
    assert.deepEqual(snapshot.aggregates.generatorFormatFailureIds, ['q01']);
  } finally {
    await host.cleanup();
  }
});

test('run: cloud provider failure is reported as cloud_unavailable, not invented numbers', async () => {
  const host = await createTestHost({
    allowCloud: true,
    generatorOptions: {
      cloudOptions: { error: new LlmError('provider down', { httpClass: '5xx' }, 'provider') },
    },
  });
  try {
    const started = await startRun(host.handler, 'cloud');
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.aggregates.evaluated, 0);
    assert.equal(snapshot.aggregates.errorsByCode.cloud_unavailable, 15);
    assert.equal(snapshot.comparison.control.cloud.evaluated, 0);
  } finally {
    await host.cleanup();
  }
});

test('run: summary persists without text and detail stays in memory only', async () => {
  const host = await createTestHost({ persistRuns: true, now: () => '2026-12-09T10:00:00.000Z' });
  try {
    const started = await startRun(host.handler, 'local-control');
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    const summaryFile = path.join(host.home, 'day28-minimal-rag', 'runs', `${started.json.runId}.json`);
    const raw = await fs.readFile(summaryFile, 'utf8');
    assert.equal(raw.includes(CHUNK_ONE_TEXT), false);
    assert.equal(raw.includes('Fixture corpus хранит raw evidence'), false);
    const summary = JSON.parse(raw);
    assert.equal(summary.runId, started.json.runId);
    assert.equal(summary.scenario, 'local-control');
    assert.equal(summary.items.length, 10);
    for (const item of summary.items) {
      assert.equal(Object.hasOwn(item, 'question'), false);
      assert.equal(Object.hasOwn(item, 'answer'), false);
      assert.equal(Object.hasOwn(item, 'quotes'), false);
    }
    const detail = await invokeApi(host.handler, {
      url: `${API}/runs/${started.json.runId}/item/q01`,
    });
    assert.equal(detail.status, 200);
    assert.equal(typeof detail.json.question, 'string');
    assert.equal(typeof detail.json.answer, 'string');
    assert.ok(Array.isArray(detail.json.quotes));
    assert.equal(snapshot.ok, true);
  } finally {
    await host.cleanup();
  }
});

test('run: restored summary exposes no detail and clear removes summaries', async () => {
  const home = await fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'day28-restore-'));
  let host = await createTestHost({ home, persistRuns: true });
  const started = await startRun(host.handler, 'local-control');
  await waitTerminal(host.handler, started.json.runId);
  await host.service.shutdown();
  // New process: same home, no in-memory runs.
  const store = new Day28Store(home);
  const retrieval = createFakeRetrieval();
  const generators = createFakeGenerators();
  const pipeline = new AnswerPipeline({ retrieval, generators });
  const manager = new RunManager({
    store,
    loadQuestions: host.service.runManager.loadQuestions,
    inspectIndexes: async () => ({
      s1: { available: true, chunks: 98 },
      s2: { available: true, chunks: 99 },
    }),
    inspectOllama: async () => ({ available: true, modelPresent: true }),
    pipeline,
    persistRuns: true,
  });
  const restored = await manager.getRun(started.json.runId);
  assert.equal(restored.status, 'completed');
  await assert.rejects(
    () => manager.getItemDetail(started.json.runId, 'q01'),
    (error) => error.code === 'run_detail_unavailable',
  );
  const cleared = await manager.clear();
  assert.equal(cleared.summaries, 1);
  await assert.rejects(
    () => manager.getRun(started.json.runId),
    (error) => error.code === 'run_not_found',
  );
  await fs.rm(home, { recursive: true, force: true });
});
