import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { JudgeError, LlmError, RetrievalError, SchemaError } from '../src/errors.js';
import { emptyItem } from '../src/pipeline.js';
import { CONTROL_IDS, TRAP_IDS } from '../src/questions.js';
import {
  TEST_STARTED_AT,
  createFakeRetrieval,
  createTestHost,
  tempHome,
  waitFor,
} from './helpers.js';

const RUN_ID = '3f1c9a2e-4b7d-4c1a-9e2f-1a2b3c4d5e6f';

async function waitTerminal(service, runId) {
  return waitFor(async () => {
    const snapshot = await service.getRun(runId);
    return ['completed', 'failed', 'cancelled'].includes(snapshot.status)
      ? snapshot
      : null;
  });
}

function gatedPipeline(gate) {
  const state = { calls: 0, ensured: 0 };
  return {
    state,
    async ensureIndex() {
      state.ensured += 1;
      return { indexes: ['s1'], startedAt: TEST_STARTED_AT };
    },
    async evaluateQuestion({ question }) {
      state.calls += 1;
      await gate;
      return {
        item: {
          ...emptyItem(question),
          status: 'abstain',
          abstainReason: 'generator_abstain',
          clarificationPresent: true,
          durationMs: 1,
        },
        private: { structured: null },
      };
    },
  };
}

test('a full run evaluates 15 questions in contract order and passes gates', async () => {
  const ctx = await createTestHost();
  try {
    const started = await ctx.service.startRun();
    assert.equal(started.ok, true);
    assert.equal(started.status, 'starting');
    assert.equal(started.totalItems, 15);
    assert.match(started.runId, /^[0-9a-f-]{36}$/);

    const snapshot = await waitTerminal(ctx.service, started.runId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.progress.completedItems, 15);
    assert.equal(snapshot.items.length, 15);
    assert.deepEqual(snapshot.items.map((item) => item.questionId), [
      ...CONTROL_IDS,
      ...TRAP_IDS,
    ]);
    assert.deepEqual(snapshot.items.map((item) => item.kind), [
      ...Array(10).fill('control'),
      ...Array(5).fill('trap'),
    ]);
    assert.equal(snapshot.aggregates.control.answered, 10);
    assert.equal(snapshot.aggregates.trap.abstained, 5);
    assert.equal(snapshot.aggregates.trap.trapFabricationRate, 0);
    assert.equal(snapshot.aggregates.quotes.unsupportedQuoteRate, 0);
    assert.equal(snapshot.gates.pass, true);
    assert.equal(snapshot.gates.allEvaluated, true);
    assert.equal(snapshot.gates.trapAbstainRate, 1);
    assert.equal(snapshot.service.index, 's1');
    assert.equal(snapshot.service.chunks, 2);
    assert.equal(ctx.retrieval.state.ensured.length, 1);

    // No private text in a run snapshot. The `quotes` aggregate block is a
    // counter object, so only answer/quote text and question text are banned.
    for (const forbidden of [
      'СЕКРЕТНЫЙ_ТЕКСТ_ВОПРОСА',
      'СЕКРЕТНЫЙ_ОТВЕТ',
      'The fixture corpus keeps raw evidence',
      'The synthetic index stores',
      '"answer"',
      '"quote"',
      '"question"',
    ]) {
      assert.equal(snapshot && JSON.stringify(snapshot).includes(forbidden), false, forbidden);
    }
  } finally {
    await ctx.cleanup();
  }
});

