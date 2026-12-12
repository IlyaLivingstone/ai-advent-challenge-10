import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createGateway } from '../src/server.js';
import { createFakeProviders } from './helpers/fake-providers.js';

const config = loadConfig();
const quietLogger = { error() {} };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startGateway(providerOptions = {}) {
  const providers = createFakeProviders({ config, ...providerOptions });
  const gateway = createGateway({ config, providers, logger: quietLogger });
  const info = await gateway.start({ port: 0, host: '127.0.0.1' });
  return { gateway, providers, base: info.url };
}

async function waitForRun(base, runId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const response = await fetch(`${base}/api/runs/${runId}`);
    const data = await response.json();
    if (data.run.status !== 'running') return data.run;
    await sleep(5);
  }
  throw new Error('run did not finish');
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  return { response, data };
}

function parseSse(text) {
  const events = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim() || block.trim().startsWith(':')) continue;
    let event = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) continue;
    try {
      events.push({ event, data: JSON.parse(dataLines.join('\n')) });
    } catch {
      events.push({ event, data: null });
    }
  }
  return events;
}

test('server: health, status and requests expose no secrets or request text', async () => {
  const { gateway, base } = await startGateway();
  try {
    const health = await getJson(`${base}/health`);
    assert.equal(health.response.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.offline, false);
    assert.equal(health.data.contract_amendment, 'v1.1');
    assert.equal(health.data.local.reachable, true);
    assert.equal(health.data.local.model, 'qwen3.5:4b');
    assert.equal(health.data.cloud.available, true);
    assert.ok(!JSON.stringify(health.data).includes('required_terms'));

    const status = await getJson(`${base}/api/status`);
    assert.equal(status.response.status, 200);
    assert.equal(status.data.modes.length, 4);
    assert.deepEqual(status.data.modes, ['local-only', 'cloud-only', 'hybrid', 'offline']);
    assert.equal(status.data.threshold, 0.75);
    assert.deepEqual(status.data.ablation_thresholds, [0.5, 0.6, 0.7, 0.75, 0.8, 0.9]);
    assert.equal(status.data.counts.total, 20);
    assert.equal(status.data.privacy_detector.enabled, true);
    assert.equal(status.data.active_run, null);
    const serialized = JSON.stringify(status.data);
    assert.ok(!serialized.includes('required_terms'));
    assert.ok(!serialized.includes('expected_hybrid_route'));

    const requests = await getJson(`${base}/api/requests`);
    assert.equal(requests.data.requests.length, 20);
    for (const entry of requests.data.requests) {
      assert.deepEqual(Object.keys(entry).sort(), ['category', 'id', 'label']);
    }
    const requestsSerialized = JSON.stringify(requests.data);
    assert.ok(!requestsSerialized.includes(config.requestsById.get('q01').question));
    assert.ok(!requestsSerialized.includes('391'));
    assert.ok(!requestsSerialized.includes('DEEPSEEK_API_KEY'));
  } finally {
    await gateway.close();
  }
});

test('server: static UI has required controls and a strict CSP', async () => {
  const { gateway, base } = await startGateway();
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/u);
    const html = await page.text();
    for (const marker of [
      'chat-form',
      'mode-select',
      'private-toggle',
      'send-button',
      'stop-button',
      'run-local-only',
      'run-cloud-only',
      'run-hybrid',
      'run-offline',
      'run-cancel',
      'ablation-table',
      'results-table',
      'aggregates-empty',
      'results-empty',
      'export-json',
      'export-csv',
      'honesty-banner',
    ]) {
      assert.ok(html.includes(marker), `missing UI marker ${marker}`);
    }
    const appJs = await fetch(`${base}/app.js`);
    const source = await appJs.text();
    assert.ok(!source.includes('DEEPSEEK_API_KEY'));
    assert.ok(!source.includes('sk-test'));
    assert.ok(!source.includes('required_terms'));
    const missing = await fetch(`${base}/nope.js`);
    assert.equal(missing.status, 404);
  } finally {
    await gateway.close();
  }
});

