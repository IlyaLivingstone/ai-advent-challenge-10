#!/usr/bin/env node
/**
 * Independent verification of the Day 29 result artifacts.
 *
 * Recomputes every headline aggregate from the raw per-config runs (not from
 * day29-matrix.json), then checks that committed reports, verdicts and the
 * pre-registered selection agree. The raw directory is git-ignored and exists
 * only on the measurement host; this script is a reviewer tool for that host.
 *
 * Usage: node scripts/check-results.mjs [--raw-dir reports/raw]
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const rawFlag = args.indexOf('--raw-dir');
const RAW_DIR = rawFlag >= 0
  ? path.resolve(process.cwd(), args[rawFlag + 1])
  : path.join(ROOT, 'reports', 'raw');
const REPORTS = path.join(ROOT, 'reports');
const CONFIGS = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C1b'];
const MAIN = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
const VERDICTS = new Set(['correct', 'partial', 'incorrect', 'wrong_abstain']);

const problems = [];
const checks = [];

function check(name, actual, expected, tolerance = 0) {
  const ok = Number.isFinite(actual) && Number.isFinite(expected)
    ? Math.abs(actual - expected) <= tolerance
    : JSON.stringify(actual) === JSON.stringify(expected);
  checks.push({ name, ok, actual, expected });
  if (!ok) problems.push(`${name}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (sorted.length - 1) * p;
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

function mean(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  return finite.length > 0 ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null;
}

function wilson(successes, n, z = 1.96) {
  const p = successes / n;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return {
    n,
    successes,
    p: Math.round(p * 100) / 100,
    low: Math.round(Math.max(0, center - margin) * 1000) / 1000,
    high: Math.round(Math.min(1, center + margin) * 1000) / 1000,
  };
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function main() {
  const matrix = await readJson(path.join(REPORTS, 'day29-matrix.json'));
  const itemsPayload = await readJson(path.join(REPORTS, 'day29-items.json'));
  const verdictsPayload = await readJson(path.join(REPORTS, 'day29-verdicts.json'));
  const table = await readJson(path.join(REPORTS, 'day29-table.json'));
  const byConfig = new Map(matrix.configs.map((config) => [config.configId, config]));

  // 1. Matrix completeness.
  check('matrix: 7 configs', matrix.configs.length, 7);
  check('matrix: 70 items', itemsPayload.items.length, 70);
  for (const id of CONFIGS) {
    check(`${id}: 10 items`, itemsPayload.items.filter((item) => item.configId === id).length, 10);
    check(`${id}: config present`, Boolean(byConfig.get(id)), true);
  }
  check('verdicts: 70 rows', verdictsPayload.verdicts.length, 70);
  const verdictKeys = new Set(verdictsPayload.verdicts.map((entry) => `${entry.configId}/${entry.questionId}`));
  check('verdicts: 70 unique keys', verdictKeys.size, 70);
  for (const entry of verdictsPayload.verdicts) {
    check(`verdict ${entry.configId}/${entry.questionId} enum`, VERDICTS.has(entry.verdict), true);
  }

  // 2. Recompute every aggregate from raw runs.
  for (const id of CONFIGS) {
    const raw = await readJson(path.join(RAW_DIR, `${id}.json`));
    const items = raw.items;
    const accepted = items.filter((item) => item.status !== 'error');
    const config = byConfig.get(id);
    check(`${id}: raw items`, items.length, 10);
    check(`${id}: status answered`, items.filter((item) => item.status === 'answered').length, config.statusCounts.answered);
    check(`${id}: status abstain`, items.filter((item) => item.status === 'abstain').length, config.statusCounts.abstain);
    check(`${id}: status error`, items.filter((item) => item.status === 'error').length, config.statusCounts.error);
    check(`${id}: formatOk`, items.filter((item) => item.formatOk).length, config.formatOk);
    check(`${id}: correctAuto`, items.filter((item) => item.autoCorrect).length, config.correctAuto);
    check(`${id}: retries`, items.reduce((sum, item) => sum + (item.retryCount ?? 0), 0), config.retries);
    check(`${id}: retryExhausted`, items.filter((item) => item.retryExhausted).length, config.retryExhausted);
    check(`${id}: contextTruncated`, items.filter((item) => item.contextTruncated).length, config.contextTruncated);
    check(`${id}: promptTokensMax`, Math.max(...items.map((item) => item.promptTokens ?? 0)), config.promptTokensMax);
    check(`${id}: VRAM peak`, raw.memory?.gpu?.peakMiB, config.vramPeakMib);
    check(`${id}: RSS peak`, raw.memory?.rss?.peakMiB, config.rssPeakMib);
    check(`${id}: system RAM pct`, round(raw.memory?.system?.peakPct ?? NaN, 2), config.systemRamPeakPct, 0.01);
    check(`${id}: swap delta`, raw.memory?.system?.swapDeltaBytes, config.swapDeltaBytes);
    const offload = Math.min(...(raw.offload?.samples ?? [])
      .map((sample) => sample?.offloadPct)
      .filter((value) => Number.isFinite(value)));
    check(`${id}: GPU offload`, offload, config.gpuOffloadPct, 0.01);
    const ttfts = accepted.map((item) => item.ttftMs);
    const tps = accepted.map((item) => item.genTpsNative);
    const promptTps = accepted.map((item) => item.promptEvalTps);
    check(`${id}: TTFT p50`, round(percentile(ttfts, 0.5)), config.ttftMs.p50, 0.05);
    check(`${id}: TTFT p95`, round(percentile(ttfts, 0.95)), config.ttftMs.p95, 0.05);
    check(`${id}: gen tok/s`, round(mean(tps), 2), config.genTpsMean, 0.01);
    check(`${id}: prompt tok/s`, round(mean(promptTps), 2), config.promptEvalTpsMean, 0.01);
    check(`${id}: latency mean`, round(mean(items.map((item) => item.e2eLatencyMs))), config.latencyMeanMs, 0.6);

    // Manual verdict counts must match the verdict file and items file.
    const rows = verdictsPayload.verdicts.filter((entry) => entry.configId === id);
    const correct = rows.filter((entry) => entry.verdict === 'correct').length;
    check(`${id}: correct_manual`, correct, config.correctManual);
    check(`${id}: manualReviewed`, rows.length, config.manualReviewed);
    check(`${id}: verdict counts`, {
      correct,
      partial: rows.filter((entry) => entry.verdict === 'partial').length,
      incorrect: rows.filter((entry) => entry.verdict === 'incorrect').length,
      wrong_abstain: rows.filter((entry) => entry.verdict === 'wrong_abstain').length,
      unreviewed: 10 - rows.length,
    }, config.verdictCounts);
    const interval = wilson(correct, 10);
    check(`${id}: Wilson CI`, {
      low: interval.low,
      high: interval.high,
    }, {
      low: config.correctManualInterval?.low,
      high: config.correctManualInterval?.high,
    });
    for (const row of rows) {
      const item = itemsPayload.items.find((entry) => (
        entry.configId === row.configId && entry.questionId === row.questionId
      ));
      check(`${id}/${row.questionId}: item verdict`, item?.manualVerdict, row.verdict);
    }
  }

  // 3. Selection and drift must follow the frozen rules.
  const gatePassing = matrix.configs.filter((config) => (
    config.series !== 'drift-check' && config.qualityGatesPass === true
  ));
  const sorted = [...gatePassing].sort((left, right) => (
    (right.correctManual - left.correctManual)
    || (right.correctAuto - left.correctAuto)
    || ((left.vramPeakMib ?? Infinity) - (right.vramPeakMib ?? Infinity))
    || ((left.rssPeakMib ?? Infinity) - (right.rssPeakMib ?? Infinity))
    || ((left.ttftP50Ms ?? Infinity) - (right.ttftP50Ms ?? Infinity))
    || ((right.genTpsMean ?? 0) - (left.genTpsMean ?? 0))
    || left.configId.localeCompare(right.configId)
  ));
  const winner = sorted[0];
  const budgetPool = gatePassing.filter((config) => config.correctManual >= winner.correctManual - 1);
  const budget = [...budgetPool].sort((left, right) => (
    ((left.vramPeakMib ?? Infinity) - (right.vramPeakMib ?? Infinity))
    || ((left.ttftP50Ms ?? Infinity) - (right.ttftP50Ms ?? Infinity))
    || ((right.genTpsMean ?? 0) - (left.genTpsMean ?? 0))
  ))[0];
  check('selection: primary', matrix.selection.primary?.configId, winner.configId);
  check('selection: budget', matrix.selection.budget?.configId, budget.configId);
  check('selection: status', matrix.selection.status, 'decided');
  check('selection: table primary', table.selection.primary?.configId, winner.configId);
  check('selection: table budget', table.selection.budget?.configId, budget.configId);
  check('gates: G7', matrix.gates.G7.status, 'pass');
  check('gates: G6', matrix.gates.G6.status, 'pass');
  check('drift: status', matrix.driftCheck.status, 'pass');
  const c1 = byConfig.get('C1');
  const c1b = byConfig.get('C1b');
  check('drift: correct equal', c1.correctManual, c1b.correctManual);
  check('drift: gen delta <=10%', Math.abs((c1b.genTpsMean - c1.genTpsMean) / c1.genTpsMean) <= 0.1, true);
  check('drift: vram delta <=5%', Math.abs((c1b.vramPeakMib - c1.vramPeakMib) / c1.vramPeakMib) <= 0.05, true);

  // 4. Axis decisions must match the frozen numeric rules.
  const axes = matrix.selection.axisDecisions ?? {};
  const c2 = byConfig.get('C2');
  const c3 = byConfig.get('C3');
  const c4 = byConfig.get('C4');
  const c5 = byConfig.get('C5');
  const c6 = byConfig.get('C6');
  check('axis quantization: decision', axes.quantization?.decision, c2.correctManual - c1.correctManual >= 1 && c2.qualityGatesPass ? 'Q8_0' : 'Q4_K_M');
  check('axis quantization: gain', axes.quantization?.qualityGainC2MinusC1, c2.correctManual - c1.correctManual);
  check('axis quantization: vram delta', axes.quantization?.vramDeltaMiB, c2.vramPeakMib - c1.vramPeakMib);
  check('axis smaller model: decision', axes.smallerModel?.decision, c3.correctManual >= c1.correctManual - 1 && c3.vramPeakMib / c1.vramPeakMib <= 0.75 && c3.qualityGatesPass ? 'Q4_K_M_2b' : 'Q4_K_M_4b');
  check('axis smaller model: loss', axes.smallerModel?.lossC1MinusC3, c1.correctManual - c3.correctManual);
  check('axis context: decision', axes.contextWindow?.decision, c4.correctManual >= c1.correctManual && c4.contextTruncated === 0 && (c4.vramPeakMib <= c1.vramPeakMib || c4.ttftP50Ms <= 0.95 * c1.ttftP50Ms) ? '6144' : '8192');
  check('axis context: correct equal', axes.contextWindow?.correctC4, c1.correctManual);
  check('axis prompt: decision', axes.prompt?.decision, c5.correctManual >= c1.correctManual && c5.qualityGatesPass && (c5.ttftP50Ms <= 0.95 * c1.ttftP50Ms || c5.genTpsMean >= 1.05 * c1.genTpsMean) ? 'strict-compact-v2' : 'strict-v1');
  check('axis prompt: correct C5', axes.prompt?.correctC5, c5.correctManual);
  check('axis memory: decision', axes.memoryTradeoff?.decision, c6.correctManual >= c1.correctManual && c6.vramPeakMib <= c1.vramPeakMib ? 'smaller_high_precision_dominates'
    : (c3.correctManual >= c1.correctManual - 1 && c3.vramPeakMib / c1.vramPeakMib <= 0.75 ? 'smaller_model'
      : (c1.correctManual >= c3.correctManual + 2 && c1.vramPeakMib / c3.vramPeakMib <= 2 ? 'compress_larger' : 'numeric_tradeoff')));
  check('axis memory: correct C6', axes.memoryTradeoff?.correctC6, c6.correctManual);

  const failed = checks.filter((entry) => !entry.ok);
  process.stdout.write(`${JSON.stringify({
    ok: failed.length === 0,
    checks: checks.length,
    failed: failed.length,
    primary: winner.configId,
    budget: budget.configId,
    problems,
  }, null, 2)}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(`[check-results] ${error?.message ?? error}\n`);
  process.exit(1);
});
