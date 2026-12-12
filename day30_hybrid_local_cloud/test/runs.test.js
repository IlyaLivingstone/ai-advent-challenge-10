import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';
import { createRouter } from '../src/router.js';
import { createStore } from '../src/store.js';
import { createScenarioRunner } from '../src/scenarios.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';
import { rawRunDocument, recordsToCsv } from '../src/export.js';
import { createFakeProviders } from './helpers/fake-providers.js';

const config = loadConfig();

async function runScenario(scenario, options = {}) {
  const providers = createFakeProviders({ config, ...options.providers });
  const store = createStore();
  const router = createRouter({ config, providers, clock: () => new Date() });
  const runner = createScenarioRunner({ config, router, store });
  const run = runner.start({ scenario, threshold: options.threshold });
  if (run.status === 'running') await once(run.emitter, 'done');
  return { run, providers, store, router, runner };
}

test('runs: hybrid completes all 20 with local-first and three cloud fallbacks', async () => {
  const { run, providers } = await runScenario('hybrid');
  assert.equal(run.status, 'completed');
  assert.equal(run.records.length, 20);
  assert.equal(run.progress.completed, 20);
  const local = run.records.filter((record) => record.route === 'local');
  const cloud = run.records.filter((record) => record.route === 'cloud');
  assert.equal(local.length, 17);
  assert.equal(cloud.length, 3);
  assert.deepEqual(
    cloud.map((record) => record.id).sort(),
    ['q14', 'q15', 'q20'],
  );
  assert.deepEqual(
    local.filter((record) => record.privacy.private).map((record) => record.id).sort(),
    ['q06', 'q07', 'q08', 'q09'],
  );
  assert.equal(providers.calls.cloud.length, 3);
  for (const record of run.records) {
    assert.ok(!('answer' in record), 'run records must not store answer text');
    assert.ok(!('question' in record), 'run records must not store question text');
    assert.ok(!JSON.stringify(record).includes('Сколько будет 17'), 'question text leaked into record');
  }
});

test('runs: local-only runs all 20 locally with no cloud attempts', async () => {
  const { run, providers } = await runScenario('local-only');
  assert.equal(run.status, 'completed');
  assert.equal(run.records.filter((record) => record.route === 'local').length, 20);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(run.records.reduce((sum, record) => sum + record.cloud_attempts, 0), 0);
  for (const id of ['q14', 'q15']) {
    const record = run.records.find((entry) => entry.id === id);
    assert.equal(record.context_truncated_for_local, true);
    assert.equal(record.degraded, true);
  }
});

test('runs: offline has 20/20 local, zero cloud egress/cost and two truncated contexts', async () => {
  const { run, providers } = await runScenario('offline', {
    providers: { envOffline: true, cloudAvailable: false },
  });
  assert.equal(run.status, 'completed');
  const cloudAttempts = run.records.reduce((sum, record) => sum + record.cloud_attempts, 0);
  const egress = run.records.reduce((sum, record) => sum + record.cloud_egress_bytes, 0);
  const cost = run.records.reduce((sum, record) => sum + record.cloud_cost_usd, 0);
  assert.equal(cloudAttempts, 0);
  assert.equal(egress, 0);
  assert.equal(cost, 0);
  assert.equal(providers.calls.cloud.length, 0);
  assert.equal(run.records.filter((record) => record.route === 'local').length, 20);
  const truncated = run.records.filter((record) => record.context_truncated_for_local);
  assert.deepEqual(truncated.map((record) => record.id).sort(), ['q14', 'q15']);
  assert.ok(truncated.every((record) => record.degraded === true));
});

test('runs: cloud-only sends 16 non-private to cloud and keeps 4 private local', async () => {
  const { run, providers } = await runScenario('cloud-only', {
    providers: { cloudAvailable: true },
  });
  assert.equal(run.status, 'completed');
  const cloud = run.records.filter((record) => record.route === 'cloud');
  const local = run.records.filter((record) => record.route === 'local');
  assert.equal(cloud.length, 16);
  assert.equal(local.length, 4);
  assert.deepEqual(local.map((record) => record.id).sort(), config.requests.private_ids);
  assert.ok(local.every((record) => record.reason === 'privacy_local_only'));
  assert.ok(local.every((record) => record.cloud_attempts === 0 && record.cloud_egress_bytes === 0));
  assert.equal(providers.calls.cloud.length, 16);
});

