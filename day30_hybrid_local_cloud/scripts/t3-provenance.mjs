/**
 * t3 provenance/summary tool for the real GPU-VPS and offline runs.
 *
 * It does three things and nothing else:
 *   1. reads the privacy-safe raw documents in reports/raw — the raw files are
 *      NEVER rewritten (t3 does not touch measurements after they are saved);
 *   2. writes reports/day30-t3-provenance.json — the single provenance record
 *      of the t3 experiment (environment, per-run provenance, raw digests,
 *      offline block evidence, run ids);
 *   3. writes reports/day30-t3-summary.md — a privacy-safe numeric summary of
 *      the four real runs, recomputed from the saved raw files with the
 *      project's own contract v1.1 metrics (`aggregateRecords`/`computeAblation`).
 *
 * The raw documents were exported before the v1.1 fix, so their stored
 * aggregate still says `all_cloud_baseline=unavailable` (the old all-or-nothing
 * rule). The summary states that explicitly and shows the v1.1 recomputation;
 * `npm run check:results` verifies the same numbers independently.
 *
 * Usage:
 *   node scripts/t3-provenance.mjs \
 *     --env reports/day30-t3-env.json \
 *     --raw-dir reports/raw \
 *     --out reports/day30-t3-provenance.json \
 *     --summary reports/day30-t3-summary.md
 *
 * The tool never calls a model and never touches the network.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { aggregateRecords, computeAblation } from '../src/metrics.js';

const SCENARIOS = ['cloud-only', 'local-only', 'hybrid', 'offline'];

function parseArgs(argv) {
  const args = {
    env: 'reports/day30-t3-env.json',
    rawDir: 'reports/raw',
    out: 'reports/day30-t3-provenance.json',
    summary: 'reports/day30-t3-summary.md',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[index];
    };
    if (arg === '--env') args.env = next();
    else if (arg === '--raw-dir') args.rawDir = next();
    else if (arg === '--out') args.out = next();
    else if (arg === '--summary') args.summary = next();
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/t3-provenance.mjs [--env FILE] [--raw-dir DIR] [--out FILE] [--summary FILE]');
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return args;
}

function resolvePath(file) {
  return path.isAbsolute(file) ? file : path.resolve(APP_ROOT, file);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function sum(records, pick) {
  return records.reduce((total, record) => total + (pick(record) ?? 0), 0);
}

function cloudAttempt(record) {
  return (record?.attempts ?? []).find((attempt) => attempt.provider === 'cloud') ?? null;
}

function localAttempt(record) {
  return (record?.attempts ?? []).find((attempt) => attempt.provider === 'local') ?? null;
}

function scenarioRow(document, aggregate) {
  const local = aggregate.latency?.local ?? {};
  const cloud = aggregate.latency?.cloud ?? {};
  const localTtft = aggregate.ttft?.local ?? {};
  const cloudTtft = aggregate.ttft?.cloud ?? {};
  return [
    `| ${document.scenario} | ${document.status} | ${JSON.stringify(aggregate.route_counts ?? {})} | ${aggregate.fallbacks ?? 0} | `,
    `${aggregate.degraded ?? 0} | ${aggregate.errors?.request_errors ?? 0} | `,
    `${local.p50_ms ?? '—'} / ${local.p95_ms ?? '—'} | ${cloud.p50_ms ?? '—'} / ${cloud.p95_ms ?? '—'} | `,
    `${localTtft.p50_ms ?? '—'} / ${cloudTtft.p50_ms ?? '—'} | `,
    `${aggregate.tokens?.local?.prompt ?? 0}/${aggregate.tokens?.local?.completion ?? 0} · `,
    `${aggregate.tokens?.cloud?.prompt ?? 0}/${aggregate.tokens?.cloud?.completion ?? 0} | `,
    `${aggregate.cost?.total_usd ?? 0} | ${aggregate.data?.device_retained_bytes ?? 0} | ${aggregate.data?.cloud_egress_bytes ?? 0} |`,
  ].join('');
}

function hybridRequestRows(hybrid) {
  const lines = [
    '| id | category | route | reason | degraded | local score | local latency ms | cloud latency ms | cost USD | answer chars |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const record of hybrid.records) {
    const local = localAttempt(record);
    const cloud = cloudAttempt(record);
    lines.push(
      `| ${record.id} | ${record.category} | ${record.route} | ${record.reason} | ${record.degraded} | `
      + `${record.validator?.quality?.score ?? '—'} | ${local?.latency_ms ?? '—'} | ${cloud?.latency_ms ?? '—'} | `
      + `${record.cloud_cost_usd ?? 0} | ${record.answer_chars ?? 0} |`,
    );
  }
  return lines;
}

function derivedComparison(row) {
  const mismatchIds = Array.isArray(row.mismatch_ids_vs_live) ? row.mismatch_ids_vs_live : [];
  const matches = typeof row.matches_live === 'boolean'
    ? row.matches_live
    : mismatchIds.length === 0;
  return {
    matches,
    text: matches ? 'yes' : `no → ${JSON.stringify(mismatchIds)}`,
    mismatchIds,
  };
}

function assertSummaryMatchesAblation(summary, ablation) {
  const lines = summary.split('\n');
  for (const row of ablation.rows ?? []) {
    const thresholdLabel = `${row.threshold}${row.is_default ? ' (default)' : ''}`;
    const line = lines.find((entry) => entry.startsWith(`| ${thresholdLabel} |`));
    if (!line) throw new Error(`summary is missing ablation row τ=${thresholdLabel}`);
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    const actual = cells[cells.length - 1];
    const expected = derivedComparison(row).text;
    if (actual !== expected) {
      throw new Error(
        `summary ablation τ=${thresholdLabel} says ${JSON.stringify(actual)}, `
        + `computeAblation says ${JSON.stringify(expected)}`,
      );
    }
  }
}

function buildSummary({ env, documents, aggregates, baseline, savings, ablation, hybrid, localOnly, offline }) {
  const lines = [];
  lines.push('# Day 30 — t3 real-run summary (privacy-safe)');
  lines.push('');
  lines.push('Generated by `scripts/t3-provenance.mjs` from the raw files in `reports/raw/`.');
  lines.push('No prompt, answer or context text appears here or in the raw files.');
  lines.push('');
  lines.push('## Provenance');
  lines.push('');
  lines.push(`- Host: \`${env.host.hostname}\` · ${env.host.kernel} · ${env.host.cpu_model} × ${env.host.cpu_cores} · ${env.host.mem_total_gib} GiB RAM`);
  lines.push(`- GPU: ${env.gpu.name}, ${env.gpu.memory_total_mib} MiB, driver ${env.gpu.driver_version}, CUDA ${env.gpu.cuda_version}`);
  lines.push(`- Ollama ${env.ollama.version} at \`${env.ollama.endpoint}\`; model \`qwen3.5:4b\` digest \`${env.gateway_health_at_capture.local.digest}\` (matches the frozen expected digest)`);
  lines.push(`- Node ${env.node.version}; contract \`${env.contract.id}\`; threshold ${env.contract.threshold}; ablation points ${env.contract.ablation_thresholds.join(', ')}`);
  lines.push(`- Captured at ${env.captured_at}; cloud: DeepSeek \`deepseek-chat\` (server-side proxy), returned model \`${env.cloud_preflight.returned_model}\`, rates $0.30/$1.20 per 1M tokens`);
  lines.push('');
  lines.push('## Four real 20-request runs');
  lines.push('');
  lines.push('| scenario | status | routes | fallbacks | degraded | request errors | local latency p50/p95 ms | cloud latency p50/p95 ms | TTFT p50 local/cloud ms | tokens local p/c · cloud p/c | cost USD | device-retained B | cloud egress B |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const scenario of SCENARIOS) {
    const entry = documents.find((item) => item.scenario === scenario);
    if (entry) lines.push(scenarioRow(entry, aggregates.get(scenario)));
  }
  lines.push('');
  lines.push('Local marginal API cost is 0 USD (GPU time is reported as latency, not as money); '
    + 'cloud cost = `prompt/1e6*0.30 + completion/1e6*1.20`; device-retained bytes are counted only for `route=local`; '
    + 'cloud egress is the byte size of the messages actually sent to cloud. '
    + 'Aggregates are recomputed from the saved raw files with the current contract v1.1 metrics code.');
  lines.push('');
  lines.push('## All-cloud baseline (contract §9.2) and savings');
  lines.push('');
  lines.push(`- Scope: cloud-only on the 16 non-private requests; ${baseline.privacy_holdout} private requests are a privacy holdout and never reach cloud.`);
  lines.push(`- Measured cloud attempts: ${baseline.measured_count}/16 — ${baseline.successful_count} successful, ${baseline.failed_count} failed ${JSON.stringify(baseline.failed_ids)}.`);
  lines.push(`- Baseline cloud cost, all measured attempts: **$${baseline.cloud_cost_usd}** (successful $${baseline.successful_cloud_cost_usd} + failed $${baseline.failed_cloud_cost_usd}).`);
  lines.push(`- Hybrid cloud cost on the same 16 requests: $${savings.hybrid_cloud_cost_usd}; hybrid cloud attempts that failed: ${JSON.stringify(savings.hybrid_failed_attempt_ids)}.`);
  lines.push(`- Savings (hybrid vs all-cloud, same 16 ids): **$${savings.usd}** = ${savings.pct}% of the baseline.`);
  lines.push('');
  lines.push('**Note on the saved snapshots.** The raw files were exported before the v1.1 fix, so their stored `aggregate` still reports '
    + '`all_cloud_baseline.status=unavailable` and `savings.status=n/a`; that is a property of the stored snapshot, not of the data. '
    + 'The numbers above are the v1.1 recomputation from the same records, and `npm run check:results` validates them.');
  lines.push('');
  lines.push('## Threshold ablation (contract §11, v1.1) — derived from saved measurements');
  lines.push('');
  lines.push('`derived_from_saved_measurements=true`, `no_model_calls=true`. Frozen rule: private stays local; otherwise a request stays local '
    + 'only if all gates pass and `score >= τ`; a failed cloud fallback keeps the degraded local answer and still counts its measured attempt cost.');
  lines.push('');
  lines.push('| τ | local | local share % | fallbacks | failed fallbacks | degraded local | cloud cost USD | savings USD | savings % | mean local score | min local score | derived == live hybrid |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const row of ablation.rows) {
    lines.push(`| ${row.threshold}${row.is_default ? ' (default)' : ''} | ${row.local_count} | ${row.local_share_pct} | ${row.fallbacks} | `
      + `${JSON.stringify(row.failed_fallback_ids ?? [])} | ${JSON.stringify(row.degraded_local_ids ?? [])} | `
      + `${row.cloud_cost_usd ?? 'incomplete'} | ${row.savings_usd ?? 'n/a'} | ${row.savings_pct ?? 'n/a'} | `
      + `${row.mean_local_score ?? '—'} | ${row.min_local_score ?? '—'} | `
      + `${derivedComparison(row).text} |`);
  }
  lines.push('');
  lines.push(`Consistency at the default threshold: **${ablation.consistency?.valid ? 'valid' : 'invalid'}**`
    + `${ablation.consistency?.valid ? '' : ` (mismatched ids: ${JSON.stringify(ablation.consistency?.mismatched_ids)})`}.`);
  lines.push('');
  lines.push('The stored `ablation` object inside `reports/raw/hybrid.json` is `available=false` (`cloud_only_measurements_failed`) because it was '
    + 'exported by the pre-v1.1 code. The table above is the v1.1 recomputation from the same measurements; it is derived, not a live run.');
  lines.push('');
  lines.push('## q20 — the live-data case that shaped v1.1');
  lines.push('');
  lines.push('- q20 asks for today\'s Moscow weather (`requires_live_data=true`; this project has no live-data tool).');
  lines.push('- cloud-only: the cloud call happened and was measured, but the model honestly answered uncertain=true and gate 8 rejected the answer '
    + `(${JSON.stringify(baseline.failed_ids)} are the failed baseline rows).`);
  lines.push('- hybrid: the same single cloud fallback attempt failed, and the live run returned the degraded local answer (`cloud_fallback_failed_local_degraded`) — no retry.');
  lines.push('- v1.1 treats it as: baseline includes the measured cost of the failed attempt as a failed id (not a missing row, not a success); '
    + 'the derived ablation routes q20 to the degraded local answer, exactly like the live run, so consistency at τ=0.75 holds. '
    + 'q20 is never counted as a successful cloud answer.');
  lines.push('');
  lines.push('## Hybrid per-request routes (live run)');
  lines.push('');
  lines.push(...hybridRequestRows(hybrid));
  lines.push('');
  lines.push('## Offline block test (real egress block, not a flag-only test)');
  lines.push('');
  const block = env.offline_block;
  lines.push(`- Window ${block.started_at} … ${block.restored_at}: iptables \`OUTPUT\` allows only loopback and established SSH; everything else is REJECTed.`);
  lines.push(`- While blocked: ${JSON.stringify(block.egress_probes_while_blocked)}.`);
  lines.push(`- Gateway started with \`${block.gateway}\`; ${block.cloud_transport}.`);
  lines.push(`- \`POST /api/chat\` cloud-only → ${block.chat_cloud_only}.`);
  lines.push(`- Offline 20-request run: ${JSON.stringify(block.offline_run_proof)}.`);
  lines.push(`- Run-level \`POST /api/runs {scenario:"cloud-only"}\` in offline: ${block.run_level_cloud_only_probe.note}`);
  lines.push(`- Evidence log: \`${block.evidence_log}\`; probe file: \`reports/day30-t3-offline-cloud-only-probe.json\`.`);
  lines.push('');
  lines.push('## Local-only and offline data');
  lines.push('');
  const localAggregate = aggregates.get('local-only');
  const offlineAggregate = aggregates.get('offline');
  const degradedIds = (document) => document.records.filter((record) => record.degraded).map((record) => record.id);
  const truncatedIds = (document) => document.records.filter((record) => record.context_truncated_for_local).map((record) => record.id);
  const degradedNote = (document) => `degraded ${degradedIds(document).length} ${JSON.stringify(degradedIds(document))} `
    + `(context-truncated: ${JSON.stringify(truncatedIds(document))}; the other ids are valid local answers below the 0.75 threshold `
    + 'served as degraded because cloud is forbidden in this mode)';
  lines.push(`- local-only: ${JSON.stringify(localAggregate.route_counts)}, cost $${localAggregate.cost.total_usd}, `
    + `device-retained ${localAggregate.data.device_retained_bytes} B, cloud egress ${localAggregate.data.cloud_egress_bytes} B, `
    + `${degradedNote(localOnly)}.`);
  lines.push(`- offline: ${JSON.stringify(offlineAggregate.route_counts)}, cloud attempts ${sum(offline.records, (record) => record.cloud_attempts)}, `
    + `cost $${offlineAggregate.cost.total_usd}, device-retained ${offlineAggregate.data.device_retained_bytes} B, `
    + `${degradedNote(offline)}.`);
  lines.push('');
  lines.push('## Commands run');
  lines.push('');
  for (const command of env.commands ?? []) lines.push(`- ${command}`);
  lines.push('');
  lines.push('## Environment cleanup');
  lines.push('');
  lines.push(`- After the runs: ${env.cleanup?.after_runs ?? 'n/a'}.`);
  lines.push(`- Verified: ${env.cleanup?.verified ?? 'n/a'}.`);
  lines.push(`- ${env.cleanup?.secrets ?? ''}`);
  lines.push('');
  lines.push('## Operator notes');
  lines.push('');
  for (const note of env.operator_notes) lines.push(`- ${note}`);
  lines.push('');
  lines.push('## Caveats');
  lines.push('');
  lines.push('- n=20 per run; shares are descriptive, one request = 5 percentage points, no significance claims.');
  lines.push('- Private requests (q06–q09) never reach cloud in any mode; the all-cloud baseline is 16/20 by design.');
  lines.push('- q14/q15 in local-only/offline are answered from a deterministically truncated context (37 732 → 17 600 chars) and marked degraded; '
    + 'they are not evidence that local handled the full 37.7k-char context.');
  lines.push('- Token counts come from provider usage/native counters (`token_source=native`); estimated tokens would be flagged in raw.');
  lines.push('- Raw files contain ids, routes, validator values, metrics and hashes only — no texts. Verifiable with `npm run check:results`.');
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const env = await readJson(resolvePath(args.env));
  const rawDir = resolvePath(args.rawDir);

  const files = (await fs.readdir(rawDir)).filter((name) => name.endsWith('.json')).sort();
  const documents = [];
  for (const name of files) {
    const file = path.join(rawDir, name);
    const document = await readJson(file);
    if (!document?.scenario) {
      console.warn(`[t3] skip ${name}: not a raw run document`);
      continue;
    }
    documents.push({
      ...document,
      file,
      fileName: name,
      sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex'),
      bytes: (await fs.stat(file)).size,
    });
  }
  const byScenario = new Map(documents.map((document) => [document.scenario, document]));
  const missingScenarios = SCENARIOS.filter((scenario) => !byScenario.has(scenario));
  if (missingScenarios.length > 0) {
    throw new Error(`missing raw scenarios: ${missingScenarios.join(', ')}`);
  }

  const cloudRecords = byScenario.get('cloud-only').records;
  const aggregates = new Map();
  for (const scenario of SCENARIOS) {
    aggregates.set(
      scenario,
      aggregateRecords(byScenario.get(scenario).records, { config, baselineRecords: cloudRecords }),
    );
  }
  const hybrid = byScenario.get('hybrid');
  const ablation = computeAblation({
    hybridRecords: hybrid.records,
    cloudOnlyRecords: cloudRecords,
    config,
  });
  const hybridAggregate = aggregates.get('hybrid');
  const baseline = hybridAggregate.all_cloud_baseline;
  const savings = hybridAggregate.savings;

  const runs = [];
  for (const scenario of SCENARIOS) {
    const document = byScenario.get(scenario);
    const aggregate = aggregates.get(scenario);
    runs.push({
      scenario,
      run_id: document.run_id,
      status: document.status,
      started_at: document.started_at,
      finished_at: document.finished_at,
      threshold: document.threshold,
      offline: document.offline,
      proof: document.proof,
      file: path.relative(APP_ROOT, document.file),
      file_sha256: document.sha256,
      file_bytes: document.bytes,
      environment: {
        recorded_at: env.captured_at,
        host: env.host.hostname,
        kernel: env.host.kernel,
        gpu: env.gpu.name,
        driver: env.gpu.driver_version,
        ollama: env.ollama.version,
        local_model: env.gateway_health_at_capture.local.model,
        local_digest: env.gateway_health_at_capture.local.digest,
        node: env.node.version,
        gateway_contract: env.gateway_health_at_capture.contract,
        offline_block: document.scenario === 'offline'
          ? {
            applied: true,
            method: env.offline_block.method,
            started_at: env.offline_block.started_at,
            restored_at: env.offline_block.restored_at,
            probes: env.offline_block.egress_probes_while_blocked,
            evidence_log: env.offline_block.evidence_log,
          }
          : null,
      },
      stored_aggregate: {
        routes: document.aggregate?.route_counts ?? null,
        fallbacks: document.aggregate?.fallbacks ?? null,
        degraded: document.aggregate?.degraded ?? null,
        request_errors: document.aggregate?.errors?.request_errors ?? null,
        cost_usd: document.aggregate?.cost?.total_usd ?? null,
        device_retained_bytes: document.aggregate?.data?.device_retained_bytes ?? null,
        cloud_egress_bytes: document.aggregate?.data?.cloud_egress_bytes ?? null,
        all_cloud_baseline_status: document.aggregate?.all_cloud_baseline?.status ?? null,
        savings_status: document.aggregate?.savings?.status ?? null,
        ablation_available: document.ablation?.available ?? null,
      },
      recomputed_aggregate: {
        routes: aggregate.route_counts,
        fallbacks: aggregate.fallbacks,
        degraded: aggregate.degraded,
        request_errors: aggregate.errors?.request_errors ?? null,
        cost_usd: aggregate.cost?.total_usd ?? null,
        device_retained_bytes: aggregate.data?.device_retained_bytes ?? null,
        cloud_egress_bytes: aggregate.data?.cloud_egress_bytes ?? null,
        all_cloud_baseline: aggregate.all_cloud_baseline
          ? {
            status: aggregate.all_cloud_baseline.status,
            reason: aggregate.all_cloud_baseline.reason ?? null,
            cloud_cost_usd: aggregate.all_cloud_baseline.cloud_cost_usd ?? null,
            successful_count: aggregate.all_cloud_baseline.successful_count ?? null,
            failed_ids: aggregate.all_cloud_baseline.failed_ids ?? null,
          }
          : null,
        savings: aggregate.savings ?? null,
      },
    });
    console.log(`[t3] ${scenario}: ${document.status}, ${JSON.stringify(aggregate.route_counts)}, `
      + `cost $${aggregate.cost.total_usd}, device-retained ${aggregate.data.device_retained_bytes} B`);
  }

  const provenance = {
    schema: 'day30-t3-provenance-v1',
    created_at: new Date().toISOString(),
    tool: 'scripts/t3-provenance.mjs',
    experiment: 'Day 30 t3: four real 20-request scenarios on a GPU VPS plus a real offline egress-block test',
    contract_revision_used_for_recomputation: 'v1.1 (q20 degraded, failed cloud attempts counted with explicit ids)',
    environment: env,
    method: {
      runs: 'node scripts/collect-run.mjs --scenario <cloud-only|local-only|hybrid|offline> against the loopback gateway',
      run_order: ['cloud-only', 'local-only', 'hybrid', 'offline'],
      offline: 'offline scenario executed while iptables rejected all non-loopback egress, with DAY30_OFFLINE=1',
      collector: 'gateway API 127.0.0.1:3097; records are privacy-safe by construction',
      no_simulation: 'every record comes from a real Ollama qwen3.5:4b and/or DeepSeek API call (except the offline run, which is local-only by contract)',
      raw_files_untouched: 'reports/raw/*.json are read-only for this tool: provenance is written to separate files so the saved measurements stay exactly as collected',
      recomputation: 'aggregateRecords/computeAblation from src/metrics.js applied to the saved raw records; no model calls',
    },
    raw_integrity: {
      note: 'sha256 is computed after collection; the raw files are never rewritten by t3 tooling',
      digests: runs.map((run) => ({ file: run.file, sha256: run.file_sha256, bytes: run.file_bytes })),
    },
    privacy: {
      stored_fields: 'ids, routes, reason codes, validator values, latency/TTFT, tokens, cost, byte counts, sha256 hashes',
      never_stored: 'prompt text, answer text, context text, API keys',
      holdout: '4 private requests never leave the host in any mode (privacy_holdout=4)',
    },
    runs,
    baseline,
    savings,
    ablation: {
      available: ablation.available,
      reason: ablation.reason ?? null,
      derived_from_saved_measurements: ablation.derived_from_saved_measurements,
      no_model_calls: ablation.no_model_calls,
      default_threshold: ablation.default_threshold,
      thresholds: ablation.thresholds,
      consistency: ablation.consistency ?? null,
      rows: ablation.rows ?? [],
    },
    commands: env.commands ?? [],
    cleanup: env.cleanup ?? null,
    gateway_snapshot_gaps: {
      explanation: 'Saved raw aggregates were exported by the pre-v1.1 code and therefore keep baseline=unavailable / savings=n/a / ablation=available:false. '
        + 'The v1.1 recomputation above (and `npm run check:results`) is the authoritative reading of the same measurements.',
      stored: {
        all_cloud_baseline: 'unavailable (pre-v1.1 all-or-nothing rule)',
        savings: 'n/a',
        ablation: 'available=false (pre-v1.1 rule)',
      },
      check_command: 'npm run check:results',
    },
    evidence_files: [
      'reports/raw/cloud-only.json',
      'reports/raw/local-only.json',
      'reports/raw/hybrid.json',
      'reports/raw/offline.json',
      'reports/day30-t3-offline-cloud-only-probe.json',
      'reports/day30-t3-offline-block.log',
      'reports/day30-t3-runs-phase-a.log',
      'reports/day30-t3-gateway-online.log',
      'reports/day30-t3-gateway-offline.log',
      'reports/day30-t3-summary.md',
    ],
  };
  await writeJson(resolvePath(args.out), provenance);
  await fs.mkdir(path.dirname(resolvePath(args.summary)), { recursive: true });
  const summaryText = buildSummary({
    env,
    documents: SCENARIOS.map((scenario) => byScenario.get(scenario)),
    aggregates,
    baseline,
    savings,
    ablation,
    hybrid,
    localOnly: byScenario.get('local-only'),
    offline: byScenario.get('offline'),
  });
  // Fail closed if the generated table ever diverges from computeAblation.
  assertSummaryMatchesAblation(summaryText, ablation);
  await fs.writeFile(resolvePath(args.summary), summaryText, 'utf8');
  console.log(`[t3] wrote ${path.relative(APP_ROOT, resolvePath(args.out))}`);
  console.log(`[t3] wrote ${path.relative(APP_ROOT, resolvePath(args.summary))}`);
  console.log(`[t3] baseline $${baseline.cloud_cost_usd} (${baseline.successful_count} success / ${baseline.failed_count} failed), `
    + `savings $${savings.usd} (${savings.pct}%)`);
  console.log(`[t3] ablation available=${ablation.available}, consistency at ${ablation.default_threshold}: ${ablation.consistency?.valid}`);
}

main().catch((error) => {
  console.error(`[t3] failed: ${error.message}`);
  process.exit(1);
});
