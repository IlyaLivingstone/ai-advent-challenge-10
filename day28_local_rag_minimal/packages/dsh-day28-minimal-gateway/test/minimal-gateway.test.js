import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGatewayService } from '../src/gateway-service.js';
import { createApiHandler } from '../src/api.js';
import { createGatewayServer } from '../src/server.js';
import { buildResultsModel, EXPECTED_IMPORTED } from '../src/table-model.js';
import { renderPage } from '../src/render.js';
import { resolveStatic } from '../src/static.js';
import { AnswerPipeline } from '../src/rag/pipeline.js';
import {
  fakeIndexes,
  fakeOllama,
  createFakeGenerators,
  createFakeRetrieval,
  FIXTURE_CONTROL,
  FIXTURE_TRAP,
  tempHome,
  cleanupHome,
  waitFor,
} from './helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const REPORT = path.join(HERE, 'fixtures', 'day28-public-results.json');

async function createGateway(overrides = {}) {
  const home = overrides.home ?? await tempHome('day28-minimal-gw-');
  const retrieval = overrides.retrieval ?? createFakeRetrieval(overrides.retrievalOptions);
  const generators = overrides.generators ?? createFakeGenerators(overrides.generatorOptions);
  const pipeline = overrides.pipeline ?? new AnswerPipeline({ retrieval, generators, now: () => Date.now() });
  const gateway = createGatewayService({
    home,
    projectRoot: ROOT,
    port: 0,
    provider: 'ollama',
    model: 'qwen3.5:4b',
    retrieval,
    generators,
    pipeline,
    controlFile: FIXTURE_CONTROL,
    trapFile: FIXTURE_TRAP,
    indexDirs: { s1: '/tmp/index-s1', s2: '/tmp/index-s2' },
    modelPath: null,
    loadQuestions: overrides.loadQuestions,
    inspectIndexes: overrides.inspectIndexes ?? (async () => fakeIndexes()),
    inspectOllama: overrides.inspectOllama ?? (async () => fakeOllama()),
    allowCloud: overrides.allowCloud ?? false,
    reportPath: overrides.reportPath ?? REPORT,
    fixturePath: REPORT,
    runsDir: overrides.runsDir ?? path.join(home, 'no-runtime-runs'),
    persistRuns: overrides.persistRuns ?? false,
    now: overrides.now,
  });
  return {
    gateway,
    handler: createApiHandler(gateway),
    home,
    retrieval,
    generators,
    cleanup: () => cleanupHome(home),
  };
}

async function api(handler, { method = 'GET', url = '/day28-minimal/api/status', body, remoteAddress = '127.0.0.1' } = {}) {
  const text = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
  const { Readable } = await import('node:stream');
  const req = Readable.from(text === null ? [] : [Buffer.from(text)]);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  if (text !== null) req.headers['content-length'] = String(Buffer.byteLength(text));
  req.socket = { remoteAddress };
  const response = { statusCode: 200, headers: {}, text: '' };
  const res = {
    writeHead(status, headers) {
      response.statusCode = status;
      response.headers = { ...headers };
      return res;
    },
    write(chunk) {
      response.text += chunk?.toString?.() ?? String(chunk);
    },
    end(chunk) {
      if (chunk !== undefined) response.text += chunk.toString();
    },
  };
  await handler(req, res);
  let json = null;
  try {
    json = JSON.parse(response.text);
  } catch (_) {
    json = null;
  }
  return { status: response.statusCode, headers: response.headers, text: response.text, json };
}

async function waitTerminal(gateway, runId) {
  return waitFor(async () => {
    const run = await gateway.getRun(runId);
    return ['completed', 'failed', 'cancelled'].includes(run.status) ? run : null;
  });
}

test('gateway: status shows import, scenarios and closed cloud gate', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    assert.equal(host.gateway.importer.state.state, 'ready');
    const status = await host.gateway.status();
    assert.equal(status.ok, true);
    assert.equal(status.import.imported, true);
    assert.equal(status.import.counts.localControl, 10);
    assert.equal(status.cloud.permitted, false);
    assert.equal(status.import.counts.contextVariants, 22);
    const scenarios = await host.gateway.scenarios();
    assert.equal(scenarios.scenarios.length, 4);
    assert.equal(scenarios.scenarios.find((entry) => entry.id === 'cloud').available, false);
    const denied = await api(host.handler, {
      method: 'POST',
      url: '/day28-minimal/api/runs',
      body: { scenario: 'cloud' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error, 'cloud_not_permitted');
  } finally {
    await host.cleanup();
  }
});

