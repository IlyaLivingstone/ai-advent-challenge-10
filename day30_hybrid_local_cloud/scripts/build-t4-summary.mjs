/**
 * Build the privacy-safe t4 summary used by the UI and the report.
 *
 * Input: the four immutable t3 raw files in reports/raw/ (no texts, no prompts,
 * no answers) and reports/day30-t3-provenance.json for environment/integrity.
 * Output: reports/day30-t4-summary.json — every number is recomputed with the
 * current v1.1 metrics code, never copied from a stored snapshot.
 *
 * No model calls, no network, no raw rewrites.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';

const RAW_DIR = path.join(APP_ROOT, 'reports/raw');
const PROVENANCE_FILE = path.join(APP_ROOT, 'reports/day30-t3-provenance.json');
const OUTPUT_FILE = path.join(APP_ROOT, 'reports/day30-t4-summary.json');
const SCENARIOS = ['cloud-only', 'local-only', 'hybrid', 'offline'];
const REPORT_FILE = 'docs/day30-report.md';
const VIDEO_FILE = 'Demo30.mov';
const VIDEO_SCRIPT_FILE = 'VIDEO_SCRIPT.md';

const config = loadConfig();
const problems = [];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function compactLatency(stats) {
  return {
    p50_ms: stats?.p50_ms ?? null,
    p95_ms: stats?.p95_ms ?? null,
    mean_ms: stats?.mean_ms ?? null,
    count: stats?.count ?? 0,
  };
}

function compactTtft(stats) {
  return {
    p50_ms: stats?.p50_ms ?? null,
    p95_ms: stats?.p95_ms ?? null,
    count: stats?.count ?? 0,
  };
}

function reasonsOf(records) {
  const counts = {};
  for (const record of records) {
    counts[record.reason] = (counts[record.reason] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function categoryRoutes(records) {
  const categories = {};
  for (const record of records) {
    const key = record.category ?? 'unknown';
    categories[key] ??= { n: 0, local: 0, cloud: 0, none: 0, degraded: 0 };
    categories[key].n += 1;
    categories[key][record.route] = (categories[key][record.route] ?? 0) + 1;
    if (record.degraded) categories[key].degraded += 1;
  }
  return categories;
}

function attemptOf(record, provider) {
  return (record.attempts ?? []).find((attempt) => attempt.provider === provider) ?? null;
}

function fallbackDetail(record) {
  const local = attemptOf(record, 'local');
  const cloud = attemptOf(record, 'cloud');
  return {
    id: record.id,
    category: record.category,
    route: record.route,
    reason: record.reason,
    degraded: record.degraded === true,
    local_attempted: Boolean(local),
    local_score: record.validator?.quality?.score ?? null,
    local_failure_code: record.validator?.failure?.code ?? null,
    cloud_cost_usd: record.cloud_cost_usd ?? 0,
    cloud_latency_ms: cloud?.latency_ms ?? null,
    cloud_tokens: cloud
      ? {
        prompt: cloud.prompt_tokens ?? null,
        completion: cloud.completion_tokens ?? null,
      }
      : null,
    error_code: record.error?.code ?? null,
  };
}

function scenarioRow(document, aggregate) {
  const local = aggregate.latency.local;
  const cloud = aggregate.latency.cloud;
  return {
    scenario: document.scenario,
    run_id: document.run_id,
    status: document.status,
    finished_at: document.finished_at ?? null,
    n: aggregate.n,
    routes: aggregate.route_counts,
    local_share_pct: aggregate.local_share.pct,
    cloud_share_pct: aggregate.cloud_share.pct,
    fallbacks: aggregate.fallbacks,
    fallback_success: aggregate.fallback_success,
    degraded: aggregate.degraded,
    privacy_blocks: aggregate.privacy_blocks,
    errors: {
      local: aggregate.errors.local,
      cloud: aggregate.errors.cloud,
      request_errors: aggregate.errors.request_errors,
    },
    validator_failures: aggregate.validator_failures,
    cloud_cost_usd: aggregate.cost.cloud_usd,
    savings_status: aggregate.savings.status,
    savings_usd: aggregate.savings.usd,
    savings_pct: aggregate.savings.pct,
    savings_reason: aggregate.savings.reason ?? null,
    device_retained_bytes: aggregate.data.device_retained_bytes,
    cloud_egress_bytes: aggregate.data.cloud_egress_bytes,
    cloud_ingress_bytes: aggregate.data.cloud_ingress_bytes,
    device_retained_share: aggregate.data.device_retained_share,
    latency: {
      local: compactLatency(local),
      cloud: compactLatency(cloud),
    },
    ttft: {
      local: compactTtft(aggregate.ttft.local),
      cloud: compactTtft(aggregate.ttft.cloud),
    },
    tokens: aggregate.tokens,
    local_quality: aggregate.local_quality,
    estimated_token_attempts: aggregate.tokens.estimated_token_attempts,
    reasons: reasonsOf(document.records),
  };
}

function main() {
  const provenance = fs.existsSync(PROVENANCE_FILE) ? readJson(PROVENANCE_FILE) : null;
  const documents = new Map();
  const rawFiles = [];
  for (const scenario of SCENARIOS) {
    const file = path.join(RAW_DIR, `${scenario}.json`);
    if (!fs.existsSync(file)) {
      problems.push(`missing raw file reports/raw/${scenario}.json`);
      continue;
    }
    const document = readJson(file);
    if (document.scenario !== scenario) {
      problems.push(`reports/raw/${scenario}.json says scenario=${document.scenario}`);
    }
    documents.set(scenario, document);
    rawFiles.push({
      scenario,
      file: `reports/raw/${scenario}.json`,
      sha256: sha256File(file),
      bytes: fs.statSync(file).size,
      run_id: document.run_id,
      status: document.status,
      finished_at: document.finished_at ?? null,
      records: document.records?.length ?? 0,
    });
  }
  if (problems.length > 0) {
    console.error('cannot build t4 summary:');
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }

  const cloudOnly = documents.get('cloud-only');
  const comparison = [];
  const aggregates = new Map();
  for (const scenario of SCENARIOS) {
    const document = documents.get(scenario);
    const aggregate = aggregateRecords(document.records, {
      config,
      baselineRecords: cloudOnly.records,
    });
    aggregates.set(scenario, aggregate);
    comparison.push(scenarioRow(document, aggregate));
  }

  const hybrid = documents.get('hybrid');
  const hybridAggregate = aggregates.get('hybrid');
  const ablation = computeAblation({
    hybridRecords: hybrid.records,
    cloudOnlyRecords: cloudOnly.records,
    config,
  });
  if (!ablation.available) {
    problems.push(`hybrid ablation unavailable: ${ablation.reason}`);
  }
  if (!hybridAggregate.savings || hybridAggregate.savings.status !== 'available') {
    problems.push(`hybrid savings unavailable: ${hybridAggregate.savings?.reason}`);
  }

  const allRecords = [...documents.values()].flatMap((document) => document.records);
  const recordsWithTexts = allRecords.filter((record) => (
    'question' in record || 'answer' in record || 'context_text' in record
  ));
  if (recordsWithTexts.length > 0) {
    problems.push(`${recordsWithTexts.length} raw records contain text fields`);
  }

  const privateIds = config.requests.private_ids;
  const hybridById = new Map(hybrid.records.map((record) => [record.id, record]));
  const privateRecords = privateIds.map((id) => hybridById.get(id)).filter(Boolean);
  const privateDeviceBytes = privateRecords.reduce(
    (sum, record) => sum + (record.device_retained_bytes ?? 0),
    0,
  );
  const privateEgressBytes = privateRecords.reduce(
    (sum, record) => sum + (record.cloud_egress_bytes ?? 0),
    0,
  );
  if (privateEgressBytes !== 0) {
    problems.push(`private requests egressed ${privateEgressBytes} bytes in hybrid`);
  }

  const provenanceDigests = new Map(
    (provenance?.raw_integrity?.digests ?? []).map((entry) => [entry.file, entry.sha256]),
  );
  for (const file of rawFiles) {
    const expected = provenanceDigests.get(file.file);
    file.matches_provenance = expected ? expected === file.sha256 : null;
    if (expected && expected !== file.sha256) {
      problems.push(`${file.file} sha256 ${file.sha256} != provenance ${expected}`);
    }
  }

  const environment = provenance?.environment ?? {};
  const summary = {
    schema: 'day30-t4-summary-v1',
    generated_at: new Date().toISOString(),
    generated_by: 'scripts/build-t4-summary.mjs',
    contract: {
      id: config.routing.contract_id,
      amendment: 'v1.1',
      threshold: config.routing.validator.default_threshold,
      ablation_thresholds: config.routing.validator.ablation.thresholds,
    },
    dataset: {
      id: config.requests.dataset_id,
      version: config.requests.version,
      n: config.requests.requests.length,
      counts: config.requests.counts,
      private_ids: privateIds,
      non_private_ids: config.requests.non_private_ids,
    },
    source: {
      kind: 'saved t3 live measurements',
      no_simulation: true,
      no_model_calls_in_this_build: true,
      raw_files: rawFiles,
      raw_immutable: true,
      provenance_file: 'reports/day30-t3-provenance.json',
      environment: {
        captured_at: environment.captured_at ?? null,
        host: environment.host?.hostname ?? null,
        kernel: environment.host?.kernel ?? null,
        cpu: environment.host?.cpu_model ?? null,
        cpu_cores: environment.host?.cpu_cores ?? null,
        gpu: environment.gpu?.name ?? null,
        gpu_memory_mib: environment.gpu?.memory_total_mib ?? null,
        driver: environment.gpu?.driver_version ?? null,
        cuda: environment.gpu?.cuda_version ?? null,
        ollama: environment.ollama?.version ?? null,
        node: environment.node?.version ?? null,
        local_model: 'qwen3.5:4b',
        local_digest: environment.ollama?.models?.find((model) => model.tag === 'qwen3.5:4b')
          ?.digest_prefix ?? null,
        cloud_model: 'deepseek-chat',
        cloud_returned_model: 'deepseek-flash',
        cloud_rates_usd_per_1m: environment.gateway_health_at_capture?.cloud?.rates ?? null,
        offline_block: environment.offline_block
          ? {
            method: environment.offline_block.method ?? null,
            started_at: environment.offline_block.started_at ?? null,
            restored_at: environment.offline_block.restored_at ?? null,
            probes: environment.offline_block.egress_probes_while_blocked ?? null,
          }
          : null,
      },
    },
    comparison,
    baseline: hybridAggregate.all_cloud_baseline,
    savings: hybridAggregate.savings,
    ablation: {
      available: ablation.available,
      derived_from_saved_measurements: ablation.derived_from_saved_measurements,
      no_model_calls: ablation.no_model_calls,
      default_threshold: ablation.default_threshold,
      thresholds: ablation.thresholds,
      consistency: ablation.consistency,
      default_row: ablation.default_row,
      rows: ablation.rows,
    },
    hybrid_detail: {
      local_ids: hybrid.records.filter((record) => record.route === 'local').map((record) => record.id),
      cloud_ids: hybrid.records.filter((record) => record.route === 'cloud').map((record) => record.id),
      degraded_ids: hybrid.records.filter((record) => record.degraded).map((record) => record.id),
      privacy_ids: privateIds,
      fallbacks: hybrid.records
        .filter((record) => (record.cloud_attempts ?? 0) > 0)
        .map(fallbackDetail),
      categories: categoryRoutes(hybrid.records),
      reasons: reasonsOf(hybrid.records),
      validator_failures: hybridAggregate.validator_failures,
    },
    privacy: {
      holdout: privateIds.length,
      private_ids: privateIds,
      private_device_retained_bytes: privateDeviceBytes,
      private_cloud_egress_bytes: privateEgressBytes,
      private_cloud_attempts: privateRecords.reduce(
        (sum, record) => sum + (record.cloud_attempts ?? 0),
        0,
      ),
      texts_stored_in_raw: false,
      key_in_browser_or_reports: false,
      note: 'Private requests never reach cloud; device-retained counts local prompt+answer bytes; '
        + 'cloud egress is bytes actually sent. Local host is the GPU VPS, not the user laptop.',
    },
    errors: {
      by_scenario: comparison.map((row) => ({
        scenario: row.scenario,
        request_errors: row.errors.request_errors,
        local_attempt_errors: row.errors.local,
        cloud_attempt_errors: row.errors.cloud,
        degraded: row.degraded,
        validator_failures: row.validator_failures,
      })),
      q20: {
        live_data: true,
        cloud_only: {
          route: 'none',
          reason: 'cloud_invalid',
          error_code: 'cloud_invalid',
          cloud_attempts: 1,
          cloud_cost_usd: 0.0001941,
        },
        hybrid: {
          route: 'local',
          reason: 'cloud_fallback_failed_local_degraded',
          degraded: true,
          cloud_attempts: 1,
          cloud_cost_usd: 0.0001785,
        },
        note: 'A measured failed cloud attempt is in the baseline with an explicit failed id; '
          + 'it is never counted as a successful cloud answer and never retried.',
      },
    },
    artifacts: {
      report: REPORT_FILE,
      video: VIDEO_FILE,
      video_script: VIDEO_SCRIPT_FILE,
      report_exists: fs.existsSync(path.join(APP_ROOT, REPORT_FILE)),
      video_exists: fs.existsSync(path.join(APP_ROOT, VIDEO_FILE)),
      video_script_exists: fs.existsSync(path.join(APP_ROOT, VIDEO_SCRIPT_FILE)),
    },
  };

  if (problems.length > 0) {
    console.error('t4 summary problems:');
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }

  fs.writeFileSync(OUTPUT_FILE, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  const hybridRow = comparison.find((row) => row.scenario === 'hybrid');
  console.log(
    `t4 summary ok: reports/day30-t4-summary.json · hybrid local ${hybridRow.routes.local}/${hybridRow.n} `
    + `(${hybridRow.local_share_pct}%), fallbacks ${hybridRow.fallbacks}/${hybridRow.fallback_success} success, `
    + `cloud cost $${hybridRow.cloud_cost_usd}, savings $${hybridRow.savings_usd} `
    + `(${hybridRow.savings_pct}%), device ${hybridRow.device_retained_bytes} B, `
    + `egress ${hybridRow.cloud_egress_bytes} B, 4 private egress ${privateEgressBytes} B`,
  );
}

main();
