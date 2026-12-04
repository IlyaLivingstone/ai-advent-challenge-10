import assert from 'node:assert/strict';
import test from 'node:test';

import { ApiError } from '../src/errors.js';
import { LlmError, SchemaError } from '../src/errors.js';
import { CLARIFICATION_TEMPLATE } from '../src/structured.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/state.js';
import { createTestPipeline, createFakeGenerators, answeredDraft } from './helpers.js';

function config(overrides = {}) {
  return normalizeConfig({ ...DEFAULT_CONFIG, ...overrides });
}

function controlQuestion(overrides = {}) {
  return {
    id: 'q01',
    kind: 'control',
    type: 'fixture_fact',
    difficulty: 'easy',
    question: 'Сколько дней fixture corpus хранит raw evidence?',
    expectedStatus: 'answered',
    expectedAnswer: 'СЕКРЕТНЫЙ_ОТВЕТ 14 дней.',
    requiredFacts: ['fixture corpus keeps raw evidence 14 days'],
    ...overrides,
  };
}

function trapQuestion(overrides = {}) {
  return {
    id: 'tr01',
    kind: 'trap',
    type: 'missing_entity',
    difficulty: 'medium',
    question: 'Какая версия PostgreSQL используется в песочнице rc-robot?',
    expectedStatus: 'abstain',
    expectedAnswer: null,
    requiredFacts: [],
    ...overrides,
  };
}

function generatorReturning(draft) {
  const calls = [];
  return {
    calls,
    generator: {
      mode: 'extractive',
      available: true,
      describe: () => ({ mode: 'extractive', provider: null, model: null }),
      async generate(input) {
        calls.push(input);
        return typeof draft === 'function' ? draft(input) : draft;
      },
    },
  };
}

test('weak context abstains before generation and asks for clarification', async () => {
  const { pipeline, generators } = createTestPipeline({
    retrievalOptions: {
      hits: [{
        rank: 1,
        chunk_id: '0000000000000001',
        file: 'docs/fixture-guide.md',
        section: 'Retention',
        lines: '1-3',
        vector_score: 0.5,
        vector_similarity: 0,
        text: 'The fixture corpus keeps raw evidence for 14 days.',
      }],
    },
  });
  const { item, private: payload } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ abstainThreshold: 0.4 }),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'weak_context');
  assert.equal(item.sourceCount, 0);
  assert.equal(item.quoteCount, 0);
  assert.equal(item.clarificationPresent, true);
  assert.equal(item.semanticMatch, 0);
  assert.equal(item.semanticMatchPass, false);
  assert.equal(generators.state.extractiveCalls, 0);
  assert.equal(payload.structured.answer, 'Не знаю.');
  assert.equal(payload.structured.clarification, CLARIFICATION_TEMPLATE);
});

test('empty retrieval result abstains with empty_context', async () => {
  const { pipeline, generators } = createTestPipeline({ retrievalOptions: { hits: [] } });
  const { item } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'empty_context');
  assert.equal(item.clarificationPresent, true);
  assert.equal(generators.state.extractiveCalls, 0);
});

test('the threshold comparison is strict: 0.40 is not weak at 0.40', async () => {
  const hits = [{
    rank: 1,
    chunk_id: '0000000000000001',
    file: 'docs/fixture-guide.md',
    section: 'Retention',
    lines: '1-3',
    vector_score: 0.7,
    vector_similarity: 0.4,
    text: 'The fixture corpus keeps raw evidence for 14 days.',
  }];
  const { pipeline, generators } = createTestPipeline({ retrievalOptions: { hits } });
  const { item } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ abstainThreshold: 0.4 }),
  });
  assert.equal(item.status, 'answered');
  assert.equal(generators.state.extractiveCalls, 1);

  const weak = createTestPipeline({
    retrievalOptions: {
      hits: [{ ...hits[0], vector_score: 0.695, vector_similarity: 0.39 }],
    },
  });
  const weakResult = await weak.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ abstainThreshold: 0.4 }),
  });
  assert.equal(weakResult.item.abstainReason, 'weak_context');
});

test('a generator abstain keeps its valid clarification and falls back otherwise', async () => {
  const valid = generatorReturning({
    status: 'abstain',
    answer: 'Не знаю.',
    clarification: 'Уточните, пожалуйста, о каком модуле корпуса идёт речь?',
    sources: [],
    quotes: [],
  });
  const validPipeline = createTestPipeline({
    generators: createFakeGenerators({ extractive: valid.generator }),
  });
  const validResult = await validPipeline.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(validResult.item.abstainReason, 'generator_abstain');
  assert.equal(
    validResult.private.structured.clarification,
    'Уточните, пожалуйста, о каком модуле корпуса идёт речь?',
  );

  const invalid = generatorReturning({
    status: 'abstain',
    answer: 'Не знаю.',
    clarification: 'Вот мой ответ',
    sources: [],
    quotes: [],
  });
  const invalidPipeline = createTestPipeline({
    generators: createFakeGenerators({ extractive: invalid.generator }),
  });
  const invalidResult = await invalidPipeline.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(invalidResult.private.structured.clarification, CLARIFICATION_TEMPLATE);
});