test('gateway: imported results carry exact contract §7.6 values and consistency ok', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const model = await host.gateway.results({ view: 'imported' });
    assert.equal(model.consistency.ok, true, JSON.stringify(model.consistency.diffs));
    assert.equal(model.control.rows.length, 10);
    assert.equal(model.traps.rows.length, 5);
    assert.equal(model.variants.rows.length, 4);
    assert.equal(model.headline.localControl.correct, 3);
    assert.equal(model.headline.cloudControl.correct, 7);
    assert.equal(model.headline.localTraps.abstainCorrect, 1);
    assert.equal(model.headline.cloudTraps.abstainCorrect, 5);
    assert.equal(model.headline.localTraps.fabricated, 0);
    assert.equal(model.headline.retries.localControl.total, 13);
    assert.equal(model.headline.retries.localControl.items, 7);
    assert.equal(model.headline.retries.localTraps.total, 8);
    assert.equal(model.headline.retries.cloud.total, 6);
    assert.equal(model.headline.contextFit.localControl.fit, 10);
    assert.equal(model.headline.contextFit.localTraps.fit, 5);
    assert.equal(model.headline.contextFit.cloud.fit, 15);
    assert.equal(model.headline.variants.full.correct, 3);
    assert.equal(model.headline.variants.topk3.correct, 1);
    assert.equal(model.headline.variants.truncate.status, 'partial');
    assert.equal(model.headline.variants.truncate.attempted, 2);
    assert.equal(model.headline.variants.extractive.status, 'not_run');
    const topk3 = model.variants.rows.find((row) => row.strategy === 'topk3');
    assert.deepEqual(topk3.lostVsFull.ids, ['q03', 'q08', 'q09']);
    assert.deepEqual(topk3.gainedVsFull.ids, ['q10']);
    assert.equal(topk3.byId.length, 10);
    assert.equal(model.provenance.kind, 'imported-fixture');
    assert.equal(model.imported, true);
    const q01 = model.control.rows[0];
    assert.equal(q01.local.status, 'abstain');
    assert.equal(q01.local.manual.verdict, 'wrong_abstain');
    assert.equal(q01.cloud.status, 'answered');
    assert.equal(q01.comparison.classification, 'cloudNeeded');
    const q05 = model.control.rows.find((row) => row.id === 'q05');
    assert.equal(q05.comparison.classification, 'bothError');
    const tr04 = model.traps.rows.find((row) => row.id === 'tr04');
    assert.equal(tr04.comparison.classification, 'localEnough');
  } finally {
    await host.cleanup();
  }
});

test('gateway: /results exposes the additive compact answers/sidePanel model', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const response = await api(host.handler, {
      url: '/day28-minimal/api/results?view=imported',
    });
    assert.equal(response.status, 200);
    const payload = response.json;
    assert.equal(payload.schemaVersion, 2);
    assert.equal(payload.answers.version, 1);
    assert.deepEqual(payload.answers.budget, { promptTokens: 6144, numCtx: 8192, maxTokens: 2048 });
    assert.deepEqual(
      payload.answers.rows.map((row) => row.id),
      ['local-control', 'cloud-control', 'local-traps', 'cloud-traps'],
    );
    assert.equal(payload.answers.rows[0].correct.value, 3);
    assert.equal(payload.answers.rows[1].correct.value, 7);
    assert.deepEqual(payload.answers.rows[2].abstain, { correct: 1, planned: 5, fabricated: 0 });
    assert.deepEqual(payload.answers.rows[3].abstain, { correct: 5, planned: 5, fabricated: 0 });
    assert.deepEqual(
      payload.answers.conclusion.localEnough,
      ['q03', 'q08', 'q09', 'tr04'],
    );
    assert.deepEqual(payload.answers.conclusion.retries, { localControl: 13, localTraps: 8, cloud: 6 });
    assert.deepEqual(payload.answers.variants[1].lostVsFull.ids, ['q03', 'q08', 'q09']);
    assert.deepEqual(payload.answers.variants[1].gainedVsFull.ids, ['q10']);
    assert.deepEqual(payload.sidePanel.scenarios, payload.answers.rows);
    assert.deepEqual(payload.sidePanel.conclusion, payload.answers.conclusion);
    assert.equal(payload.sidePanel.summary.correct.local.value, 3);
    assert.equal(payload.sidePanel.summary.correct.cloud.value, 7);
    assert.equal(payload.sidePanel.provenance.importId, payload.provenance.importId);
  } finally {
    await host.cleanup();
  }
});

