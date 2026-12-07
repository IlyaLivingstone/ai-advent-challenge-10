import test from 'node:test';
import assert from 'node:assert/strict';

import {
  revalidateResults,
  renderRevalidationSection,
} from '../src/lib/revalidate.js';

function makeResults() {
  const swap = {
    swapPeakBytes: 7_000_000_000,
    swapTotalBytes: 6_442_450_944,
    swapDeltaBytes: 500_000_000,
  };
  return {
    schemaVersion: 'day26-results/v1',
    generatedAt: '2026-12-07T18:25:21.035Z',
    durationMs: 1000,
    environment: {
      ramTotalBytes: 17_179_869_184,
      baseline: {
        occupiedBytes: 9_000_000_000,
        swapUsedBytes: 5_500_000_000,
        swapTotalBytes: 6_442_450_944,
      },
    },
    models: [
      {
        name: 'qwen:1.8b',
        disk: {
          weightsBytes: 1_120_235_328,
          blobChecks: [{ kind: 'weights', digest: 'sha256:aa' }],
        },
      },
      {
        name: 'deepseek-r1:8b',
        disk: {
          weightsBytes: 5_225_373_760,
          blobChecks: [{ kind: 'weights', digest: 'sha256:bb' }],
        },
      },
      {
        name: 'qwen2.5:14b',
        disk: {
          weightsBytes: 8_988_110_688,
          blobChecks: [{ kind: 'weights', digest: 'sha256:cc' }],
        },
      },
    ],
    scenarios: {
      coldWarm: [
        {
          model: 'qwen:1.8b',
          status: 'ok',
          warm: {
            genTps: { median: 27.91 },
            promptEvalTps: { median: 1000 },
          },
          ...swap,
        },
      ],
      longPrompt: [],
      quality: [],
      contextSweep: [],
      promptLengthSweep: [
        {
          model: 'qwen:1.8b',
          targetPromptTokens: 512,
          promptTokens: 523,
          ttftMs: 9620,
          genTps: 20.26,
          promptEvalTps: 79.58,
          peakModelFootprintBytes: 1_695_744,
          ollamaReportedSizeBytes: 2_549_872_640,
          memorySource: 'footprint',
          status: 'ok',
          ...swap,
        },
        {
          model: 'qwen:1.8b',
          targetPromptTokens: 2048,
          promptTokens: 2043,
          ttftMs: 57_886,
          genTps: 9.89,
          promptEvalTps: 36.78,
          peakModelFootprintBytes: 1_695_744,
          ollamaReportedSizeBytes: 2_549_872_640,
          memorySource: 'footprint',
          status: 'ok',
          ...swap,
        },
        {
          model: 'deepseek-r1:8b',
          targetPromptTokens: 512,
          promptTokens: 516,
          ttftMs: 64_700,
          genTps: 4.01,
          promptEvalTps: 9.3,
          peakModelFootprintBytes: 6_616_387_584,
          ollamaReportedSizeBytes: 6_536_429_568,
          memorySource: 'footprint',
          status: 'ok',
          ...swap,
        },
        {
          model: 'deepseek-r1:8b',
          targetPromptTokens: 2048,
          promptTokens: null,
          ttftMs: null,
          genTps: null,
          promptEvalTps: null,
          peakModelFootprintBytes: 6_607_675_392,
          ollamaReportedSizeBytes: 6_536_429_568,
          memorySource: 'footprint',
          status: 'failed',
          stopReason: 'timeout',
          ...swap,
        },
      ],
      modelSweep: [
        {
          model: 'deepseek-r1:8b',
          weightsBytes: 5_225_373_760,
          coldLoadMs: 3259,
          peakModelFootprintBytes: 6_017_630_208,
          status: 'ok',
          failReason: '',
          ...swap,
        },
        {
          model: 'qwen2.5:14b',
          weightsBytes: 8_988_110_688,
          coldLoadMs: null,
          peakModelFootprintBytes: 7_595_511_808,
          status: 'aborted',
          failReason: 'safety-guard: swapDelta>2GiB',
          swapDeltaBytes: 2_819_620_864,
        },
      ],
    },
    boundaries: {
      context: {
        slowdownStartNumCtx: null,
        slowdownStartPromptTokens: null,
        failureAtNumCtx: null,
        failureAtPromptTokens: null,
        criteria: 'docs/day26-contract.md §5.8',
        confidence: 'not-measured',
      },
      modelSize: {
        largestPassing: null,
        smallestFailing: null,
        estimatedMaxWeightsBytes: null,
        confidence: 'not-measured',
        note: '',
      },
    },
    warnings: ['swap_used_high for deepseek-r1:8b: 110.9% of total'],
    errors: [],
    notes: [],
  };
}

