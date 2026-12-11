import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Day28Importer } from '../src/import-day28.js';
import {
  ANSWERS_VERSION,
  RESULTS_SCHEMA_VERSION,
  buildAnswersView,
  buildResultsModel,
  buildSidePanelView,
} from '../src/table-model.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const DATASETS = path.join(ROOT, 'public-index', 'datasets');
const FIXTURE_REPORT = path.join(HERE, 'fixtures', 'day28-public-results.json');

async function loadImported() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'day28-answers-'));
  try {
    const importer = new Day28Importer({
      home,
      projectRoot: ROOT,
      reportPath: FIXTURE_REPORT,
      runsDir: path.join(home, 'no-runtime-runs'),
    });
    const result = await importer.importNow({});
    assert.equal(result.imported, true, `import failed: ${importer.state.error ?? ''}`);
    const store = structuredClone(importer.store);
    const model = buildResultsModel({
      view: 'imported',
      imported: store,
      generatedAt: '2026-12-10T00:00:00.000Z',
    });
    return { store, model };
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}

const { store, model } = await loadImported();
const row = (id) => model.answers.rows.find((entry) => entry.id === id);
const variant = (strategy) => model.answers.variants.find((entry) => entry.strategy === strategy);

test('answers: additive model is versioned and keeps the §7.8 fields intact', () => {
  assert.equal(RESULTS_SCHEMA_VERSION, 2);
  assert.equal(model.schemaVersion, 2);
  assert.equal(model.answers.version, ANSWERS_VERSION);
  assert.deepEqual(model.answers.budget, {
    promptTokens: 6144,
    numCtx: 8192,
    maxTokens: 2048,
  });
  // Old /results surface is still present for compatibility.
  assert.equal(model.control.rows.length, 10);
  assert.equal(model.traps.rows.length, 5);
  assert.equal(model.variants.rows.length, 4);
  assert.equal(model.headline.localControl.correct, 3);
  assert.equal(model.consistency.ok, true, JSON.stringify(model.consistency.diffs));
});

test('answers: four fixed summary rows in contract order, absent sides stay n/a', () => {
  assert.deepEqual(
    model.answers.rows.map((entry) => entry.id),
    ['local-control', 'cloud-control', 'local-traps', 'cloud-traps'],
  );
  assert.deepEqual(
    model.answers.rows.map((entry) => [entry.side, entry.scenario, entry.planned]),
    [['local', 'control', 10], ['cloud', 'control', 10], ['local', 'trap', 5], ['cloud', 'trap', 5]],
  );
  assert.deepEqual(
    model.answers.rows.map((entry) => entry.label),
    ['local · control ×10', 'cloud · control ×10', 'local · traps ×5', 'cloud · traps ×5'],
  );
});

test('answers: local/cloud control rows answer fit, format, retries, correct and latency', () => {
  const local = row('local-control');
  assert.equal(local.evaluated, 6);
  assert.deepEqual(local.contextFit, { fit: 10, planned: 10, maxPromptTokens: 3683, ok: true });
  assert.deepEqual(local.format, { ok: 6, evaluated: 6, quotesVerified: 9, quotesDraft: 16 });
  assert.equal(local.abstain, null);
  assert.deepEqual(local.retries, {
    total: 13,
    items: 7,
    exhausted: 3,
    codes: { retry_exhausted: 3, llm_timeout: 1 },
  });
  assert.deepEqual(local.correct, { value: 3, planned: 10, basis: 'manual' });
  assert.deepEqual(local.latency, { meanMs: 226318, sample: 6 });

  const cloud = row('cloud-control');
  assert.equal(cloud.evaluated, 7);
  assert.deepEqual(cloud.contextFit, { fit: 10, planned: 10, maxPromptTokens: 3308, ok: true });
  assert.deepEqual(cloud.format, { ok: 7, evaluated: 7, quotesVerified: 18, quotesDraft: 18 });
  assert.deepEqual(cloud.retries, {
    total: 6,
    items: 3,
    exhausted: 0,
    codes: { truncated: 3 },
  });
  assert.deepEqual(cloud.correct, { value: 7, planned: 10, basis: 'manual' });
  assert.deepEqual(cloud.latency, { meanMs: 4207.571429, sample: 7 });
  assert.equal(Math.round(cloud.latency.meanMs), 4208);
});

