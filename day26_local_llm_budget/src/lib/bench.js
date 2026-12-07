import {
  CRITERIA,
  DEFAULT_MODELS,
  DEFAULT_RAM_TOTAL_BYTES,
  EXTRA_MODEL,
  SCHEMA_VERSION,
  SCRIPTS,
  modelsDir as getModelsDir,
} from './constants.js';
import { OllamaClient, runCliGenerate, runCliStop } from './ollama-client.js';
import { ensureServer, isPortUp, stopHarnessServer } from './server.js';
import { collectEnvironment } from './probe.js';
import { readMemorySnapshot, readSwapUsage } from './memory.js';
import { PeakSampler } from './sampler.js';
import { findRunnerPids, ollamaReportedSize, readOllamaPs, waitForNoRunners } from './process.js';
import {
  buildFillerPrompt,
  buildShortPrompt,
  evaluateQuality,
  isPromptWithinRange,
  PROMPTS,
  promptDescriptor,
  qualityPrompts,
} from './prompts.js';
import {
  annotateLoadEvidence,
  checkDeterminism,
  checkOperationalFailure,
  checkSlowdown,
  summarizeRuns,
} from './metrics.js';
import { readModelDisk } from './disk.js';
import { pullModel } from './download.js';
import { writeReports } from './report.js';
import { isoNow, round, sanitizeMessage, sleep, truncate } from './util.js';

const DEFAULT_LOG = (message) => console.error(`[bench] ${message}`);

export function normalizeModels(input) {
  const list = Array.isArray(input) ? input : String(input ?? '').split(',');
  const names = list.map((entry) => String(entry).trim()).filter(Boolean);
  return [...new Set(names.length > 0 ? names : DEFAULT_MODELS)];
}

export function modelMetaFor(results, model) {
  const entry = results.models?.find((item) => item.name === model && !item.error);
  const weights = entry?.disk?.blobChecks?.find((check) => check.kind === 'weights');
  return {
    weightsBytes: entry?.disk?.weightsBytes ?? null,
    weightsDigest: weights?.digest ?? null,
  };
}

export function classifyError(error, prompt = null) {
  if (!error) return null;
  const code = error.code ?? (error.name === 'AbortError' ? 'aborted' : 'error');
  return {
    code,
    timedOut: code === 'timeout',
    message: sanitizeMessage(error.message ?? String(error), prompt),
  };
}

function pickRun(response) {
  return {
    loadDurationMs: response.loadDurationMs,
    ttftMs: response.ttftMs,
    promptEvalTps: response.promptEvalTps,
    genTps: response.genTps,
    wallGenTps: response.wallGenTps,
    evalDurationMs: response.evalDurationMs,
    totalMs: response.totalDurationMs,
    promptEvalCount: response.promptEvalCount,
    evalCount: response.evalCount,
    doneReason: response.doneReason,
  };
}

function pushError(results, phase, info, { model = null, numCtx = null } = {}) {
  if (!info) return;
  results.errors.push({
    phase,
    model,
    numCtx,
    code: info.code ?? 'error',
    message: truncate(info.message ?? '', 300),
  });
}

function addWarning(results, message) {
  if (!results.warnings.includes(message)) results.warnings.push(message);
}

async function unloadAndBaseline({ client, model, ramTotalBytes, log = () => {} }) {
  // `POST /api/generate {keep_alive:0}` is the documented unload call, but on
  // Ollama 0.21.2 sending it for a model that is not loaded can start a runner
  // for that very model. On a 16 GiB machine the 8b runner then cannot finish
  // loading within the unload timeout, which used to abort the whole 8b block.
  // Only unload when the model is actually loaded.
  const before = await client.ps().catch(() => null);
  const loadedBefore = before ? before.some((entry) => entry.name === model) : null;
  let unloaded = true;
  if (loadedBefore !== false) {
    try {
      await client.unload(model);
    } catch {
      await runCliStop(model).catch(() => {});
    }
    unloaded = await client.waitUnloaded(model, { timeoutMs: 30_000 });
  } else {
    // The target model is already gone; a runner from the previous model may
    // still be exiting under memory pressure. Give it time, but do not start a
    // new load just to unload it.
    await waitForNoRunners({ timeoutMs: 20_000 });
  }
  if (!unloaded) {
    // The target model is absent from /api/ps, so the next load is safe even if
    // a stale runner is still exiting. Record and continue.
    const loaded = await client.ps().catch(() => null);
    if (loaded && !loaded.some((entry) => entry.name === model)) {
      log(`unload: ${model} is absent from /api/ps; waiting for runner teardown`);
      await waitForNoRunners({ timeoutMs: 20_000 });
      unloaded = true;
    }
  }
  await sleep(5_000);
  const [snapshot, swap] = await Promise.all([
    readMemorySnapshot(ramTotalBytes),
    readSwapUsage(),
  ]);
  return {
    unloaded,
    baseline: {
      occupiedBytes: snapshot.occupiedBytes,
      availableBytes: snapshot.availableBytes,
      memoryPressureFreePercent: snapshot.memoryPressureFreePercent,
      swapUsedBytes: swap.usedBytes,
      swapTotalBytes: swap.totalBytes,
    },
  };
}

/**
 * Unload a model only when /api/ps confirms it is loaded. Calling keep_alive=0
 * for an absent model can start a new runner just to unload it (finding F5).
 */
async function unloadModelIfLoaded({ client, model, timeoutMs = 30_000 } = {}) {
  const models = await client.ps().catch(() => null);
  if (models === null) {
    await waitForNoRunners({ timeoutMs: 20_000 });
    return false;
  }
  if (!models.some((entry) => entry.name === model)) {
    await waitForNoRunners({ timeoutMs: 20_000 });
    return false;
  }
  try {
    await client.unload(model);
  } catch {
    await runCliStop(model).catch(() => {});
  }
  await client.waitUnloaded(model, { timeoutMs });
  return true;
}

async function callWithGuard({ client, params, sampler }) {
  if (sampler.guardTriggered) {
    return {
      response: null,
      errorInfo: {
        code: 'safety-guard',
        timedOut: false,
        message: sampler.guardReasons.join(','),
      },
    };
  }
  const controller = new AbortController();
  let guardReasons = [];
  sampler.guardHandler = (reasons) => {
    guardReasons = reasons;
    try {
      controller.abort(new Error('safety-guard'));
    } catch {
      // ignore
    }
  };
  let response = null;
  let errorInfo = null;
  try {
    response = await client.generate({ ...params, signal: controller.signal });
  } catch (error) {
    errorInfo = classifyError(error, params.prompt);
    if (controller.signal.aborted && guardReasons.length > 0) {
      errorInfo = { code: 'safety-guard', timedOut: false, message: guardReasons.join(',') };
    }
  } finally {
    sampler.guardHandler = null;
  }
  return { response, errorInfo };
}

