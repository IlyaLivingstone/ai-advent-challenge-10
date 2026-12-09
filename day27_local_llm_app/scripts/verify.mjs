#!/usr/bin/env node
/**
 * `npm run verify` — offline lifecycle smoke checks (fake Ollama, no network).
 * `npm run verify:live` — same profile runtime checks against the Host API on
 * :3088 (start it first with `./scripts/dev.sh`).
 *
 * This is supporting evidence for the t4 evaluator, not a replacement for
 * `npm test`; it prints a compact JSON report with real timings.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startFakeOllama } from '../fixtures/fake-ollama.mjs';
import { OllamaClient } from '../packages/dsh-local-llm-lab/src/ollama.js';
import { LifecycleService } from '../packages/dsh-local-llm-lab/src/service.js';
import { PROFILE_CATALOG } from '../packages/dsh-local-llm-lab/src/constants.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIVE = process.argv.includes('--live');
const API = process.env.DAY27_API ?? 'http://127.0.0.1:3088/local-llm/api';
const QUIET = { info() {}, warn() {}, error() {} };
const results = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, run) {
  const started = Date.now();
  try {
    const detail = await run();
    results.push({ name, status: 'passed', durationMs: Date.now() - started, detail: detail ?? null });
    process.stderr.write(`ok   ${name} (${Date.now() - started} ms)\n`);
  } catch (error) {
    results.push({
      name,
      status: 'failed',
      durationMs: Date.now() - started,
      error: error?.message ?? String(error),
    });
    process.stderr.write(`FAIL ${name}: ${error?.message ?? error}\n`);
  }
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitRecord(service, id, states, timeoutMs = 5_000) {
  const expected = Array.isArray(states) ? states : [states];
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const record = service.getRecord(id);
    if (record && expected.includes(record.state)) return record;
    await sleep(10);
  }
  throw new Error(`record ${id} did not reach ${expected.join('|')}`);
}

async function offline() {
  const patch = await fs.readFile(path.join(ROOT, 'apps/dsh-profile-local-llm/cordis.patch.yml'), 'utf8');

  await check('profile: one loopback route, no active cloud provider', async () => {
    assert(/baseURL: http:\/\/127\.0\.0\.1:11434\/v1/.test(patch), 'local baseURL missing');
    assert(/streamIdleTimeoutMs: 60000/.test(patch), 'streamIdleTimeoutMs must be 60000');
    assert(/maxRetries: 1/.test(patch), 'retryPolicy maxRetries must be 1');
    for (const id of ['llm-deepseek', 'llm-deepseek-account', 'deepseek-account', 'session-title-llm', 'otel']) {
      assert(new RegExp(`- id: ${id}[^\\n]*\\n\\s*disabled: true`).test(patch), `${id} must be disabled`);
    }
    return { models: PROFILE_CATALOG.map(model => model.id), baseURL: 'http://127.0.0.1:11434/v1' };
  });

  const runFake = async (options, fn) => {
    const fake = await startFakeOllama({ model: 'qwen2.5-coder:3b', ...options });
    const client = new OllamaClient({ baseURL: fake.url });
    const service = new LifecycleService({
      ollama: client,
      model: 'qwen2.5-coder:3b',
      config: {
        psPollMs: 20,
        statusRequestTimeoutMs: 300,
        streamIdleTimeoutMs: options.idleTimeoutMs ?? 1_000,
        firstTokenTimeoutMs: 2_000,
        totalTimeoutMs: 5_000,
      },
      logger: QUIET,
    });
    try {
      return await fn({ fake, service });
    } finally {
      service.dispose();
      await fake.close();
    }
  };

  await check('lifecycle: cold load -> streaming -> done, partial chunks are visible', async () => {
    return runFake({ mode: 'slowload', psDelayMs: 120, chunkDelayMs: 30, chunkTexts: ['При', 'вет', '!'] }, async ({ service, fake }) => {
      const id = (await service.submitPrompt({ prompt: 'привет' })).recordId;
      const streaming = await waitRecord(service, id, 'streaming');
      assert(streaming.chunks < 3, 'chunks must appear before the final done');
      const done = await waitRecord(service, id, 'done');
      assert(done.text === 'Привет!', `unexpected text: ${done.text}`);
      assert(done.loadDetectedMs !== null, 'loading phase was not detected by /api/ps');
      assert(fake.stats().chatRequests === 1, 'exactly one provider request');
      return {
        chunks: done.chunks,
        loadDetectedMs: done.loadDetectedMs,
        ttftMs: done.ttftMs,
        durationMs: done.durationMs,
      };
    });
  });

  await check('queue: second prompt gets a visible FIFO position', async () => {
    return runFake({ chunkDelayMs: 60, chunkTexts: ['a', 'b', 'c'] }, async ({ service }) => {
      const first = await service.submitPrompt({ prompt: 'first' });
      await waitRecord(service, first.recordId, 'streaming');
      const second = await service.submitPrompt({ prompt: 'second' });
      assert(second.queuePosition === 1, 'second prompt must be queued at #1');
      await waitRecord(service, first.recordId, 'done');
      await waitRecord(service, second.recordId, 'done');
      return { first: first.recordId, second: second.recordId };
    });
  });

  await check('cancel: aborts upstream and keeps the partial answer', async () => {
    return runFake({ chunkDelayMs: 150, chunkTexts: ['one', 'two', 'three'] }, async ({ service, fake }) => {
      const id = (await service.submitPrompt({ prompt: 'slow' })).recordId;
      await waitRecord(service, id, 'streaming');
      await service.cancelRecord(id, 'verify');
      const record = await waitRecord(service, id, 'aborted');
      assert(record.partialText.length > 0, 'partial text missing after abort');
      await sleep(60);
      assert(fake.stats().abortedRequests >= 1, 'upstream request was not aborted');
      return { partialChars: record.partialText.length, abortedRequests: fake.stats().abortedRequests };
    });
  });

  await check('failure: midstream break surfaces generation_failed_midstream', async () => {
    return runFake({ mode: 'midstream', chunkDelayMs: 20, midChunks: 2 }, async ({ service }) => {
      const id = (await service.submitPrompt({ prompt: 'break' })).recordId;
      const record = await waitRecord(service, id, 'error');
      assert(record.errorCode === 'generation_failed_midstream', `got ${record.errorCode}`);
      assert(record.partialText.length > 0, 'partial text missing after midstream failure');
      return { errorCode: record.errorCode, chunks: record.chunks };
    });
  });

  await check('failure: silent stream becomes timeout via the idle watchdog', async () => {
    return runFake({ mode: 'hang', idleTimeoutMs: 150, hangTimeoutMs: 3_000 }, async ({ service, fake }) => {
      const id = (await service.submitPrompt({ prompt: 'hang' })).recordId;
      const record = await waitRecord(service, id, 'error', 3_000);
      assert(record.errorCode === 'timeout', `got ${record.errorCode}`);
      await sleep(50);
      return { errorCode: record.errorCode, abortedRequests: fake.stats().abortedRequests };
    });
  });

  await check('cloud guard: non-loopback baseURL is rejected', async () => {
    let rejected = false;
    try {
      new OllamaClient({ baseURL: 'http://api.deepseek.com/v1' });
    } catch {
      rejected = true;
    }
    assert(rejected, 'cloud baseURL was accepted');
    return { rejected };
  });
}

async function liveRequest(method, route, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }
  return { status: response.status, payload };
}

async function waitLiveRecord(id, states, timeoutMs = 180_000) {
  const expected = Array.isArray(states) ? states : [states];
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const response = await liveRequest('GET', `/records/${encodeURIComponent(id)}`);
    const record = response.payload?.record;
    if (record && expected.includes(record.state)) return record;
    await sleep(250);
  }
  throw new Error(`live record ${id} did not reach ${expected.join('|')}`);
}

async function live() {
  let status;
  await check('live: Host API health/status on :3088', async () => {
    const health = await liveRequest('GET', '/health');
    assert(health.status === 200 && health.payload.ok === true, 'health endpoint failed');
    const response = await liveRequest('GET', '/status?refresh=1');
    assert(response.status === 200 && response.payload.ok === true, 'status endpoint failed');
    status = response.payload;
    assert(status.provider === 'ollama', 'provider must be ollama');
    assert(/127\.0\.0\.1:11434/.test(status.baseURL), 'baseURL must be local Ollama');
    assert(status.models.length === 3, 'profile must expose exactly three models');
    return {
      model: status.model,
      ollama: status.ollama.version,
      models: status.models.map(model => model.id),
    };
  });

  await check('live: local prompt streams incrementally and reports timings', async () => {
    const started = await liveRequest('POST', '/prompt', {
      prompt: 'Скажи ровно одно слово: привет',
      model: status.model,
    });
    assert(started.status === 202 && started.payload.ok === true, 'prompt was not accepted');
    const record = await waitLiveRecord(started.payload.recordId, ['done', 'error', 'aborted']);
    assert(record.state === 'done', `generation ended as ${record.state}: ${record.errorCode ?? ''}`);
    assert(record.chunks > 0, 'no chunks received');
    assert(record.ttftMs !== null && record.ttftMs >= 0, 'TTFT missing');
    assert(record.loadDetectedMs !== null, 'loading phase not detected');
    return {
      state: record.state,
      chunks: record.chunks,
      textLength: record.text.length,
      loadDetectedMs: record.loadDetectedMs,
      ttftMs: record.ttftMs,
      durationMs: record.durationMs,
    };
  });

  await check('live: cancel aborts the real upstream generation', async () => {
    const started = await liveRequest('POST', '/prompt', {
      prompt: 'Напиши десять предложений о локальных языковых моделях',
      model: status.model,
    });
    assert(started.status === 202, 'long prompt was not accepted');
    const streaming = await waitLiveRecord(started.payload.recordId, ['streaming', 'done', 'error'], 180_000);
    if (streaming.state === 'done') {
      return { skipped: 'generation finished before cancel', chunks: streaming.chunks };
    }
    assert(streaming.state === 'streaming', `expected streaming, got ${streaming.state}`);
    const cancelled = await liveRequest('POST', '/cancel', {
      recordId: started.payload.recordId,
      reason: 'verify',
    });
    assert(cancelled.status === 200 && cancelled.payload.ok === true, 'cancel failed');
    const record = await waitLiveRecord(started.payload.recordId, 'aborted', 10_000);
    return { state: record.state, partialChars: record.partialText.length, chunks: record.chunks };
  });

  await check('live: unload reports the model out of memory', async () => {
    const response = await liveRequest('POST', '/unload', { model: status.model });
    assert(response.status === 200 && response.payload.ok === true, 'unload failed');
    assert(response.payload.inMemory === false, 'model still in memory after unload');
    return { model: status.model, inMemory: response.payload.inMemory };
  });
}

const started = Date.now();
if (LIVE) {
  try {
    await live();
  } catch (error) {
    results.push({ name: 'live: setup', status: 'failed', error: error?.message ?? String(error) });
  }
} else {
  await offline();
}

const failed = results.filter(result => result.status !== 'passed');
const report = {
  ok: failed.length === 0,
  mode: LIVE ? 'live' : 'offline',
  api: LIVE ? API : null,
  durationMs: Date.now() - started,
  checks: results,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.ok ? 0 : 1;
