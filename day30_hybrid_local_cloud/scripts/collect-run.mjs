/**
 * Run one full scenario against a running gateway and save a privacy-safe raw
 * file for t3/t4 (reports/raw/<scenario>.json by default).
 *
 * Usage:
 *   node scripts/collect-run.mjs --scenario hybrid
 *   node scripts/collect-run.mjs --scenario offline --out reports/raw/offline.json
 *
 * This helper never sends prompt/answer text to disk: it saves the gateway's
 * privacy-safe records, aggregate and ablation only.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { APP_ROOT } from '../src/config.js';
import { rawRunDocumentFromResults } from '../src/export.js';

function parseArgs(argv) {
  const args = { baseUrl: 'http://127.0.0.1:3097', threshold: undefined, out: null, scenario: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[index];
    };
    if (arg === '--scenario') args.scenario = next();
    else if (arg === '--base-url') args.baseUrl = next();
    else if (arg === '--threshold') args.threshold = Number(next());
    else if (arg === '--out') args.out = next();
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/collect-run.mjs --scenario <local-only|cloud-only|hybrid|offline> [--base-url URL] [--threshold T] [--out FILE]');
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (!args.scenario) throw new Error('--scenario is required');
  return args;
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${pathname}: HTTP ${response.status} ${data.error ?? ''} ${data.message ?? ''}`);
  }
  return data;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const body = { scenario: args.scenario };
  if (Number.isFinite(args.threshold)) body.threshold = args.threshold;
  const started = await request(args.baseUrl, '/api/runs', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const runId = started.run.id;
  console.log(`[collect] run ${runId} scenario=${args.scenario} threshold=${started.run.threshold}`);

  let snapshot = started.run;
  while (snapshot.status === 'running') {
    await sleep(1000);
    const current = await request(args.baseUrl, `/api/runs/${encodeURIComponent(runId)}`);
    snapshot = current.run;
    const done = snapshot.progress?.completed ?? 0;
    process.stdout.write(`\r[collect] ${done}/${snapshot.progress?.total ?? 20} · ${snapshot.progress?.current ?? ''}   `);
  }
  process.stdout.write('\n');
  console.log(`[collect] status=${snapshot.status} errors=${snapshot.errors_count ?? 0}`);

  const results = await request(args.baseUrl, `/api/runs/${encodeURIComponent(runId)}/results`);
  let ablation = null;
  if (snapshot.scenario === 'hybrid') {
    try {
      ablation = await request(args.baseUrl, `/api/runs/${encodeURIComponent(runId)}/ablation`);
    } catch (error) {
      console.warn(`[collect] ablation unavailable: ${error.message}`);
    }
  }
  const outPath = args.out
    ? path.resolve(APP_ROOT, args.out)
    : path.resolve(APP_ROOT, 'reports/raw', `${args.scenario}.json`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  let health = null;
  try {
    health = await request(args.baseUrl, '/health');
  } catch (error) {
    console.warn(`[collect] health snapshot unavailable: ${error.message}`);
  }
  const document = rawRunDocumentFromResults({
    run: results.run,
    records: results.records,
    aggregate: results.aggregate,
    ablation,
    provenance: {
      collected_at: new Date().toISOString(),
      collected_by: 'scripts/collect-run.mjs',
      base_url: args.baseUrl,
      gateway_contract: health?.contract ?? null,
      local: health
        ? {
          model: health.local?.model ?? null,
          expected_digest: health.local?.expected_digest ?? null,
          digest: health.local?.digest ?? null,
          model_present: health.local?.model_present ?? null,
          base_url: health.local?.base_url ?? null,
        }
        : null,
      cloud: health
        ? {
          available: health.cloud?.available ?? null,
          reason: health.cloud?.reason ?? null,
          model: health.cloud?.model ?? null,
        }
        : null,
      offline: health?.offline ?? null,
      host: os.hostname(),
      node: process.version,
      note: 'GPU/Ollama version/date provenance must be added by the t3 operator if not present in /health.',
    },
  });
  await fs.writeFile(outPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.log(`[collect] saved ${outPath}`);
}

main().catch((error) => {
  console.error(`[collect] failed: ${error.message}`);
  process.exit(1);
});