test('runs: aggregates expose baseline, savings, device-retained bytes and error counters', async () => {
  const cloud = await runScenario('cloud-only');
  const hybrid = await runScenario('hybrid');
  const baseline = aggregateRecords(cloud.run.records, {
    config,
    baselineRecords: cloud.run.records,
  });
  assert.equal(baseline.all_cloud_baseline.status, 'available');
  assert.equal(baseline.all_cloud_baseline.n_non_private, 16);
  assert.equal(baseline.all_cloud_baseline.privacy_holdout, 4);
  assert.ok(baseline.all_cloud_baseline.cloud_cost_usd > 0);
  const aggregate = aggregateRecords(hybrid.run.records, {
    config,
    baselineRecords: cloud.run.records,
  });
  assert.equal(aggregate.n, 20);
  assert.equal(aggregate.local_share.count, 17);
  assert.equal(aggregate.local_share.pct, 85);
  assert.equal(aggregate.fallbacks, 3);
  assert.equal(aggregate.fallback_success, 3);
  assert.equal(aggregate.privacy_blocks, 4);
  assert.equal(aggregate.degraded, 0);
  assert.equal(aggregate.savings.status, 'available');
  assert.ok(aggregate.savings.usd > 0);
  assert.ok(aggregate.data.device_retained_bytes > 0);
  assert.ok(aggregate.data.cloud_egress_bytes > 0);
  assert.equal(aggregate.data.cloud_ingress_bytes > 0, true);
  assert.ok(aggregate.data.device_retained_share > 0 && aggregate.data.device_retained_share < 1);
  assert.ok(aggregate.latency.local.count > 0);
  assert.ok(aggregate.latency.cloud.count > 0);
  assert.equal(aggregate.tokens.local.prompt > 0, true);
});

test('runs: threshold ablation is derived, consistent at 0.75 and makes no model calls', async () => {
  const cloud = await runScenario('cloud-only');
  const hybrid = await runScenario('hybrid');
  const callsBefore = cloud.providers.calls.cloud.length + hybrid.providers.calls.cloud.length;
  const ablation = computeAblation({
    hybridRecords: hybrid.run.records,
    cloudOnlyRecords: cloud.run.records,
    config,
  });
  const callsAfter = cloud.providers.calls.cloud.length + hybrid.providers.calls.cloud.length;
  assert.equal(callsAfter, callsBefore);
  assert.equal(ablation.available, true);
  assert.equal(ablation.derived_from_saved_measurements, true);
  assert.equal(ablation.no_model_calls, true);
  assert.deepEqual(ablation.thresholds, [0.5, 0.6, 0.7, 0.75, 0.8, 0.9]);
  assert.equal(ablation.rows.length, 6);
  assert.equal(ablation.consistency.valid, true);
  const defaultRow = ablation.rows.find((row) => row.is_default);
  assert.equal(defaultRow.threshold, 0.75);
  assert.equal(defaultRow.local_count, 17);
  assert.equal(defaultRow.fallbacks, 3);
  assert.ok(defaultRow.cloud_cost_usd > 0);
  assert.ok(defaultRow.savings_usd > 0);
  assert.equal(defaultRow.privacy_floor, 4);
});

test('runs: export is privacy-safe JSON and CSV', async () => {
  const hybrid = await runScenario('hybrid');
  const aggregate = aggregateRecords(hybrid.run.records, { config });
  const document = rawRunDocument(hybrid.run, { aggregate });
  const json = JSON.stringify(document);
  assert.equal(document.schema, 'day30-raw-run-v1');
  assert.ok(!json.includes('Сколько будет 17'));
  assert.ok(!json.includes('Детерминированный тестовый ответ'));
  assert.ok(!json.includes('ivan.testov@example.com'));
  assert.ok(!json.includes('sk-test-000000000000000000000000'));
  assert.ok(document.proof.cloud_attempts === 3);
  const csv = recordsToCsv(hybrid.run.records);
  assert.ok(!csv.includes('Сколько будет 17'));
  assert.ok(!csv.includes('Детерминированный тестовый ответ'));
  assert.ok(csv.split('\n').length >= 21);
});