function applyMemoryToPoint(point, summary, baseline, ramTotalBytes, weightsBytes = null) {
  const verifiedPeak =
    summary?.footprintVerified === true && Number.isFinite(summary?.peakFootprintBytes)
      ? summary.peakFootprintBytes
      : null;
  const plausible =
    !Number.isFinite(weightsBytes) ||
    (Number.isFinite(verifiedPeak) && verifiedPeak >= weightsBytes * 0.5);
  if (Number.isFinite(verifiedPeak) && plausible) {
    point.peakModelFootprintBytes = verifiedPeak;
    point.memorySource = 'footprint';
    point.footprintVerified = true;
  } else if (Number.isFinite(summary?.rawPeakFootprintBytes)) {
    // A pid that cannot be tied to this model's weights blob must not produce
    // a trusted footprint (finding F3); keep the raw value for audit only.
    point.rawSampledFootprintBytes = summary.rawPeakFootprintBytes;
    point.peakModelFootprintBytes = null;
    point.memorySource = 'footprint_unverified';
    point.footprintVerified = false;
    point.footprintUnverifiedReason = summary?.pidVerified
      ? 'footprint is implausibly small for the weights layer'
      : 'runner pid is not tied to the model weights blob';
  } else {
    point.peakModelFootprintBytes = null;
    point.memorySource = Number.isFinite(point.ollamaReportedSizeBytes)
      ? 'ollama_ps'
      : 'unavailable';
    point.footprintVerified = false;
  }
  point.pidVerified = summary?.pidVerified ?? false;
  point.footprintSamples = summary?.footprintSamples ?? 0;
  point.unverifiedFootprintSamples = summary?.unverifiedFootprintSamples ?? 0;
  point.rejectedFootprintSamples = summary?.rejectedFootprintSamples ?? 0;

  point.systemOccupiedPeakBytes = summary?.peakOccupiedBytes ?? null;
  point.systemOccupiedDeltaBytes =
    Number.isFinite(summary?.peakOccupiedBytes) && Number.isFinite(baseline?.occupiedBytes)
      ? summary.peakOccupiedBytes - baseline.occupiedBytes
      : null;
  point.swapBaselineBytes = baseline?.swapUsedBytes ?? null;
  point.swapTotalBytes = baseline?.swapTotalBytes ?? null;
  point.swapPeakBytes = summary?.peakSwapBytes ?? null;
  point.swapDeltaBytes = summary?.swapDeltaBytes ?? null;

  // Finding F4: macOS grows swap dynamically, so peak used can exceed the
  // baseline total. The primary percentage uses the observed pool size
  // (max(baseline total, peak used)) and is capped at 100%; the raw ratio to
  // the baseline total is kept separately, clearly labelled.
  const baselineTotal =
    Number.isFinite(point.swapTotalBytes) && point.swapTotalBytes > 0
      ? point.swapTotalBytes
      : null;
  const peakSwap = Number.isFinite(point.swapPeakBytes) ? point.swapPeakBytes : null;
  const observedTotal = Math.max(baselineTotal ?? 0, peakSwap ?? 0);
  point.swapTotalObservedBytes = observedTotal > 0 ? observedTotal : null;
  point.swapUsedPercent =
    observedTotal > 0 && Number.isFinite(peakSwap)
      ? round(Math.min(100, (peakSwap / observedTotal) * 100), 1)
      : null;

  point.memoryFreePercent = summary?.memoryFreePercentAtPeak ?? null;
  point.ramTotalBytes = ramTotalBytes;
}

/**
 * One isolated point: unload → baseline → cold call → optional warm-up and
 * measured warm call(s) → sampler stop. Used by context, prompt-length and
 * model-size sweeps. Returns a report-ready point plus raw error/summary.
 */
async function measurePoint({
  client,
  model,
  prompt,
  promptId,
  numCtx,
  numPredict,
  ramTotalBytes,
  baselineMetrics = null,
  targetPromptTokens = null,
  warmRuns = 1,
  useCold = false,
  modelMeta = null,
  log = () => {},
}) {
  log(`point: ${model} ${promptId} num_ctx=${numCtx} num_predict=${numPredict}`);
  const desc = promptDescriptor(promptId, prompt);
  const { unloaded, baseline } = await unloadAndBaseline({ client, model, ramTotalBytes, log });
  const point = {
    model,
    numCtx,
    promptId,
    promptHash: desc.promptHash,
    promptChars: desc.promptChars,
    promptTokens: null,
    loadDurationMs: null,
    ttftMs: null,
    promptEvalTps: null,
    genTps: null,
    evalDurationMs: null,
    peakModelFootprintBytes: null,
    ollamaReportedSizeBytes: null,
    systemOccupiedBaselineBytes: baseline.occupiedBytes,
    systemOccupiedPeakBytes: null,
    systemOccupiedDeltaBytes: null,
    swapBaselineBytes: baseline.swapUsedBytes,
    swapPeakBytes: null,
    swapDeltaBytes: null,
    status: 'ok',
    stopReason: '',
    slowdown: false,
    slowdownReasons: [],
  };
  if (targetPromptTokens !== null) point.targetPromptTokens = targetPromptTokens;
  if (!unloaded) {
    point.status = 'failed';
    point.stopReason = 'model-not-unloaded';
    point.memorySource = 'unavailable';
    return {
      point,
      errorInfo: { code: 'unload', timedOut: false, message: 'model did not unload' },
      summary: null,
    };
  }

  const sampler = new PeakSampler({
    ramTotalBytes,
    swapBaselineBytes: baseline.swapUsedBytes,
    weightsDigest: modelMeta?.weightsDigest ?? null,
    weightsBytes: modelMeta?.weightsBytes ?? null,
  });
  let cold = null;
  let warm = null;
  let failure = null;
  let summary = null;
  await sampler.start();
  try {
    cold = await callWithGuard({
      client,
      sampler,
      params: { model, prompt, numCtx, numPredict },
    });
    if (cold.errorInfo) failure = cold.errorInfo;
    else if (!sampler.guardTriggered && warmRuns > 0) {
      await sleep(300);
      const warmup = await callWithGuard({
        client,
        sampler,
        params: { model, prompt, numCtx, numPredict },
      });
      if (warmup.errorInfo) failure = warmup.errorInfo;
      else {
        warm = { runs: [] };
        for (let runIndex = 0; runIndex < warmRuns; runIndex += 1) {
          if (sampler.guardTriggered) break;
          await sleep(300);
          const run = await callWithGuard({
            client,
            sampler,
            params: { model, prompt, numCtx, numPredict },
          });
          if (run.errorInfo) {
            failure = run.errorInfo;
            break;
          }
          warm.runs.push(pickRun(run.response));
        }
      }
    }
  } finally {
    const psModels = await client.ps().catch(() => []);
    point.ollamaReportedSizeBytes = ollamaReportedSize(psModels, model);
    summary = await sampler.stop();
  }

  applyMemoryToPoint(point, summary, baseline, ramTotalBytes, modelMeta?.weightsBytes ?? null);

  const measured = useCold
    ? cold?.response
    : warm?.runs?.length
      ? warm.runs[warm.runs.length - 1]
      : cold?.response;
  if (cold?.response) {
    point.promptTokens = cold.response.promptEvalCount;
    point.loadDurationMs = cold.response.loadDurationMs;
    point.ttftMs = measured?.ttftMs ?? cold.response.ttftMs;
    point.promptEvalTps = measured?.promptEvalTps ?? cold.response.promptEvalTps;
    point.genTps = measured?.genTps ?? cold.response.genTps;
    point.evalDurationMs = measured?.evalDurationMs ?? cold.response.evalDurationMs;
  }

  // Finding F1: absolute criteria (TTFT>60 s, fixed generation>60 s) apply even
  // for the first sweep point where no relative baseline exists yet.
  const slowdown = checkSlowdown(point, baselineMetrics ?? {});
  point.slowdown = slowdown.slow;
  point.slowdownReasons = slowdown.reasons;
  point.baselineApplied = baselineMetrics ? 'relative' : 'absolute-only';
  const operational = checkOperationalFailure({
    errorCode: failure?.code ?? null,
    timedOut: failure?.timedOut ?? false,
    occupiedPeakBytes: summary.peakOccupiedBytes,
    ramTotalBytes,
    swapDeltaBytes: summary.swapDeltaBytes,
    swapPeakBytes: summary.peakSwapBytes,
    swapTotalBytes: baseline.swapTotalBytes,
    genTps: point.genTps,
    memoryFreePercent: summary.memoryFreePercentAtPeak,
  });

  if (summary.guardTriggered) {
    point.status = 'aborted';
    point.stopReason = `safety-guard: ${summary.guardReasons.join(',')}`;
  } else if (failure || !cold?.response) {
    point.status = 'failed';
    point.stopReason = failure?.code ?? 'request-failed';
  } else if (warmRuns > 0 && (!warm || warm.runs.length === 0)) {
    point.status = 'failed';
    point.stopReason = 'warm-call-missing';
  } else if (operational.failed) {
    point.status = 'failed';
    point.stopReason = `criteria: ${operational.reasons.join(',')}`;
  }

  await unloadModelIfLoaded({ client, model });
  return { point, errorInfo: failure, summary, cold, warm };
}

