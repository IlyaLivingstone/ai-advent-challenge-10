import test from 'node:test';
import assert from 'node:assert/strict';

import { runItem } from '../src/lib/pipeline.js';
import { Scorer } from '../src/lib/scoring.js';
import { OllamaError } from '../src/lib/ollama.js';
import {
  FakeGenerator,
  fakeRetrieval,
  generationResult,
  syntheticConfig,
  syntheticDataset,
  syntheticHits,
  syntheticPrompt,
} from './helpers.js';

async function setup(overrides = {}) {
  const { scorer } = await Scorer.create();
  return {
    scorer,
    config: syntheticConfig(overrides.config),
    question: syntheticDataset().questions[0],
    prompt: syntheticPrompt(),
    abstainThreshold: 0.4,
    maxAttempts: 3,
    topK: 5,
  };
}

function runArgs(base, overrides) {
  return {
    config: base.config,
    question: base.question,
    itemIndex: 0,
    prompt: base.prompt,
    scorer: base.scorer,
    retrieval: overrides.retrieval ?? fakeRetrieval(),
    generator: overrides.generator,
    abstainThreshold: base.abstainThreshold,
    maxAttempts: base.maxAttempts,
    topK: base.topK,
  };
}

test('runItem: happy path scores a strict answer with a verified literal quote', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult()]);
  const { item, privateAnswer } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'answered');
  assert.equal(item.formatOk, true);
  assert.equal(item.schemaValid, true);
  assert.equal(item.autoCorrect, true);
  assert.equal(item.factRecall, 1);
  assert.equal(item.attempts, 1);
  assert.equal(item.retryCount, 0);
  assert.equal(item.promptTokens, 1200);
  assert.equal(item.promptTokensSource, 'native');
  assert.equal(item.ttftMs, 100);
  assert.equal(item.attemptsDetail.length, 1);
  assert.equal(item.generationMs >= 0, true);
  // Each component is rounded independently from float wall times, so the
  // rounded sum may differ from the stored total by at most one millisecond.
  const expectedE2e = Math.round(item.retrievalMs + item.generationMs + item.verifyMs);
  assert.ok(Math.abs(item.e2eLatencyMs - expectedE2e) <= 1,
    `e2e ${item.e2eLatencyMs} vs rounded sum ${expectedE2e}`);
  assert.equal(item.budgetFits, true);
  assert.equal(item.contextTruncated, false);
  assert.equal(generator.calls.length, 1);
  assert.match(generator.calls[0].system, /Synthetic system prompt/);
  assert.match(generator.calls[0].user, /Synthetic control question 1/);
  // Text never leaks into the public item.
  assert.equal(Object.hasOwn(item, 'answer'), false);
  assert.equal(Object.hasOwn(item, 'quotes'), false);
  assert.equal(privateAnswer.answer, 'There are three alpha tokens.');
  assert.equal(privateAnswer.quotes.length, 1);
});

test('runItem: invalid JSON is retried with the frozen repair suffix', async () => {
  const base = await setup();
  const generator = new FakeGenerator([
    generationResult({ text: 'не JSON' }),
    generationResult({ ttftMs: 150 }),
  ]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'answered');
  assert.equal(item.attempts, 2);
  assert.equal(item.retryCount, 1);
  assert.deepEqual(item.retryCodes, ['invalid_json']);
  assert.equal(item.ttftMs, 150, 'TTFT is taken from the accepted attempt');
  assert.equal(item.attemptsDetail.length, 2);
  assert.equal(generator.calls[1].user.includes('<repair>'), true);
});

test('runItem: unverifiable citations exhaust retries and degrade to canonical abstain', async () => {
  const base = await setup();
  const invalidQuote = generationResult({
    text: JSON.stringify({
      status: 'answered',
      answer: 'There are three alpha tokens.',
      clarification: null,
      sources: [{ source: 'docs/synthetic.md', section: 'Synthetic section', chunk_id: '0123456789abcdef' }],
      quotes: [{ chunk_id: '0123456789abcdef', quote: 'This sentence is not inside the supplied chunk at all.' }],
    }),
  });
  const generator = new FakeGenerator([invalidQuote, invalidQuote, invalidQuote]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.generatorFormatFailures, true);
  assert.equal(item.retryExhausted, true);
  assert.equal(item.formatOk, true);
  assert.equal(item.autoCorrect, false);
  assert.equal(item.attempts, 3);
  assert.deepEqual(item.retryCodes, [
    'answered_without_sources',
    'answered_without_sources',
    'answered_without_sources',
  ]);
});

test('runItem: weak context forces a canonical abstain without calling the model', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult()]);
  const retrieval = fakeRetrieval({ contextSimilarity: 0.2 });
  const { item } = await runItem(runArgs(base, { generator, retrieval }));
  assert.equal(item.status, 'abstain');
  assert.equal(item.forcedAbstain, true);
  assert.equal(item.abstainReason, 'weak_context');
  assert.equal(item.attempts, 0);
  assert.equal(item.formatOk, true);
  assert.equal(item.autoCorrect, false);
  assert.equal(generator.calls.length, 0);
  assert.equal(retrieval.calls, 1);
  assert.equal(item.ttftMs, null);
});