test('gateway: live run fills control rows and leaves cloud n/a, then clear preserves import', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const started = await host.gateway.startRun({ scenario: 'local-control' });
    assert.equal(started.ok, true);
    const run = await waitTerminal(host.gateway, started.runId);
    assert.equal(run.status, 'completed');
    assert.equal(run.items.length, 10);
    const live = await host.gateway.results({ view: 'live' });
    assert.equal(live.imported, false);
    assert.equal(live.control.rows.length, 10);
    assert.equal(live.control.rows[0].local.present, true);
    assert.equal(live.control.rows[0].cloud.present, false);
    assert.equal(live.control.rows[0].cloud.missingReason, 'cloud_not_run');
    assert.equal(live.control.rows[0].provenance, 'live');
    assert.equal(live.traps.rows[0].local.present, false);
    assert.equal(live.traps.rows[0].local.missingReason, 'local_not_run');
    const auto = await host.gateway.results({ view: 'auto' });
    assert.equal(auto.view, 'live');
    const cleared = await host.gateway.clear({ all: false });
    assert.equal(cleared.imported, 'preserved');
    assert.equal(host.gateway.importer.state.imported, true);
    const afterClear = await host.gateway.results({ view: 'auto' });
    assert.equal(afterClear.view, 'imported');
    const all = await host.gateway.clear({ all: true });
    assert.equal(all.imported, 'cleared');
    assert.equal(host.gateway.importer.state.imported, false);
    const empty = await host.gateway.results({ view: 'auto' });
    assert.equal(empty.empty, true);
    const reimported = await host.gateway.importNow({ force: true });
    assert.equal(reimported.import.imported, true);
  } finally {
    await host.cleanup();
  }
});

test('gateway: run cancel keeps partial summary and manual review reaches the table', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const gated = await createGateway({ generatorOptions: { localOptions: { gate } } });
  try {
    await gated.gateway.initialize();
    const started = await gated.gateway.startRun({ scenario: 'local-control' });
    await waitFor(async () => {
      const run = await gated.gateway.getRun(started.runId);
      return run.status === 'running' ? true : null;
    });
    const cancelled = await gated.gateway.cancelRun(started.runId);
    assert.ok(['running', 'cancelling'].includes(cancelled.status));
    release();
    const run = await waitTerminal(gated.gateway, started.runId);
    assert.equal(run.status, 'cancelled');
    assert.equal(run.progress.phase, 'cancelled');
  } finally {
    release();
    await gated.cleanup();
  }

  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const started = await host.gateway.startRun({ scenario: 'local-traps' });
    const run = await waitTerminal(host.gateway, started.runId);
    assert.equal(run.status, 'completed');
    const itemId = run.items[0].itemId;
    const review = await host.gateway.manualReview({
      runId: started.runId,
      itemId,
      verdict: 'abstain_correct',
      score: 1,
    });
    assert.equal(review.ok, true);
    const live = await host.gateway.results({ view: 'live' });
    const row = live.traps.rows.find((entry) => entry.id === itemId);
    assert.equal(row.local.manual.verdict, 'abstain_correct');
    const stored = JSON.parse(await fs.readFile(path.join(host.home, 'day28-minimal-rag', 'manual-review.json'), 'utf8'));
    assert.equal(stored.reviews[started.runId][itemId].verdict, 'abstain_correct');
  } finally {
    await host.cleanup();
  }
});