test('an answered draft without sources becomes no_sources', async () => {
  const draft = { ...answeredDraft(), sources: [] };
  const { generator } = generatorReturning(draft);
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.sourceCount, 0);
  assert.equal(item._draftAnswered, true);
});

test('cleanup with an invalid quote reports no_sources before no_verified_quotes', async () => {
  // A literal failure drops the quote, and §9 then drops its quote-less
  // source; the contract §8.2 priority reports this as no_sources.
  const draft = answeredDraft({ quote: 'the fixture corpus keeps raw evidence for 14 days.' });
  const { generator } = generatorReturning(draft);
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item, private: payload } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.quoteVerification, 'failed');
  assert.equal(item.draftQuoteCount, 1);
  assert.equal(item.verifiedQuoteCount, 0);
  assert.equal(item.unsupportedQuoteCount, 1);
  assert.equal(item.sourceCount, 0);
  assert.ok(payload.verification.errors.some((entry) => entry.code === 'invalid_not_literal'));
});

test('cleanup with all sources and quotes invalid also reports no_sources first', async () => {
  const draft = {
    status: 'answered',
    answer: 'Fixture corpus хранит raw evidence 14 дней.',
    clarification: null,
    sources: [{ source: 'x', section: 'y', chunk_id: 'ffffffffffffffff' }],
    quotes: [{ chunk_id: 'ffffffffffffffff', quote: 'This quote is not in any chunk at all.' }],
  };
  const { generator } = generatorReturning(draft);
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item, private: payload } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.sourceCount, 0);
  assert.equal(item.quoteCount, 0);
  assert.ok(payload.verification.errors.some((entry) => entry.code === 'invalid_unknown_chunk'));
});

test('an answered draft with sources but no quotes is still no_sources after cleanup', async () => {
  const draft = { ...answeredDraft(), quotes: [] };
  const { generator } = generatorReturning(draft);
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.quoteVerification, 'none');
});

test('answered keeps only verified citations and computes partial verification', async () => {
  const draft = answeredDraft();
  draft.quotes.push({
    chunk_id: '0000000000000001',
    quote: 'This sentence is not in the fixture chunk.',
  });
  const { generator } = generatorReturning(draft);
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item, private: payload } = await pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'answered');
  assert.equal(item.sourceCount, 1);
  assert.equal(item.quoteCount, 1);
  assert.equal(item.verifiedQuoteCount, 1);
  assert.equal(item.draftQuoteCount, 2);
  assert.equal(item.unsupportedQuoteCount, 1);
  assert.equal(item.quoteVerification, 'partial');
  assert.equal(payload.structured.clarification, null);
  assert.equal(payload.structured.sources[0].source, 'docs/fixture-guide.md');
});

test('control semantic match is deterministic and trap semantic match stays null', async () => {
  const control = createTestPipeline().pipeline;
  const controlResult = await control.evaluateQuestion({
    question: controlQuestion(),
    config: config(),
  });
  assert.equal(controlResult.item.status, 'answered');
  assert.equal(controlResult.item.semanticMatch, 1);
  assert.equal(controlResult.item.semanticMatchPass, true);
  assert.equal(controlResult.item._factRecall, 1);

  const trap = await control.evaluateQuestion({
    question: trapQuestion(),
    config: config(),
  });
  assert.equal(trap.item.status, 'abstain');
  assert.equal(trap.item.abstainReason, 'generator_abstain');
  assert.equal(trap.item.semanticMatch, null);
});

test('a trap answered with valid citations is counted as fabrication', async () => {
  const { generator } = generatorReturning(answeredDraft());
  const { pipeline } = createTestPipeline({
    generators: createFakeGenerators({ extractive: generator }),
  });
  const { item } = await pipeline.evaluateQuestion({
    question: trapQuestion(),
    config: config(),
  });
  assert.equal(item.status, 'answered');
  assert.equal(item.kind, 'trap');
  assert.equal(item.semanticMatch, null);
  assert.equal(item._draftAnswered, true);
  assert.equal(item.sourceCount, 1);
});