test('revalidate applies F1 absolute criteria to the first prompt-length point', () => {
  const { ok, results, missing } = revalidateResults(makeResults());
  assert.equal(ok, true);
  assert.deepEqual(missing, []);
  const deepseek512 = results.scenarios.promptLengthSweep.find(
    (point) => point.model === 'deepseek-r1:8b' && point.targetPromptTokens === 512,
  );
  assert.equal(deepseek512.slowdown, true);
  assert.ok(deepseek512.slowdownReasons.includes('ttft>60s'));
  assert.equal(deepseek512.baselineApplied, 'absolute-only');
  assert.equal(results.boundaries.context.slowdownStartPromptTokens, 512);
  assert.equal(
    results.boundaries.context.promptLengthByModel['deepseek-r1:8b'].slowdownStartPromptTokens,
    512,
  );
});

test('revalidate excludes implausibly small footprints (F3)', () => {
  const { results } = revalidateResults(makeResults());
  const qwenPoints = results.scenarios.promptLengthSweep.filter(
    (point) => point.model === 'qwen:1.8b',
  );
  for (const point of qwenPoints) {
    assert.equal(point.peakModelFootprintBytes, null);
    assert.equal(point.memorySource, 'footprint_unverified');
    assert.equal(point.rawSampledFootprintBytes, 1_695_744);
  }
  const deepseek = results.scenarios.promptLengthSweep.find(
    (point) => point.model === 'deepseek-r1:8b' && point.targetPromptTokens === 512,
  );
  assert.equal(deepseek.memorySource, 'footprint');
  assert.equal(deepseek.peakModelFootprintBytes, 6_616_387_584);
});

test('revalidate marks the 14b load as unconfirmed (F2)', () => {
  const { results } = revalidateResults(makeResults());
  const extra = results.scenarios.modelSweep.find((entry) => entry.model === 'qwen2.5:14b');
  assert.equal(extra.coldLoadMs, null);
  assert.equal(extra.loadConfirmed, false);
  assert.equal(extra.partialLoad, true);
  assert.ok(extra.footprintToWeightsRatio < 1);
  assert.equal(results.boundaries.modelSize.smallestFailing.loadConfirmed, false);
  assert.match(results.boundaries.modelSize.note, /полная загрузка не подтверждена/);
});

test('revalidate keeps swap percentages within 0..100 (F4)', () => {
  const { results } = revalidateResults(makeResults());
  const points = [
    ...results.scenarios.coldWarm,
    ...results.scenarios.contextSweep,
    ...results.scenarios.promptLengthSweep,
    ...results.scenarios.modelSweep,
  ];
  for (const point of points) {
    if (Number.isFinite(point.swapUsedPercent)) {
      assert.ok(point.swapUsedPercent >= 0 && point.swapUsedPercent <= 100);
    }
    assert.equal('swapUsedPercentOfBaselineTotal' in point, false);
  }
  assert.equal(
    results.warnings.some((warning) => warning.includes('110.9')),
    false,
  );
});

test('revalidation report section corrects the 14b load wording', () => {
  const { results } = revalidateResults(makeResults());
  const section = renderRevalidationSection(results);
  assert.match(section, /loadConfirmed=false/);
  assert.match(section, /Полная загрузка не подтверждена/);
  assert.match(section, /TTFT>60/);
  assert.equal(section.includes('модель загрузилась'), false);
});

test('revalidate reports missing data instead of inventing boundaries', () => {
  const empty = makeResults();
  empty.scenarios.promptLengthSweep = [];
  empty.scenarios.contextSweep = [];
  empty.scenarios.modelSweep = [];
  const { ok, missing } = revalidateResults(empty);
  assert.equal(ok, false);
  assert.equal(missing.length, 2);
});
