import test from 'node:test';
import assert from 'node:assert/strict';

import { OllamaClient, OllamaError } from '../src/lib/ollama.js';
import { ChatGenerator, generationErrorCode, normalizeParametersText } from '../src/lib/generator.js';
import { fakeFetch, jsonResponse, ndjsonResponse } from './helpers.js';

const FINAL = JSON.stringify({
  model: 'qwen3.5:4b-q4_K_M',
  done: true,
  done_reason: 'stop',
  total_duration: 3_000_000_000,
  load_duration: 500_000_000,
  prompt_eval_count: 700,
  prompt_eval_duration: 1_000_000_000,
  eval_count: 50,
  eval_duration: 1_000_000_000,
});

function deterministicNow(values) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

test('OllamaClient.chatStream: native counts, TTFT and NDJSON split across chunks', async () => {
  const body = `{"message":{"content":"Hel"},"done":false}\n`
    + `{"message":{"content":"lo"},"done":false}\n${FINAL}\n`;
  const fetchImpl = fakeFetch({
    '/api/chat': () => ndjsonResponse([
      body.slice(0, 20),
      body.slice(20, 70),
      body.slice(70),
    ]),
  });
  const client = new OllamaClient({
    fetchImpl,
    now: deterministicNow([0, 120, 300]),
  });
  const result = await client.chatStream({
    model: 'qwen3.5:4b-q4_K_M',
    system: 'system',
    user: 'user',
    options: { num_ctx: 8192, num_predict: 2048, temperature: 0 },
  });
  assert.equal(result.text, 'Hello');
  assert.equal(result.promptTokens, 700);
  assert.equal(result.completionTokens, 50);
  assert.equal(result.promptTokensSource, 'native');
  assert.equal(result.ttftMs, 120);
  assert.equal(result.loadDurationMs, 500);
  assert.equal(result.totalDurationMs, 3000);
  assert.equal(result.promptEvalDurationMs, 1000);
  assert.equal(result.evalDurationMs, 1000);
  assert.equal(result.finishKind, 'stop');
  const call = fetchImpl.calls[0];
  assert.equal(call.pathName, '/api/chat');
  assert.equal(call.body.model, 'qwen3.5:4b-q4_K_M');
  assert.equal(call.body.stream, true);
  assert.equal(call.body.think, false);
  assert.equal(call.body.messages[0].role, 'system');
  assert.equal(call.body.messages[1].role, 'user');
  assert.equal(call.body.options.num_ctx, 8192);
  assert.equal(call.body.options.num_predict, 2048);
});

test('OllamaClient.chatStream: done_reason=length becomes finishKind=length', async () => {
  const fetchImpl = fakeFetch({
    '/api/chat': () => ndjsonResponse([
      `${JSON.stringify({ message: { content: '{"status":' }, done: false })}\n`,
      `${JSON.stringify({ done: true, done_reason: 'length', prompt_eval_count: 10, eval_count: 5 })}\n`,
    ]),
  });
  const client = new OllamaClient({ fetchImpl });
  const result = await client.chatStream({
    model: 'm',
    system: 's',
    user: 'u',
    options: {},
  });
  assert.equal(result.finishKind, 'length');
  assert.equal(result.doneReason, 'length');
});

test('OllamaClient.chatStream: stream error chunk is a provider error with context flag', async () => {
  const fetchImpl = fakeFetch({
    '/api/chat': () => ndjsonResponse([
      `${JSON.stringify({ error: 'input length exceeds the context length' })}\n`,
    ]),
  });
  const client = new OllamaClient({ fetchImpl });
  await assert.rejects(
    client.chatStream({ model: 'm', system: 's', user: 'u', options: {} }),
    (error) => {
      assert.ok(error instanceof OllamaError);
      assert.equal(error.kind, 'provider');
      assert.equal(error.contextOverflow, true);
      return true;
    },
  );
});