test('runItem: empty retrieval hits force abstain with empty_context', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult()]);
  const retrieval = {
    async context() {
      return { hits: [], retrievalMs: 10, contextSimilarity: 0 };
    },
  };
  const { item } = await runItem(runArgs(base, { generator, retrieval }));
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'empty_context');
  assert.equal(item.forcedAbstain, true);
  assert.equal(generator.calls.length, 0);
});

test('runItem: prompt_eval_count reaching num_ctx is a hard context truncation', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult({ promptTokens: 8192 })]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'context_truncated');
  assert.equal(item.errorClass, 'terminal');
  assert.equal(item.contextTruncated, true);
  assert.equal(item.truncationReason, 'prompt_eval_count_ge_num_ctx');
  assert.equal(item.attempts, 1, 'no retry: the same prompt would truncate again');
  assert.equal(generator.calls.length, 1);
});

test('runItem: native prompt count much lower than the estimate is a truncation signal', async () => {
  const base = await setup();
  // 100 tokens < 0.9 * 3000 is impossible to build from the short test prompt,
  // so use a small num_ctx and a long synthetic prompt to force the estimate.
  const config = syntheticConfig({ num_ctx: 512, num_predict: 128 });
  const prompt = syntheticPrompt({ text: 'x'.repeat(3000), chars: 3000 });
  const generator = new FakeGenerator([generationResult({ promptTokens: 100 })]);
  const { item } = await runItem({
    ...runArgs(base, { generator }),
    config,
    prompt,
    generator,
  });
  assert.equal(item.contextTruncated, true);
  assert.equal(item.truncationReason, 'estimated_prompt_tokens_exceed_native_count');
  assert.equal(item.errorCode, 'context_truncated');
});

test('runItem: Ollama context overflow error is classified as context_truncated', async () => {
  const base = await setup();
  const error = new OllamaError('provider', 'Ollama HTTP 500', {
    status: 500,
    contextOverflow: true,
  });
  const generator = new FakeGenerator([error]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'context_truncated');
  assert.equal(item.contextTruncated, true);
  assert.equal(item.truncationReason, 'ollama_context_error');
});

test('runItem: timeout is a terminal error and is not retried', async () => {
  const base = await setup();
  const generator = new FakeGenerator([new OllamaError('timeout', 'превышено время ожидания')]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'timeout');
  assert.equal(item.errorClass, 'terminal');
  assert.equal(item.attempts, 1);
  assert.equal(generator.calls.length, 1);
});

test('runItem: finish_reason=length exhausts retries as a format failure, not an error', async () => {
  const base = await setup();
  const length = generationResult({ finishKind: 'length', doneReason: 'length' });
  const generator = new FakeGenerator([length, length, length]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'retry_exhausted');
  assert.equal(item.errorClass, 'format');
  assert.equal(item.retryExhausted, true);
  assert.deepEqual(item.retryCodes, ['finish_length', 'finish_length', 'finish_length']);
  assert.equal(item.contextTruncated, false);
});

test('runItem: empty answered text is a retryable empty_answer', async () => {
  const base = await setup();
  const empty = generationResult({
    text: JSON.stringify({
      status: 'answered',
      answer: '   ',
      clarification: null,
      sources: [],
      quotes: [],
    }),
  });
  const generator = new FakeGenerator([empty, empty, empty]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.deepEqual(item.retryCodes, ['empty_answer', 'empty_answer', 'empty_answer']);
  assert.equal(item.errorCode, 'retry_exhausted');
});

test('runItem: prompt above the soft budget is reported but not invalid', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult({ promptTokens: 6300 })]);
  const { item } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'answered');
  assert.equal(item.budgetExceeded, true);
  assert.equal(item.budgetFits, false);
  assert.equal(item.autoCorrect, true);
  assert.equal(item.headroomTokens, 6144 - 6300);
});

test('runItem: generator abstain is accepted with the canonical clarification', async () => {
  const base = await setup();
  const abstain = generationResult({
    text: JSON.stringify({
      status: 'abstain',
      answer: 'Не знаю.',
      clarification: 'Уточните, пожалуйста, о каком модуле идёт речь?',
      sources: [],
      quotes: [],
    }),
  });
  const generator = new FakeGenerator([abstain]);
  const { item, privateAnswer } = await runItem(runArgs(base, { generator }));
  assert.equal(item.status, 'abstain');
  assert.equal(item.forcedAbstain, false);
  assert.equal(item.abstainReason, 'generator_abstain');
  assert.equal(item.formatOk, true);
  assert.equal(item.clarificationPresent, true);
  assert.equal(privateAnswer.answer, 'Не знаю.');
});

test('runItem: retrieval failure is a terminal error with no model call', async () => {
  const base = await setup();
  const generator = new FakeGenerator([generationResult()]);
  const retrieval = {
    async context() {
      throw new Error('retrieval down');
    },
  };
  const { item } = await runItem(runArgs(base, { generator, retrieval }));
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'retrieval');
  assert.equal(item.errorClass, 'terminal');
  assert.equal(generator.calls.length, 0);
});
