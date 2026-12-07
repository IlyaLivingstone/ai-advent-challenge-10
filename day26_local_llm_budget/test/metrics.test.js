import test from 'node:test';
import assert from 'node:assert/strict';

import {
  annotateLoadEvidence,
  checkDeterminism,
  checkOperationalFailure,
  checkSlowdown,
  computeRunMetrics,
  summarizeRuns,
} from '../src/lib/metrics.js';

const response = {
  load_duration: 2e9,
  prompt_eval_duration: 2e9,
  prompt_eval_count: 100,
  eval_duration: 12.257e9,
  eval_count: 64,
  total_duration: 16.257e9,
  done_reason: 'stop',
};

test('computeRunMetrics separates prompt-eval and generation tok/s', () => {
  const metrics = computeRunMetrics(response, { ttftMs: 500.4, wallMs: 16_300 });
  assert.equal(metrics.loadDurationMs, 2000);
  assert.equal(metrics.promptEvalDurationMs, 2000);
  assert.equal(metrics.evalDurationMs, 12257);
  assert.equal(metrics.totalDurationMs, 16257);
  assert.equal(metrics.promptEvalTps, 50);
  assert.equal(metrics.genTps, 5.22);
  assert.equal(metrics.wallGenTps, 5.22);
  assert.equal(metrics.ttftMs, 500);
  assert.equal(metrics.doneReason, 'stop');
});

test('summarizeRuns returns median, min and max', () => {
  const summary = summarizeRuns([
    { loadDurationMs: 100, ttftMs: 10, genTps: 5, promptEvalTps: 50, totalMs: 1000, evalCount: 64 },
    { loadDurationMs: 120, ttftMs: 20, genTps: 7, promptEvalTps: 60, totalMs: 1100, evalCount: 64 },
    { loadDurationMs: 110, ttftMs: 30, genTps: 6, promptEvalTps: 55, totalMs: 1200, evalCount: 64 },
  ]);
  assert.equal(summary.runs, 3);
  assert.equal(summary.genTps.median, 6);
  assert.equal(summary.genTps.min, 5);
  assert.equal(summary.genTps.max, 7);
  assert.equal(summary.loadDurationMsMedian, 110);
  assert.deepEqual(summary.evalCounts, [64, 64, 64]);
});

test('checkSlowdown implements the 70/50 percent, TTFT and fixed-generation rules', () => {
  const baseline = { genTps: 10, promptEvalTps: 100 };
  const slow = checkSlowdown(
    { genTps: 7, promptEvalTps: 50, ttftMs: 60_001, evalDurationMs: 60_001 },
    baseline,
  );
  assert.equal(slow.slow, true);
  assert.equal(slow.reasons.length, 4);

  const fine = checkSlowdown(
    { genTps: 8, promptEvalTps: 60, ttftMs: 1000, evalDurationMs: 1000 },
    baseline,
  );
  assert.equal(fine.slow, false);
  assert.deepEqual(fine.reasons, []);
});

test('checkSlowdown applies absolute TTFT criterion without a baseline (F1)', () => {
  const absolute = checkSlowdown({ ttftMs: 64_700 }, {});
  assert.equal(absolute.slow, true);
  assert.deepEqual(absolute.reasons, ['ttft>60s']);
});

test('annotateLoadEvidence marks a partial load as unconfirmed (F2)', () => {
  const partial = annotateLoadEvidence(
    { model: 'qwen2.5:14b', weightsBytes: 8_988_110_688, coldLoadMs: null, peakModelFootprintBytes: 7_595_511_808 },
    8_988_110_688,
  );
  assert.equal(partial.loadConfirmed, false);
  assert.equal(partial.partialLoad, true);
  assert.ok(partial.footprintToWeightsRatio < 1);
  const full = annotateLoadEvidence(
    { model: 'x', weightsBytes: 1000, coldLoadMs: 2000, peakModelFootprintBytes: 1500 },
    1000,
  );
  assert.equal(full.loadConfirmed, true);
  assert.equal(full.partialLoad, false);
});

test('checkOperationalFailure covers errors, memory, swap and throughput', () => {
  const ram = 16 * 1024 ** 3;
  const failure = checkOperationalFailure({
    errorCode: 'oom',
    occupiedPeakBytes: Math.ceil(ram * 0.95),
    ramTotalBytes: ram,
    swapDeltaBytes: 3 * 1024 ** 3,
    genTps: 0.5,
    memoryFreePercent: 2,
  });
  assert.equal(failure.failed, true);
  assert.ok(failure.reasons.length >= 5);

  const ok = checkOperationalFailure({
    occupiedPeakBytes: 1,
    ramTotalBytes: ram,
    swapDeltaBytes: 0,
    genTps: 5,
    memoryFreePercent: 50,
  });
  assert.equal(ok.failed, false);
});

test('checkDeterminism uses the 5% eval_count spread', () => {
  assert.equal(checkDeterminism([100, 100, 100]).deterministic, true);
  assert.equal(checkDeterminism([100, 103, 104]).deterministic, true);
  assert.equal(checkDeterminism([100, 120, 140]).deterministic, false);
});
