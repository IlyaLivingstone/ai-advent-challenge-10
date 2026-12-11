import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CloudLlmGenerator,
  LocalOllamaGenerator,
  LLM_SYSTEM_PROMPT,
  buildRepairLine,
  inspectOllama,
} from '../src/rag/generation.js';
import { LlmError } from '../src/rag/errors.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import {
  answeredDraft,
  createFakeGenerators,
  createFakeRetrieval,
} from './helpers.js';

const CHUNKS = [{
  chunk_id: '0000000000000001',
  file: 'docs/fixture-guide.md',
  section: 'Retention',
  lines: '1-4',
  text: 'The fixture corpus keeps raw evidence for 14 days.',
  effectiveText: 'The fixture corpus keeps raw evidence for 14 days.',
}];

function ndjsonStream(lines) {
  const text = `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function fakeOllamaFetch(lines, options = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    if (options.error) throw options.error;
    if (options.status && options.status !== 200) {
      return new Response('nope', { status: options.status });
    }
    return new Response(ndjsonStream(lines), {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson' },
    });
  };
  return { calls, fetchImpl };
}

test('generation-routing: local uses native /api/chat with pinned options', async () => {
  const { calls, fetchImpl } = fakeOllamaFetch([
    { message: { role: 'assistant', content: '{"status":"abstain",' }, done: false },
    { message: { role: 'assistant', content: '"answer":"Не знаю."}' }, done: false },
    {
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 3930,
      eval_count: 150,
      load_duration: 1_000_000,
      total_duration: 90_000_000_000,
    },
  ]);
  const generator = new LocalOllamaGenerator({ fetchImpl, now: () => 0 });
  const result = await generator.generate({
    question: 'How long is retention?',
    chunks: CHUNKS,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].body.model, 'qwen3.5:4b');
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls[0].body.think, false);
  assert.equal(calls[0].body.options.temperature, 0);
  assert.equal(calls[0].body.options.num_ctx, 8192);
  assert.equal(calls[0].body.options.num_predict, 2048);
  assert.equal(calls[0].body.messages[0].role, 'system');
  assert.equal(calls[0].body.messages[0].content, LLM_SYSTEM_PROMPT);
  assert.match(calls[0].body.messages[1].content, /<question>How long is retention\?<\/question>/);
  assert.match(calls[0].body.messages[1].content, /<chunk id="0000000000000001"/);
  assert.equal(result.promptTokens, 3930);
  assert.equal(result.completionTokens, 150);
  assert.equal(result.promptTokensSource, 'native');
  assert.equal(result.finishKind, 'stop');
  assert.equal(result.doneReason, 'stop');
  assert.equal(result.loadDurationMs, 1);
  assert.equal(result.reasoningDeltaChars, 0);
});

test('generation-routing: native think:false still records any thinking delta', async () => {
  const { calls, fetchImpl } = fakeOllamaFetch([
    { message: { role: 'assistant', thinking: 'reasoning...', content: '' }, done: false },
    { message: { role: 'assistant', content: '{"status":"abstain"}' }, done: false },
    { done: true, done_reason: 'length', prompt_eval_count: 100, eval_count: 5 },
  ]);
  const generator = new LocalOllamaGenerator({ fetchImpl, now: () => 0 });
  const result = await generator.generate({ question: 'q', chunks: CHUNKS });
  assert.equal(calls[0].body.think, false);
  assert.equal(result.reasoningDeltaChars, 12);
  assert.equal(result.finishKind, 'length');
});

test('generation-routing: native repair suffix is appended only on retry', async () => {
  const { calls, fetchImpl } = fakeOllamaFetch([
    { message: { role: 'assistant', content: '{}' }, done: false },
    { done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 1 },
  ]);
  const generator = new LocalOllamaGenerator({ fetchImpl, now: () => 0 });
  await generator.generate({ question: 'q', chunks: CHUNKS, promptSuffix: `\n\n${buildRepairLine(['invalid_json'])}` });
  assert.match(calls[0].body.messages[1].content, /<repair>Предыдущая попытка/);
  assert.match(calls[0].body.messages[1].content, /invalid_json/);
});

test('generation-routing: native HTTP and transport errors are LlmError', async () => {
  const failing = fakeOllamaFetch([], { status: 500 });
  const generator = new LocalOllamaGenerator({ fetchImpl: failing.fetchImpl });
  await assert.rejects(
    () => generator.generate({ question: 'q', chunks: CHUNKS }),
    (error) => error instanceof LlmError && error.kind === 'provider',
  );
  const transport = fakeOllamaFetch([], { error: new Error('ECONNREFUSED') });
  const timeoutGenerator = new LocalOllamaGenerator({ fetchImpl: transport.fetchImpl });
  await assert.rejects(
    () => timeoutGenerator.generate({ question: 'q', chunks: CHUNKS }),
    (error) => error instanceof LlmError && error.kind === 'transport',
  );
});

test('generation-routing: cloud uses ctx.llm with DeepSeek provider/model', async () => {
  const captured = [];
  const llm = {
    async *stream(input) {
      captured.push(input);
      yield { type: 'text-delta', text: '{"status":"abstain",' };
      yield { type: 'text-delta', text: '"answer":"Не знаю."}' };
      yield {
        type: 'usage',
        usage: { inputTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 30 },
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const generator = new CloudLlmGenerator(llm, { now: () => 0 });
  const result = await generator.generate({ question: 'q', chunks: CHUNKS });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].provider, 'deepseek-official');
  assert.equal(captured[0].model, 'deepseek-flash');
  assert.equal(captured[0].system, LLM_SYSTEM_PROMPT);
  assert.equal(captured[0].temperature, 0);
  assert.equal(captured[0].maxTokens, 2048);
  assert.equal(result.promptTokens, 125);
  assert.equal(result.completionTokens, 30);
  assert.equal(result.promptTokensSource, 'usage');
  assert.equal(result.finishKind, 'stop');
});

test('generation-routing: cloud max-tokens maps to length and errors are not silent', async () => {
  const llm = {
    async *stream() {
      yield { type: 'text-delta', text: '{}' };
      yield { type: 'finish', reason: { kind: 'max-tokens' } };
    },
  };
  const result = await new CloudLlmGenerator(llm).generate({ question: 'q', chunks: CHUNKS });
  assert.equal(result.finishKind, 'length');

  const failing = {
    async *stream() {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER' } } };
    },
  };
  await assert.rejects(
    () => new CloudLlmGenerator(failing).generate({ question: 'q', chunks: CHUNKS }),
    (error) => error instanceof LlmError && error.kind === 'provider',
  );
});

test('generation-routing: pipeline never crosses local and cloud paths', async () => {
  const retrieval = createFakeRetrieval();
  const generators = createFakeGenerators({
    localOptions: { responses: [answeredDraft()] },
    cloudOptions: { responses: [answeredDraft()] },
  });
  const pipeline = new AnswerPipeline({ retrieval, generators });
  const question = {
    id: 'q01',
    kind: 'control',
    question: 'How long is retention?',
    expectedStatus: 'answered',
    requiredFacts: ['fixture corpus keeps raw evidence for 14 days'],
  };
  const config = { index: 's1', abstainThreshold: 0.4, numCtx: 8192, maxTokens: 2048 };
  await pipeline.evaluateQuestion({
    question,
    config,
    scenario: 'local-control',
    strategy: 'full',
    mode: 'local',
  });
  assert.equal(generators.local.calls.length, 1);
  assert.equal(generators.cloud.calls.length, 0);

  await pipeline.evaluateQuestion({
    question,
    config,
    scenario: 'cloud',
    strategy: 'full',
    mode: 'cloud',
  });
  assert.equal(generators.local.calls.length, 1);
  assert.equal(generators.cloud.calls.length, 1);
});

test('generation-routing: inspectOllama reports model, digest, load and version', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({
        models: [{
          name: 'qwen3.5:4b',
          digest: 'd8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04',
          details: { context_length: 262144 },
        }],
      }), { status: 200 });
    }
    if (url.endsWith('/api/ps')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ version: '0.40.21' }), { status: 200 });
  };
  const status = await inspectOllama({ fetchImpl });
  assert.equal(status.available, true);
  assert.equal(status.modelPresent, true);
  assert.equal(status.loaded, true);
  assert.equal(status.version, '0.40.21');
  assert.equal(status.nativeContextWindow, 262144);
  assert.equal(status.digestMatches, true);
  assert.equal(urls.length, 3);
});
