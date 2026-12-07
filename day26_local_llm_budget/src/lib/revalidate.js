import fs from 'node:fs';
import path from 'node:path';
import { annotateLoadEvidence, checkSlowdown } from './metrics.js';
import { writeReports } from './report.js';
import { isoNow, round } from './util.js';

function clone(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function weightsForModel(results, model) {
  const entry = results.models?.find((item) => item.name === model && !item.error);
  const weights = entry?.disk?.blobChecks?.find((check) => check.kind === 'weights');
  return {
    weightsBytes: entry?.disk?.weightsBytes ?? null,
    weightsDigest: weights?.digest ?? null,
  };
}

function modelSweepWeights(results, entry) {
  if (Number.isFinite(entry.weightsBytes)) return entry.weightsBytes;
  return weightsForModel(results, entry.model).weightsBytes;
}

function fixSwapPercent(point, results) {
  const baselineTotal = Number.isFinite(point.swapTotalBytes)
    ? point.swapTotalBytes
    : results.environment?.baseline?.swapTotalBytes;
  let peak = Number.isFinite(point.swapPeakBytes) ? point.swapPeakBytes : null;
  if (!Number.isFinite(peak) && Number.isFinite(point.swapDeltaBytes)) {
    const baselineUsed = Number.isFinite(point.swapBaselineBytes)
      ? point.swapBaselineBytes
      : results.environment?.baseline?.swapUsedBytes;
    if (Number.isFinite(baselineUsed)) peak = baselineUsed + point.swapDeltaBytes;
  }
  const observedTotal = Math.max(
    Number.isFinite(baselineTotal) ? baselineTotal : 0,
    Number.isFinite(peak) ? peak : 0,
  );
  point.swapTotalObservedBytes = observedTotal > 0 ? observedTotal : null;
  point.swapUsedPercent =
    observedTotal > 0 && Number.isFinite(peak)
      ? round(Math.min(100, (peak / observedTotal) * 100), 1)
      : null;
  if ('swapUsedPercentOfBaselineTotal' in point) delete point.swapUsedPercentOfBaselineTotal;
}

function fixFootprint(point, results) {
  const raw = point.peakModelFootprintBytes;
  if (!Number.isFinite(raw)) {
    point.footprintVerified = false;
    return;
  }
  const expected =
    weightsForModel(results, point.model).weightsBytes ??
    (Number.isFinite(point.ollamaReportedSizeBytes) ? point.ollamaReportedSizeBytes : null);
  const plausible = !Number.isFinite(expected) || raw >= expected * 0.5;
  if (plausible) {
    point.footprintVerified = true;
    point.memorySource = 'footprint';
    return;
  }
  point.rawSampledFootprintBytes = raw;
  point.peakModelFootprintBytes = null;
  point.memorySource = 'footprint_unverified';
  point.footprintVerified = false;
  point.footprintUnverifiedReason =
    `revalidate: footprint ${raw} B is implausibly small vs expected ${expected} B`;
}

function pointLabel(point) {
  if (point.promptId && Number.isFinite(point.targetPromptTokens)) {
    return `${point.model} prompt target ${point.targetPromptTokens}`;
  }
  if (Number.isFinite(point.numCtx)) return `${point.model} num_ctx=${point.numCtx}`;
  return point.model;
}

function recomputePromptSweep(results) {
  const points = results.scenarios.promptLengthSweep ?? [];
  const byModel = new Map();
  for (const point of points) {
    if (!byModel.has(point.model)) byModel.set(point.model, []);
    byModel.get(point.model).push(point);
  }
  for (const modelPoints of byModel.values()) {
    modelPoints.sort(
      (a, b) => (a.targetPromptTokens ?? a.promptTokens ?? 0) - (b.targetPromptTokens ?? b.promptTokens ?? 0),
    );
    const first = modelPoints[0];
    const baseline = {
      genTps: first?.genTps ?? null,
      promptEvalTps: first?.promptEvalTps ?? null,
    };
    for (const point of modelPoints) {
      const useBaseline = point === first ? {} : baseline;
      const slowdown = checkSlowdown(point, useBaseline);
      point.slowdown = slowdown.slow;
      point.slowdownReasons = slowdown.reasons;
      point.baselineApplied = point === first ? 'absolute-only' : 'first-point';
    }
  }
}

function recomputeContextSweep(results) {
  const coreByModel = new Map((results.scenarios.coldWarm ?? []).map((item) => [item.model, item]));
  const byModel = new Map();
  for (const point of results.scenarios.contextSweep ?? []) {
    if (!byModel.has(point.model)) byModel.set(point.model, []);
    byModel.get(point.model).push(point);
  }
  for (const [model, modelPoints] of byModel) {
    modelPoints.sort((a, b) => a.numCtx - b.numCtx);
    const core = coreByModel.get(model);
    const baseline =
      core?.status === 'ok' && Number.isFinite(core.warm?.genTps?.median)
        ? { genTps: core.warm.genTps.median, promptEvalTps: core.warm.promptEvalTps?.median ?? null }
        : null;
    for (const point of modelPoints) {
      const slowdown = checkSlowdown(point, baseline ?? {});
      point.slowdown = slowdown.slow;
      point.slowdownReasons = slowdown.reasons;
      point.baselineApplied = baseline ? 'core-warm' : 'absolute-only';
    }
  }
}

function rebuildBoundaries(results) {
  const context = results.boundaries.context;
  const contextPoints = results.scenarios.contextSweep ?? [];
  const promptPoints = results.scenarios.promptLengthSweep ?? [];
  context.slowdownStartNumCtx = null;
  context.slowdownStartPromptTokens = null;
  context.failureAtNumCtx = null;
  context.failureAtPromptTokens = null;
  context.byModel = {};
  context.promptLengthByModel = {};

  for (const point of contextPoints) {
    const own = (context.byModel[point.model] ??= {
      slowdownStartNumCtx: null,
      failureAtNumCtx: null,
    });
    if (point.slowdown && own.slowdownStartNumCtx === null) own.slowdownStartNumCtx = point.numCtx;
    if (point.status !== 'ok' && own.failureAtNumCtx === null) own.failureAtNumCtx = point.numCtx;
    if (point.slowdown) {
      context.slowdownStartNumCtx =
        context.slowdownStartNumCtx === null
          ? point.numCtx
          : Math.min(context.slowdownStartNumCtx, point.numCtx);
    }
    if (point.status !== 'ok') {
      context.failureAtNumCtx =
        context.failureAtNumCtx === null
          ? point.numCtx
          : Math.min(context.failureAtNumCtx, point.numCtx);
    }
  }

  for (const point of promptPoints) {
    const target = point.targetPromptTokens ?? point.promptTokens;
    const own = (context.promptLengthByModel[point.model] ??= {
      slowdownStartPromptTokens: null,
      failureAtPromptTokens: null,
    });
    if (point.slowdown && own.slowdownStartPromptTokens === null) {
      own.slowdownStartPromptTokens = target;
    }
    if (point.status !== 'ok' && own.failureAtPromptTokens === null) {
      own.failureAtPromptTokens = target;
    }
    if (point.slowdown) {
      context.slowdownStartPromptTokens =
        context.slowdownStartPromptTokens === null
          ? target
          : Math.min(context.slowdownStartPromptTokens, target);
    }
    if (point.status !== 'ok') {
      context.failureAtPromptTokens =
        context.failureAtPromptTokens === null
          ? target
          : Math.min(context.failureAtPromptTokens, target);
    }
  }

  context.confidence =
    contextPoints.length > 0 || promptPoints.length > 0 ? 'measured' : 'not-measured';
  if (context.failureAtNumCtx !== null) {
    context.estimatedFailureNumCtx = null;
    context.extrapolationNote = 'граница достигнута, экстраполяция не нужна';
  } else {
    context.estimatedFailureNumCtx = null;
    context.extrapolationNote =
      'не достигнут последний шаг сетки 32768; экстраполяция не строилась в revalidate';
  }
}

function rebuildModelSize(results, changes) {
  const sweep = results.scenarios.modelSweep ?? [];
  for (const entry of sweep) annotateLoadEvidence(entry, modelSweepWeights(results, entry));
  const passing = sweep.filter((entry) => entry.status === 'ok');
  const failing = sweep.filter((entry) => entry.status !== 'ok');
  const largestPassing = [...passing].sort(
    (a, b) => (b.weightsBytes ?? 0) - (a.weightsBytes ?? 0),
  )[0] ?? null;
  const smallestFailing = failing[0] ?? null;
  const modelSize = results.boundaries.modelSize;
  modelSize.largestPassing = largestPassing
    ? { model: largestPassing.model, weightsBytes: largestPassing.weightsBytes }
    : null;
  modelSize.smallestFailing = smallestFailing
    ? {
        model: smallestFailing.model,
        weightsBytes: smallestFailing.weightsBytes,
        reason: smallestFailing.failReason,
        loadConfirmed: smallestFailing.loadConfirmed ?? null,
        partialLoad: smallestFailing.partialLoad ?? null,
        footprintToWeightsRatio: smallestFailing.footprintToWeightsRatio ?? null,
      }
    : null;
  if (smallestFailing) {
    modelSize.confidence = 'measured';
    if (smallestFailing.loadConfirmed === false) {
      modelSize.note =
        `граница по размеру модели зафиксирована по abort: ${smallestFailing.model} ` +
        `(${smallestFailing.loadEvidence}); полная загрузка не подтверждена, ` +
        'поэтому это верхняя граница по весам, а не доказанный OOM';
      changes.push(
        `F2: ${smallestFailing.model} loadConfirmed=false; полная загрузка не утверждается`,
      );
    } else {
      modelSize.note = 'граница по размеру модели измерена';
    }
  }
}

function rebuildWarnings(results) {
  const warnings = (results.warnings ?? []).filter(
    (warning) =>
      !warning.startsWith('swap_used_high') &&
      !warning.startsWith('footprint_unverified') &&
      !warning.startsWith('load_unconfirmed'),
  );
  const add = (warning) => {
    if (!warnings.includes(warning)) warnings.push(warning);
  };

  const points = [
    ...(results.scenarios.coldWarm ?? []),
    ...(results.scenarios.contextSweep ?? []),
    ...(results.scenarios.promptLengthSweep ?? []),
  ];
  const swapByModel = new Map();
  const footprintByLabel = new Map();
  for (const point of points) {
    if (Number.isFinite(point.swapUsedPercent) && point.swapUsedPercent >= 95) {
      const current = swapByModel.get(point.model) ?? { observed: 0 };
      current.observed = Math.max(current.observed, point.swapUsedPercent);
      swapByModel.set(point.model, current);
    }
    if (point.memorySource === 'footprint_unverified' && !footprintByLabel.has(pointLabel(point))) {
      footprintByLabel.set(
        pointLabel(point),
        point.rawSampledFootprintBytes ?? null,
      );
    }
  }

  for (const [model, value] of swapByModel) {
    add(
      `swap_used_high for ${model}: ${value.observed}% of observed pool; ` +
        'recorded as warning, not as model failure — failure uses swap delta > 2 GiB',
    );
  }
  for (const [label, raw] of footprintByLabel) {
    const weights = weightsForModel(results, label.split(' ')[0]).weightsBytes;
    add(
      `footprint_unverified for ${label}: raw ${raw ?? '—'} B` +
        `${Number.isFinite(weights) ? ` vs weights ${weights} B` : ''}; excluded from RAM conclusions`,
    );
  }
  for (const entry of results.scenarios.modelSweep ?? []) {
    if (entry.loadConfirmed === false) {
      add(`load_unconfirmed for ${entry.model}: ${entry.loadEvidence}`);
    }
  }
  results.warnings = warnings;
}

/**
 * Recompute the report and boundaries from an already collected results file.
 * This performs no generation and no model loading.
 */
export function revalidateResults(input) {
  const results = clone(input);
  const changes = [];
  const missing = [];

  const contextPoints = results.scenarios?.contextSweep ?? [];
  const promptPoints = results.scenarios?.promptLengthSweep ?? [];
  const modelPoints = results.scenarios?.modelSweep ?? [];
  if (contextPoints.length === 0 && promptPoints.length === 0) {
    missing.push('contextSweep/promptLengthSweep: нет точек для пересчёта границ контекста');
  }
  if (modelPoints.length === 0) {
    missing.push('modelSweep: нет точек для пересчёта границы по размеру модели');
  }

  recomputePromptSweep(results);
  recomputeContextSweep(results);

  for (const point of [
    ...(results.scenarios.coldWarm ?? []),
    ...contextPoints,
    ...promptPoints,
  ]) {
    fixFootprint(point, results);
    fixSwapPercent(point, results);
  }
  for (const entry of modelPoints) {
    fixSwapPercent(entry, results);
  }

  rebuildBoundaries(results);
  rebuildModelSize(results, changes);
  rebuildWarnings(results);

  const promptSlow = promptPoints.filter((point) => point.slowdown);
  if (promptSlow.length > 0) {
    changes.push(
      `F1: prompt-length slowdown пересчитан, точек slowdown=${promptSlow.length}, ` +
        `slowdownStartPromptTokens=${results.boundaries.context.slowdownStartPromptTokens}`,
    );
  }
  const unverified = [
    ...(results.scenarios.coldWarm ?? []),
    ...contextPoints,
    ...promptPoints,
  ].filter((point) => point.memorySource === 'footprint_unverified');
  if (unverified.length > 0) {
    changes.push(`F3: неподтверждённых footprint-точек: ${unverified.length}; ложные значения исключены`);
  }
  changes.push('F4: swapUsedPercent пересчитан от observed pool (≤100%); границы не затрагивались');

  results.revalidation = {
    at: isoNow(),
    source: 'day26-results.json',
    version: 1,
    changes,
    missingData: missing,
  };
  return { ok: missing.length === 0, results, changes, missing };
}

export function renderRevalidationSection(results) {
  const context = results.boundaries.context;
  const lines = [];
  lines.push('## 14. Пересчёт границ из day26-results.json (revalidate)');
  lines.push('');
  lines.push(
    `Сгенерировано revalidate в ${results.revalidation?.at ?? '—'} без новых запросов к LLM; ` +
      'числа взяты из уже собранного JSON. Раздел не является результатом нового прогона.',
  );
  lines.push('');
  const startedMs = Date.parse(results.generatedAt ?? '');
  const finishedAt =
    Number.isFinite(startedMs) && Number.isFinite(results.durationMs)
      ? new Date(startedMs + results.durationMs).toISOString()
      : '—';
  const download = (results.downloads ?? [])[0];
  lines.push(
    `- **Происхождение.** Исходные замеры — run4: \`generatedAt\`=${results.generatedAt ?? '—'} — это время ` +
      `старта прогона, не время записи отчёта; финиш ≈ ${finishedAt}, durationMs=${results.durationMs ?? '—'} ` +
      `(${Number.isFinite(results.durationMs) ? round(results.durationMs / 60000, 1) : '—'} мин).` +
      (download
        ? ` Скачивание ${download.name}: ${download.startedAt} → ${download.finishedAt} (${round(download.durationMs / 1000, 1)} s).`
        : '') +
      ` Границы пересчитаны revalidate в ${results.revalidation?.at ?? '—'} из этого JSON; ` +
      'новый полный bench не запускался, к LLM запросов не было.',
  );
  lines.push(
    `- **Context num_ctx.** slowdownStart=${context.slowdownStartNumCtx ?? 'не достигнуто'}, ` +
      `failureAt=${context.failureAtNumCtx ?? 'не достигнуто'}. ` +
      'По моделям: ' +
      Object.entries(context.byModel ?? {})
        .map(
          ([model, value]) =>
            `${model}: slowdown=${value.slowdownStartNumCtx ?? '—'}, failure=${value.failureAtNumCtx ?? '—'}`,
        )
        .join('; ') +
      '.',
  );
  const promptByModel = context.promptLengthByModel ?? {};
  lines.push(
    `- **Prompt length.** slowdownStart=${context.slowdownStartPromptTokens ?? 'не достигнуто'}, ` +
      `failureAt=${context.failureAtPromptTokens ?? 'не достигнуто'}. ` +
      'По моделям: ' +
      Object.entries(promptByModel)
        .map(
          ([model, value]) =>
            `${model}: slowdown=${value.slowdownStartPromptTokens ?? '—'}, failure=${value.failureAtPromptTokens ?? '—'}`,
        )
        .join('; ') +
      '. Абсолютный критерий TTFT>60 s применяется и к первой точке, поэтому 8b slowdown начинается с 512 токенов.',
  );
  const failing = results.boundaries.modelSize?.smallestFailing;
  lines.push(
    `- **Model size.** largestPassing=${results.boundaries.modelSize?.largestPassing?.model ?? '—'}, ` +
      `smallestFailing=${failing?.model ?? 'не достигнуто'}, confidence=${results.boundaries.modelSize?.confidence ?? '—'}.`,
  );
  if (failing) {
    const entry = (results.scenarios.modelSweep ?? []).find((item) => item.model === failing.model);
    lines.push(
      `  Для ${failing.model}: coldLoadMs=${entry?.coldLoadMs ?? 'null'}, ` +
        `footprint=${entry?.peakModelFootprintBytes ?? 'null'} B, weights=${failing.weightsBytes} B, ` +
        `footprint/weights=${Number.isFinite(entry?.footprintToWeightsRatio) ? `${round(entry.footprintToWeightsRatio * 100, 1)}%` : '—'}, ` +
        `loadConfirmed=${entry?.loadConfirmed ?? '—'}. ` +
        (entry?.loadConfirmed === false
          ? 'Полная загрузка не подтверждена: footprint меньше весов или coldLoadMs отсутствует; abort по safety-guard нельзя выдавать за доказанный OOM, это верхняя граница по весам.'
          : ''),
    );
  }
  const unverified = [
    ...(results.scenarios.coldWarm ?? []),
    ...(results.scenarios.contextSweep ?? []),
    ...(results.scenarios.promptLengthSweep ?? []),
  ].filter((point) => point.memorySource === 'footprint_unverified');
  if (unverified.length > 0) {
    lines.push(
      `- **Footprint.** Исключены неподтверждённые значения: ` +
        unverified
          .map((point) => `${pointLabel(point)} (raw ${point.rawSampledFootprintBytes ?? '—'} B)`)
          .join('; ') +
        '. Для RAM-выводов используются только verified footprint. ' +
        'Пик RAM для этих точек в отчёте **не подтверждён** (`peakModelFootprintBytes=null`). ' +
        'Точечный перемер t5 (1.8b, targets 512/2048) дал ~2.85 GB и подтвердил привязку pid, ' +
        'но был диагностическим и в results.json не включался, чтобы не смешивать происхождение данных.',
    );
  }
  lines.push(
    '- **Swap.** Проценты пересчитаны от наблюдаемого размера пула (max(baseline total, peak used)) и ограничены 100%; ' +
      'границы не менялись.',
  );
  lines.push(
    '- **Ограничения.** Store в таблице 1 — снимок на старте; 14b скачана позже. ' +
      'Baseline памяти/swap шумный; повторный прогон может изменить статус 8b/14b.',
  );
  lines.push('');
  return lines.join('\n');
}

export function revalidateFromFile({ inPath = 'reports/day26-results.json', outDir = 'reports' } = {}) {
  const raw = fs.readFileSync(inPath, 'utf8');
  const input = JSON.parse(raw);
  const { ok, results, changes, missing } = revalidateResults(input);
  if (!ok) {
    return { ok: false, inPath, outDir, changes, missing, written: false };
  }
  const extraMarkdown = renderRevalidationSection(results);
  const paths = writeReports(results, { outDir, extraMarkdown });
  return { ok: true, inPath, outDir, changes, missing, written: true, paths };
}
