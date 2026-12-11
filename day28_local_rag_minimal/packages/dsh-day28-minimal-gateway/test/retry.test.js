import assert from 'node:assert/strict';
import test from 'node:test';

import { AnswerPipeline, publicItem } from '../src/rag/pipeline.js';
import { LlmError } from '../src/rag/errors.js';
import {
  CHUNK_ONE_ID,
  CHUNK_TWO_ID,
  answeredDraft,
  abstainDraft,
  createFakeGenerators,
  createFakeRetrieval,
  weakHits,
} from './helpers.js';

const CONFIG = { index: 's1', abstainThreshold: 0.4, numCtx: 8192, maxTokens: 2048 };
const QUESTION = {
  id: 'q01',
  kind: 'control',
  question: 'How long does retention keep synthetic evidence?',
  expectedStatus: 'answered',
  requiredFacts: ['The fixture corpus keeps raw evidence for 14 days'],
};

function pipelineWith(retrievalOptions, generatorOptions) {
  const retrieval = createFakeRetrieval(retrievalOptions);
  const generators = createFakeGenerators(generatorOptions);
  return {
    retrieval,
    generators,
    pipeline: new AnswerPipeline({ retrieval, generators }),
  };
}

async function evaluate(host, overrides = {}) {
  return host.pipeline.evaluateQuestion({
    question: QUESTION,
    config: CONFIG,
    scenario: 'local-control',
    strategy: 'full',
    mode: 'local',
    ...overrides,
  });
}

test('retry: invalid JSON is retried once with the fixed repair suffix', async () => {
  const host = pipelineWith({}, {
    localOptions: {
      responses: ['not json at all', answeredDraft()],
    },
  });
  const { item } = await evaluate(host);
  assert.equal(item.status, 'answered');
  assert.equal(item.attempts, 2);
  assert.equal(item.retryCount, 1);
  assert.deepEqual(item.retryCodes, ['invalid_json']);
  assert.equal(item.retryRecovered, true);
  assert.equal(item.formatOk, true);
  assert.equal(host.generators.local.calls.length, 2);
  assert.equal(host.generators.local.calls[0].promptSuffix, '');
  assert.match(host.generators.local.calls[1].promptSuffix, /<repair>Предыдущая попытка/);
  assert.match(host.generators.local.calls[1].promptSuffix, /invalid_json/);
});

test('retry: strict schema failures exhaust three attempts and become retry_exhausted', async () => {
  const extraKey = { ...answeredDraft(), extra: 'nope' };
  const host = pipelineWith({}, {
    localOptions: { responses: [extraKey, extraKey, extraKey] },
  });
  const { item } = await evaluate(host);
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'retry_exhausted');
  assert.equal(item.attempts, 3);
  assert.equal(item.retryCount, 2);
  assert.deepEqual(item.retryCodes, ['schema_invalid', 'schema_invalid', 'schema_invalid']);
  assert.equal(item.lastFormatError, 'schema_invalid');
  assert.equal(item.formatOk, false);
  assert.equal(host.generators.local.calls.length, 3);
});

test('retry: empty answered answer uses empty_answer and can recover', async () => {
  const empty = { ...answeredDraft(), answer: '   ' };
  const host = pipelineWith({}, { localOptions: { responses: [empty, answeredDraft()] } });
  const { item } = await evaluate(host);
  assert.equal(item.status, 'answered');
  assert.deepEqual(item.retryCodes, ['empty_answer']);
  assert.equal(item.retryCount, 1);
});