async function collectWarmRuns({ count, call, maxExtra = 2 }) {
  const runs = [];
  for (let index = 0; index < count; index += 1) {
    await sleep(300);
    const result = await call();
    if (result.errorInfo) {
      return { runs, error: result.errorInfo, summary: summarizeRuns(runs) };
    }
    runs.push(pickRun(result.response));
  }
  let summary = summarizeRuns(runs);
  const spread = () => summary.genTps?.spreadPct ?? summary.totalMs?.spreadPct ?? null;
  let extraRuns = 0;
  while (
    extraRuns < maxExtra &&
    spread() !== null &&
    spread() > CRITERIA.warmSpreadRatio * 100
  ) {
    await sleep(300);
    const result = await call();
    if (result.errorInfo) break;
    runs.push(pickRun(result.response));
    extraRuns += 1;
    summary = summarizeRuns(runs);
  }
  summary.extraRuns = extraRuns;
  return { runs, error: null, summary };
}

function noteFootprintComparison(results, item) {
  if (item.memorySource === 'footprint_unverified') {
    addWarning(
      results,
      `footprint_unverified for ${item.model}: raw ${item.rawSampledFootprintBytes ?? '—'} B` +
        `${Number.isFinite(item.ollamaReportedSizeBytes) ? ` vs /api/ps ${item.ollamaReportedSizeBytes} B` : ''}; ` +
        'excluded from RAM conclusions',
    );
    return;
  }
  const footprint = item.peakModelFootprintBytes;
  const reported = item.ollamaReportedSizeBytes;
  if (!Number.isFinite(footprint) || !Number.isFinite(reported) || reported <= 0) return;
  if (footprint < reported) {
    addWarning(
      results,
      `footprint < /api/ps size for ${item.model}: ${footprint} < ${reported} B (memorySource=${item.memorySource})`,
    );
  }
  if (Math.abs(footprint - reported) / reported > 0.5) {
    addWarning(
      results,
      `footprint differs from /api/ps size by >50% for ${item.model}: ${footprint} vs ${reported} B`,
    );
  }
}

function noteSwapUsage(results, item) {
  if (Number.isFinite(item.swapUsedPercent) && item.swapUsedPercent >= 95) {
    addWarning(
      results,
      `swap_used_high for ${item.model}: ${item.swapUsedPercent}% of observed pool; ` +
        'recorded as warning, not as model failure — failure uses swap delta > 2 GiB',
    );
  }
}

function noteLoadEvidence(results, entry) {
  if (entry?.loadConfirmed === false) {
    addWarning(results, `load_unconfirmed for ${entry.model}: ${entry.loadEvidence}`);
  }
}

function computeContextExtrapolation(results) {
  const context = results.boundaries.context;
  if (context.failureAtNumCtx !== null) {
    context.estimatedFailureNumCtx = null;
    context.extrapolationNote = 'граница достигнута, экстраполяция не нужна';
    return;
  }
  if (results.scenarios.contextSweep.length === 0) return;
  const byModel = new Map();
  for (const point of results.scenarios.contextSweep) {
    if (point.status !== 'ok') continue;
    if (!Number.isFinite(point.peakModelFootprintBytes) || !Number.isFinite(point.numCtx)) continue;
    if (!byModel.has(point.model)) byModel.set(point.model, []);
    byModel.get(point.model).push(point);
  }
  let best = null;
  for (const [model, points] of byModel) {
    points.sort((a, b) => a.numCtx - b.numCtx);
    if (points.length < 2) continue;
    const last = points[points.length - 1];
    const previous = points[points.length - 2];
    // Contract §5.8: extrapolate only when the largest grid point (32768) was
    // actually measured and did not fail.
    if (last.numCtx < 32768) continue;
    const step = (last.numCtx - previous.numCtx) / 1024;
    if (!(step > 0)) continue;
    const growthPer1024 = (last.peakModelFootprintBytes - previous.peakModelFootprintBytes) / step;
    const occupiedAtLast =
      last.systemOccupiedPeakBytes ?? results.environment.baseline?.occupiedBytes ?? null;
    if (!Number.isFinite(occupiedAtLast) || !(growthPer1024 > 0)) continue;
    const headroom =
      Math.floor(results.environment.ramTotalBytes * CRITERIA.failureOccupiedRatio) - occupiedAtLast;
    if (!(headroom > 0)) continue;
    const extraTokens = Math.floor(headroom / (growthPer1024 / 1024));
    const estimated = last.numCtx + extraTokens;
    if (!best || estimated < best.estimatedFailureNumCtx) {
      best = { model, estimatedFailureNumCtx: estimated, growthPer1024 };
    }
  }
  if (best) {
    const modelMax = results.models.find((model) => model.name === best.model && !model.error)?.contextLength ?? null;
    context.estimatedFailureNumCtx = best.estimatedFailureNumCtx;
    context.footprintGrowthBytesPer1024 = round(best.growthPer1024, 0);
    context.extrapolationNote =
      `оценка по приросту footprint ${round(best.growthPer1024, 0)} B/1024 токена ` +
      `(модель ${best.model}); при model ctx=${modelMax ?? '—'} значение ` +
      `${best.estimatedFailureNumCtx}${modelMax && best.estimatedFailureNumCtx > modelMax ? ' превышает ctx модели' : ''}`;
  }
}

function registerContextBoundary(boundaries, point, numCtx) {
  const context = boundaries.context;
  context.byModel ??= {};
  const own = (context.byModel[point.model] ??= {
    slowdownStartNumCtx: null,
    failureAtNumCtx: null,
  });
  if (point.slowdown && own.slowdownStartNumCtx === null) own.slowdownStartNumCtx = numCtx;
  if (point.status !== 'ok' && own.failureAtNumCtx === null) own.failureAtNumCtx = numCtx;
  if (point.slowdown) {
    context.slowdownStartNumCtx =
      context.slowdownStartNumCtx === null
        ? numCtx
        : Math.min(context.slowdownStartNumCtx, numCtx);
  }
  if (point.status !== 'ok') {
    context.failureAtNumCtx =
      context.failureAtNumCtx === null ? numCtx : Math.min(context.failureAtNumCtx, numCtx);
  }
}

