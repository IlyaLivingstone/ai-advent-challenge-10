import test from 'node:test';
import assert from 'node:assert/strict';

import { openProject } from '../src/lib/project.js';
import { buildConfigIndex } from '../src/lib/matrix.js';
import {
  aggregateMatrix,
  buildAggregate,
  computeAxisDecisions,
  computeDrift,
  mean,
  percentile,
  selectConfiguration,
  wilsonInterval,
} from '../src/lib/aggregate.js';
import { allCorrectVerdicts, makeItem, makeRaw } from './helpers.js';
import { VRAM_GATE_MIB } from '../src/lib/memory.js';

const QUESTION_IDS = ['q01', 'q02', 'q03', 'q04', 'q05', 'q06', 'q07', 'q08', 'q09', 'q10'];

function verdictsFor(configs, correctness) {
  const verdicts = [];
  for (const config of configs) {
    const count = correctness[config.id] ?? 10;
    for (const [index, itemId] of QUESTION_IDS.entries()) {
      verdicts.push({
        configId: config.id,
        questionId: itemId,
        verdict: index < count ? 'correct' : 'partial',
      });
    }
  }
  return { schemaVersion: 1, reviewer: 'test-evaluator', verdicts };
}

function memoryWith({ vram = 4600, rss = 4000, peakPct = 40, swap = 0 } = {}) {
  return {
    samples: 100,
    errors: 0,
    durationMs: 600_000,
    gpu: {
      available: true,
      name: 'NVIDIA RTX A4000',
      totalMiB: 16376,
      driver: '550.54.15',
      baselineUsedMiB: 400,
      peakUsedMiB: 400 + vram,
      peakMiB: vram,
      computePeakMiB: vram - 100,
      sampleCount: 100,
    },
    rss: { available: true, peakMiB: rss, hwmMiB: rss + 100, sampleCount: 100, pidsMax: 1 },
    system: {
      available: true,
      totalGiB: 31.2,
      peakPct,
      peakGiB: 12.5,
      swapDeltaBytes: swap,
      sampleCount: 100,
    },
    oomDetected: false,
    baseline: {},
  };
}

function rawsFor(project, perConfig = {}) {
  const index = buildConfigIndex(project.matrix);
  return [...index.values()].map((config) => {
    const override = perConfig[config.id] ?? {};
    const items = override.items
      ?? QUESTION_IDS.map((questionId, position) => makeItem(config.id, questionId, {
        ...(override.itemOverrides ?? {}),
        ttftMs: override.ttft ?? position + 300,
      }));
    return makeRaw(config, {
      items,
      memory: override.memory ?? memoryWith(),
      partial: override.partial ?? false,
    });
  });
}

async function scenario(perConfig = {}, correctness = {}, { withVerdicts = true, privacy = null } = {}) {
  const project = await openProject();
  const index = buildConfigIndex(project.matrix);
  const configs = [...index.values()];
  const raws = rawsFor(project, perConfig);
  const verdictsFile = withVerdicts ? verdictsFor(configs, correctness) : null;
  const matrix = aggregateMatrix({
    raws,
    matrix: project.matrix,
    evaluation: project.evaluation,
    verdictsFile,
    privacy: privacy ?? { ok: true, checkedFiles: [], errors: [] },
    matrixSha256: project.matrixSha256,
    evaluationSha256: project.evaluationSha256,
  });
  return { project, matrix, configs, raws };
}

test('wilsonInterval / percentile / mean are deterministic', () => {
  const interval = wilsonInterval(9, 10);
  assert.equal(interval.n, 10);
  assert.equal(interval.successes, 9);
  assert.ok(interval.low < 0.9 && interval.high > 0.9);
  assert.equal(interval.low, 0.596);
  assert.equal(interval.high, 0.982);
  assert.equal(wilsonInterval(0, 0), null);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([5], 0.95), 5);
  assert.equal(percentile([], 0.5), null);
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(mean([]), null);
});