test('answers: trap rows answer abstain/fabricated and keep traps non-correctable', () => {
  const local = row('local-traps');
  assert.equal(local.evaluated, 1);
  assert.deepEqual(local.contextFit, { fit: 5, planned: 5, maxPromptTokens: 3638, ok: true });
  assert.deepEqual(local.format, { ok: 1, evaluated: 1, quotesVerified: 0, quotesDraft: 0 });
  assert.deepEqual(local.abstain, { correct: 1, planned: 5, fabricated: 0 });
  assert.deepEqual(local.retries, {
    total: 8,
    items: 4,
    exhausted: 3,
    codes: { retry_exhausted: 3, llm_timeout: 1 },
  });
  assert.equal(local.correct, null);
  assert.deepEqual(local.latency, { meanMs: 156382, sample: 1 });

  const cloud = row('cloud-traps');
  assert.equal(cloud.evaluated, 5);
  assert.deepEqual(cloud.contextFit, { fit: 5, planned: 5, maxPromptTokens: 3184, ok: true });
  assert.deepEqual(cloud.format, { ok: 5, evaluated: 5, quotesVerified: 0, quotesDraft: 0 });
  assert.deepEqual(cloud.abstain, { correct: 5, planned: 5, fabricated: 0 });
  assert.deepEqual(cloud.retries, { total: 0, items: 0, exhausted: 0, codes: {} });
  assert.equal(cloud.correct, null);
  assert.deepEqual(cloud.latency, { meanMs: 2012.8, sample: 5 });
  assert.equal(Math.round(cloud.latency.meanMs), 2013);
});

test('answers: context variants expose only correct/lost/gain/status', () => {
  assert.deepEqual(
    model.answers.variants.map((entry) => entry.strategy),
    ['full', 'topk3', 'truncate', 'extractive'],
  );
  assert.deepEqual(variant('full'), {
    strategy: 'full',
    status: 'complete',
    attempted: 10,
    correct: 3,
    planned: 10,
    lostVsFull: { ids: [], count: 0 },
    gainedVsFull: { ids: [], count: 0 },
  });
  assert.deepEqual(variant('topk3'), {
    strategy: 'topk3',
    status: 'complete',
    attempted: 10,
    correct: 1,
    planned: 10,
    lostVsFull: { ids: ['q03', 'q08', 'q09'], count: 3 },
    gainedVsFull: { ids: ['q10'], count: 1 },
  });
  assert.deepEqual(variant('truncate'), {
    strategy: 'truncate',
    status: 'partial',
    attempted: 2,
    correct: 0,
    planned: 10,
    lostVsFull: { ids: [], count: null },
    gainedVsFull: { ids: [], count: null },
  });
  assert.deepEqual(variant('extractive'), {
    strategy: 'extractive',
    status: 'not_run',
    attempted: 0,
    correct: null,
    planned: 10,
    lostVsFull: { ids: [], count: null },
    gainedVsFull: { ids: [], count: null },
  });
});