test('server: POST /api/chat routes a normal message and returns the envelope', async () => {
  const { gateway, providers, base } = await startGateway();
  try {
    const q = config.requestsById.get('q01');
    const { response, data } = await getJson(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'local-only', text: q.question, private: false, history: [] }),
    });
    assert.equal(response.status, 200);
    assert.equal(data.route, 'local');
    assert.equal(data.reason, 'mode_local_only');
    assert.ok(typeof data.answer === 'string' && data.answer.length > 0);
    assert.equal(data.degraded, false);
    assert.equal(data.attempts.length, 1);
    assert.ok(data.metrics.device_retained_bytes > 0);
    assert.equal(data.metrics.cloud_egress_bytes, 0);
    assert.equal(providers.calls.cloud.length, 0);
    assert.ok(!JSON.stringify(data).includes('required_terms'));
  } finally {
    await gateway.close();
  }
});

test('server: invalid chat requests are 400 and busy run blocks chat with 409', async () => {
  const { gateway, base } = await startGateway({
    localHandler: async () => {
      await sleep(3);
      return undefined;
    },
  });
  try {
    const empty = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'hybrid', text: '   ' }),
    });
    assert.equal(empty.status, 400);
    const badMode = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto', text: 'hi' }),
    });
    assert.equal(badMode.status, 400);
    const badJson = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{broken',
    });
    assert.equal(badJson.status, 400);

    const runResponse = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'offline' }),
    });
    assert.equal(runResponse.status, 202);
    const runData = await runResponse.json();
    const busy = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'local-only', text: 'hello' }),
    });
    assert.equal(busy.status, 409);
    const busyBody = await busy.json();
    assert.equal(busyBody.error, 'busy');
    const secondRun = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'hybrid' }),
    });
    assert.equal(secondRun.status, 409);
    await waitForRun(base, runData.run.id);
  } finally {
    await gateway.close();
  }
});

test('server: concurrent chats are serialized with 409 busy', async () => {
  const { gateway, base } = await startGateway({
    localHandler: async () => {
      await sleep(30);
      return undefined;
    },
  });
  try {
    const first = fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'local-only', text: 'первый запрос' }),
    });
    await sleep(8);
    const second = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'local-only', text: 'второй запрос' }),
    });
    assert.equal(second.status, 409);
    assert.equal((await second.json()).error, 'busy');
    const firstResponse = await first;
    assert.equal(firstResponse.status, 200);
  } finally {
    await gateway.close();
  }
});

test('server: POST /api/chat/stream emits routing, validation and final events', async () => {
  const { gateway, base } = await startGateway();
  try {
    const q = config.requestsById.get('q01');
    const response = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'hybrid', text: q.question }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const events = parseSse(text);
    const names = events.map((event) => event.event);
    for (const expected of ['routing', 'local-start', 'local-validation', 'delta', 'final']) {
      assert.ok(names.includes(expected), `missing SSE event ${expected}: ${names.join(',')}`);
    }
    const final = events.find((event) => event.event === 'final');
    assert.ok(typeof final.data.answer === 'string' && final.data.answer.length > 0);
    assert.equal(final.data.route, 'local');
  } finally {
    await gateway.close();
  }
});

