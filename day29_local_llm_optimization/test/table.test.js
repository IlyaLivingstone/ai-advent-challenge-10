import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTableModel, renderTable } from '../src/lib/table.js';
import { makeItem } from './helpers.js';

function configRow(configId, overrides = {}) {
  return {
    configId,
    series: 'main',
    axis: 'baseline',
    label: `${configId} label`,
    modelTag: 'qwen3.5:4b-q4_K_M',
    quantization: 'Q4_K_M',
    numCtx: 8192,
    promptId: 'strict-v1',
    correctManual: 9,
    correctAuto: 9,
    formatOk: 10,
    abstain: 0,
    retries: 1,
    retryExhausted: 0,
    errors: 0,
    contextTruncated: 0,
    vramPeakMib: 4600,
    rssPeakMib: 4000,
    systemRamPeakGib: 12.5,
    gpuOffloadPct: 99.8,
    ttftP50Ms: 300,
    ttftP95Ms: 450,
    genTpsMean: 25.5,
    promptEvalTpsMean: 2400,
    latencyMeanMs: 350,
    promptTokensMax: 2900,
    correctManualInterval: { low: 0.596, high: 0.982 },
    manualReviewed: 10,
    gates: {
      G1: { status: 'pass', detail: 'ok' },
      G2: { status: 'pass', detail: 'ok' },
      G3: { status: 'pass', detail: 'ok' },
      G4: { status: 'pass', detail: 'ok' },
      G5: { status: 'pass', detail: 'ok' },
      G6: { status: 'pass', detail: 'ok' },
    },
    decision: configId === 'C1' ? 'primary' : 'candidate',
    ...overrides,
  };
}

function matrixResult(selectionOverrides = {}) {
  const configs = [
    configRow('C1'),
    configRow('C2', { quantization: 'Q8_0', vramPeakMib: 7000, correctManual: 9, decision: 'candidate' }),
    configRow('C1b', { series: 'drift-check', axis: 'drift', label: 'drift check', decision: 'candidate' }),
  ];
  return {
    schemaVersion: 1,
    id: 'day29-matrix-results-v1',
    generatedAt: '2026-12-11T21:00:00.000Z',
    provenance: {
      matrixSha256: 'a'.repeat(64),
      evaluationSha256: 'b'.repeat(64),
      datasetSha256: 'c'.repeat(64),
      chunksSha256: 'd'.repeat(64),
      corpusIndex: { index: 's1', chunks: 139 },
      prompts: { 'strict-v1': 'e'.repeat(64), 'strict-compact-v2': 'f'.repeat(64) },
      order: ['C1', 'C2', 'C1b'],
      missingConfigs: [],
      retrieval: { mode: 'snapshot', host: 'test-host', createdAt: '2026-12-11T00:00:00.000Z' },
      environment: {
        node: 'v22.0.0',
        platform: 'linux',
        arch: 'x64',
        gpu: { available: true, name: 'NVIDIA RTX A4000', totalMiB: 16376, driver: '550.54.15' },
        ollama: { version: '0.12.0', baseUrl: 'http://127.0.0.1:11434' },
      },
      modelPackagingCheck: { ok: true },
    },
    configs,
    driftCheck: {
      available: true,
      status: 'pass',
      baseId: 'C1',
      repeatId: 'C1b',
      correct: { base: 9, repeat: 9, equal: true },
      genTps: { base: 25.5, repeat: 25.8, deltaPct: 1.18, tolerancePct: 10, ok: true },
      vramPeakMib: { base: 4600, repeat: 4650, deltaPct: 1.09, tolerancePct: 5, ok: true },
      detail: 'C1b воспроизводит C1',
    },
    gates: { G7: { status: 'pass', detail: 'drift ok' }, G6: { status: 'pass', detail: 'ok' } },
    selection: {
      status: 'decided',
      primary: {
        configId: 'C1',
        label: 'C1 label',
        correctManual: 9,
        correctAuto: 9,
        vramPeakMib: 4600,
        rssPeakMib: 4000,
        ttftP50Ms: 300,
        genTpsMean: 25.5,
        interval: { low: 0.596, high: 0.982 },
      },
      budget: {
        configId: 'C1',
        label: 'C1 label',
        correctManual: 9,
        vramPeakMib: 4600,
        ttftP50Ms: 300,
        genTpsMean: 25.5,
      },
      axisDecisions: {
        quantization: {
          axis: 'quantization',
          decision: 'Q4_K_M',
          rule: 'rule',
          qualityGainC2MinusC1: 0,
          correctC1: 9,
          correctC2: 9,
          vramDeltaMiB: 2400,
          c2GatesPass: true,
          reason: 'прирост качества 0 < +1',
        },
      },
      excluded: [{ configId: 'C2', reason: 'G4: vram_peak=15000 > 13926' }],
      rationale: [
        'Лучшая по правилу: C1 (C1 label) — correct_manual 9/10, VRAM 4600 MiB, TTFT p50 300 мс, 25.5 tok/s.',
        'quantization: Q4_K_M — прирост качества 0 < +1',
      ],
      ...selectionOverrides,
    },
    privacy: { ok: true, errors: [] },
  };
}