test('answers: conclusion is computed from comparison and terminal error reasons', () => {
  const conclusion = model.answers.conclusion;
  assert.equal(conclusion.computed, true);
  assert.equal(conclusion.totalQuestions, 15);
  assert.deepEqual(conclusion.localEnough, ['q03', 'q08', 'q09', 'tr04']);
  assert.deepEqual(
    conclusion.cloudNeeded,
    ['q01', 'q02', 'q04', 'q10', 'tr01', 'tr02', 'tr03', 'tr05'],
  );
  assert.deepEqual(conclusion.bothWrong, ['q06']);
  assert.deepEqual(conclusion.bothError, ['q05', 'q07']);
  assert.deepEqual(conclusion.retries, { localControl: 13, localTraps: 8, cloud: 6 });
  assert.deepEqual(conclusion.comparison, {
    control: {
      local: { value: 3, planned: 10, basis: 'manual' },
      cloud: { value: 7, planned: 10, basis: 'manual' },
    },
    traps: {
      local: { correct: 1, planned: 5, fabricated: 0 },
      cloud: { correct: 5, planned: 5, fabricated: 0 },
    },
  });
  assert.deepEqual(conclusion.latency, {
    localControlMeanMs: 226318,
    cloudControlMeanMs: 4207.571429,
    ratioLocalVsCloudControl: 53.788273,
  });
  // context-variants errors must never leak into the conclusion.
  assert.deepEqual(conclusion.reasons, [
    { side: 'local', scenario: 'control', code: 'retry_exhausted', ids: ['q02', 'q04', 'q07'], count: 3 },
    { side: 'local', scenario: 'trap', code: 'retry_exhausted', ids: ['tr01', 'tr02', 'tr05'], count: 3 },
    { side: 'local', scenario: 'control', code: 'llm_timeout', ids: ['q05'], count: 1 },
    { side: 'local', scenario: 'trap', code: 'llm_timeout', ids: ['tr03'], count: 1 },
    { side: 'cloud', scenario: 'control', code: 'truncated', ids: ['q05', 'q06', 'q07'], count: 3 },
  ]);
});

test('answers: changing one manual verdict recomputes the conclusion (not static text)', () => {
  const mutated = structuredClone(store);
  const q03 = mutated.runs.localControl.items.find((item) => item.questionId === 'q03');
  q03.manualVerdict = 'incorrect';
  q03.manualCorrect = false;
  const changed = buildResultsModel({ view: 'imported', imported: mutated });
  assert.equal(changed.answers.rows[0].correct.value, 2);
  assert.equal(changed.answers.rows[0].correct.planned, 10);
  assert.equal(changed.answers.conclusion.localEnough.includes('q03'), false);
  assert.equal(changed.answers.conclusion.cloudNeeded.includes('q03'), true);
  assert.deepEqual(changed.answers.conclusion.localEnough, ['q08', 'q09', 'tr04']);
  assert.deepEqual(changed.answers.conclusion.cloudNeeded,
    ['q01', 'q02', 'q03', 'q04', 'q10', 'tr01', 'tr02', 'tr03', 'tr05']);

  // The opposite flip moves a cloud-only question into "local enough".
  const upgraded = structuredClone(store);
  const q01 = upgraded.runs.localControl.items.find((item) => item.questionId === 'q01');
  q01.manualVerdict = 'correct';
  q01.manualCorrect = true;
  const better = buildResultsModel({ view: 'imported', imported: upgraded });
  assert.equal(better.answers.rows[0].correct.value, 4);
  assert.equal(better.answers.conclusion.localEnough.includes('q01'), true);
  assert.equal(better.answers.conclusion.cloudNeeded.includes('q01'), false);
  assert.notDeepEqual(better.answers.conclusion.localEnough, model.answers.conclusion.localEnough);
});

test('answers: live data without a side keeps null/n/a instead of zero', () => {
  const live = buildResultsModel({
    view: 'live',
    live: { hasLive: true, runs: { localControl: structuredClone(store.runs.localControl) }, active: null },
  });
  assert.equal(live.schemaVersion, 2);
  const local = live.answers.rows.find((entry) => entry.id === 'local-control');
  const cloud = live.answers.rows.find((entry) => entry.id === 'cloud-control');
  assert.equal(local.correct.value, 3);
  assert.equal(local.evaluated, 6);
  assert.equal(cloud.evaluated, null);
  assert.equal(cloud.contextFit, null);
  assert.equal(cloud.format, null);
  assert.equal(cloud.retries, null);
  assert.equal(cloud.correct, null);
  assert.equal(cloud.latency, null);
  assert.equal(live.answers.conclusion.retries.cloud, null);
  assert.equal(live.answers.conclusion.latency.cloudControlMeanMs, null);
  assert.deepEqual(live.answers.conclusion.cloudNeeded, []);
  assert.equal(live.answers.conclusion.reasons.every((reason) => reason.side === 'local'), true);

  const emptyLive = buildResultsModel({
    view: 'live',
    live: { hasLive: true, runs: {}, active: null },
  });
  for (const entry of emptyLive.answers.rows) {
    assert.equal(entry.evaluated, null);
    assert.equal(entry.contextFit, null);
    assert.equal(entry.format, null);
    assert.equal(entry.abstain, null);
    assert.equal(entry.retries, null);
    assert.equal(entry.correct, null);
    assert.equal(entry.latency, null);
  }
  assert.deepEqual(emptyLive.answers.conclusion.localEnough, []);
  assert.deepEqual(emptyLive.answers.conclusion.reasons, []);
  assert.equal(emptyLive.answers.conclusion.computed, true);
});