test('OllamaClient: HTTP 500 with a context-length body is classified, text not stored', async () => {
  const fetchImpl = fakeFetch({
    '/api/chat': () => new Response('the input length exceeds the context length', { status: 500 }),
  });
  const client = new OllamaClient({ fetchImpl });
  await assert.rejects(
    client.chatStream({ model: 'm', system: 's', user: 'u', options: {} }),
    (error) => {
      assert.equal(error.kind, 'provider');
      assert.equal(error.status, 500);
      assert.equal(error.contextOverflow, true);
      assert.ok(!String(error.message).includes('input length'));
      return true;
    },
  );
});

test('OllamaClient: HTTP 404 is model_missing', async () => {
  const fetchImpl = fakeFetch({
    '/api/chat': () => jsonResponse({ error: 'model not found' }, 404),
  });
  const client = new OllamaClient({ fetchImpl });
  await assert.rejects(
    client.chatStream({ model: 'm', system: 's', user: 'u', options: {} }),
    (error) => {
      assert.equal(error.kind, 'model_missing');
      assert.equal(generationErrorCode(error), 'model_missing');
      return true;
    },
  );
});

test('OllamaClient: request timeout maps to kind=timeout', async () => {
  const fetchImpl = async () => {
    const error = new Error('The operation was aborted due to timeout');
    error.name = 'TimeoutError';
    throw error;
  };
  const client = new OllamaClient({ fetchImpl });
  await assert.rejects(
    client.chatStream({ model: 'm', system: 's', user: 'u', options: {} }),
    (error) => {
      assert.equal(error.kind, 'timeout');
      assert.equal(generationErrorCode(error), 'timeout');
      return true;
    },
  );
});

test('OllamaClient: external abort is kind=aborted', async () => {
  const controller = new AbortController();
  const fetchImpl = async () => {
    controller.abort();
    const error = new Error('aborted');
    error.name = 'AbortError';
    throw error;
  };
  const client = new OllamaClient({ fetchImpl });
  await assert.rejects(
    client.chatStream({
      model: 'm',
      system: 's',
      user: 'u',
      options: {},
      signal: controller.signal,
    }),
    (error) => {
      assert.equal(error.kind, 'aborted');
      assert.equal(generationErrorCode(error), 'aborted');
      return true;
    },
  );
});

test('OllamaClient.unload: polls /api/ps until the model disappears', async () => {
  let psCalls = 0;
  const fetchImpl = fakeFetch({
    '/api/generate': () => jsonResponse({ done: true }),
    '/api/ps': () => {
      psCalls += 1;
      return jsonResponse({
        models: psCalls === 1
          ? [{ name: 'm', size: 1000, size_vram: 1000 }]
          : [],
      });
    },
  });
  const client = new OllamaClient({
    fetchImpl,
    sleep: async () => {},
  });
  const result = await client.unload('m');
  assert.equal(result.unloaded, true);
  assert.equal(psCalls, 2);
});

test('OllamaClient: version, tags, psEntry and show parse the native API', async () => {
  const fetchImpl = fakeFetch({
    '/api/version': () => jsonResponse({ version: '0.12.0' }),
    '/api/tags': () => jsonResponse({
      models: [{
        name: 'qwen3.5:4b-q4_K_M',
        model: 'qwen3.5:4b-q4_K_M',
        digest: 'd'.repeat(64),
        size: 3_324_163_360,
        details: { quantization_level: 'Q4_K_M', parameter_size: '4B' },
      }],
    }),
    '/api/ps': () => jsonResponse({
      models: [{
        name: 'qwen3.5:4b-q4_K_M',
        size: 4_000,
        size_vram: 3_980,
      }],
    }),
    '/api/show': () => jsonResponse({
      template: '{{ .Prompt }}',
      parameters: 'stop "<|im_end|>"',
      model_info: { 'qwen3.context_length': 262144 },
      details: { quantization_level: 'Q4_K_M' },
    }),
  });
  const client = new OllamaClient({ fetchImpl });
  assert.equal(await client.version(), '0.12.0');
  const tags = await client.tags();
  assert.equal(tags[0].digest, 'd'.repeat(64));
  assert.equal(tags[0].details.quantization_level, 'Q4_K_M');
  const entry = await client.psEntry('qwen3.5:4b-q4_K_M');
  assert.equal(entry.offloadPct, 99.5);
  const show = await client.show('qwen3.5:4b-q4_K_M');
  assert.equal(show.template, '{{ .Prompt }}');
  assert.equal(show.modelInfo['qwen3.context_length'], 262144);
});

