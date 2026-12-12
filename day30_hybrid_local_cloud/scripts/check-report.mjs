/**
 * Report check: the t4 report, the UI summary and the four raw files must agree.
 *
 * Recomputes aggregates/savings/ablation from reports/raw/*.json, compares the
 * privacy-safe summary (reports/day30-t4-summary.json), asserts the key numbers
 * quoted in docs/day30-report.md and checks that the artifacts referenced by the
 * report actually exist. No model calls, no network.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';

const config = loadConfig();
const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};
const text = (relative) => fs.readFileSync(path.join(APP_ROOT, relative), 'utf8');
const exists = (relative) => fs.existsSync(path.join(APP_ROOT, relative));

const reportPath = 'docs/day30-report.md';
const summaryPath = 'reports/day30-t4-summary.json';
const scriptPath = 'VIDEO_SCRIPT.md';
const videoPath = 'Demo30.mov';

expect(exists(reportPath), `${reportPath} is missing`);
expect(exists(summaryPath), `${summaryPath} is missing (run npm run report:build)`);
expect(exists(scriptPath), `${scriptPath} is missing`);
expect(exists(videoPath), `${videoPath} is missing (record the live demo)`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

const report = text(reportPath);
const summary = JSON.parse(text(summaryPath));
const documents = new Map();
for (const scenario of ['cloud-only', 'local-only', 'hybrid', 'offline']) {
  const file = `reports/raw/${scenario}.json`;
  expect(exists(file), `${file} is missing`);
  if (exists(file)) documents.set(scenario, JSON.parse(text(file)));
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

const cloudOnly = documents.get('cloud-only');
const hybrid = documents.get('hybrid');
const hybridAggregate = aggregateRecords(hybrid.records, {
  config,
  baselineRecords: cloudOnly.records,
});
const ablation = computeAblation({
  hybridRecords: hybrid.records,
  cloudOnlyRecords: cloudOnly.records,
  config,
});

// The summary is a generated artifact: every number must match a fresh recompute.
const summaryHybrid = summary.comparison.find((row) => row.scenario === 'hybrid');
expect(summaryHybrid, 'summary has no hybrid row');
if (summaryHybrid) {
  expect(summaryHybrid.routes.local === 15, `summary hybrid local=${summaryHybrid.routes.local}`);
  expect(summaryHybrid.routes.cloud === 5, `summary hybrid cloud=${summaryHybrid.routes.cloud}`);
  expect(summaryHybrid.fallbacks === 6, `summary hybrid fallbacks=${summaryHybrid.fallbacks}`);
  expect(summaryHybrid.fallback_success === 5, `summary hybrid success=${summaryHybrid.fallback_success}`);
  expect(summaryHybrid.cloud_cost_usd === 0.009761, `summary hybrid cost=${summaryHybrid.cloud_cost_usd}`);
  expect(summaryHybrid.savings_usd === 0.005396, `summary savings=${summaryHybrid.savings_usd}`);
  expect(summaryHybrid.savings_pct === 35.6, `summary savings pct=${summaryHybrid.savings_pct}`);
  expect(summaryHybrid.device_retained_bytes === 65635, 'summary device bytes');
  expect(summaryHybrid.cloud_egress_bytes === 141870, 'summary egress bytes');
}
expect(summary.baseline?.status === 'available', 'summary baseline unavailable');
expect(summary.baseline?.cloud_cost_usd === 0.015157, 'summary baseline cost');
expect(summary.baseline?.failed_ids?.join(',') === 'q20', 'summary baseline failed ids');
expect(summary.savings?.status === 'available', 'summary savings unavailable');
expect(summary.privacy?.private_cloud_egress_bytes === 0, 'summary private egress');
expect(summary.privacy?.private_cloud_attempts === 0, 'summary private cloud attempts');
expect(summary.ablation?.consistency?.valid === true, 'summary consistency invalid');
expect(summary.ablation?.rows?.length === 6, 'summary ablation rows');

// Fresh recomputation vs the summary's aggregate numbers.
const fresh = hybridAggregate;
expect(summaryHybrid.routes.local === fresh.route_counts.local, 'summary local != fresh');
expect(summaryHybrid.fallbacks === fresh.fallbacks, 'summary fallbacks != fresh');
expect(summaryHybrid.cloud_cost_usd === fresh.cost.cloud_usd, 'summary cost != fresh');
expect(summaryHybrid.savings_usd === fresh.savings.usd, 'summary savings != fresh');
expect(summary.baseline.cloud_cost_usd === fresh.all_cloud_baseline.cloud_cost_usd, 'baseline cost != fresh');
expect(summary.ablation.consistency.valid === ablation.consistency.valid, 'consistency != fresh');
for (const row of summary.ablation.rows) {
  const freshRow = ablation.rows.find((entry) => entry.threshold === row.threshold);
  expect(Boolean(freshRow), `ablation ${row.threshold} missing in fresh`);
  if (freshRow) {
    expect(row.local_count === freshRow.local_count, `ablation ${row.threshold} local != fresh`);
    expect(row.cloud_cost_usd === freshRow.cloud_cost_usd, `ablation ${row.threshold} cost != fresh`);
    expect(row.savings_usd === freshRow.savings_usd, `ablation ${row.threshold} savings != fresh`);
  }
}

// Numbers quoted in the human report.
for (const marker of [
  '15/20 = 75 %',
  '6 попыток',
  '$0.015157',
  '$0.009761',
  '$0.005396',
  '35.60 %',
  '65 635 B',
  '141 870 B',
  '196 334 B',
  'consistency@0.75',
  'q20',
  'q14',
  'q15',
  'offline',
]) {
  expect(report.includes(marker), `report is missing ${JSON.stringify(marker)}`);
}

// Report must not leak prompt/answer/context text or private frozen questions.
for (const frozen of config.requests.requests) {
  const snippet = frozen.question.slice(0, 30);
  expect(!report.includes(snippet), `report contains question text for ${frozen.id}`);
}
for (const id of config.requests.private_ids) {
  const frozen = config.requestsById.get(id);
  expect(!report.includes(frozen.question.slice(0, 25)), `report contains private text for ${id}`);
}
expect(!/DEEPSEEK_API_KEY\s*=\s*sk-/u.test(report), 'report contains a key assignment');
expect(!/sk-[A-Za-z0-9]{20,}/u.test(report), 'report contains a key-like string');

// Artifact links from the summary/report.
expect(summary.artifacts?.report === reportPath, 'summary report artifact path');
expect(summary.artifacts?.video === videoPath, 'summary video artifact path');
expect(summary.artifacts?.video_script === scriptPath, 'summary video script path');
expect(summary.artifacts?.report_exists === true, 'summary says report is missing');
expect(summary.artifacts?.video_exists === true, 'summary says video is missing');
expect(summary.artifacts?.video_script_exists === true, 'summary says video script is missing');

if (problems.length > 0) {
  console.error(`report check failed with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
assert.ok(true);
console.log(
  'report ok: report/summary/raw agree on 15/20 local, 6 fallbacks, $0.015157 baseline, '
  + '$0.005396 (35.60%) savings, 65 635 B device, 141 870 B egress; artifacts exist',
);
