import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FORBIDDEN_PROMPT_FRAGMENTS,
  renderBenchmarksMarkdown,
  validateResults,
  writeReports,
} from '../src/lib/report.js';

function minimalResults() {
  return {
    schemaVersion: 'day26-results/v1',
    generatedAt: '2026-12-07T19:00:00.000Z',
    durationMs: 1000,
    environment: {
      ollamaVersion: '0.21.2',
      apiVersion: '0.21.2',
      nodeVersion: 'v25.8.1',
      os: 'macOS 26.6.2 (25G83)',
      hostModel: 'MacBookPro16,1',
      cpu: 'Intel Core i7-9750H',
      coresPhysical: 6,
      coresLogical: 12,
      ramTotalBytes: 17_179_869_184,
      gpu: { model: 'AMD Radeon Pro 5300M', vramBytes: 4_294_967_296, usedByOllama: false },
      ollamaProcessor: '100% CPU',
      diskFreeBytes: 100_000_000,
      baseline: {
        occupiedBytes: 10_000_000,
        availableBytes: 17_169_869_184,
        memoryPressureFreePercent: 40,
        swapUsedBytes: 1_000,
        swapTotalBytes: 2_000,
      },
      serverPreexisting: true,
    },
    models: [
      {
        name: 'qwen:1.8b',
        digest: 'abc',
        family: 'qwen2',
        parameters: '2B',
        quantization: 'Q4_0',
        contextLength: 32768,
        disk: {
          manifestPath: '/tmp/manifest',
          weightsBytes: 1_120_235_328,
          auxBytes: 7953,
          uniqueTotalBytes: 1_120_243_281,
          gib: 1.043,
          gb: 1.12,
          ollamaListDisplay: '1.1 GB',
        },
      },
    ],
    checks: {
      apiAvailable: true,
      cli: { ok: true, model: 'qwen:1.8b', exitCode: 0, durationMs: 100, answerLength: 3 },
      http: { ok: true, model: 'qwen:1.8b', durationMs: 100, answerLength: 3 },
    },
    downloads: [],
    scenarios: {
      coldWarm: [
        {
          model: 'qwen:1.8b',
          promptId: 'S',
          promptHash: 'sha256:abcdef',
          promptTokens: 32,
          numCtx: 4096,
          numPredict: 128,
          cold: { loadDurationMs: 2000, ttftMs: 2500, promptEvalTps: 50, genTps: 5, totalMs: 5000 },
          warm: {
            runs: 3,
            loadDurationMsMedian: 150,
            ttftMs: { median: 200, min: 180, max: 220 },
            genTps: { median: 5.1, min: 5, max: 5.2 },
            promptEvalTps: { median: 55, min: 54, max: 56 },
          },
          peakModelFootprintBytes: 1_981_440_000,
          ollamaReportedSizeBytes: 1_900_000_000,
          systemOccupiedBaselineBytes: 10_000_000,
          systemOccupiedPeakBytes: 12_000_000,
          systemOccupiedDeltaBytes: 2_000_000,
          swapBaselineBytes: 1000,
          swapPeakBytes: 1500,
          swapDeltaBytes: 500,
          status: 'ok',
          stopReason: '',
        },
      ],
      longPrompt: [],
      quality: [
        {
          model: 'qwen:1.8b',
          promptId: 'P1',
          promptHash: 'sha256:123456',
          promptTokens: 20,
          numCtx: 4096,
          numPredict: 512,
          completionTokens: 2,
          doneReason: 'stop',
          verdict: 'pass',
          verdictNote: 'expected value present',
          latencyMs: 300,
        },
      ],
      contextSweep: [],
      promptLengthSweep: [],
      modelSweep: [],
    },
    boundaries: {
      context: {
        slowdownStartNumCtx: null,
        slowdownStartPromptTokens: null,
        failureAtNumCtx: null,
        failureAtPromptTokens: null,
        criteria: 'docs/day26-contract.md §5.8',
        confidence: 'measured',
      },
      modelSize: {
        largestPassing: { model: 'qwen:1.8b', weightsBytes: 1_120_235_328 },
        smallestFailing: null,
        estimatedMaxWeightsBytes: 5_000_000_000,
        confidence: 'extrapolated',
        note: 'boundary not reached',
      },
    },
    drift: { thermalDrift: false, initialGenTps: 5, finalGenTps: 5.1 },
    cleanup: {
      modelsUnloaded: true,
      serverStartedByHarness: false,
      serverStopped: false,
      runnerProcessesAfter: 0,
      portsChecked: { 3080: 'up', 3087: 'down' },
    },
    errors: [],
    warnings: [],
    notes: ['machine-specific'],
  };
}

test('validateResults accepts the minimal contract shape', () => {
  const validation = validateResults(minimalResults());
  assert.equal(validation.ok, true, validation.errors.join('; '));
});

test('validateResults rejects prompt text and response-text keys', () => {
  const leaked = minimalResults();
  leaked.scenarios.quality[0].verdictNote = 'expected value present in 17 * 23';
  const leakValidation = validateResults(leaked);
  assert.equal(leakValidation.ok, false);
  assert.ok(leakValidation.errors.some((error) => error.includes('prompt text leak')));

  const keyed = minimalResults();
  keyed.extra = { responseText: 'secret' };
  const keyValidation = validateResults(keyed);
  assert.equal(keyValidation.ok, false);
  assert.ok(keyValidation.errors.some((error) => error.includes('forbidden key')));
});

test('validateResults rejects impossible sizes and missing RAM', () => {
  const broken = minimalResults();
  broken.environment.ramTotalBytes = 0;
  broken.models[0].disk.weightsBytes = 0;
  const validation = validateResults(broken);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => error.includes('ramTotalBytes')));
  assert.ok(validation.errors.some((error) => error.includes('weightsBytes')));
});

test('markdown report contains all mandatory sections and no prompt text', () => {
  const markdown = renderBenchmarksMarkdown(minimalResults());
  for (const section of [
    '## 1. Окружение',
    '## 2. Размер файлов моделей',
    '## 3. Cold vs warm',
    '## 4. Качество ответов',
    '## 5. Короткий vs длинный промпт',
    '## 6. Context sweep',
    '## 7. Prompt-length sweep',
    '## 8. Model sweep',
    '## 9. Границы',
    '## 10. Скачивание модели',
    '## 11. Выводы',
    '## 12. Ограничения',
    '## 13. Воспроизведение',
  ]) {
    assert.ok(markdown.includes(section), `missing ${section}`);
  }
  for (const fragment of FORBIDDEN_PROMPT_FRAGMENTS) {
    assert.equal(markdown.includes(fragment), false, `leaked ${fragment}`);
  }
});

test('writeReports writes valid JSON and markdown to the output directory', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'day26-report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = writeReports(minimalResults(), { outDir: dir });
  const parsed = JSON.parse(fs.readFileSync(paths.jsonPath, 'utf8'));
  assert.equal(parsed.schemaVersion, 'day26-results/v1');
  const markdown = fs.readFileSync(paths.mdPath, 'utf8');
  assert.ok(markdown.includes('Day 26'));
});