test('answers: partial live run counts only present items and keeps planned denominators', () => {
  const partialRun = structuredClone(store.runs.localControl);
  partialRun.items = partialRun.items.slice(0, 3); // q01, q02, q03
  const live = buildResultsModel({
    view: 'live',
    live: { hasLive: true, runs: { localControl: partialRun }, active: null },
  });
  const local = live.answers.rows.find((entry) => entry.id === 'local-control');
  assert.equal(local.planned, 10);
  assert.equal(local.evaluated, 2); // q02 is an error
  assert.deepEqual(local.contextFit, { fit: 3, planned: 3, maxPromptTokens: 2081, ok: true });
  assert.equal(local.correct.value, 1); // only q03 is correct out of the 3 attempted
  assert.equal(local.correct.planned, 10);
  assert.equal(local.latency.sample, 2);
  const cloud = live.answers.rows.find((entry) => entry.id === 'cloud-control');
  assert.equal(cloud.evaluated, null);
  assert.equal(live.answers.conclusion.retries.localControl, 4); // q01 + q02 retries
});

test('answers: sidePanel is the compact projection of the same answers', () => {
  assert.deepEqual(buildAnswersView(model), model.answers);
  assert.deepEqual(buildSidePanelView(model, model.answers), model.sidePanel);
  assert.deepEqual(model.sidePanel.scenarios, model.answers.rows);
  assert.deepEqual(model.sidePanel.variants, model.answers.variants);
  assert.deepEqual(model.sidePanel.conclusion, model.answers.conclusion);
  assert.deepEqual(model.sidePanel.summary.correct.local, { value: 3, planned: 10, basis: 'manual' });
  assert.deepEqual(model.sidePanel.summary.correct.cloud, { value: 7, planned: 10, basis: 'manual' });
  assert.deepEqual(model.sidePanel.summary.traps.local, { correct: 1, planned: 5, fabricated: 0 });
  assert.deepEqual(model.sidePanel.summary.traps.cloud, { correct: 5, planned: 5, fabricated: 0 });
  assert.deepEqual(model.sidePanel.summary.retries, { localControl: 13, localTraps: 8, cloud: 6 });
  assert.equal(model.sidePanel.summary.budget.promptTokens, 6144);
  assert.equal(model.sidePanel.provenance.importId, model.provenance.importId);
});

test('answers: no question, answer, quote or chunk text leaves the model', async () => {
  const control = JSON.parse(await fs.readFile(path.join(DATASETS, 'control-questions.json'), 'utf8'));
  const trap = JSON.parse(await fs.readFile(path.join(DATASETS, 'trap-questions.json'), 'utf8'));
  const serialized = JSON.stringify({ answers: model.answers, sidePanel: model.sidePanel });
  for (const question of [...control.questions, ...trap.questions]) {
    assert.equal(serialized.includes(question.question), false, `question ${question.id} leaked`);
    if (typeof question.expected_answer === 'string') {
      assert.equal(serialized.includes(question.expected_answer), false, `expected ${question.id} leaked`);
    }
  }
  // The compact model never carries free text: only ids, numbers, statuses.
  assert.equal(serialized.includes('"question":'), false);
  assert.equal(serialized.includes('"answer":'), false);
  assert.equal(serialized.includes('"quotes":'), false);
  assert.equal(serialized.includes('"expected"'), false);
});