test('gateway: run and smoke are mutually exclusive', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const host = await createGateway({ generatorOptions: { localOptions: { gate } } });
  try {
    await host.gateway.initialize();
    const smoke = await host.gateway.startSmoke({ questionId: 'q03' });
    assert.equal(smoke.status, 'running');
    await assert.rejects(
      () => host.gateway.startRun({ scenario: 'local-control' }),
      (error) => error.status === 409 && error.code === 'smoke_active',
    );
    release();
    await waitFor(async () => {
      const result = await host.gateway.getSmoke(smoke.smokeId);
      return result.status === 'running' ? null : result;
    });
    const run = await host.gateway.startRun({ scenario: 'local-control' });
    assert.equal(run.status, 'starting');
    await assert.rejects(
      () => host.gateway.startSmoke({ questionId: 'q03' }),
      (error) => error.status === 409 && error.code === 'run_active',
    );
    await host.gateway.cancelRun(run.runId);
    await waitTerminal(host.gateway, run.runId);
  } finally {
    release();
    await host.cleanup();
  }
});

test('gateway: short smoke uses the pipeline, exposes public item and in-memory detail', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const started = await host.gateway.startSmoke({ questionId: 'q03' });
    assert.equal(started.ok, true);
    assert.equal(started.questionId, 'q03');
    assert.equal(started.status, 'running');
    const publicResult = await waitFor(async () => {
      const result = await host.gateway.getSmoke(started.smokeId);
      return result.status === 'running' ? null : result;
    });
    assert.equal(publicResult.status, 'completed');
    assert.equal(publicResult.item.status, 'answered');
    assert.equal(publicResult.item.promptTokens > 0, true);
    assert.equal(JSON.stringify(publicResult).includes('Fixture corpus хранит'), false);
    const detail = await host.gateway.getSmokeDetail(started.smokeId);
    assert.equal(typeof detail.question, 'string');
    assert.equal(typeof detail.answer, 'string');
    assert.ok(Array.isArray(detail.quotes));
    assert.ok(Array.isArray(detail.sources));
    const resultsBefore = await host.gateway.results({ view: 'auto' });
    assert.equal(resultsBefore.view, 'imported');
  } finally {
    await host.cleanup();
  }
});