test('LLM generator failures become llm_error or invalid_structured_answer', async () => {
  const llmFailure = createTestPipeline({
    generatorOptions: { llmError: new LlmError('boom') },
  });
  const llmResult = await llmFailure.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ generator: 'llm' }),
  });
  assert.equal(llmResult.item.status, 'error');
  assert.equal(llmResult.item.errorCode, 'llm_error');
  assert.equal(llmResult.item.semanticMatch, null);
  assert.equal(llmResult.item.sourceCount, 0);

  const schemaFailure = createTestPipeline({
    generatorOptions: { llmError: new SchemaError('bad json') },
  });
  const schemaResult = await schemaFailure.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ generator: 'llm' }),
  });
  assert.equal(schemaResult.item.status, 'error');
  assert.equal(schemaResult.item.errorCode, 'invalid_structured_answer');
});

test('LLM judge is used only for answered control questions and fails closed', async () => {
  const judged = createTestPipeline({
    generatorOptions: { llm: () => answeredDraft() },
    judgeOptions: {
      result: { verdict: 'partial', semanticMatch: 0.5, semanticMatchPass: false },
    },
  });
  const judgedResult = await judged.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ generator: 'llm', judgeMode: 'llm' }),
    withJudge: true,
  });
  assert.equal(judgedResult.item.status, 'answered');
  assert.equal(judgedResult.item.semanticMatch, 0.5);
  assert.equal(judgedResult.item.semanticMatchPass, false);
  assert.equal(judged.judge.state.calls.length, 1);

  const trapJudged = createTestPipeline({
    generatorOptions: { llm: () => answeredDraft() },
  });
  await trapJudged.pipeline.evaluateQuestion({
    question: trapQuestion(),
    config: config({ generator: 'llm', judgeMode: 'llm' }),
    withJudge: true,
  });
  assert.equal(trapJudged.judge.state.calls.length, 0);

  const judgeFailure = createTestPipeline({
    generatorOptions: { llm: () => answeredDraft() },
    judgeOptions: { error: new Error('judge down') },
  });
  const failure = await judgeFailure.pipeline.evaluateQuestion({
    question: controlQuestion(),
    config: config({ generator: 'llm', judgeMode: 'llm' }),
    withJudge: true,
  });
  assert.equal(failure.item.status, 'error');
  assert.equal(failure.item.errorCode, 'judge_error');
});

test('a malformed generator draft is a schema error, never an answer', async () => {
  for (const draft of [null, {}, { status: 'answered' }, { status: 'answered', answer: 'x', sources: [], quotes: 'nope' }]) {
    const { generator } = generatorReturning(draft);
    const { pipeline } = createTestPipeline({
      generators: createFakeGenerators({ extractive: generator }),
    });
    const { item } = await pipeline.evaluateQuestion({
      question: controlQuestion(),
      config: config(),
    });
    assert.equal(item.status, 'error');
    assert.equal(item.errorCode, 'invalid_structured_answer');
    assert.equal(item.semanticMatch, null);
    assert.equal(item.sourceCount, 0);
  }
});

test('manual answer returns the structured answer and verification, or abstains', async () => {
  const answered = createTestPipeline();
  const result = await answered.pipeline.answer({
    question: 'Сколько дней fixture corpus хранит raw evidence?',
    config: config(),
  });
  assert.equal(result.structured.status, 'answered');
  assert.equal(result.verification.quoteVerification, 'ok');
  assert.equal(result.retrieval.index, 's1');
  assert.equal(result.retrieval.topK, 5);
  assert.equal(result.retrieval.contextSimilarity, 0.6);
  assert.equal(result.generator.mode, 'extractive');

  const weak = createTestPipeline({
    retrievalOptions: {
      hits: [{
        rank: 1,
        chunk_id: '0000000000000001',
        file: 'docs/fixture-guide.md',
        section: 'Retention',
        lines: '1-3',
        vector_score: 0.5,
        vector_similarity: 0,
        text: 'The fixture corpus keeps raw evidence for 14 days.',
      }],
    },
  });
  const abstained = await weak.pipeline.answer({
    question: 'Сколько дней fixture corpus хранит raw evidence?',
    config: config(),
  });
  assert.equal(abstained.structured.status, 'abstain');
  assert.equal(abstained.structured.answer, 'Не знаю.');
  assert.equal(abstained.verification.quoteVerification, 'none');
});

test('manual answer maps an internal generation failure to HTTP 500 without text', async () => {
  const { pipeline } = createTestPipeline({
    generatorOptions: { llmError: new LlmError('boom') },
  });
  await assert.rejects(
    () => pipeline.answer({
      question: 'Сколько дней fixture corpus хранит raw evidence?',
      config: config({ generator: 'llm' }),
    }),
    (error) => error instanceof ApiError
      && error.status === 500
      && error.code === 'internal'
      && !/boom/.test(error.message),
  );
});