function registerPromptLengthBoundary(boundaries, point) {
  const context = boundaries.context;
  const target = point.targetPromptTokens ?? point.promptTokens;
  context.promptLengthByModel ??= {};
  const own = (context.promptLengthByModel[point.model] ??= {
    slowdownStartPromptTokens: null,
    failureAtPromptTokens: null,
  });
  if (point.slowdown && own.slowdownStartPromptTokens === null) own.slowdownStartPromptTokens = target;
  if (point.status !== 'ok' && own.failureAtPromptTokens === null) own.failureAtPromptTokens = target;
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

async function observeProcessor(client, results) {
  const models = await client.ps().catch(() => []);
  if (models.length === 0) return;
  const ps = await readOllamaPs().catch(() => ({ rows: [], processor: null }));
  if (ps.processor) {
    results.environment.ollamaProcessor = ps.processor;
    if (results.environment.gpu) {
      results.environment.gpu.usedByOllama = String(ps.processor).toUpperCase().includes('GPU');
    }
  }
}

async function runChecks({ client, model, results, log }) {
  log(`checks: CLI and HTTP on ${model}`);
  const cli = await runCliGenerate({ model, prompt: PROMPTS.P1.text });
  results.checks.cli = {
    ok: cli.ok,
    model,
    exitCode: cli.exitCode,
    durationMs: cli.durationMs,
    answerLength: cli.answerLength,
    timedOut: cli.timedOut,
  };
  if (!cli.ok) {
    pushError(
      results,
      'checks.cli',
      { code: cli.timedOut ? 'timeout' : 'cli-failed', message: 'CLI check returned no answer' },
      { model },
    );
  }

  try {
    const http = await client.generate({
      model,
      prompt: PROMPTS.P1.text,
      numCtx: SCRIPTS.coreNumCtx,
      numPredict: 64,
    });
    const ok = http.responseLength > 0;
    results.checks.http = {
      ok,
      model,
      durationMs: http.totalDurationMs,
      answerLength: http.responseLength,
      thinkingLength: http.thinkingLength,
    };
    if (!ok) {
      pushError(
        results,
        'checks.http',
        { code: 'empty-answer', message: 'HTTP check returned no answer' },
        { model },
      );
    }
  } catch (error) {
    const info = classifyError(error, PROMPTS.P1.text);
    results.checks.http = { ok: false, model, durationMs: null, answerLength: 0 };
    pushError(results, 'checks.http', info, { model });
  }

  await unloadModelIfLoaded({ client, model });
}

async function runCoreModel({ client, model, ramTotalBytes, results, log, modelMeta = null }) {
  log(`core cold/warm: ${model}`);
  const prompt = buildShortPrompt();
  const desc = promptDescriptor('S', prompt);
  const { unloaded, baseline } = await unloadAndBaseline({ client, model, ramTotalBytes, log });
  const item = {
    model,
    promptId: 'S',
    promptHash: desc.promptHash,
    promptChars: desc.promptChars,
    promptTokens: null,
    numCtx: SCRIPTS.coreNumCtx,
    numPredict: SCRIPTS.coreNumPredict,
    cold: {},
    warm: { runs: 0 },
    peakModelFootprintBytes: null,
    ollamaReportedSizeBytes: null,
    systemOccupiedBaselineBytes: baseline.occupiedBytes,
    systemOccupiedPeakBytes: null,
    systemOccupiedDeltaBytes: null,
    swapBaselineBytes: baseline.swapUsedBytes,
    swapPeakBytes: null,
    swapDeltaBytes: null,
    memorySource: 'unavailable',
    status: 'ok',
    stopReason: '',
    warnings: [],
  };
  if (!unloaded) {
    item.status = 'failed';
    item.stopReason = 'model-not-unloaded';
    results.scenarios.coldWarm.push(item);
    pushError(results, 'core', { code: 'unload', message: 'model did not unload' }, { model });
    return item;
  }

  const sampler = new PeakSampler({
    ramTotalBytes,
    swapBaselineBytes: baseline.swapUsedBytes,
    weightsDigest: modelMeta?.weightsDigest ?? null,
    weightsBytes: modelMeta?.weightsBytes ?? null,
  });
  let coldWarmFailure = null;
  let longItem = null;
  let summary = null;
  let warmRuns = [];

  await sampler.start();
  try {
    const cold = await callWithGuard({
      client,
      sampler,
      params: { model, prompt, numCtx: SCRIPTS.coreNumCtx, numPredict: SCRIPTS.coreNumPredict },
    });
    if (cold.errorInfo) {
      coldWarmFailure = { phase: 'cold', ...cold.errorInfo };
    } else {
      item.promptTokens = cold.response.promptEvalCount;
      item.cold = pickRun(cold.response);
      if (isPromptWithinRange('S', item.promptTokens) === false) {
        item.warnings.push('S prompt tokens outside 24-60');
      }

      await sleep(300);
      const warmup = await callWithGuard({
        client,
        sampler,
        params: { model, prompt, numCtx: SCRIPTS.coreNumCtx, numPredict: SCRIPTS.coreNumPredict },
      });
      if (warmup.errorInfo) {
        coldWarmFailure = { phase: 'warmup', ...warmup.errorInfo };
      } else {
        const warmResult = await collectWarmRuns({
          count: 3,
          call: () =>
            callWithGuard({
              client,
              sampler,
              params: { model, prompt, numCtx: SCRIPTS.coreNumCtx, numPredict: SCRIPTS.coreNumPredict },
            }),
        });
        warmRuns = warmResult.runs;
        if (warmResult.error) {
          coldWarmFailure = { phase: 'warm', ...warmResult.error };
        } else if (warmRuns.length > 0) {
          item.warm = warmResult.summary;
          if (item.warm.loadDurationMsMedian >= CRITERIA.warmLoadSlowMs) {
            item.warnings.push('warm_load_slow');
          }
          const determinism = checkDeterminism(item.warm.evalCounts);
          if (determinism.deterministic === false) {
            item.warnings.push(`nondeterminism eval_count spread ${determinism.spreadPct}%`);
            item.nondeterminism = true;
            item.nondeterminismSpreadPct = determinism.spreadPct;
          }
          if (
            Number.isFinite(cold.response?.promptEvalTps) &&
            Number.isFinite(item.warm.promptEvalTps?.median) &&
            item.warm.promptEvalTps.median > 5 * cold.response.promptEvalTps
          ) {
            item.warnings.push('prompt_cache_likely');
            addWarning(results, `prompt_cache_likely for ${model}: warm prompt tok/s >> cold`);
          }
          const warmGen = item.warm.genTps?.median;
          const warmWallGen = item.warm.wallGenTps?.median;
          if (
            Number.isFinite(warmGen) &&
            Number.isFinite(warmWallGen) &&
            Math.abs(warmGen - warmWallGen) / Math.max(warmGen, warmWallGen) > 0.2
          ) {
            addWarning(results, `wallGenTps differs from genTps by >20% for ${model}`);
          }
        } else if (!coldWarmFailure) {
          coldWarmFailure = { phase: 'warm', code: 'no-warm-runs', message: 'no warm runs' };
        }
      }
    }

    if (!coldWarmFailure && !sampler.guardTriggered) {
      const longPrompt = buildFillerPrompt(1024);
      const longDesc = promptDescriptor('L', longPrompt);
      let longFailure = null;
      let longWarmSummary = summarizeRuns([]);
      const longRuns = [];

      // First long call is cold for this prompt: its prompt_eval_duration is not
      // cached, so it is the honest prefill number for table "S vs L".
      const longCold = await callWithGuard({
        client,
        sampler,
        params: { model, prompt: longPrompt, numCtx: SCRIPTS.coreNumCtx, numPredict: SCRIPTS.coreNumPredict },
      });
      let longColdRun = null;
      if (longCold.errorInfo) {
        longFailure = { phase: 'long-cold', ...longCold.errorInfo };
      } else {
        longColdRun = pickRun(longCold.response);
        const longWarmup = await callWithGuard({
          client,
          sampler,
          params: { model, prompt: longPrompt, numCtx: SCRIPTS.coreNumCtx, numPredict: SCRIPTS.coreNumPredict },
        });
        if (longWarmup.errorInfo) {
          longFailure = { phase: 'long-warmup', ...longWarmup.errorInfo };
        } else {
          const longResult = await collectWarmRuns({
            count: 2,
            call: () =>
              callWithGuard({
                client,
                sampler,
                params: {
                  model,
                  prompt: longPrompt,
                  numCtx: SCRIPTS.coreNumCtx,
                  numPredict: SCRIPTS.coreNumPredict,
                },
              }),
          });
          longRuns.push(...longResult.runs);
          if (longResult.error) longFailure = { phase: 'long', ...longResult.error };
          else longWarmSummary = longResult.summary;
        }
      }

      longItem = {
        model,
        promptId: 'L',
        promptHash: longDesc.promptHash,
        promptChars: longDesc.promptChars,
        promptTokens: longColdRun?.promptEvalCount ?? longRuns[0]?.promptEvalCount ?? null,
        numCtx: SCRIPTS.coreNumCtx,
        numPredict: SCRIPTS.coreNumPredict,
        cold: longColdRun,
        warm: longWarmSummary,
        peakModelFootprintBytes: null,
        status: longFailure ? 'failed' : 'ok',
        stopReason: longFailure ? `${longFailure.phase}: ${longFailure.code}` : '',
      };
      if (longItem.promptTokens !== null && isPromptWithinRange('L', longItem.promptTokens) === false) {
        addWarning(results, 'L prompt tokens outside 900-1200');
      }
      if (longWarmSummary.evalCounts && longWarmSummary.evalCounts.length > 0) {
        const determinism = checkDeterminism(longWarmSummary.evalCounts);
        if (determinism.deterministic === false) {
          item.warnings.push(`nondeterminism L eval_count spread ${determinism.spreadPct}%`);
          item.nondeterminism = true;
        }
      }
      if (
        longColdRun &&
        Number.isFinite(longColdRun.promptEvalTps) &&
        Number.isFinite(longItem.warm.promptEvalTps?.median) &&
        longItem.warm.promptEvalTps.median > 5 * longColdRun.promptEvalTps
      ) {
        item.warnings.push('prompt_cache_likely');
      }
      if (longFailure) pushError(results, 'longPrompt', longFailure, { model });
    }

    if (!coldWarmFailure && !sampler.guardTriggered) {
      for (const qualityPrompt of qualityPrompts()) {
        if (sampler.guardTriggered) break;
        const run = await callWithGuard({
          client,
          sampler,
          params: {
            model,
            prompt: qualityPrompt.text,
            numCtx: SCRIPTS.coreNumCtx,
            numPredict: SCRIPTS.qualityNumPredict,
          },
        });
        const promptDesc = promptDescriptor(qualityPrompt.id, qualityPrompt.text);
        if (run.errorInfo) {
          results.scenarios.quality.push({
            model,
            promptId: qualityPrompt.id,
            promptHash: promptDesc.promptHash,
            promptTokens: null,
            numCtx: SCRIPTS.coreNumCtx,
            numPredict: SCRIPTS.qualityNumPredict,
            completionTokens: null,
            doneReason: '',
            verdict: 'fail',
            verdictNote: `request failed: ${run.errorInfo.code}`,
            latencyMs: null,
          });
          pushError(results, 'quality', run.errorInfo, { model });
        } else {
          const verdict = evaluateQuality(qualityPrompt.id, {
            responseText: run.response.responseText,
            doneReason: run.response.doneReason,
            numPredict: SCRIPTS.qualityNumPredict,
          });
          results.scenarios.quality.push({
            model,
            promptId: qualityPrompt.id,
            promptHash: promptDesc.promptHash,
            promptTokens: run.response.promptEvalCount,
            numCtx: SCRIPTS.coreNumCtx,
            numPredict: SCRIPTS.qualityNumPredict,
            completionTokens: run.response.evalCount,
            doneReason: run.response.doneReason,
            verdict: verdict.verdict,
            verdictNote: verdict.note,
            latencyMs: run.response.totalDurationMs,
          });
        }
      }
    }
  } finally {
    const psModels = await client.ps().catch(() => []);
    item.ollamaReportedSizeBytes = ollamaReportedSize(psModels, model);
    summary = await sampler.stop();
    applyMemoryToPoint(item, summary, baseline, ramTotalBytes, modelMeta?.weightsBytes ?? null);
  }

  noteFootprintComparison(results, item);
  noteSwapUsage(results, item);

  if (summary?.guardTriggered) {
    item.status = 'aborted';
    item.stopReason = `safety-guard: ${summary.guardReasons.join(',')}`;
  } else if (coldWarmFailure) {
    item.status = 'failed';
    item.stopReason = `${coldWarmFailure.phase}: ${coldWarmFailure.code}`;
    pushError(results, 'core', coldWarmFailure, { model });
  }

  if (longItem) {
    longItem.peakModelFootprintBytes = summary?.peakFootprintBytes ?? null;
    if (item.status !== 'ok') {
      longItem.status = item.status;
      longItem.stopReason = longItem.stopReason || item.stopReason;
    }
    results.scenarios.longPrompt.push(longItem);
  }
  results.scenarios.coldWarm.push(item);

  await observeProcessor(client, results);
  await unloadModelIfLoaded({ client, model });
  return item;
}

async function runContextSweep({
  client,
  models,
  ramTotalBytes,
  results,
  deadline,
  log,
  grid = SCRIPTS.contextGrid,
}) {
  const coreByModel = new Map(results.scenarios.coldWarm.map((item) => [item.model, item]));
  for (const model of models) {
    if (Date.now() > deadline) {
      results.truncatedByTimeBudget = true;
      addWarning(results, 'context sweep truncated by time budget');
      break;
    }
    const core = coreByModel.get(model);
    let baselineMetrics =
      core?.status === 'ok' && Number.isFinite(core.warm?.genTps?.median)
        ? { genTps: core.warm.genTps.median, promptEvalTps: core.warm.promptEvalTps?.median ?? null }
        : null;
    if (!baselineMetrics) addWarning(results, `context baseline missing for ${model}`);

    for (const numCtx of grid) {
      if (Date.now() > deadline) {
        results.truncatedByTimeBudget = true;
        addWarning(results, 'context sweep truncated by time budget');
        break;
      }
      const { point, errorInfo } = await measurePoint({
        client,
        model,
        prompt: buildShortPrompt(),
        promptId: 'S',
        numCtx,
        numPredict: SCRIPTS.contextNumPredict,
        ramTotalBytes,
        baselineMetrics,
        modelMeta: modelMetaFor(results, model),
        log,
      });
      results.scenarios.contextSweep.push(point);
      noteFootprintComparison(results, point);
      noteSwapUsage(results, point);
      registerContextBoundary(results.boundaries, point, numCtx);
      if (!baselineMetrics && numCtx === SCRIPTS.coreNumCtx && Number.isFinite(point.genTps)) {
        baselineMetrics = { genTps: point.genTps, promptEvalTps: point.promptEvalTps };
        addWarning(results, `context baseline for ${model} taken from sweep point ${numCtx}`);
      }
      if (point.status !== 'ok') {
        if (errorInfo) pushError(results, 'contextSweep', errorInfo, { model, numCtx });
        break;
      }
    }
  }
  if (results.scenarios.contextSweep.length > 0) {
    results.boundaries.context.confidence = 'measured';
  }
}

async function runPromptLengthSweep({
  client,
  models,
  ramTotalBytes,
  results,
  deadline,
  log,
  targets: requestedTargets = null,
}) {
  const candidates = SCRIPTS.promptLengthModels.filter((model) => models.includes(model));
  if (candidates.length === 0) {
    addWarning(results, 'prompt-length sweep skipped: none of its models selected');
    return;
  }
  for (const model of candidates) {
    if (Date.now() > deadline) {
      results.truncatedByTimeBudget = true;
      addWarning(results, 'prompt-length sweep truncated by time budget');
      break;
    }
    let base = null;
    const targets = requestedTargets
      ? [...requestedTargets]
      : [...SCRIPTS.promptLengthTargets];
    if (!requestedTargets && Date.now() + 120_000 < deadline) {
      targets.push(SCRIPTS.promptLengthOptionalTarget);
    }

    for (const target of targets) {
      if (Date.now() > deadline) {
        results.truncatedByTimeBudget = true;
        addWarning(results, 'prompt-length sweep truncated by time budget');
        break;
      }
      const { point, errorInfo } = await measurePoint({
        client,
        model,
        prompt: buildFillerPrompt(target),
        promptId: 'L',
        numCtx: SCRIPTS.promptLengthNumCtx,
        numPredict: SCRIPTS.promptLengthNumPredict,
        ramTotalBytes,
        baselineMetrics: base ? { genTps: base.genTps, promptEvalTps: base.promptEvalTps } : null,
        targetPromptTokens: target,
        warmRuns: 0,
        useCold: true,
        modelMeta: modelMetaFor(results, model),
        log,
      });
      results.scenarios.promptLengthSweep.push(point);
      noteFootprintComparison(results, point);
      noteSwapUsage(results, point);
      if (
        Number.isFinite(point.promptTokens) &&
        Math.abs(point.promptTokens - target) / target > 0.05
      ) {
        addWarning(results, `prompt length target ${target} actual ${point.promptTokens} outside ±5%`);
      }
      if (base === null) base = point;
      registerPromptLengthBoundary(results.boundaries, point);
      if (point.status !== 'ok') {
        if (errorInfo) {
          pushError(results, 'promptLengthSweep', errorInfo, {
            model,
            numCtx: SCRIPTS.promptLengthNumCtx,
          });
        }
        break;
      }
    }
  }
  if (results.scenarios.promptLengthSweep.length > 0) {
    results.boundaries.context.confidence = 'measured';
  }
}

async function maybeDownloadExtra({ client, results, log, allowDownload }) {
  if (results.models.some((model) => model.name === EXTRA_MODEL && !model.error)) return true;
  if (!allowDownload) return false;

  const tagsBefore = await client.listTags().catch(() => []);
  const existing = tagsBefore.find((tag) => tag.name === EXTRA_MODEL);
  if (existing) {
    try {
      const disk = readModelDisk(EXTRA_MODEL, {
        modelsDir: getModelsDir(),
        digest: existing.digest,
        details: existing.details,
      });
      results.models.push(disk);
      return disk.disk.weightsBytes <= CRITERIA.extraModelMaxBytes;
    } catch (error) {
      pushError(results, 'download', classifyError(error));
      return false;
    }
  }

  let download;
  try {
    download = await pullModel({ model: EXTRA_MODEL, log });
  } catch (error) {
    pushError(results, 'download', classifyError(error));
    return false;
  }
  results.downloads.push(download);
  if (!download.ok) {
    pushError(results, 'download', {
      code: 'pull-failed',
      message: download.error ?? 'ollama pull failed',
    });
    return false;
  }

  const tags = await client.listTags().catch(() => []);
  const tag = tags.find((entry) => entry.name === EXTRA_MODEL);
  try {
    const disk = readModelDisk(EXTRA_MODEL, {
      modelsDir: getModelsDir(),
      digest: tag?.digest ?? null,
      details: tag?.details ?? null,
    });
    Object.assign(download, {
      digest: disk.digest ?? null,
      sizeBytes: disk.disk.uniqueTotalBytes,
      weightsBytes: disk.disk.weightsBytes,
    });
    results.models.push(disk);
    if (disk.disk.weightsBytes > CRITERIA.extraModelMaxBytes) {
      pushError(results, 'download', {
        code: 'model-too-large',
        message: `weights ${disk.disk.weightsBytes} exceed 12 GB limit`,
      });
      return false;
    }
    return true;
  } catch (error) {
    pushError(results, 'download', classifyError(error));
    return false;
  }
}

async function measureExtraModel({ client, ramTotalBytes, results, log, deadline }) {
  const diskEntry = results.models.find((model) => model.name === EXTRA_MODEL && !model.error);
  if (!diskEntry || results.scenarios.modelSweep.some((entry) => entry.model === EXTRA_MODEL)) {
    return null;
  }
  if (Date.now() > deadline) {
    results.truncatedByTimeBudget = true;
    return null;
  }
  log(`model-sweep extra: ${EXTRA_MODEL}`);
  const { point, errorInfo } = await measurePoint({
    client,
    model: EXTRA_MODEL,
    prompt: buildShortPrompt(),
    promptId: 'S',
    numCtx: SCRIPTS.coreNumCtx,
    numPredict: SCRIPTS.coreNumPredict,
    ramTotalBytes,
    warmRuns: 1,
    modelMeta: modelMetaFor(results, EXTRA_MODEL),
    log,
  });
  const entry = {
    model: EXTRA_MODEL,
    weightsBytes: diskEntry.disk.weightsBytes,
    coldLoadMs: point.loadDurationMs,
    ttftMs: point.ttftMs,
    peakModelFootprintBytes: point.peakModelFootprintBytes,
    systemOccupiedPeakBytes: point.systemOccupiedPeakBytes,
    systemOccupiedDeltaBytes: point.systemOccupiedDeltaBytes,
    swapDeltaBytes: point.swapDeltaBytes,
    swapPeakBytes: point.swapPeakBytes,
    swapTotalBytes: point.swapTotalBytes,
    genTps: point.genTps,
    status: point.status,
    failReason: point.stopReason,
  };
  annotateLoadEvidence(entry, entry.weightsBytes);
  noteLoadEvidence(results, entry);
  if (errorInfo) pushError(results, 'modelSweep', errorInfo, { model: EXTRA_MODEL });
  results.scenarios.modelSweep.push(entry);

  if (entry.status === 'ok') {
    for (const numCtx of [8192, 16384, 32768]) {
      if (Date.now() > deadline) {
        results.truncatedByTimeBudget = true;
        break;
      }
      const { point: stressPoint, errorInfo: stressError } = await measurePoint({
        client,
        model: EXTRA_MODEL,
        prompt: buildShortPrompt(),
        promptId: 'S',
        numCtx,
        numPredict: SCRIPTS.contextNumPredict,
        ramTotalBytes,
        baselineMetrics: null,
        modelMeta: modelMetaFor(results, EXTRA_MODEL),
        log,
      });
      results.scenarios.contextSweep.push(stressPoint);
      noteFootprintComparison(results, stressPoint);
      noteSwapUsage(results, stressPoint);
      registerContextBoundary(results.boundaries, stressPoint, numCtx);
      if (stressError) pushError(results, 'contextSweep', stressError, { model: EXTRA_MODEL, numCtx });
      if (stressPoint.status !== 'ok') break;
    }
  }
  return entry;
}

async function runModelSweep({
  client,
  models,
  ramTotalBytes,
  results,
  log,
  allowDownload,
  deadline,
  includeExtra = true,
}) {
  const coreByModel = new Map(results.scenarios.coldWarm.map((item) => [item.model, item]));
  const diskByModel = new Map(
    results.models.filter((model) => !model.error).map((model) => [model.name, model.disk]),
  );
  const entries = [];

  for (const model of models) {
    const core = coreByModel.get(model);
    let entry;
    if (core) {
      entry = {
        model,
        weightsBytes: diskByModel.get(model)?.weightsBytes ?? null,
        coldLoadMs: core.cold?.loadDurationMs ?? null,
        ttftMs: core.cold?.ttftMs ?? null,
        peakModelFootprintBytes: core.peakModelFootprintBytes ?? null,
        systemOccupiedPeakBytes: core.systemOccupiedPeakBytes ?? null,
        systemOccupiedDeltaBytes: core.systemOccupiedDeltaBytes ?? null,
        swapDeltaBytes: core.swapDeltaBytes ?? null,
        swapPeakBytes: core.swapPeakBytes ?? null,
        swapTotalBytes: core.swapTotalBytes ?? null,
        genTps: core.warm?.genTps?.median ?? core.cold?.genTps ?? null,
        status: core.status,
        failReason: core.status === 'ok' ? '' : `core:${core.status}:${core.stopReason}`,
      };
    } else {
      log(`model-sweep standalone cold: ${model}`);
      const { point, errorInfo } = await measurePoint({
        client,
        model,
        prompt: buildShortPrompt(),
        promptId: 'S',
        numCtx: SCRIPTS.coreNumCtx,
        numPredict: SCRIPTS.coreNumPredict,
        ramTotalBytes,
        warmRuns: 0,
        modelMeta: modelMetaFor(results, model),
        log,
      });
      if (errorInfo) pushError(results, 'modelSweep', errorInfo, { model });
      entry = {
        model,
        weightsBytes: diskByModel.get(model)?.weightsBytes ?? null,
        coldLoadMs: point.loadDurationMs,
        ttftMs: point.ttftMs,
        peakModelFootprintBytes: point.peakModelFootprintBytes,
        systemOccupiedPeakBytes: point.systemOccupiedPeakBytes,
        systemOccupiedDeltaBytes: point.systemOccupiedDeltaBytes,
        swapDeltaBytes: point.swapDeltaBytes,
        swapPeakBytes: point.swapPeakBytes,
        swapTotalBytes: point.swapTotalBytes,
        genTps: point.genTps,
        status: point.status,
        failReason: point.stopReason,
      };
    }

    const operational = checkOperationalFailure({
      occupiedPeakBytes: entry.systemOccupiedPeakBytes,
      ramTotalBytes,
      swapDeltaBytes: entry.swapDeltaBytes,
      swapPeakBytes: core?.swapPeakBytes ?? null,
      swapTotalBytes: core?.swapTotalBytes ?? null,
      genTps: entry.genTps,
      memoryFreePercent: core?.memoryFreePercent ?? null,
      // Contract §5.9 lists swap delta, not swap-used ratio, as a model criterion.
      checkSwapUsedRatio: false,
    });
    if (entry.status === 'ok' && operational.failed) {
      entry.status = 'failed';
      entry.failReason = operational.reasons.join(',');
    }
    entries.push(entry);
  }
  for (const entry of entries) {
    annotateLoadEvidence(entry, entry.weightsBytes);
    noteLoadEvidence(results, entry);
  }
  results.scenarios.modelSweep.push(...entries);

  const allPassing = entries.every((entry) => entry.status === 'ok');
  if (
    includeExtra &&
    allPassing &&
    entries.length >= DEFAULT_MODELS.length &&
    Date.now() < deadline
  ) {
    await maybeDownloadExtra({ client, results, log, allowDownload });
  }
  if (
    includeExtra &&
    allPassing &&
    results.models.some((model) => model.name === EXTRA_MODEL && !model.error)
  ) {
    await measureExtraModel({ client, ramTotalBytes, results, log, deadline });
  }

  const sweep = results.scenarios.modelSweep;
  const passing = sweep.filter((entry) => entry.status === 'ok');
  const failing = sweep.filter((entry) => entry.status !== 'ok');
  const largestPassing = [...passing].sort((a, b) => (b.weightsBytes ?? 0) - (a.weightsBytes ?? 0))[0] ?? null;
  const smallestFailing = failing[0] ?? null;

  const modelSize = results.boundaries.modelSize;
  if (sweep.length === 0) {
    modelSize.confidence = 'not-measured';
    return;
  }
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
    } else {
      modelSize.note = 'граница по размеру модели измерена';
    }
  } else {
    modelSize.confidence = 'extrapolated';
    const baselineOccupied = results.environment.baseline?.occupiedBytes ?? null;
    const estimated =
      Number.isFinite(baselineOccupied) && Number.isFinite(results.environment.ramTotalBytes)
        ? Math.max(0, Math.floor(results.environment.ramTotalBytes * CRITERIA.failureOccupiedRatio) - baselineOccupied)
        : null;
    modelSize.estimatedMaxWeightsBytes = estimated;
    modelSize.note =
      'граница по размеру весов не достигнута; оценка = 0.95*RAM − baseline.occupiedBytes, без отдельного учёта KV/буферов; confidence: extrapolated';
  }

  const extraEntry = sweep.find((entry) => entry.model === EXTRA_MODEL);
  if (extraEntry?.status === 'ok') {
    const extraContextFailure = results.scenarios.contextSweep.find(
      (point) => point.model === EXTRA_MODEL && point.status !== 'ok',
    );
    if (extraContextFailure) {
      modelSize.note +=
        `; ${EXTRA_MODEL} работает, но context stress отказал при num_ctx=${extraContextFailure.numCtx}: ` +
        'измерена граница «модель+контекст», граница только по весам не достигнута';
    } else if (results.scenarios.contextSweep.some((point) => point.model === EXTRA_MODEL)) {
      modelSize.note += `; ${EXTRA_MODEL} работает и проходит context stress 8192–32768`;
    }
  }
}