test('render: server HTML has the compact answer tables and computed conclusion', async () => {
  const host = await createGateway();
  try {
    await host.gateway.initialize();
    const model = await host.gateway.results({ view: 'imported' });
    const html = renderPage(model);
    assert.match(html, /id="summary-table"/);
    assert.match(html, /id="variants-table"/);
    assert.match(html, /id="conclusion" data-computed="true"/);
    assert.equal((html.match(/<tr data-row="/g) ?? []).length, 4);
    assert.equal((html.match(/<tr data-strategy=/g) ?? []).length, 4);
    assert.match(html, /data-col="contextFit"/);
    assert.match(html, /data-col="abstain"/);
    assert.match(html, /data-col="lostVsFull"/);
    assert.match(html, /data-rendered="server"/);
    assert.match(html, /3\/10/);
    assert.match(html, /7\/10/);
    assert.match(html, /q03, q08, q09/);
    assert.match(html, /q10/);
    assert.match(html, /id="applicability-table"/);
    assert.match(html, /data-applicability="local"/);
    assert.match(html, /data-applicability="cloud"/);
    assert.match(html, /data-conclusion="measurement"/);
    assert.doesNotMatch(html, /id="control-table"/);
    assert.doesNotMatch(html, /id="trap-table"/);
  } finally {
    await host.cleanup();
  }
});

test('server: serves /, /health, /results and rejects non-JSON agent body', async () => {
  const host = await createGateway();
  const server = createGatewayServer({
    gateway: host.gateway,
    apiHandler: host.handler,
    agentLane: null,
  });
  await host.gateway.initialize();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    const html = await root.text();
    assert.match(html, /<dialog id="results-dialog"/);
    assert.match(html, /id="summary-table"/);
    assert.match(html, /id="conclusion"/);
    assert.match(html, /3\/10/);
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.port, 0);
    assert.equal(healthJson.import.imported, true);
    assert.equal(JSON.stringify(healthJson).includes('Fixture corpus'), false);
    const results = await fetch(`http://127.0.0.1:${port}/day28-minimal/api/results?view=imported`);
    const model = await results.json();
    assert.equal(model.consistency.ok, true);
    assert.equal(model.control.rows[0].id, 'q01');
    const wrongType = await fetch(`http://127.0.0.1:${port}/agent/chat`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    assert.equal(wrongType.status, 415);
    const notFound = await fetch(`http://127.0.0.1:${port}/nope`);
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await host.cleanup();
  }
});


test('server: every mandatory /ui asset is served with MIME and no /ui/ui prefix', async () => {
  const host = await createGateway();
  const server = createGatewayServer({
    gateway: host.gateway,
    apiHandler: host.handler,
    agentLane: null,
  });
  await host.gateway.initialize();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const assets = [
      { path: '/ui/app.js', type: /^text\/javascript/, marker: "from './table-render.js'" },
      { path: '/ui/styles.css', type: /^text\/css/, marker: ':root' },
      { path: '/ui/table-render.js', type: /^text\/javascript/, marker: 'export function renderResults' },
    ];
    for (const asset of assets) {
      const response = await fetch(`${base}${asset.path}`);
      assert.equal(response.status, 200, `${asset.path} must be 200, not 404`);
      assert.match(response.headers.get('content-type') ?? '', asset.type, `${asset.path} content-type`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.text();
      assert.ok(body.length > 100, `${asset.path} body is non-empty`);
      assert.ok(body.includes(asset.marker), `${asset.path} body marker`);
      assert.equal(body.includes('/ui/ui/'), false, `${asset.path} must not reference /ui/ui`);
    }

    const head = await fetch(`${base}/ui/app.js`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.match(head.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.equal((await head.text()).length, 0);

    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    const html = await root.text();
    assert.match(html, /<link rel="stylesheet" href="\/ui\/styles\.css">/);
    assert.match(html, /<script type="module" src="\/ui\/app\.js"><\/script>/);
    assert.equal(html.includes('/ui/ui/'), false);
    assert.match(html, /id="summary-table"/);
    assert.match(html, /id="variants-table"/);
    assert.match(html, /id="conclusion"/);

    const doublePrefix = await fetch(`${base}/ui/ui/app.js`);
    assert.equal(doublePrefix.status, 404, '/ui/ui/app.js must not resolve');

    assert.equal(resolveStatic('/../package.json'), null);
    assert.equal(resolveStatic('/ui/../package.json'), null);
    assert.equal(resolveStatic('/..%2fpackage.json'), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await host.cleanup();
  }
});

test('table model: missing side is n/a (null), not zero', async () => {
  const model = buildResultsModel({
    view: 'live',
    live: { hasLive: true, runs: { localControl: { runId: 'x', scenario: 'local-control', status: 'completed', items: [] } }, active: null },
  });
  const row = model.control.rows[0];
  assert.deepEqual(row.cloud, { present: false, missingReason: 'cloud_not_run' });
  assert.equal(model.headline.cloudControl.correct, null);
  assert.equal(model.headline.cloudControl.present, false);
  assert.equal(model.empty, false);
  assert.equal(EXPECTED_IMPORTED.controlRows, 10);
});

test('gateway: free-form RAG chat returns a cited answer and rejects empty text', async () => {
  const host = await createGateway();
  try {
    const ok = await api(host.handler, {
      method: 'POST',
      url: '/day28-minimal/api/rag/ask',
      body: { text: 'Какой размер окна у S2?' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.status, 'answered');
    assert.ok(ok.json.sources.length > 0);
    assert.ok(ok.json.quotes.length > 0);
    assert.equal(ok.json.provenance, 'live');

    const empty = await api(host.handler, {
      method: 'POST',
      url: '/day28-minimal/api/rag/ask',
      body: { text: '   ' },
    });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, 'question_empty');
  } finally {
    await host.cleanup();
  }
});

test('gateway: RAG chat SSE ends with a final cited answer', async () => {
  const host = await createGateway();
  try {
    const res = await api(host.handler, {
      method: 'POST',
      url: '/day28-minimal/api/rag/ask/stream',
      body: { text: 'Какой размер окна у S2?' },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/event-stream/);
    assert.match(res.text, /event: hello/);
    assert.match(res.text, /event: final/);
    const finalLine = res.text.split('\n').find((line, index, all) => (
      line.startsWith('data:') && all[index - 1] === 'event: final'
    ));
    assert.ok(finalLine, 'final event data');
    const final = JSON.parse(finalLine.slice(5).trim());
    assert.equal(final.status, 'answered');
    assert.ok(final.sources.length > 0);
  } finally {
    await host.cleanup();
  }
});