test('server: full run lifecycle, SSE progress, results, export and ablation', async () => {
  const { gateway, base } = await startGateway({
    localHandler: async () => {
      await sleep(5);
      return undefined;
    },
  });
  try {
    const cloudRunResponse = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'cloud-only' }),
    });
    const cloudRun = (await cloudRunResponse.json()).run;
    await waitForRun(base, cloudRun.id);

    const hybridResponse = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'hybrid' }),
    });
    const hybridRun = (await hybridResponse.json()).run;

    const eventsResponse = await fetch(`${base}/api/runs/${hybridRun.id}/events`);
    assert.equal(eventsResponse.status, 200);
    const eventsText = await eventsResponse.text();
    const events = parseSse(eventsText);
    assert.ok(events.some((event) => event.event === 'snapshot'));
    assert.ok(events.some((event) => event.event === 'progress'));
    assert.ok(events.some((event) => event.event === 'done'));

    const finished = await waitForRun(base, hybridRun.id);
    assert.equal(finished.status, 'completed');

    const results = await getJson(`${base}/api/runs/${hybridRun.id}/results`);
    assert.equal(results.data.records.length, 20);
    assert.equal(results.data.aggregate.local_share.count, 17);
    assert.equal(results.data.baseline.status, 'available');
    assert.equal(results.data.savings.status, 'available');
    assert.ok(!JSON.stringify(results.data).includes('Сколько будет 17'));

    const ablation = await getJson(`${base}/api/runs/${hybridRun.id}/ablation`);
    assert.equal(ablation.data.available, true);
    assert.equal(ablation.data.rows.length, 6);
    assert.equal(ablation.data.consistency.valid, true);

    const exported = await getJson(`${base}/api/runs/${hybridRun.id}/export?format=json`);
    assert.equal(exported.data.schema, 'day30-raw-run-v1');
    assert.equal(exported.data.proof.cloud_attempts, 3);
    assert.ok(!JSON.stringify(exported.data).includes('Детерминированный тестовый ответ'));

    const csv = await fetch(`${base}/api/runs/${hybridRun.id}/export?format=csv`);
    const csvText = await csv.text();
    assert.match(csvText.split('\n')[0], /^id,category,mode,route/u);
    assert.ok(!csvText.includes('Сколько будет 17'));

    const latest = await getJson(`${base}/api/results/latest`);
    assert.equal(latest.data.run.id, hybridRun.id);
  } finally {
    await gateway.close();
  }
});

test('server: empty latest results are 404 with an honest empty state', async () => {
  const { gateway, base } = await startGateway();
  try {
    const latest = await fetch(`${base}/api/results/latest`);
    assert.equal(latest.status, 404);
    const data = await latest.json();
    assert.equal(data.error, 'no_completed_runs');
  } finally {
    await gateway.close();
  }
});

test('server: offline gateway disables cloud, health does not probe it and cloud-only returns 503', async () => {
  const { gateway, providers, base } = await startGateway({
    envOffline: true,
    cloudAvailable: false,
  });
  try {
    const health = await getJson(`${base}/health`);
    assert.equal(health.data.offline, true);
    assert.equal(health.data.cloud.available, false);
    assert.equal(health.data.cloud.reason, 'offline_env');
    const status = await getJson(`${base}/api/status`);
    assert.equal(status.data.offline, true);
    const cloudOnly = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'cloud-only', text: 'Сколько будет 2+2?' }),
    });
    assert.equal(cloudOnly.status, 503);
    const body = await cloudOnly.json();
    assert.equal(body.reason, 'cloud_unavailable');
    assert.equal(body.error.code, 'cloud_unavailable');
    assert.equal(body.route, 'none');
    assert.equal(providers.calls.cloud.length, 0);
  } finally {
    await gateway.close();
  }
});

test('server: cancel stops a running scenario after the current call', async () => {
  const { gateway, base } = await startGateway({
    localHandler: async () => {
      await sleep(5);
      return undefined;
    },
  });
  try {
    const response = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'offline' }),
    });
    const run = (await response.json()).run;
    const cancel = await fetch(`${base}/api/runs/${run.id}/cancel`, { method: 'POST' });
    assert.equal(cancel.status, 200);
    const finished = await waitForRun(base, run.id);
    assert.equal(finished.status, 'cancelled');
    assert.ok(finished.progress.completed < 20);
    const results = await getJson(`${base}/api/runs/${run.id}/results`);
    assert.equal(results.data.complete, false);
    assert.ok(results.data.records.length > 0);
  } finally {
    await gateway.close();
  }
});