async function runDrift({ client, ramTotalBytes, results, log, deadline }) {
  const model = 'qwen:1.8b';
  const core = results.scenarios.coldWarm.find((item) => item.model === model);
  if (!core || core.status !== 'ok' || !Number.isFinite(core.warm?.genTps?.median)) return;
  if (Date.now() > deadline) {
    results.truncatedByTimeBudget = true;
    return;
  }
  log('drift check');
  const { point } = await measurePoint({
    client,
    model,
    prompt: buildShortPrompt(),
    promptId: 'S',
    numCtx: SCRIPTS.coreNumCtx,
    numPredict: SCRIPTS.coreNumPredict,
    ramTotalBytes,
    warmRuns: 1,
    modelMeta: modelMetaFor(results, model),
    log,
  });
  const initialGenTps = core.warm.genTps.median;
  const finalGenTps = point.genTps;
  const deltaPct =
    Number.isFinite(initialGenTps) && Number.isFinite(finalGenTps)
      ? Math.abs(finalGenTps - initialGenTps) / initialGenTps * 100
      : null;
  results.drift = {
    thermalDrift: deltaPct !== null && deltaPct > 20,
    initialGenTps,
    finalGenTps,
    deltaPct: round(deltaPct, 1),
    method: 'cold reload + 1 warm S',
  };
  if (results.drift.thermalDrift) addWarning(results, 'thermal drift: final genTps differs >20%');
}