function itemsFor(configIds) {
  const items = [];
  for (const configId of configIds) {
    for (let index = 1; index <= 10; index += 1) {
      items.push(makeItem(configId, `q${String(index).padStart(2, '0')}`, {
        ttftMs: 250 + index,
        genTpsNative: 24 + index * 0.1,
        factRecall: 1,
        autoCorrect: index !== 10,
        manualVerdict: index === 10 ? 'partial' : 'correct',
      }));
    }
  }
  return items;
}

test('renderTable: full report with all required sections and no text leaks', () => {
  const matrix = matrixResult();
  const items = itemsFor(['C1', 'C2', 'C1b']);
  const markdown = renderTable({ matrix, items, selection: matrix.selection });
  for (const heading of [
    '# Day 29',
    '## Provenance',
    '## Итоговая таблица',
    '## Полные метрики',
    '## Матрица по вопросам',
    '## Гейты',
    '## Drift check C1 vs C1b',
    '## Выбор конфигурации',
    '## Методика и ограничения',
  ]) {
    assert.ok(markdown.includes(heading), `missing heading ${heading}`);
  }
  assert.match(markdown, /correct_manual/);
  assert.match(markdown, /\| C1 \|/);
  assert.match(markdown, /NVIDIA RTX A4000/);
  assert.match(markdown, /Wilson 95% CI/);
  assert.match(markdown, /Бюджетный выбор/);
  assert.match(markdown, /C1b — drift check/);
  // No question/answer/quote text from the dataset or the run.
  assert.equal(markdown.includes('Synthetic control question'), false);
  assert.equal(markdown.includes('three alpha tokens'), false);
  assert.equal(markdown.includes('Привет'), false);
});

test('renderTable: pending manual review is stated explicitly', () => {
  const matrix = matrixResult();
  matrix.configs.forEach((config) => {
    config.correctManual = null;
    config.correctManualInterval = null;
    config.manualReviewed = 0;
  });
  matrix.selection = {
    status: 'pending_manual_review',
    primary: null,
    budget: null,
    rationale: ['Ручная разметка не завершена: 0/70 items.'],
    excluded: [],
  };
  const markdown = renderTable({ matrix, items: [], selection: matrix.selection });
  assert.match(markdown, /Выбор ещё не сделан/);
  assert.match(markdown, /pending 0\/10/);
  assert.equal(markdown.includes('Бюджетный выбор'), false);
});

test('buildTableModel: privacy-safe UI model mirrors the headline numbers', () => {
  const matrix = matrixResult();
  const items = itemsFor(['C1']);
  const model = buildTableModel({ matrix, items, selection: matrix.selection });
  assert.equal(model.id, 'day29-table-model-v1');
  assert.equal(model.headline.length, 2);
  assert.equal(model.headline[0].correctManual, 9);
  assert.equal(model.items.length, 10);
  assert.equal(model.items[9].manualVerdict, 'partial');
  assert.equal(model.configs.find((config) => config.configId === 'C1b').series, 'drift-check');
  assert.equal(JSON.stringify(model).includes('three alpha tokens'), false);
  assert.equal(JSON.stringify(model).includes('Synthetic control question'), false);
});
