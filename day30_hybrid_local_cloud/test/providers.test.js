import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createLocalProvider } from '../src/provider-ollama.js';
import { createCloudProvider } from '../src/provider-deepseek.js';

const config = loadConfig();
const messages = [
  { role: 'system', content: 'system' },
  { role: 'user', content: 'Сколько будет 17 × 23?' },
];

function ndjsonResponse(lines) {
  return new Response(`${lines.join('\n')}\n`, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

function sseResponse(chunks) {
  const body = chunks.map((chunk) => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('providers: local NDJSON streaming parses content, native tokens and metrics', async () => {
  let captured = null;
  const fetchImpl = async (url, options) => {
    captured = { url, body: JSON.parse(options.body) };
    return ndjsonResponse([
      JSON.stringify({ model: 'qwen3.5:4b', message: { role: 'assistant', content: '{"answer":"39' }, done: false }),
      JSON.stringify({ model: 'qwen3.5:4b', message: { role: 'assistant', content: '1","confidence":0.95,"uncertain":false,"kind":"math"}' }, done: false }),
      JSON.stringify({
        model: 'qwen3.5:4b',
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 245,
        eval_count: 30,
        total_duration: 1500000000,
        load_duration: 100000000,
        prompt_eval_duration: 300000000,
        eval_duration: 1100000000,
      }),
    ]);
  };
  const provider = createLocalProvider({
    config,
    env: { DAY30_OLLAMA_URL: 'http://127.0.0.1:11434' },
    fetchImpl,
  });
  const deltas = [];
  const attempt = await provider.call({ messages, onDelta: (text) => deltas.push(text) });
  assert.equal(captured.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(captured.body.model, 'qwen3.5:4b');
  assert.equal(captured.body.stream, true);
  assert.equal(captured.body.think, false);
  assert.equal(captured.body.keep_alive, '5m');
  assert.equal(captured.body.options.num_ctx, 8192);
  assert.equal(captured.body.options.num_predict, 1024);
  assert.equal(captured.body.options.temperature, 0);
  assert.equal(captured.body.options.seed, 42);
  assert.equal(typeof captured.body.format, 'object', 'JSON schema format expected');
  assert.deepEqual(Object.keys(captured.body.format.properties).sort(), ['answer', 'confidence', 'kind', 'uncertain']);
  assert.equal(attempt.content.includes('"answer":"391"'), true);
  assert.equal(attempt.finish_reason, 'stop');
  assert.equal(attempt.prompt_tokens, 245);
  assert.equal(attempt.completion_tokens, 30);
  assert.equal(attempt.token_source, 'native');
  assert.equal(attempt.transport_ok, true);
  assert.equal(attempt.final_event, true);
  assert.equal(attempt.error, null);
  assert.equal(attempt.structured_mode, 'json_schema');
  assert.ok(attempt.ttft_ms !== null && attempt.ttft_ms >= 0);
  assert.ok(attempt.latency_ms >= 0);
  assert.equal(attempt.native_metrics.eval_count, 30);
  assert.equal(deltas.length >= 2, true);
});

test('providers: local format downgrade happens once, before any content', async () => {
  const formats = [];
  let calls = 0;
  const fetchImpl = async (url, options) => {
    calls += 1;
    formats.push(JSON.parse(options.body).format);
    if (calls === 1) {
      return new Response('{"error":"invalid format: schema not supported"}', { status: 400 });
    }
    return ndjsonResponse([
      JSON.stringify({ model: 'qwen3.5:4b', message: { content: '{"answer":"391","confidence":0.9,"uncertain":false,"kind":"math"}' }, done: false }),
      JSON.stringify({ model: 'qwen3.5:4b', message: { content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 200, eval_count: 25 }),
    ]);
  };
  const provider = createLocalProvider({ config, env: {}, fetchImpl });
  const attempt = await provider.call({ messages });
  assert.equal(calls, 2);
  assert.equal(typeof formats[0], 'object');
  assert.equal(formats[1], 'json');
  assert.equal(attempt.format_fallback, true);
  assert.equal(attempt.structured_mode, 'json');
  assert.equal(attempt.error, null);
  assert.equal(attempt.transport_ok, true);
});

test('providers: local transport errors are explicit and estimated', async () => {
  const provider = createLocalProvider({
    config,
    env: {},
    fetchImpl: async () => {
      throw new Error('connection refused');
    },
  });
  const attempt = await provider.call({ messages });
  assert.equal(attempt.transport_ok, false);
  assert.match(attempt.error, /connection refused/u);
  assert.equal(attempt.final_event, false);
  assert.equal(attempt.finish_reason, null);
  assert.equal(attempt.token_source, 'estimated');
});

test('providers: cloud SSE streaming parses usage, cost, finish and byte counters', async () => {
  let captured = null;
  const provider = createCloudProvider({
    config,
    env: {
      DEEPSEEK_API_KEY: 'sk-test-cloud-key-000',
      DEEPSEEK_BASE_URL: 'https://api.deepseek.test',
    },
    fetchImpl: async (url, options) => {
      captured = { url, body: JSON.parse(options.body), headers: options.headers };
      return sseResponse([
        { model: 'deepseek-flash', choices: [{ delta: { content: '{"answer":"39' } }] },
        { model: 'deepseek-flash', choices: [{ delta: { content: '1","confidence":0.9,"uncertain":false,"kind":"math"}' } }] },
        { model: 'deepseek-flash', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } },
        '[DONE]',
      ]);
    },
  });
  const deltas = [];
  const attempt = await provider.call({ messages, onDelta: (text) => deltas.push(text) });
  assert.equal(captured.url, 'https://api.deepseek.test/chat/completions');
  assert.equal(captured.body.model, 'deepseek-chat');
  assert.equal(captured.body.stream, true);
  assert.deepEqual(captured.body.stream_options, { include_usage: true });
  assert.deepEqual(captured.body.response_format, { type: 'json_object' });
  assert.match(captured.headers.authorization, /^Bearer sk-test-/u);
  assert.equal(attempt.content.includes('"answer":"391"'), true);
  assert.equal(attempt.finish_reason, 'stop');
  assert.equal(attempt.prompt_tokens, 100);
  assert.equal(attempt.completion_tokens, 20);
  assert.equal(attempt.token_source, 'native');
  assert.ok(Math.abs(attempt.cost_usd - (100 / 1e6) * 0.3 - (20 / 1e6) * 1.2) < 1e-12);
  assert.equal(attempt.egress_bytes, Buffer.byteLength(JSON.stringify(messages), 'utf8'));
  assert.ok(attempt.ingress_bytes > 0);
  assert.equal(attempt.final_event, true);
  assert.equal(attempt.model, 'deepseek-flash');
  assert.equal(attempt.transport_ok, true);
  assert.equal(deltas.length, 2);
});

test('providers: cloud errors are sanitized and never echo the key', async () => {
  const provider = createCloudProvider({
    config,
    env: { DEEPSEEK_API_KEY: 'sk-test-cloud-key-000', DEEPSEEK_BASE_URL: 'https://api.deepseek.test' },
    fetchImpl: async () => new Response('{"error":"invalid key sk-test-cloud-key-000"}', { status: 401 }),
  });
  const attempt = await provider.call({ messages });
  assert.equal(attempt.transport_ok, false);
  assert.match(attempt.error, /http_401/u);
  assert.ok(!attempt.error.includes('sk-test-cloud-key-000'));
  assert.equal(attempt.final_event, false);
  assert.equal(attempt.token_source, 'estimated');
  assert.equal(attempt.http_status, 401);
});

test('providers: cloud cost rates can be overridden from env for a frozen run', async () => {
  const provider = createCloudProvider({
    config,
    env: {
      DEEPSEEK_API_KEY: 'sk-test-cloud-key-000',
      DEEPSEEK_BASE_URL: 'https://api.deepseek.test',
      DAY30_CLOUD_INPUT_USD_PER_1M: '1',
      DAY30_CLOUD_OUTPUT_USD_PER_1M: '2',
    },
    fetchImpl: async () => sseResponse([
      { choices: [{ delta: { content: '{"answer":"x"}' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1000000, completion_tokens: 1000000 } },
      '[DONE]',
    ]),
  });
  const attempt = await provider.call({ messages });
  assert.equal(attempt.cost_usd, 3);
});