async function performCleanup({ client, serverInfo, models, log }) {
  const psBefore = await client.ps().catch(() => null);
  const loaded = (psBefore ?? []).map((entry) => entry.name);
  const unloadedNames = [];
  for (const model of loaded) {
    if (await unloadModelIfLoaded({ client, model })) unloadedNames.push(model);
  }
  const noRunners = await waitForNoRunners({ timeoutMs: 30_000 });
  const runnersAfter = noRunners ? 0 : (await findRunnerPids()).length;

  let stopped = false;
  if (serverInfo?.child) {
    const stop = await stopHarnessServer(serverInfo.child, { client, log });
    stopped = stop.stopped;
  }
  const p3080 = await isPortUp(3080);
  const p3087 = await isPortUp(3087);
  return {
    modelsUnloaded: runnersAfter === 0,
    modelsUnloadedNames: unloadedNames,
    serverStartedByHarness: Boolean(serverInfo?.serverStartedByHarness),
    serverStopped: stopped,
    serverPreexisting: Boolean(serverInfo?.serverPreexisting),
    runnerProcessesAfter: runnersAfter,
    portsChecked: {
      3080: p3080.up ? 'up' : 'down',
      3087: p3087.up ? 'up' : 'down',
    },
  };
}

function initialEnvironment() {
  return {
    ollamaVersion: null,
    apiVersion: null,
    nodeVersion: process.version,
    os: null,
    hostModel: null,
    cpu: null,
    coresPhysical: null,
    coresLogical: null,
    ramTotalBytes: DEFAULT_RAM_TOTAL_BYTES,
    gpu: { model: null, vramBytes: null, vramText: null, usedByOllama: null },
    ollamaProcessor: 'unknown',
    diskFreeBytes: null,
    baseline: {
      occupiedBytes: null,
      availableBytes: null,
      memoryPressureFreePercent: null,
      memoryPressureSource: null,
      swapUsedBytes: null,
      swapTotalBytes: null,
      capturedAt: null,
    },
    serverPreexisting: null,
  };
}