test('buildAggregate: counts, retries, errors and metrics are privacy-safe', async () => {
  const project = await openProject();
  const index = buildConfigIndex(project.matrix);
  const config = index.get('C1');
  const items = QUESTION_IDS.map((questionId, position) => makeItem(config.id, questionId, {
    status: position === 0 ? 'error' : 'answered',
    errorCode: position === 0 ? 'timeout' : null,
    errorClass: position === 0 ? 'terminal' : null,
    autoCorrect: position !== 0,
    formatOk: position !== 0,
    retryCount: position === 1 ? 2 : 0,
    retryCodes: position === 1 ? ['invalid_json', 'schema_invalid'] : [],
    ttftMs: position === 0 ? null : 100 + position,
    promptTokens: position === 0 ? null : 1000 + position,
    genTpsNative: position === 2 ? null : 20 + position,
    e2eLatencyMs: 400 + position,
    contextTruncated: position === 3,
  }));
  const raw = makeRaw(config, { items });
  const aggregate = buildAggregate({
    raw,
    matrix: project.matrix,
    evaluation: project.evaluation,
  });
  assert.equal(aggregate.itemCount, 10);
  assert.equal(aggregate.statusCounts.error, 1);
  assert.equal(aggregate.errors, 1);
  assert.deepEqual(aggregate.errorCodes, { timeout: 1 });
  assert.equal(aggregate.formatOk, 9);
  assert.equal(aggregate.correctAuto, 9);
  assert.equal(aggregate.retries, 2);
  assert.equal(aggregate.itemsWithRetries, 1);
  assert.equal(aggregate.contextTruncated, 1);
  assert.equal(aggregate.correctManual, null);
  assert.equal(aggregate.manualComplete, false);
  assert.equal(aggregate.gates.G1.status, 'pass');
  assert.equal(aggregate.gates.G2.status, 'fail');
  assert.equal(aggregate.gates.G3.status, 'fail');
  assert.equal(aggregate.gates.G5.status, 'pass');
  assert.equal(aggregate.qualityGatesPass, false);
  assert.equal(aggregate.ttftMs.n, 9);
  assert.equal(aggregate.promptTokensMax, 1009);
  assert.equal(Object.hasOwn(aggregate, 'answer'), false);
});

test('aggregateMatrix: without manual verdicts the selection stays pending', async () => {
  const { matrix } = await scenario({}, {}, { withVerdicts: false });
  assert.equal(matrix.selection.status, 'pending_manual_review');
  assert.equal(matrix.selection.primary, null);
  assert.equal(matrix.selection.manualComplete, false);
  for (const config of matrix.configs) {
    assert.equal(config.correctManual, null);
    assert.equal(config.correctManualInterval, null);
  }
  assert.match(matrix.selection.rationale.join(' '), /Ручная разметка не завершена/);
});

