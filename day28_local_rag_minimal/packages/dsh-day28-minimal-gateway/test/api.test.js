import assert from 'node:assert/strict';
import test from 'node:test';

import {
  API,
  CHUNK_ONE_TEXT,
  CHUNK_TWO_TEXT,
  FIXTURE_CONTROL,
  FIXTURE_TRAP,
  connectSse,
  createTestHost,
  invokeApi,
  waitFor,
  waitTerminal,
} from './helpers.js';
import { promises as fs } from 'node:fs';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function allText(payload) {
  return JSON.stringify(payload);
}

test('api: only loopback clients are served', async () => {
  const host = await createTestHost();
  try {
    const response = await invokeApi(host.handler, {
      url: `${API}/status`,
      remoteAddress: '10.0.0.5',
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.error, 'loopback_only');
  } finally {
    await host.cleanup();
  }
});

test('api: method, route, media type and body limits are closed', async () => {
  const host = await createTestHost();
  try {
    const wrongMethod = await invokeApi(host.handler, {
      method: 'DELETE',
      url: `${API}/status`,
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, 'GET');

    const missing = await invokeApi(host.handler, { url: `${API}/nope` });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'not_found');

    const badType = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: '{"index":"s2"}',
      headers: { 'content-type': 'text/plain' },
    });
    assert.equal(badType.status, 415);
    assert.equal(badType.json.error, 'unsupported_media_type');

    const tooLarge = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: JSON.stringify({ scenario: 'local-control', pad: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.json.error, 'body_too_large');
  } finally {
    await host.cleanup();
  }
});

test('api: config reads stored keys and rejects unknown/invalid patches', async () => {
  const host = await createTestHost();
  try {
    const initial = await invokeApi(host.handler, { url: `${API}/config` });
    assert.equal(initial.status, 200);
    assert.equal(initial.json.config.index, 's1');
    assert.equal(initial.json.config.numCtx, 8192);

    const unknown = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { topK: 3 },
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, 'config_invalid');

    const invalid = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { abstainThreshold: null },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'config_invalid');

    const saved = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.config.index, 's2');
    const after = await invokeApi(host.handler, { url: `${API}/config` });
    assert.equal(after.json.config.index, 's2');
  } finally {
    await host.cleanup();
  }
});

test('api: questions carry ids/kind only, never question text or gold', async () => {
  const host = await createTestHost();
  try {
    const response = await invokeApi(host.handler, { url: `${API}/questions` });
    assert.equal(response.status, 200);
    assert.equal(response.json.count, 15);
    assert.equal(response.json.questions.length, 15);
    assert.deepEqual(Object.keys(response.json.questions[0]).sort(), [
      'difficulty', 'expectedStatus', 'id', 'kind', 'type',
    ]);
    const control = JSON.parse(await fs.readFile(FIXTURE_CONTROL, 'utf8'));
    const trap = JSON.parse(await fs.readFile(FIXTURE_TRAP, 'utf8'));
    for (const question of [...control.questions, ...trap.questions]) {
      assert.equal(response.text.includes(question.question), false);
      assert.equal(response.text.includes(question.expected_answer ?? '__none__'), false);
    }
  } finally {
    await host.cleanup();
  }
});

test('api: scenario validation and cloud gate', async () => {
  const host = await createTestHost();
  try {
    const bad = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'nope' },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'scenario_invalid');

    const missing = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: {},
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.error, 'scenario_invalid');

    const cloud = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'cloud' },
    });
    assert.equal(cloud.status, 403);
    assert.equal(cloud.json.error, 'cloud_not_permitted');
  } finally {
    await host.cleanup();
  }
});

test('api: run snapshot is text-free and in-memory detail is the only text path', async () => {
  const host = await createTestHost();
  try {
    const started = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'local-control' },
    });
    assert.equal(started.status, 202);
    assert.equal(started.json.status, 'starting');
    assert.equal(started.json.scenario, 'local-control');
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.items.length, 10);
    assert.equal(allText(snapshot).includes(CHUNK_ONE_TEXT), false);
    assert.equal(allText(snapshot).includes(CHUNK_TWO_TEXT), false);
    assert.equal(allText(snapshot).includes('Fixture corpus хранит raw evidence'), false);
    assert.equal(allText(snapshot).includes('<question>'), false);
    assert.equal(Object.hasOwn(snapshot.items[0], 'question'), false);
    assert.equal(Object.hasOwn(snapshot.items[0], 'answer'), false);

    const detail = await invokeApi(host.handler, {
      url: `${API}/runs/${started.json.runId}/item/q01`,
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.itemId, 'q01');
    assert.equal(typeof detail.json.question, 'string');
    assert.equal(typeof detail.json.answer, 'string');
    assert.ok(Array.isArray(detail.json.quotes));
    assert.ok(detail.json.sources[0].file);
    assert.ok(detail.json.sources[0].lines);
    assert.ok(Array.isArray(detail.json.requiredFacts));

    const missingDetail = await invokeApi(host.handler, {
      url: `${API}/runs/${started.json.runId}/item/q99`,
    });
    assert.equal(missingDetail.status, 404);

    const list = await invokeApi(host.handler, { url: `${API}/runs` });
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.json.runs));
    assert.equal(list.json.runs[0].runId, started.json.runId);
    assert.equal(allText(list.json).includes(CHUNK_ONE_TEXT), false);
  } finally {
    await host.cleanup();
  }
});

