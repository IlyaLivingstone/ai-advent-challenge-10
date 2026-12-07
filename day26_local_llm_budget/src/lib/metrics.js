import { CRITERIA, GIB } from './constants.js';
import { maxOf, median, minOf, round, summarize } from './util.js';

export const NS_PER_MS = 1e6;
export const NS_PER_SECOND = 1e9;

/** Convert one Ollama final NDJSON chunk into normalized metrics. */
export function computeRunMetrics(response, { ttftMs = null, wallMs = null } = {}) {
  const loadDurationMs = round((response.load_duration ?? 0) / NS_PER_MS, 0);
  const promptEvalDurationMs = round((response.prompt_eval_duration ?? 0) / NS_PER_MS, 0);
  const evalDurationMs = round((response.eval_duration ?? 0) / NS_PER_MS, 0);
  const totalDurationMs = round((response.total_duration ?? wallMs ?? 0) / NS_PER_MS, 0);
  const promptEvalCount = Number.isFinite(response.prompt_eval_count) ? response.prompt_eval_count : null;
  const evalCount = Number.isFinite(response.eval_count) ? response.eval_count : null;

  const promptEvalTps =
    promptEvalCount !== null && promptEvalDurationMs > 0
      ? round(promptEvalCount / (promptEvalDurationMs / 1000))
      : null;
  const genTps =
    evalCount !== null && evalDurationMs > 0 ? round(evalCount / (evalDurationMs / 1000)) : null;
  const wallGenMs = Math.max(0, totalDurationMs - loadDurationMs - promptEvalDurationMs);
  const wallGenTps = evalCount !== null && wallGenMs > 0 ? round(evalCount / (wallGenMs / 1000)) : null;

  return {
    loadDurationMs,
    promptEvalDurationMs,
    evalDurationMs,
    totalDurationMs,
    promptEvalCount,
    evalCount,
    doneReason: response.done_reason ?? '',
    ttftMs: Number.isFinite(ttftMs) ? Math.round(ttftMs) : null,
    wallMs: Number.isFinite(wallMs) ? Math.round(wallMs) : null,
    promptEvalTps,
    genTps,
    wallGenTps,
  };
}

/** Aggregate several measured warm runs (median + min/max). */
export function summarizeRuns(runs) {
  const valid = (runs ?? []).filter(Boolean);
  return {
    runs: valid.length,
    loadDurationMsMedian: summarize(valid.map((run) => run.loadDurationMs)).median,
    ttftMs: summarize(valid.map((run) => run.ttftMs)),
    genTps: summarize(valid.map((run) => run.genTps)),
    wallGenTps: summarize(valid.map((run) => run.wallGenTps)),
    promptEvalTps: summarize(valid.map((run) => run.promptEvalTps)),
    totalMs: summarize(valid.map((run) => run.totalMs)),
    evalCounts: valid.map((run) => run.evalCount),
  };
}

/**
 * "Noticeable slowdown" criteria from contract §5.8:
 * gen ≤70% baseline OR prompt eval ≤50% baseline OR TTFT >60 s OR fixed
 * 64-token generation >60 s.
 */
export function checkSlowdown(point, baseline) {
  const reasons = [];
  if (baseline?.genTps && Number.isFinite(point?.genTps) && point.genTps <= CRITERIA.slowdownGenRatio * baseline.genTps) {
    reasons.push('genTps<=70% baseline');
  }
  if (
    baseline?.promptEvalTps &&
    Number.isFinite(point?.promptEvalTps) &&
    point.promptEvalTps <= CRITERIA.slowdownPromptRatio * baseline.promptEvalTps
  ) {
    reasons.push('promptEvalTps<=50% baseline');
  }
  if (Number.isFinite(point?.ttftMs) && point.ttftMs > CRITERIA.slowdownTtftMs) {
    reasons.push('ttft>60s');
  }
  if (Number.isFinite(point?.evalDurationMs) && point.evalDurationMs > CRITERIA.slowdownFixedGenMs) {
    reasons.push('fixed generation>60s');
  }
  return { slow: reasons.length > 0, reasons };
}

export function roundTo(value, digits = 2) {
  return round(value, digits);
}

/**
 * "Operational failure" for context/model boundaries. Inputs are already
 * normalized scenario values; `errorCode` is a short code, never prompt text.
 */