test('aggregateMatrix: lexicographic selection and budget pick with numbers', async () => {
  const { matrix } = await scenario(
    {
      C1: { memory: memoryWith({ vram: 4000 }), ttft: 300 },
      C2: { memory: memoryWith({ vram: 7000 }), ttft: 320 },
      C3: { memory: memoryWith({ vram: 2000 }), ttft: 500 },
      C4: { memory: memoryWith({ vram: 4200 }), ttft: 290 },
      C5: { memory: memoryWith({ vram: 5000 }), ttft: 280 },
      C6: { memory: memoryWith({ vram: 4500 }), ttft: 310 },
      C1b: { memory: memoryWith({ vram: 4000 }), ttft: 300 },
    },
    { C1: 9, C2: 9, C3: 7, C4: 9, C5: 10, C6: 9, C1b: 9 },
  );
  assert.equal(matrix.selection.status, 'decided');
  assert.equal(matrix.selection.primary.configId, 'C5');
  assert.equal(matrix.selection.primary.correctManual, 10);
  assert.equal(matrix.selection.primary.vramPeakMib, 5000);
  assert.equal(matrix.selection.budget.configId, 'C1');
  assert.equal(matrix.selection.budget.correctManual, 9);
  assert.equal(matrix.selection.g7Status, 'pass');
  assert.match(matrix.selection.rationale[0], /Лучшая по правилу: C5/);

  const axes = matrix.selection.axisDecisions;
  assert.equal(axes.quantization.decision, 'Q4_K_M');
  assert.equal(axes.quantization.qualityGainC2MinusC1, 0);
  assert.equal(axes.smallerModel.decision, 'Q4_K_M_4b');
  assert.equal(axes.smallerModel.lossC1MinusC3, 2);
  assert.match(axes.smallerModel.note, /не замена 4b/);
  assert.equal(axes.contextWindow.decision, '8192');
  assert.equal(axes.prompt.decision, 'strict-compact-v2');
  assert.equal(axes.memoryTradeoff.decision, 'compress_larger');

  const decisionMap = Object.fromEntries(matrix.configs.map((config) => [config.configId, config.decision]));
  assert.equal(decisionMap.C5, 'primary');
  assert.equal(decisionMap.C1, 'budget');
  assert.equal(decisionMap.C2, 'candidate');
});

test('aggregateMatrix: a G4 failure excludes a config and the axis rule uses the gate', async () => {
  const { matrix } = await scenario(
    {
      C2: { memory: memoryWith({ vram: VRAM_GATE_MIB + 1000 }) },
    },
    { C1: 9, C2: 10, C3: 8, C4: 9, C5: 10, C6: 9, C1b: 9 },
  );
  const c2 = matrix.configs.find((config) => config.configId === 'C2');
  assert.equal(c2.gates.G4.status, 'fail');
  assert.equal(c2.qualityGatesPass, false);
  assert.equal(c2.decision, 'excluded');
  assert.equal(matrix.selection.primary.configId, 'C5');
  assert.ok(matrix.selection.excluded.some((entry) => entry.configId === 'C2'));
  assert.equal(matrix.selection.axisDecisions.quantization.decision, 'Q4_K_M');
  assert.match(matrix.selection.axisDecisions.quantization.reason, /G4/);
});

test('computeDrift: matching C1b passes, a slower C1b fails G7', async () => {
  const { project, configs, raws } = await scenario(
    {},
    { C1: 9, C2: 9, C3: 9, C4: 9, C5: 9, C6: 9, C1b: 9 },
  );
  const base = raws.map((raw) => buildAggregate({
    raw,
    matrix: project.matrix,
    evaluation: project.evaluation,
    verdicts: new Map([
      ...QUESTION_IDS.map((itemId) => [`C1\u0000${itemId}`, 'correct']),
      ...QUESTION_IDS.map((itemId) => [`C1b\u0000${itemId}`, 'correct']),
    ]),
  }));
  // manual counts come from the verdict map; ensure both C1/C1b are complete
  for (const aggregate of base) {
    if (aggregate.configId === 'C1' || aggregate.configId === 'C1b') {
      assert.equal(aggregate.correctManual, 10);
    }
  }
  const ok = computeDrift({ aggregates: base, matrix: project.matrix });
  assert.equal(ok.status, 'pass');
  assert.equal(ok.correct.equal, true);
  assert.equal(ok.genTps.ok, true);

  const slower = base.map((aggregate) => (aggregate.configId === 'C1b'
    ? { ...aggregate, genTpsMean: aggregate.genTpsMean * 0.5 }
    : aggregate));
  const failed = computeDrift({ aggregates: slower, matrix: project.matrix });
  assert.equal(failed.status, 'fail');
  assert.equal(failed.genTps.ok, false);
  assert.ok(failed.genTps.deltaPct < -10);
  assert.equal(configs.length, 7);
});