test('ChatGenerator: derives gen/prompt tok/s, wall cross-check and model provenance', async () => {
  const fetchImpl = fakeFetch({
    '/api/chat': () => ndjsonResponse([
      `${JSON.stringify({ message: { content: 'x' }, done: false })}\n`,
      `${FINAL}\n`,
    ]),
    '/api/tags': () => jsonResponse({
      models: [{
        name: 'qwen3.5:4b-q4_K_M',
        digest: 'd'.repeat(64),
        size: 3_324_163_360,
        details: { quantization_level: 'Q4_K_M' },
      }],
    }),
    '/api/show': () => jsonResponse({
      template: 'template',
      parameters: 'params',
      model_info: { 'qwen3.context_length': 262144 },
    }),
  });
  const client = new OllamaClient({ fetchImpl });
  const generator = new ChatGenerator({
    client,
    modelTag: 'qwen3.5:4b-q4_K_M',
    numCtx: 8192,
    numPredict: 2048,
    fixed: { temperature: 0, top_p: 1, seed: 42, repeat_penalty: 1, think: false },
  });
  const result = await generator.generate({ system: 's', user: 'u' });
  // eval_count 50 / 1 s = 50 tok/s; wall = 3000 - 500 - 1000 ms = 1.5 s => 33.33
  assert.equal(result.genTpsNative, 50);
  assert.equal(result.genTpsWall, 33.33);
  assert.equal(result.promptEvalTps, 700);
  assert.equal(result.genTpsDivergencePct, 33.3);

  const model = await generator.describeModel('d'.repeat(64));
  assert.equal(model.present, true);
  assert.equal(model.digestMatches, true);
  assert.equal(model.nativeContextLength, 262144);
  assert.match(model.templateSha256, /^[0-9a-f]{64}$/);

  const missing = await generator.describeModel('d'.repeat(64));
  assert.equal(missing.present, true);
});

test('ChatGenerator: missing model tag is reported as present=false', async () => {
  const fetchImpl = fakeFetch({
    '/api/tags': () => jsonResponse({ models: [] }),
  });
  const client = new OllamaClient({ fetchImpl });
  const generator = new ChatGenerator({
    client,
    modelTag: 'qwen3.5:9b',
    numCtx: 8192,
    numPredict: 2048,
  });
  const model = await generator.describeModel('d'.repeat(64));
  assert.equal(model.present, false);
  assert.equal(model.digest, null);
});

test('normalizeParametersText: same params in a different line order hash equally', async () => {
  const first = 'presence_penalty 1.5\ntemperature 1\ntop_k 20\ntop_p 0.95';
  const second = 'top_p 0.95\npresence_penalty 1.5\ntemperature 1\ntop_k 20';
  assert.equal(normalizeParametersText(first), normalizeParametersText(second));
  assert.notEqual(first, second);

  const fetchImpl = fakeFetch({
    '/api/tags': () => jsonResponse({
      models: [{
        name: 'qwen3.5:4b-q4_K_M',
        digest: 'd'.repeat(64),
        size: 3_324_163_360,
        details: { quantization_level: 'Q4_K_M' },
      }],
    }),
    '/api/show': () => jsonResponse({ template: 'template', parameters: second, model_info: {} }),
  });
  const generator = new ChatGenerator({
    client: new OllamaClient({ fetchImpl }),
    modelTag: 'qwen3.5:4b-q4_K_M',
    numCtx: 8192,
    numPredict: 2048,
  });
  const model = await generator.describeModel('d'.repeat(64));
  assert.match(model.parametersNormalizedSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(model.parametersNormalizedSha256, model.parametersSha256);
});