test('an in-memory run item exposes question and answer without expected data', async () => {
  const ctx = await createTestHost();
  try {
    const started = await ctx.service.startRun();
    await waitTerminal(ctx.service, started.runId);
    const detail = await ctx.service.getRunItem(started.runId, 'q01');
    assert.equal(detail.questionId, 'q01');
    assert.equal(detail.kind, 'control');
    assert.equal(typeof detail.question, 'string');
    assert.equal(detail.status, 'answered');
    assert.equal(typeof detail.answer, 'string');
    assert.ok(detail.sources.length > 0);
    assert.ok(detail.quotes.length > 0);
    const serialized = JSON.stringify(detail);
    assert.equal(serialized.includes('expected_answer'), false);
    assert.equal(serialized.includes('required_facts'), false);
    assert.equal(serialized.includes('"expectedAnswer"'), false);
    assert.equal(serialized.includes('"requiredFacts"'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('a second run is rejected with run_active and cancel stops the first one', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pipeline = gatedPipeline(gate);
  const ctx = await createTestHost({ pipeline });
  try {
    const first = await ctx.service.startRun();
    await waitFor(() => pipeline.state.calls === 1);
    await assert.rejects(
      () => ctx.service.startRun(),
      (error) => error.status === 409 && error.code === 'run_active',
    );
    const cancelled = await ctx.service.cancelRun(first.runId);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.progress.completedItems, 0);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const snapshot = await ctx.service.getRun(first.runId);
    assert.equal(snapshot.status, 'cancelled');
    assert.equal(snapshot.progress.completedItems, 0);
    assert.equal(snapshot.gates.allEvaluated, false);
    await assert.rejects(
      () => ctx.service.cancelRun(first.runId),
      (error) => error.status === 409 && error.code === 'run_terminal',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('a terminal summary is persisted without answers, quotes or question text', async () => {
  const home = await tempHome('citation-lab-run-summary-');
  const ctx = await createTestHost({ home, persistRuns: true });
  try {
    const started = await ctx.service.startRun();
    const snapshot = await waitTerminal(ctx.service, started.runId);
    assert.equal(snapshot.status, 'completed');

    const summaryPath = path.join(home, 'citation-lab', 'runs', `${started.runId}.json`);
    const raw = await fs.readFile(summaryPath, 'utf8');
    const summary = JSON.parse(raw);
    assert.equal(summary.runId, started.runId);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.items.length, 15);
    assert.equal(summary.gates.pass, true);
    assert.equal(Object.hasOwn(summary, 'answer'), false);
    for (const forbidden of [
      'СЕКРЕТНЫЙ',
      'The fixture corpus keeps',
      'The synthetic index stores',
      'expected_answer',
      'required_facts',
    ]) {
      assert.equal(raw.includes(forbidden), false, forbidden);
    }

    // A fresh Host process can restore the terminal run from disk.
    const restoredHost = await createTestHost({ home, persistRuns: false });
    try {
      const restored = await restoredHost.service.getRun(started.runId);
      assert.equal(restored.status, 'completed');
      assert.equal(restored.runId, started.runId);
      assert.equal(restored.items.length, 15);
      await assert.rejects(
        () => restoredHost.service.getRunItem(started.runId, 'q01'),
        (error) => error.status === 404 && error.code === 'run_detail_unavailable',
      );
    } finally {
      await restoredHost.cleanup();
    }
  } finally {
    await ctx.cleanup();
  }
});

test('a pipeline-wide failure finishes as failed with one error per question', async () => {
  const failing = {
    async ensureIndex() {
      throw new RetrievalError('service_error', 'java did not start');
    },
    async evaluateQuestion() {
      throw new Error('must not be called');
    },
  };
  const ctx = await createTestHost({ pipeline: failing });
  try {
    const started = await ctx.service.startRun();
    const snapshot = await waitTerminal(ctx.service, started.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.items.length, 15);
    assert.equal(snapshot.aggregates.evaluated, 0);
    assert.equal(snapshot.aggregates.errors, 15);
    assert.equal(snapshot.errors.length, 15);
    assert.ok(snapshot.errors.every((entry) => entry.code === 'service_error'));
    assert.equal(snapshot.gates.allEvaluated, false);
    assert.equal(snapshot.gates.pass, false);
  } finally {
    await ctx.cleanup();
  }
});

test('run errors expose safe LLM diagnostics without provider text', async () => {
  const home = await tempHome('citation-lab-run-diagnostic-');
  const secret = 'SECRET_PROVIDER_MESSAGE';
  const ctx = await createTestHost({
    home,
    persistRuns: true,
    allowLiveLlm: true,
    generatorOptions: {
      llmError: new LlmError(secret, {
        finish: 'error',
        providerCode: 'RATE_LIMIT',
        httpClass: '4xx',
        message: secret,
      }),
    },
  });
  try {
    const started = await ctx.service.startRun({
      config: { generator: 'llm', judgeMode: 'deterministic' },
    });
    const snapshot = await waitTerminal(ctx.service, started.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.items.length, 15);
    assert.equal(snapshot.errors.length, 15);
    for (const entry of snapshot.errors) {
      assert.equal(entry.code, 'llm_error');
      assert.deepEqual(entry.diagnostic, {
        finish: 'error',
        providerCode: 'RATE_LIMIT',
        httpClass: '4xx',
      });
    }
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes(secret), false);
    assert.equal(serialized.includes('"message"'), false);

    const summaryPath = path.join(home, 'citation-lab', 'runs', `${started.runId}.json`);
    const raw = await fs.readFile(summaryPath, 'utf8');
    assert.equal(raw.includes(secret), false);
    const summary = JSON.parse(raw);
    assert.deepEqual(summary.errorCodes[0].diagnostic, {
      finish: 'error',
      providerCode: 'RATE_LIMIT',
      httpClass: '4xx',
    });
  } finally {
    await ctx.cleanup();
  }
});

test('run errors expose safe structured-answer diagnostics', async () => {
  const ctx = await createTestHost({
    allowLiveLlm: true,
    generatorOptions: {
      llmError: new SchemaError('SECRET_MODEL_TEXT', {
        stage: 'parse',
        shape: 'multiple_objects',
        field: null,
      }),
    },
  });
  try {
    const started = await ctx.service.startRun({
      config: { generator: 'llm', judgeMode: 'deterministic' },
    });
    const snapshot = await waitTerminal(ctx.service, started.runId);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.errors.length, 15);
    for (const entry of snapshot.errors) {
      assert.equal(entry.code, 'invalid_structured_answer');
      assert.deepEqual(entry.diagnostic, {
        stage: 'parse',
        shape: 'multiple_objects',
        field: null,
      });
    }
    assert.equal(JSON.stringify(snapshot).includes('SECRET_MODEL_TEXT'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('run errors expose structured judge diagnostics', async () => {
  const ctx = await createTestHost({
    allowLiveLlm: true,
    generatorOptions: {
      llm: () => ({
        status: 'answered',
        answer: 'Fixture corpus хранит raw evidence 14 дней.',
        clarification: null,
        sources: [{ source: 'docs/fixture-guide.md', section: 'Retention', chunk_id: '0000000000000001' }],
        quotes: [{
          chunk_id: '0000000000000001',
          quote: 'The fixture corpus keeps raw evidence for 14 days.',
        }],
      }),
    },
    judgeOptions: {
      error: new JudgeError('SECRET_JUDGE_TEXT', {
        stage: 'schema',
        shape: 'invalid_value',
        field: 'verdict',
      }),
    },
  });
  try {
    const started = await ctx.service.startRun({
      config: { generator: 'llm', judgeMode: 'llm' },
    });
    const snapshot = await waitTerminal(ctx.service, started.runId);
    const judgeErrors = snapshot.errors.filter((entry) => entry.code === 'judge_error');
    assert.equal(judgeErrors.length, 10);
    for (const entry of judgeErrors) {
      assert.equal(entry.kind, 'control');
      assert.deepEqual(entry.diagnostic, {
        stage: 'schema',
        shape: 'invalid_value',
        field: 'verdict',
      });
    }
    assert.equal(JSON.stringify(snapshot).includes('SECRET_JUDGE_TEXT'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('invalid config, LLM gate, unavailable index and invalid trap set are rejected before a run', async () => {
  const ctx = await createTestHost();
  try {
    await assert.rejects(
      () => ctx.service.startRun({ config: { topK: 0 } }),
      (error) => error.status === 400 && error.code === 'config_invalid',
    );
    await assert.rejects(
      () => ctx.service.startRun({ config: { generator: 'llm' } }),
      (error) => error.status === 403 && error.code === 'llm_not_permitted',
    );
    await assert.rejects(
      () => ctx.service.startRun({ config: { judgeMode: 'llm' } }),
      (error) => error.status === 403 && error.code === 'llm_not_permitted',
    );
    assert.equal(ctx.retrieval.state.ensured.length, 0);
  } finally {
    await ctx.cleanup();
  }

  const unavailable = await createTestHost({
    indexes: {
      s1: { available: false, chunks: 0, strategy: null, embedder: null, dim: null, reason: 'нет модели' },
      s2: { available: true, chunks: 2, strategy: 'fixed', embedder: 'hash-256', dim: 8 },
    },
  });
  try {
    await assert.rejects(
      () => unavailable.service.startRun(),
      (error) => error.status === 400
        && error.code === 'index_unavailable'
        && /s1/.test(error.message),
    );
    assert.equal(unavailable.retrieval.state.ensured.length, 0);
  } finally {
    await unavailable.cleanup();
  }

  const traps = JSON.parse(await fs.readFile(
    new URL('./fixtures/trap-questions.json', import.meta.url),
    'utf8',
  ));
  traps.questions = traps.questions.slice(0, 4);
  const trapFile = path.join(await tempHome('citation-lab-traps-'), 'trap.json');
  await fs.writeFile(trapFile, JSON.stringify(traps), 'utf8');
  const badTraps = await createTestHost({ trapFile });
  try {
    await assert.rejects(
      () => badTraps.service.startRun(),
      (error) => error.status === 400 && error.code === 'trap_set_invalid',
    );
  } finally {
    await badTraps.cleanup();
  }
});

test('missing question files are reported as questions_unavailable', async () => {
  const ctx = await createTestHost({
    controlFile: '/nonexistent/day24/control-questions.json',
  });
  try {
    await assert.rejects(
      () => ctx.service.startRun(),
      (error) => error.status === 503 && error.code === 'questions_unavailable',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('unknown and malformed run ids are reported precisely', async () => {
  const ctx = await createTestHost();
  try {
    await assert.rejects(
      () => ctx.service.getRun('not-a-uuid'),
      (error) => error.status === 400 && error.code === 'run_id_invalid',
    );
    await assert.rejects(
      () => ctx.service.getRun(RUN_ID),
      (error) => error.status === 404 && error.code === 'run_not_found',
    );
    await assert.rejects(
      () => ctx.service.cancelRun(RUN_ID),
      (error) => error.status === 404 && error.code === 'run_not_found',
    );
  } finally {
    await ctx.cleanup();
  }
});