export function checkOperationalFailure({
  errorCode = null,
  timedOut = false,
  occupiedPeakBytes = null,
  ramTotalBytes = null,
  swapDeltaBytes = null,
  swapPeakBytes = null,
  swapTotalBytes = null,
  genTps = null,
  memoryFreePercent = null,
  runnerKilled = false,
  // On this machine baseline swap is already ~88% of total, so the ratio is
  // recorded as a warning in reports; failure uses the contract's primary
  // swap-delta criterion (and the safety guard).
  checkSwapUsedRatio = false,
} = {}) {
  const reasons = [];
  if (errorCode) reasons.push(`error:${errorCode}`);
  if (timedOut) reasons.push('timeout>300s');
  if (
    Number.isFinite(occupiedPeakBytes) &&
    Number.isFinite(ramTotalBytes) &&
    ramTotalBytes > 0 &&
    occupiedPeakBytes >= CRITERIA.failureOccupiedRatio * ramTotalBytes
  ) {
    reasons.push('occupied>=95%');
  }
  if (Number.isFinite(swapDeltaBytes) && swapDeltaBytes > CRITERIA.failureSwapDeltaBytes) {
    reasons.push('swapDelta>2GiB');
  }
  if (
    checkSwapUsedRatio &&
    Number.isFinite(swapPeakBytes) &&
    Number.isFinite(swapTotalBytes) &&
    swapTotalBytes > 0 &&
    swapPeakBytes >= CRITERIA.failureOccupiedRatio * swapTotalBytes
  ) {
    reasons.push('swapUsed>=95%');
  }
  if (Number.isFinite(genTps) && genTps < CRITERIA.failureMinGenTps) reasons.push('genTps<1');
  if (Number.isFinite(memoryFreePercent) && memoryFreePercent < CRITERIA.failureMemoryFreePercent) {
    reasons.push('memoryFree<5%');
  }
  if (runnerKilled) reasons.push('runnerKilled');
  return { failed: reasons.length > 0, reasons };
}

/** Safety guard values already normalized to bytes. */
export function checkSafetyGuard({ occupiedBytes, availableBytes, swapDeltaBytes, ramTotalBytes }) {
  const reasons = [];
  if (
    Number.isFinite(occupiedBytes) &&
    Number.isFinite(ramTotalBytes) &&
    ramTotalBytes > 0 &&
    occupiedBytes >= CRITERIA.failureOccupiedRatio * ramTotalBytes
  ) {
    reasons.push('occupied>=95%');
  }
  if (Number.isFinite(swapDeltaBytes) && swapDeltaBytes > CRITERIA.safetySwapDeltaBytes) {
    reasons.push('swapDelta>2GiB');
  }
  if (Number.isFinite(availableBytes) && availableBytes < CRITERIA.safetyAvailableBytes) {
    reasons.push('available<512MiB');
  }
  return { triggered: reasons.length > 0, reasons };
}

/**
 * Explicit load evidence for a model-sweep entry (finding F2).
 * A runner footprint smaller than the weights layer (or a missing cold load
 * duration) must not be reported as a confirmed full load.
 */
export function annotateLoadEvidence(entry, weightsBytes = entry?.weightsBytes) {
  if (!entry || typeof entry !== 'object') return entry;
  const weights = Number.isFinite(weightsBytes) ? weightsBytes : entry.weightsBytes;
  const footprint = entry.peakModelFootprintBytes;
  const coldLoad = entry.coldLoadMs;
  const ratio =
    Number.isFinite(footprint) && Number.isFinite(weights) && weights > 0
      ? round(footprint / weights, 4)
      : null;
  const footprintVsWeightsBytes =
    Number.isFinite(footprint) && Number.isFinite(weights) ? footprint - weights : null;
  const footprintAtLeastWeights = ratio !== null ? ratio >= 1 : null;
  const loadConfirmed =
    Number.isFinite(coldLoad) &&
    coldLoad > 0 &&
    (ratio === null || ratio >= 0.95);
  const partialLoad =
    ratio !== null && ratio < 0.95;
  entry.weightsBytes = weights ?? null;
  entry.footprintToWeightsRatio = ratio;
  entry.footprintVsWeightsBytes = footprintVsWeightsBytes;
  entry.footprintAtLeastWeights = footprintAtLeastWeights;
  entry.loadConfirmed = loadConfirmed;
  entry.partialLoad = partialLoad;
  entry.loadEvidence =
    `coldLoadMs=${Number.isFinite(coldLoad) ? coldLoad : 'null'}, ` +
    `footprint=${Number.isFinite(footprint) ? footprint : 'null'} B, ` +
    `weights=${Number.isFinite(weights) ? weights : 'null'} B, ` +
    `footprint/weights=${ratio !== null ? `${round(ratio * 100, 1)}%` : 'null'}, ` +
    `loadConfirmed=${loadConfirmed}`;
  return entry;
}

/** Determinism check: eval_count of 3 warm runs differs by ≤5%. */
export function checkDeterminism(counts) {
  const list = (counts ?? []).filter(Number.isFinite);
  if (list.length < 2) return { deterministic: null, spreadPct: null };
  const med = median(list);
  const spread = med > 0 ? ((maxOf(list) - minOf(list)) / med) * 100 : null;
  return { deterministic: spread !== null && spread <= CRITERIA.determinismEvalCountRatio * 100, spreadPct: round(spread, 1) };
}

export function bytesToGib(bytes) {
  return round(bytes / GIB, 2);
}