/**
 * Full benchmark suite (contract §5.7). Reports are written even when individual
 * scenarios abort; the exit code is non-zero only for harness-level failures.
 */
export async function runBench(options = {}) {
  const startedAt = Date.now();
  const startedIso = isoNow(new Date(startedAt));
  const log = options.log ?? DEFAULT_LOG;
  const client = options.client ?? new OllamaClient();
  const models = normalizeModels(options.models);
  const modelsExplicit =
    options.modelsExplicit ?? (options.models !== undefined && options.models !== null);
  const outDir = options.outDir ?? 'reports';
  const suiteBudgetMs = options.suiteTimeBudgetMs ?? CRITERIA.suiteTimeBudgetMs;
  const contextBudgetMs = options.contextTimeBudgetMs ?? CRITERIA.contextSweepTimeBudgetMs;
  const deadline = startedAt + suiteBudgetMs;

  const results = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: startedIso,
    durationMs: 0,
    environment: initialEnvironment(),
    models: [],
    store: null,
    checks: { apiAvailable: null, cli: null, http: null },
    downloads: [],
    scenarios: {
      coldWarm: [],
      longPrompt: [],
      quality: [],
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
    drift: { thermalDrift: false, initialGenTps: null, finalGenTps: null },
    cleanup: {
      modelsUnloaded: false,
      serverStartedByHarness: false,
      serverStopped: false,
      runnerProcessesAfter: null,
    },
    errors: [],
    warnings: [],
    notes: [
      'Все числа получены на конкретной машине; на других конфигурациях не воспроизводятся.',
      'memoryPressureFreePercent вычисляется из vm_stat (free+inactive+speculative)/ramTotal; memory_pressure без аргументов не запускается.',
      'cold означает coldUnloaded: page cache ОС не сбрасывается без sudo.',
      'swap used >=95% total фиксируется предупреждением, а не отказом: baseline swap высок; отказ — по swap delta >2 GiB и safety guard.',
    ],
    timeBudget: { suiteMs: suiteBudgetMs, contextSweepMs: contextBudgetMs },
    truncatedByTimeBudget: false,
  };

  let serverInfo = { serverPreexisting: null, serverStartedByHarness: false, child: null };
  let fatal = false;
  let reportPaths = null;

  try {
    serverInfo = await ensureServer({ client, log });
    results.environment.serverPreexisting = serverInfo.serverPreexisting;

    const probe = await collectEnvironment({
      client,
      serverPreexisting: serverInfo.serverPreexisting,
      log,
    });
    results.environment = probe.environment;
    results.models = probe.models;
    results.store = probe.store;
    results.checks.apiAvailable = probe.checks.apiAvailable;
    results.warnings.push(...probe.warnings);
    if (!probe.checks.apiAvailable) {
      throw new Error('Ollama HTTP API is not available');
    }

    const checkModel = models.includes('qwen:1.8b') ? 'qwen:1.8b' : models[0];
    await runChecks({ client, model: checkModel, results, log });

    for (const model of models) {
      if (Date.now() > deadline) {
        results.truncatedByTimeBudget = true;
        addWarning(results, 'suite truncated by time budget');
        break;
      }
      await runCoreModel({
        client,
        model,
        ramTotalBytes: results.environment.ramTotalBytes,
        results,
        log,
        modelMeta: modelMetaFor(results, model),
      });
      await observeProcessor(client, results);
    }

    const contextDeadline = Math.min(Date.now() + contextBudgetMs, deadline);
    if (options.skipContext) {
      addWarning(results, 'context sweep skipped by flag');
    } else {
      await runContextSweep({
        client,
        models,
        ramTotalBytes: results.environment.ramTotalBytes,
        results,
        deadline: contextDeadline,
        log,
        grid: options.contextGrid ?? SCRIPTS.contextGrid,
      });
    }
    if (options.skipPromptLength) {
      addWarning(results, 'prompt-length sweep skipped by flag');
    } else {
      await runPromptLengthSweep({
        client,
        models,
        ramTotalBytes: results.environment.ramTotalBytes,
        results,
        deadline: contextDeadline,
        log,
        targets: options.promptLengthTargets ?? null,
      });
    }
    if (options.skipModelSweep) {
      results.boundaries.modelSize.confidence = 'not-measured';
      results.boundaries.modelSize.note = 'model sweep skipped by flag';
      addWarning(results, 'model sweep skipped by flag');
    } else {
      await runModelSweep({
        client,
        models,
        ramTotalBytes: results.environment.ramTotalBytes,
        results,
        log,
        allowDownload: Boolean(options.allowDownload),
        deadline,
        includeExtra: !modelsExplicit,
      });
    }
    computeContextExtrapolation(results);

    if (!options.skipDrift) {
      await runDrift({
        client,
        ramTotalBytes: results.environment.ramTotalBytes,
        results,
        log,
        deadline,
      });
    }
  } catch (error) {
    fatal = true;
    const info = classifyError(error);
    pushError(results, 'suite', info);
    log(`fatal: ${info?.message ?? error}`);
    if (!results.environment.apiVersion) {
      try {
        const probe = await collectEnvironment({
          client,
          apiAvailable: false,
          serverPreexisting: serverInfo.serverPreexisting,
          log,
        });
        results.environment = { ...probe.environment, serverPreexisting: serverInfo.serverPreexisting };
        results.models = probe.models;
        results.store = probe.store;
        results.warnings.push(...probe.warnings);
      } catch {
        // keep defaults
      }
    }
  } finally {
    try {
      results.cleanup = await performCleanup({ client, serverInfo, models, log });
    } catch (error) {
      fatal = true;
      pushError(results, 'cleanup', classifyError(error));
      results.cleanup = {
        modelsUnloaded: false,
        serverStartedByHarness: Boolean(serverInfo.serverStartedByHarness),
        serverStopped: false,
        runnerProcessesAfter: null,
        portsChecked: {},
      };
    }
    results.durationMs = Date.now() - startedAt;
    results.timeBudget.startedAt = startedIso;
    results.timeBudget.finishedAt = isoNow();
    try {
      reportPaths = writeReports(results, { outDir });
      log(`reports written: ${reportPaths.jsonPath}, ${reportPaths.mdPath}`);
    } catch (error) {
      fatal = true;
      log(`report write failed: ${error.message}`);
      throw error;
    }
  }

  return { results, fatal, exitCode: fatal ? 1 : 0, reportPaths };
}
