/**
 * UI check: static surface, sanitized API, empty states and the run/results/
 * ablation/export endpoints that the right panel consumes.
 */
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.js';
import { createGateway } from '../src/server.js';
import { createFakeProviders } from '../test/helpers/fake-providers.js';

const config = loadConfig();
const problems = [];
const expect = (condition, message) => {
  if (!condition) problems.push(message);
};
const mustNotContain = (text, needle, label) => {
  expect(!String(text).includes(needle), `${label} contains ${JSON.stringify(needle)}`);
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRun(base, runId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const data = await (await fetch(`${base}/api/runs/${runId}`)).json();
    if (data.run.status !== 'running') return data.run;
    await sleep(5);
  }
  throw new Error('run did not finish');
}

async function startRun(base, scenario) {
  const response = await fetch(`${base}/api/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status === 202, `POST /api/runs ${scenario} status ${response.status}`);
  const data = await response.json();
  return waitForRun(base, data.run.id);
}

const providers = createFakeProviders({ config });
const gateway = createGateway({ config, providers, logger: { error() {} } });
const info = await gateway.start({ port: 0, host: '127.0.0.1' });
const base = info.url;

try {
  // Static page.
  const pageResponse = await fetch(`${base}/`);
  const html = await pageResponse.text();
  expect(pageResponse.status === 200, 'GET / did not return 200');
  expect(
    (pageResponse.headers.get('content-security-policy') ?? '').includes("default-src 'self'"),
    'CSP is missing or too weak',
  );
  expect(
    (pageResponse.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"),
    'CSP must forbid framing',
  );
  for (const marker of [
    'id="chat-form"',
    'id="chat-input"',
    'id="mode-select"',
    'id="private-toggle"',
    'id="send-button"',
    'id="stop-button"',
    'id="messages"',
    'id="status-local"',
    'id="status-cloud"',
    'id="run-progress"',
    'id="run-cancel"',
    'data-scenario="local-only"',
    'data-scenario="cloud-only"',
    'data-scenario="hybrid"',
    'data-scenario="offline"',
    'id="ablation-table"',
    'id="ablation-empty"',
    'id="aggregates"',
    'id="aggregates-empty"',
    'id="results-table"',
    'id="results-empty"',
    'id="export-json"',
    'id="export-csv"',
    'id="honesty-banner"',
    'id="rule-card"',
    'id="saved-results-card"',
    'id="saved-results-table"',
    'id="saved-results-empty"',
    'id="saved-report-link"',
    'id="saved-video-link"',
    'Правило в коде',
    'Итоги t3/t4',
    'Приватно (только локально)',
    'local-only (20)',
    'cloud-only (20)',
    'hybrid (20)',
    'offline (20)',
    'Cancel',
    'пересчёт по сохранённым замерам',
  ]) {
    expect(html.includes(marker), `index.html is missing ${marker}`);
  }
  expect(!html.includes('http://api.deepseek.com') && !html.includes('https://api.deepseek.com'), 'provider URL leaked into HTML');

  const appJsResponse = await fetch(`${base}/app.js`);
  const appJs = await appJsResponse.text();
  expect(appJsResponse.status === 200, 'app.js is missing');
  for (const marker of [
    "fetch('/api/chat/stream'",
    'EventSource',
    'renderAblation',
    'renderResultsTable',
    'renderAggregates',
    'renderRunProgress',
    'startRun',
    'private-toggle',
    'context_truncated_for_local',
    'device_retained_bytes',
    'derived_from_saved_measurements',
    'renderSavedResults',
    'loadSavedResults',
    '/saved-results.json',
    'routeClass',
  ]) {
    expect(appJs.includes(marker), `app.js is missing ${marker}`);
  }
  expect(!appJs.includes('innerHTML'), 'app.js must not assign innerHTML');
  for (const needle of ['DEEPSEEK_API_KEY', 'sk-', 'required_terms', 'expected_hybrid_route']) {
    mustNotContain(appJs, needle, 'app.js');
  }
  const css = await fetch(`${base}/styles.css`);
  expect(css.status === 200, 'styles.css is missing');

  // Sanitized status and request list.
  const status = await (await fetch(`${base}/api/status`)).json();
  expect(status.modes.length === 4, 'status.modes must have 4 modes');
  expect(status.threshold === 0.75, 'status.threshold must be 0.75');
  expect(status.offline === false, 'status.offline must be false');
  expect(Boolean(status.providers.cloud.available), 'fake cloud should be available');
  expect(status.privacy_detector.enabled === true, 'privacy detector must be on');
  expect(status.active_run === null, 'no run should be active before tests');
  expect(status.latest_run === null, 'no latest run before tests');
  const statusText = JSON.stringify(status);
  for (const needle of ['DEEPSEEK_API_KEY', 'sk-', 'required_terms', 'expected_hybrid_route']) {
    mustNotContain(statusText, needle, '/api/status');
  }

  const requests = await (await fetch(`${base}/api/requests`)).json();
  expect(requests.requests.length === 20, 'request list must have 20 entries');
  for (const entry of requests.requests) {
    expect(
      JSON.stringify(Object.keys(entry).sort()) === JSON.stringify(['category', 'id', 'label']),
      `request list entry keys changed: ${Object.keys(entry)}`,
    );
  }
  const requestsText = JSON.stringify(requests);
  for (const frozen of config.requests.requests) {
    mustNotContain(requestsText, frozen.question.slice(0, 25), '/api/requests');
    for (const term of frozen.required_terms) {
      if (term.length >= 4) mustNotContain(requestsText, term, '/api/requests');
    }
  }

  // Saved t3/t4 results (static summary file, recomputed from raw).
  const savedResponse = await fetch(`${base}/saved-results.json`);
  expect(savedResponse.status === 200, `GET /saved-results.json status ${savedResponse.status}`);
  if (savedResponse.status === 200) {
    const saved = await savedResponse.json();
    expect(saved.schema === 'day30-t4-summary-v1', 'saved summary schema changed');
    expect(saved.comparison?.length === 4, 'saved summary must have four scenarios');
    const hybridRow = saved.comparison?.find((row) => row.scenario === 'hybrid');
    expect(hybridRow?.routes?.local === 15, 'saved hybrid local count must be 15');
    expect(hybridRow?.fallbacks === 6, 'saved hybrid fallbacks must be 6');
    expect(hybridRow?.savings_usd === 0.005396, 'saved hybrid savings must be 0.005396');
    expect(saved.privacy?.private_cloud_egress_bytes === 0, 'saved private egress must be 0');
    const savedText = JSON.stringify(saved);
    for (const frozen of config.requests.requests) {
      mustNotContain(savedText, frozen.question.slice(0, 25), '/saved-results.json');
    }
    for (const needle of ['DEEPSEEK_API_KEY', 'sk-', 'required_terms', 'expected_hybrid_route', 'ivan.testov@example.com']) {
      mustNotContain(savedText, needle, '/saved-results.json');
    }
  }

  const videoResponse = await fetch(`${base}/video`);
  expect(videoResponse.status === 200, `GET /video status ${videoResponse.status}`);
  if (videoResponse.status === 200) {
    expect(
      (videoResponse.headers.get('content-type') ?? '').includes('video/quicktime'),
      'video content type',
    );
    expect(
      Number(videoResponse.headers.get('content-length') ?? 0) > 1_000_000,
      'video is suspiciously small',
    );
  }

  const reportResponse = await fetch(`${base}/report`);
  expect(reportResponse.status === 200, `GET /report status ${reportResponse.status}`);
  if (reportResponse.status === 200) {
    const report = await reportResponse.text();
    expect(report.includes('Day 30'), 'report must start with the Day 30 heading');
    expect(report.includes('35.60'), 'report must contain the measured savings');
    expect(!report.includes('DEEPSEEK_API_KEY='), 'report must not contain a key value');
  }

  // Empty states.
  const emptyLatest = await fetch(`${base}/api/results/latest`);
  expect(emptyLatest.status === 404, 'latest results must be 404 before a run');
  const emptyBody = await emptyLatest.json();
  expect(emptyBody.error === 'no_completed_runs', 'empty latest error code changed');
  for (const marker of ['id="results-empty"', 'id="aggregates-empty"', 'id="ablation-empty"']) {
    expect(html.includes(marker), `empty state ${marker} missing`);
  }

  // Full runs for the panel.
  const offline = await startRun(base, 'offline');
  expect(offline.status === 'completed', `offline run ${offline.status}`);
  const offlineResults = await (await fetch(`${base}/api/runs/${offline.id}/results`)).json();
  expect(offlineResults.records.length === 20, 'offline records must be 20');
  expect(offlineResults.aggregate.local_share.count === 20, 'offline local share must be 20');
  expect(offlineResults.complete === true, 'offline results must be complete');
  expect(offlineResults.baseline.status === 'unavailable', 'baseline should be unavailable before cloud-only');
  expect(offlineResults.savings.status === 'n/a', 'savings must be n/a, not zero');
  const offlineRecord = offlineResults.records[0];
  for (const key of ['id', 'mode', 'route', 'reason', 'degraded', 'privacy', 'validator', 'attempts', 'cloud_egress_bytes', 'device_retained_bytes', 'answer_sha256']) {
    expect(key in offlineRecord, `record is missing ${key}`);
  }
  expect(!JSON.stringify(offlineResults).includes('Детерминированный тестовый ответ'), 'results leaked answer text');

  const offlineAblation = await (await fetch(`${base}/api/runs/${offline.id}/ablation`)).json();
  expect(offlineAblation.available === false, 'ablation for offline must be unavailable');
  expect(offlineAblation.reason === 'not_hybrid', 'ablation reason must be not_hybrid');

  const exportJson = await fetch(`${base}/api/runs/${offline.id}/export?format=json`);
  expect(exportJson.status === 200, 'JSON export failed');
  expect((exportJson.headers.get('content-type') ?? '').includes('application/json'), 'JSON export content type');
  const exportedText = await exportJson.text();
  expect(exportedText.includes('"schema": "day30-raw-run-v1"'), 'JSON export schema missing');
  expect(!exportedText.includes('Сколько будет 17'), 'JSON export contains question text');
  const exportCsv = await fetch(`${base}/api/runs/${offline.id}/export?format=csv`);
  expect(exportCsv.status === 200, 'CSV export failed');
  expect((exportCsv.headers.get('content-type') ?? '').includes('text/csv'), 'CSV export content type');
  const csvText = await exportCsv.text();
  expect(csvText.startsWith('id,category,mode,route'), 'CSV header changed');
  expect(!csvText.includes('Сколько будет 17'), 'CSV export contains question text');

  await startRun(base, 'cloud-only');
  const hybrid = await startRun(base, 'hybrid');
  const hybridResults = await (await fetch(`${base}/api/runs/${hybrid.id}/results`)).json();
  expect(hybridResults.aggregate.cost.cloud_usd > 0, 'hybrid cloud cost must be measured');
  expect(hybridResults.aggregate.cost.total_usd === hybridResults.aggregate.cost.cloud_usd, 'total cost must equal cloud cost (local is 0 marginal)');
  expect(hybridResults.baseline.status === 'available', 'baseline must be available after cloud-only');
  expect(hybridResults.baseline.measured_count === 16, 'baseline must use 16 measured attempts');
  expect(hybridResults.baseline.successful_count === 16, 'fake baseline must have 16 successful attempts');
  expect(hybridResults.baseline.failed_ids.length === 0, 'fake baseline must have no failed attempts');
  expect(hybridResults.savings.status === 'available', 'savings must be available after cloud-only');
  const ablation = await (await fetch(`${base}/api/runs/${hybrid.id}/ablation`)).json();
  expect(ablation.available === true, `hybrid ablation unavailable: ${ablation.reason}`);
  expect(ablation.rows.length === 6, 'ablation must have six thresholds');
  expect(ablation.consistency.valid === true, 'ablation must be consistent at 0.75');
  expect(ablation.default_row.local_count === 17, 'ablation default local count must be 17');
  expect(ablation.rows.some((row) => row.threshold === 0.75 && row.is_default), '0.75 marker missing');

  const latest = await (await fetch(`${base}/api/results/latest`)).json();
  expect(latest.run.id === hybrid.id, 'latest run must be the hybrid run');
  expect(latest.n === 20, 'latest n must be 20');
  expect(latest.aggregate.local_share.count === 17, 'latest local share must be 17/20');
} finally {
  await gateway.close();
}

if (problems.length > 0) {
  console.error(`ui check failed with ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
assert.ok(true);
console.log('ui ok: chat controls, rule card, saved t3/t4 results, four 20-request runs, cancel, ablation, aggregates, table, empty states, exports, sanitized API');