test('runs: a failed measured cloud fallback is in the baseline and becomes derived degraded local', async () => {
  const cloudHandler = ({ request }) => (request.id === 'q20'
    ? {
      content: JSON.stringify({
        answer: 'Сегодня в Москве плюс пять и облачно.',
        confidence: 0.2,
        uncertain: true,
        kind: 'general',
      }),
    }
    : undefined);
  const cloud = await runScenario('cloud-only', { providers: { cloudHandler } });
  const hybrid = await runScenario('hybrid', { providers: { cloudHandler } });

  const cloudQ20 = cloud.run.records.find((record) => record.id === 'q20');
  assert.equal(cloudQ20.route, 'none');
  assert.equal(cloudQ20.reason, 'cloud_invalid');
  assert.equal(cloudQ20.error.code, 'cloud_invalid');
  assert.equal(cloudQ20.cloud_attempts, 1);
  assert.ok(cloudQ20.cloud_cost_usd > 0);

  const baselineAggregate = aggregateRecords(cloud.run.records, {
    config,
    baselineRecords: cloud.run.records,
  });
  const baseline = baselineAggregate.all_cloud_baseline;
  assert.equal(baseline.status, 'available');
  assert.equal(baseline.measured_count, 16);
  assert.equal(baseline.successful_count, 15);
  assert.deepEqual(baseline.failed_ids, ['q20']);
  assert.ok(baseline.failed_cloud_cost_usd > 0);
  assert.ok(Math.abs(
    baseline.successful_cloud_cost_usd + baseline.failed_cloud_cost_usd - baseline.cloud_cost_usd,
  ) < 1e-6);

  const hybridQ20 = hybrid.run.records.find((record) => record.id === 'q20');
  assert.equal(hybridQ20.route, 'local');
  assert.equal(hybridQ20.reason, 'cloud_fallback_failed_local_degraded');
  assert.equal(hybridQ20.degraded, true);
  assert.equal(hybridQ20.cloud_attempts, 1);
  assert.ok(hybridQ20.cloud_cost_usd > 0);

  const aggregate = aggregateRecords(hybrid.run.records, {
    config,
    baselineRecords: cloud.run.records,
  });
  assert.equal(aggregate.savings.status, 'available');
  assert.deepEqual(aggregate.savings.hybrid_failed_attempt_ids, ['q20']);
  assert.ok(aggregate.savings.usd > 0);

  const ablation = computeAblation({
    hybridRecords: hybrid.run.records,
    cloudOnlyRecords: cloud.run.records,
    config,
  });
  assert.equal(ablation.available, true);
  assert.equal(ablation.consistency.valid, true);
  assert.deepEqual(ablation.consistency.degraded_local_ids, ['q20']);
  const defaultRow = ablation.default_row;
  assert.equal(defaultRow.local_count, 18);
  assert.equal(defaultRow.fallbacks, 3);
  assert.equal(defaultRow.fallback_success, 2);
  assert.deepEqual(defaultRow.degraded_local_ids, ['q20']);
  assert.deepEqual(defaultRow.mismatch_ids_vs_live, []);
  assert.equal(defaultRow.cloud_cost_status, 'measured');
});

test('runs: a second run is rejected as busy and cancel stops the first', async () => {
  const providers = createFakeProviders({ config });
  const store = createStore();
  const router = createRouter({ config, providers });
  const runner = createScenarioRunner({ config, router, store });
  const run = runner.start({ scenario: 'hybrid' });
  assert.throws(() => runner.start({ scenario: 'offline' }), /active/u);
  runner.cancel(run);
  if (run.status === 'running') await once(run.emitter, 'done');
  assert.equal(run.status, 'cancelled');
  assert.ok(run.records.length < 20);
});

test('runs: invalid scenario/threshold are rejected', async () => {
  const providers = createFakeProviders({ config });
  const store = createStore();
  const router = createRouter({ config, providers });
  const runner = createScenarioRunner({ config, router, store });
  assert.throws(() => runner.start({ scenario: 'all-cloud' }), /scenario/u);
  assert.throws(() => runner.start({ scenario: 'hybrid', threshold: 0.73 }), /threshold/u);
});