test('api: variant detail ids use strategy:question and URL decoding works', async () => {
  const host = await createTestHost();
  try {
    const started = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'context-variants' },
    });
    const snapshot = await waitTerminal(host.handler, started.json.runId);
    assert.equal(snapshot.variants.baseline, 'full');
    const detail = await invokeApi(host.handler, {
      url: `${API}/runs/${started.json.runId}/item/${encodeURIComponent('topk3:q03')}`,
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.itemId, 'topk3:q03');
    assert.equal(detail.json.strategy, 'topk3');
  } finally {
    await host.cleanup();
  }
});

test('api: clear is 409 during a run and removes summaries afterwards', async () => {
  const gate = deferred();
  const host = await createTestHost({
    persistRuns: true,
    generatorOptions: { localOptions: { gate: gate.promise } },
  });
  try {
    const started = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'local-control' },
    });
    await waitFor(async () => {
      const response = await invokeApi(host.handler, { url: `${API}/runs/${started.json.runId}` });
      return response.json.status === 'running' ? true : null;
    });
    const blocked = await invokeApi(host.handler, { method: 'POST', url: `${API}/clear` });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.error, 'run_active');
    gate.resolve();
    await waitTerminal(host.handler, started.json.runId);
    const cleared = await invokeApi(host.handler, { method: 'POST', url: `${API}/clear` });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.cleared.summaries, 1);
    const missing = await invokeApi(host.handler, {
      url: `${API}/runs/${started.json.runId}`,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'run_not_found');
  } finally {
    gate.resolve();
    await host.cleanup();
  }
});

function parseSse(text) {
  const frames = [];
  for (const block of text.split('\n\n')) {
    const lines = block.split('\n').filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    const frame = { id: null, event: null, data: null, comment: null };
    for (const line of lines) {
      if (line.startsWith('id: ')) frame.id = Number(line.slice(4));
      else if (line.startsWith('event: ')) frame.event = line.slice(7);
      else if (line.startsWith('data: ')) frame.data = JSON.parse(line.slice(6));
      else if (line.startsWith(':')) frame.comment = line;
    }
    frames.push(frame);
  }
  return frames;
}

test('api: SSE exposes current questions only in item-start; other events stay text-free', async () => {
  const host = await createTestHost();
  try {
    const stream = await connectSse(host.handler);
    assert.equal(stream.response.statusCode, 200);
    assert.match(stream.response.headers['content-type'], /text\/event-stream/);
    assert.match(stream.response.headers['cache-control'], /no-cache/);

    const started = await invokeApi(host.handler, {
      method: 'POST',
      url: `${API}/runs`,
      body: { scenario: 'local-traps' },
    });
    await waitTerminal(host.handler, started.json.runId);
    await waitFor(() => (
      stream.response.text.includes('event: run-complete') ? true : null
    ));
    stream.close();
    const frames = parseSse(stream.response.text);
    const events = frames.map((frame) => frame.event);
    assert.equal(events[0], 'hello');
    assert.ok(events.includes('run-start'));
    assert.equal(events.filter((event) => event === 'item-start').length, 5);
    assert.equal(events.filter((event) => event === 'item').length, 5);
    assert.ok(events.includes('progress'));
    assert.ok(events.includes('run-complete'));
    assert.ok(frames.every((frame) => Number.isInteger(frame.id) && frame.id > 0));
    const text = stream.response.text;
    assert.equal(text.includes(CHUNK_ONE_TEXT), false);
    assert.equal(text.includes(CHUNK_TWO_TEXT), false);
    assert.equal(text.includes('<question>'), false);
    const starts = frames.filter((frame) => frame.event === 'item-start');
    assert.ok(starts.every((frame) => (
      typeof frame.data.question === 'string' && frame.data.question.length > 0
    )));
    assert.ok(frames
      .filter((frame) => frame.event !== 'item-start')
      .every((frame) => !Object.hasOwn(frame.data ?? {}, 'question')));
    const complete = frames.find((frame) => frame.event === 'run-complete');
    assert.equal(complete.data.status, 'completed');
    assert.ok(complete.data.aggregates);
    assert.ok(complete.data.gates);
  } finally {
    await host.cleanup();
  }
});
