import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';

const config = loadConfig();
const rawDir = path.join(APP_ROOT, 'reports/raw');

function readRaw(name) {
  return JSON.parse(fs.readFileSync(path.join(rawDir, `${name}.json`), 'utf8'));
}

function closeTo(actual, expected, epsilon = 1e-6) {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
}

test('live raw: q20 is a measured failed cloud attempt, not a successful cloud answer', () => {
  const cloud = readRaw('cloud-only');
  const hybrid = readRaw('hybrid');
  const cloudQ20 = cloud.records.find((record) => record.id === 'q20');
  assert.equal(cloudQ20.route, 'none');
  assert.equal(cloudQ20.reason, 'cloud_invalid');
  assert.equal(cloudQ20.degraded, false);
  assert.equal(cloudQ20.cloud_attempts, 1);
  assert.equal(cloudQ20.error.code, 'cloud_invalid');
  assert.equal(cloudQ20.attempts[0].validation.failure.code, 'cloud_invalid_uncertain');
  closeTo(cloudQ20.cloud_cost_usd, 0.0001941);
  // The raw record is not rewritten to mark q20 as a success.
  assert.notEqual(cloudQ20.route, 'cloud');

  const hybridQ20 = hybrid.records.find((record) => record.id === 'q20');
  assert.equal(hybridQ20.route, 'local');
  assert.equal(hybridQ20.reason, 'cloud_fallback_failed_local_degraded');
  assert.equal(hybridQ20.degraded, true);
  assert.equal(hybridQ20.cloud_attempts, 1);
  assert.equal(hybridQ20.validator.failure.code, 'local_invalid_uncertain');
  closeTo(hybridQ20.cloud_cost_usd, 0.0001785);
});

test('live raw: baseline uses all 16 measured attempts with explicit success/failure ids', () => {
  const cloud = readRaw('cloud-only');
  const aggregate = aggregateRecords(cloud.records, {
    config,
    baselineRecords: cloud.records,
  });
  const baseline = aggregate.all_cloud_baseline;
  assert.equal(baseline.status, 'available');
  assert.equal(baseline.measured_count, 16);
  assert.equal(baseline.n_non_private, 16);
  assert.equal(baseline.privacy_holdout, 4);
  assert.equal(baseline.successful_count, 15);
  assert.equal(baseline.failed_count, 1);
  assert.deepEqual(baseline.failed_ids, ['q20']);
  assert.equal(baseline.successful_ids.includes('q20'), false);
  assert.equal(baseline.measured_ids.length, 16);
  assert.equal(
    [...baseline.successful_ids, ...baseline.failed_ids].sort().join(','),
    [...baseline.measured_ids].sort().join(','),
  );
  closeTo(baseline.cloud_cost_usd, 0.015157);
  closeTo(baseline.successful_cloud_cost_usd, 0.014963);
  closeTo(baseline.failed_cloud_cost_usd, 0.000194);
  closeTo(
    baseline.successful_cloud_cost_usd + baseline.failed_cloud_cost_usd,
    baseline.cloud_cost_usd,
  );
  // The failed attempt is measured, so there are no missing ids.
  assert.deepEqual(baseline.missing_ids, []);
  assert.deepEqual(baseline.degraded_ids, []);
});

test('live raw: hybrid savings use the same 16 measured attempts including failed q20', () => {
  const cloud = readRaw('cloud-only');
  const hybrid = readRaw('hybrid');
  const aggregate = aggregateRecords(hybrid.records, {
    config,
    baselineRecords: cloud.records,
  });
  assert.equal(aggregate.local_share.count, 15);
  assert.equal(aggregate.fallbacks, 6);
  assert.equal(aggregate.fallback_success, 5);
  assert.equal(aggregate.degraded, 2);
  const savings = aggregate.savings;
  assert.equal(savings.status, 'available');
  assert.equal(savings.n, 16);
  closeTo(savings.baseline_cloud_cost_usd, 0.015157);
  closeTo(savings.hybrid_cloud_cost_usd, 0.009761);
  assert.deepEqual(savings.hybrid_failed_attempt_ids, ['q20']);
  assert.deepEqual(savings.hybrid_degraded_ids, ['q20']);
  assert.deepEqual(savings.baseline_failed_ids, ['q20']);
  closeTo(savings.usd, 0.005396);
  closeTo(savings.pct, 35.6);
});

test('live raw: derived ablation models q20 as live degraded local and is consistent at 0.75', () => {
  const cloud = readRaw('cloud-only');
  const hybrid = readRaw('hybrid');
  const ablation = computeAblation({
    hybridRecords: hybrid.records,
    cloudOnlyRecords: cloud.records,
    config,
  });
  assert.equal(ablation.available, true);
  assert.equal(ablation.derived_from_saved_measurements, true);
  assert.equal(ablation.no_model_calls, true);
  assert.equal(ablation.consistency.valid, true);
  assert.deepEqual(ablation.consistency.mismatched_ids, []);
  assert.deepEqual(ablation.consistency.degraded_local_ids, ['q20']);
  assert.deepEqual(ablation.failed_cloud_attempt_ids, ['q20']);

  const defaultRow = ablation.default_row;
  assert.equal(defaultRow.threshold, 0.75);
  assert.equal(defaultRow.local_count, 15);
  assert.equal(defaultRow.local_eligible_count, 14);
  assert.equal(defaultRow.local_share_pct, 75);
  assert.equal(defaultRow.fallbacks, 6);
  assert.equal(defaultRow.fallback_success, 5);
  assert.deepEqual(defaultRow.failed_fallback_ids, ['q20']);
  assert.deepEqual(defaultRow.degraded_local_ids, ['q20']);
  assert.equal(defaultRow.degraded_local_count, 1);
  assert.deepEqual(defaultRow.mismatch_ids_vs_live, []);
  assert.equal(defaultRow.matches_live, true);
  closeTo(defaultRow.cloud_cost_usd, 0.009745);
  closeTo(defaultRow.savings_usd, 0.005412);
  closeTo(defaultRow.savings_pct, 35.71);

  const row90 = ablation.rows.find((row) => row.threshold === 0.9);
  assert.deepEqual(
    [...row90.mismatch_ids_vs_live].sort(),
    ['q01', 'q02', 'q05', 'q12', 'q18'],
  );
  assert.equal(row90.local_count, 10);
  assert.deepEqual(row90.degraded_local_ids, ['q20']);
  assert.equal(row90.matches_live, false);
});

test('live raw: local-only and offline reuse the measured 16-attempt baseline, savings stay n/a', () => {
  const cloud = readRaw('cloud-only');
  for (const name of ['local-only', 'offline']) {
    const document = readRaw(name);
    const aggregate = aggregateRecords(document.records, {
      config,
      baselineRecords: cloud.records,
    });
    assert.equal(aggregate.all_cloud_baseline.status, 'available', name);
    closeTo(aggregate.all_cloud_baseline.cloud_cost_usd, 0.015157);
    assert.equal(aggregate.savings.status, 'n/a', name);
    assert.equal(aggregate.savings.reason, 'not_hybrid', name);
  }
  const offline = readRaw('offline');
  assert.equal(
    offline.records.reduce((sum, record) => sum + record.cloud_attempts, 0),
    0,
  );
  assert.equal(
    offline.records.reduce((sum, record) => sum + record.cloud_egress_bytes, 0),
    0,
  );
});