test('retry: answered without verified quotes ends as cited abstain after retries', async () => {
  const crossSource = answeredDraft({
    chunkId: CHUNK_ONE_ID,
    quote: 'The synthetic index stores 98 chunks in structured mode.',
    answer: 'Synthetic index stores 98 chunks.',
  });
  const host = pipelineWith({}, {
    localOptions: { responses: [crossSource, crossSource, crossSource] },
  });
  const { item, private: privateData } = await evaluate(host);
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'no_sources');
  assert.equal(item.formatOk, true);
  assert.equal(item.schemaValid, true);
  assert.equal(item.generatorFormatFailures, true);
  assert.equal(publicItem(item).generatorFormatFailures, true);
  assert.equal(publicItem(item).formatOk, true);
  assert.equal(publicItem(item).abstainReason, 'no_sources');
  assert.equal(item.retryCount, 2);
  assert.equal(item.verifiedQuoteCount, 0);
  assert.equal(item.quoteCount, 0);
  assert.equal(privateData.structured.answer, 'Не знаю.');
  assert.equal(privateData.structured.sources.length, 0);
});

test('retry: a valid abstain is final and never retried', async () => {
  const host = pipelineWith({}, { localOptions: { responses: [abstainDraft()] } });
  const { item } = await evaluate(host);
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'generator_abstain');
  assert.equal(item.attempts, 1);
  assert.equal(item.retryCount, 0);
  assert.equal(item.formatOk, true);
  assert.equal(host.generators.local.calls.length, 1);
});

test('retry: weak context is forced before generation and not retried', async () => {
  const host = pipelineWith({ hits: weakHits() }, {});
  const { item } = await evaluate(host);
  assert.equal(item.status, 'abstain');
  assert.equal(item.abstainReason, 'weak_context');
  assert.equal(item.attempts, 0);
  assert.equal(item.retryCount, 0);
  assert.equal(item.formatOk, true);
  assert.equal(host.generators.local.calls.length, 0);
});

test('retry: transport and timeout failures are not retried', async () => {
  const transport = pipelineWith({}, {
    localOptions: { error: new LlmError('boom', null, 'transport') },
  });
  const first = await evaluate(transport);
  assert.equal(first.item.status, 'error');
  assert.equal(first.item.errorCode, 'llm_error');
  assert.equal(first.item.attempts, 1);
  assert.equal(transport.generators.local.calls.length, 1);

  const timeout = pipelineWith({}, {
    localOptions: { error: new LlmError('slow', null, 'timeout') },
  });
  const second = await evaluate(timeout);
  assert.equal(second.item.status, 'error');
  assert.equal(second.item.errorCode, 'llm_timeout');
  assert.equal(timeout.generators.local.calls.length, 1);
});

test('retry: finishKind=length is retried even when JSON parsed', async () => {
  const host = pipelineWith({}, {
    localOptions: {
      responses: [answeredDraft(), answeredDraft()],
      finishKind: 'stop',
    },
  });
  // First attempt arrives truncated.
  host.generators.local.generate = (() => {
    let call = 0;
    return async (input) => {
      call += 1;
      host.generators.local.calls.push(input);
      return {
        text: JSON.stringify(answeredDraft()),
        promptTokens: 1000,
        completionTokens: 120,
        promptTokensSource: 'native',
        finishKind: call === 1 ? 'length' : 'stop',
        doneReason: call === 1 ? 'length' : 'stop',
        ttftMs: 10,
        reasoningDeltaChars: 0,
        loadDurationMs: 5,
        transport: 'native',
        provider: 'ollama',
        model: 'qwen3.5:4b',
      };
    };
  })();
  const { item } = await evaluate(host);
  assert.equal(item.status, 'answered');
  assert.deepEqual(item.retryCodes, ['finish_length']);
  assert.equal(item.retryCount, 1);
  assert.equal(item.finishKind, 'stop');
});

test('retry: finish_length exhausted becomes truncated error', async () => {
  const host = pipelineWith({}, {
    localOptions: { responses: ['{}', '{}', '{}'], finishKind: 'length' },
  });
  const { item } = await evaluate(host);
  assert.equal(item.status, 'error');
  assert.equal(item.errorCode, 'truncated');
  assert.equal(item.attempts, 3);
  assert.equal(item.lastFormatError, 'finish_length');
});