test('aggregateMatrix: failed drift check blocks the release decision', async () => {
  const { matrix } = await scenario(
    { C1b: { itemOverrides: { genTpsNative: 5 } } },
    { C1: 9, C2: 9, C3: 9, C4: 9, C5: 9, C6: 9, C1b: 9 },
  );
  assert.equal(matrix.gates.G7.status, 'fail');
  assert.equal(matrix.selection.status, 'blocked_by_gates');
});

test('selectConfiguration: budget pick is within one correct of the winner', async () => {
  const project = await openProject();
  const aggregates = [
    { ...buildAggregate({ raw: makeRaw(buildConfigIndex(project.matrix).get('C1'), { memory: memoryWith({ vram: 4000 }) }), matrix: project.matrix, evaluation: project.evaluation }), correctManual: 8, manualReviewed: 10, manualComplete: true, qualityGatesPass: true, gatesAllPass: true, itemCount: 10, correctAuto: 8 },
    { ...buildAggregate({ raw: makeRaw(buildConfigIndex(project.matrix).get('C2'), { memory: memoryWith({ vram: 6000 }) }), matrix: project.matrix, evaluation: project.evaluation }), correctManual: 9, manualReviewed: 10, manualComplete: true, qualityGatesPass: true, gatesAllPass: true, itemCount: 10, correctAuto: 9 },
  ];
  aggregates[0].gates.G6 = { status: 'pass', detail: 'ok' };
  aggregates[1].gates.G6 = { status: 'pass', detail: 'ok' };
  const selection = selectConfiguration({
    aggregates,
    matrix: project.matrix,
    evaluation: project.evaluation,
    drift: { status: 'pass' },
    privacy: { ok: true },
  });
  assert.equal(selection.primary.configId, 'C2');
  // budget rule: everything within one correct of the winner, then min VRAM
  assert.equal(selection.budget.configId, 'C1');
});

test('modelPackagingCheck: params line order is not a template confound', async () => {
  const project = await openProject();
  const index = buildConfigIndex(project.matrix);
  const configs = [...index.values()];
  const raws = rawsFor(project);
  // Ollama renders the same params layer in a different line order per tag, so
  // the raw parameters hash differs while the normalized one does not.
  raws.forEach((raw, position) => {
    raw.model.parametersSha256 = String(position).padStart(64, '0');
    raw.model.parametersNormalizedSha256 = 'n'.repeat(64);
  });
  const matrix = aggregateMatrix({
    raws,
    matrix: project.matrix,
    evaluation: project.evaluation,
    verdictsFile: verdictsFor(configs, {}),
    privacy: { ok: true, checkedFiles: [], errors: [] },
    matrixSha256: project.matrixSha256,
    evaluationSha256: project.evaluationSha256,
  });
  assert.equal(matrix.provenance.modelPackagingCheck.ok, true);
  assert.equal(matrix.provenance.modelPackagingCheck.uniqueTemplateParamLayers, 1);
  assert.equal(matrix.provenance.modelPackaging.parametersNormalizedSha256, 'n'.repeat(64));
});

test('computeAxisDecisions reports null decisions without manual review', async () => {
  const project = await openProject();
  const index = buildConfigIndex(project.matrix);
  const aggregates = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'].map((id) => buildAggregate({
    raw: makeRaw(index.get(id)),
    matrix: project.matrix,
    evaluation: project.evaluation,
  }));
  const result = computeAxisDecisions({ aggregates, matrix: project.matrix, drift: null });
  for (const decision of Object.values(result.decisions)) {
    assert.equal(decision.decision, null);
    assert.match(decision.reason, /ручной разметки/);
  }
  assert.equal(result.manualComplete, false);
});

test('allCorrectVerdicts helper covers every config/item pair', () => {
  const verdicts = allCorrectVerdicts(['C1', 'C2'], QUESTION_IDS);
  assert.equal(verdicts.verdicts.length, 20);
  assert.equal(verdicts.verdicts[0].verdict, 'correct');
});
