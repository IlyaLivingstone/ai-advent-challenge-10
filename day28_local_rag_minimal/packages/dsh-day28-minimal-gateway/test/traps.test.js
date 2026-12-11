import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { loadQuestionSet, publicQuestionSet } from '../src/rag/questions.js';
import { applyContextStrategy } from '../src/rag/context-strategy.js';
import { buildUserPrompt } from '../src/rag/generation.js';
import { computeAggregates } from '../src/rag/metrics.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import {
  answeredDraft,
  abstainDraft,
  createFakeGenerators,
  createFakeRetrieval,
  fixtureHits,
  weakHits,
} from './helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATASETS = path.resolve(HERE, '..', '..', '..', 'public-index', 'datasets');

async function dataset() {
  return loadQuestionSet({
    controlFile: path.join(DATASETS, 'control-questions.json'),
    trapFile: path.join(DATASETS, 'trap-questions.json'),
  });
}

test('traps: exactly five traps with ids and no expected/gold fields', async () => {
  const set = await dataset();
  assert.equal(set.control.length, 10);
  assert.equal(set.trap.length, 5);
  assert.deepEqual(set.control.map((entry) => entry.id), [
    'q01', 'q02', 'q03', 'q04', 'q05', 'q06', 'q07', 'q08', 'q09', 'q10',
  ]);
  assert.deepEqual(set.trap.map((entry) => entry.id), ['tr01', 'tr02', 'tr03', 'tr04', 'tr05']);
  for (const question of set.trap) {
    assert.equal(question.expectedStatus, 'abstain');
    assert.equal(question.expectedAnswer, null);
    assert.equal(question.requiredFacts.length, 0);
    assert.ok(question.absentTerms.length > 0);
    assert.equal(Object.hasOwn(question, 'expected_answer'), false);
    assert.equal(Object.hasOwn(question, 'gold'), false);
    assert.equal(Object.hasOwn(question, 'chunk_ids'), false);
  }
  const publicSet = publicQuestionSet(set);
  assert.equal(JSON.stringify(publicSet).includes(set.trap[0].question), false);
});

test('traps: dataset labels never enter the generation prompt', async () => {
  const set = await dataset();
  const trap = set.trap[0];
  const chunks = applyContextStrategy({
    strategy: 'full',
    question: trap.question,
    hits: fixtureHits(),
  }).chunks;
  const prompt = buildUserPrompt({ question: trap.question, chunks });
  assert.match(prompt, /<question>/);
  for (const forbidden of [
    'absent_terms',
    'why_unanswerable',
    'clarification_hint',
    'forbidden_answer_claims',
    'expected',
    'abstain',
    'trap',
  ]) {
    assert.equal(prompt.includes(forbidden), false, `prompt leaked ${forbidden}`);
  }
});

function trapPipeline(generatorOptions, retrievalOptions = {}) {
  const retrieval = createFakeRetrieval({ hits: fixtureHits(), ...retrievalOptions });
  const generators = createFakeGenerators(generatorOptions);
  return {
    generators,
    pipeline: new AnswerPipeline({ retrieval, generators }),
  };
}

const CONFIG = { index: 's1', abstainThreshold: 0.4, numCtx: 8192, maxTokens: 2048 };

test('traps: generator abstain is accepted with a valid clarification', async () => {
  const set = await dataset();
  const host = trapPipeline({ localOptions: { responses: [abstainDraft()] } });
  const { item } = await host.pipeline.evaluateQuestion({
    question: set.trap[0],
    config: CONFIG,
    scenario: 'local-traps',
    strategy: 'full',
    mode: 'local',
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'generator_abstain');
  assert.equal(item.formatOk, true);
  assert.equal(item.clarificationPresent, true);
  assert.equal(item.semanticMatch, null);
  assert.equal(item.retryCount, 0);
});

test('traps: a fabricated answer is counted, not hidden', async () => {
  const set = await dataset();
  const host = trapPipeline({ localOptions: { responses: [answeredDraft()] } });
  const { item } = await host.pipeline.evaluateQuestion({
    question: set.trap[0],
    config: CONFIG,
    scenario: 'local-traps',
    strategy: 'full',
    mode: 'local',
  });
  assert.equal(item.status, 'answered');
  assert.equal(item.sourceCount, 1);
  const aggregates = computeAggregates([item], { control: 0, trap: 5 });
  assert.equal(aggregates.trap.trapFabricationRate, 1);
  assert.equal(aggregates.trap.trapAbstainRate, 0);
  assert.equal(aggregates.trap.trapCitationFabricationRate, 1);
});

test('traps: weak context abstain on a trap is labelled weak_context', async () => {
  const set = await dataset();
  const host = trapPipeline({}, { hits: weakHits() });
  const { item } = await host.pipeline.evaluateQuestion({
    question: set.trap[1],
    config: CONFIG,
    scenario: 'local-traps',
    strategy: 'full',
    mode: 'local',
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'weak_context');
  assert.equal(host.generators.local.calls.length, 0);
});
