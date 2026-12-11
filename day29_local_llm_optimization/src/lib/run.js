import path from 'node:path';

import { buildAggregate } from './aggregate.js';
import { HarnessError } from './errors.js';
import { appendJsonLine, ensureDir, writeJson, writeText } from './fsutil.js';
import { ChatGenerator } from './generator.js';
import { MemorySampler } from './memory.js';
import { runItem } from './pipeline.js';

/**
 * Fixed synthetic warm-up: it is not one of the control questions, has no
 * retrieval and produces a discarded 64-token answer. All configurations use
 * the same text, so model load time is measured under the same condition.
 */
export const WARMUP_PROMPT = [
  '<question>Warmup: перечисли ровно три слова: альфа, бетта, гамма.</question>',
  '',
  '<chunk id="0000000000000000" path="day29/warmup.txt" section="Warmup" lines="1-1">',
  'Day 29 harness warmup chunk. It is not part of the control dataset and is never scored.',
  '</chunk>',
].join('\n');

export const WARMUP_NUM_PREDICT = 64;

function isoNow() {
  return new Date().toISOString();
}

function configGenerator(config, matrix, client) {
  return new ChatGenerator({
    client,
    modelTag: config.model_tag,
    numCtx: config.num_ctx,
    numPredict: config.num_predict,
    fixed: {
      temperature: matrix.fixed.temperature,
      top_p: matrix.fixed.top_p,
      seed: matrix.fixed.seed,
      repeat_penalty: matrix.fixed.repeat_penalty,
      think: matrix.fixed.think,
      keep_alive: matrix.fixed.keep_alive,
    },
  });
}

/**
 * Environment/provenance probe. Safe to run before any model call: it never
 * pulls, warms or unloads a model.
 */
export async function probeEnvironment({ client, memoryOptions = {} } = {}) {
  const sampler = new MemorySampler(memoryOptions);
  const gpu = await sampler.probeGpuStatic();
  let ollama;
  try {
    const version = await client.version();
    ollama = { available: true, version, baseUrl: client.baseUrl };
  } catch (error) {
    ollama = {
      available: false,
      version: null,
      baseUrl: client.baseUrl,
      error: error?.kind ?? error?.code ?? 'unavailable',
    };
  }
  return {
    checkedAt: isoNow(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    ollama,
    gpu,
  };
}

/**
 * Run one configuration over the 10 control questions.
 *
 * Protocol per config: unload the previous model -> VRAM/RAM baseline ->
 * memory sampling -> warm-up -> 10 measured items -> final /api/ps sample ->
 * unload. All artifacts are privacy-safe; private answers go to a separate
 * JSONL file.
 */
export async function runConfig({
  config,
  dataset,
  prompt,
  matrix,
  evaluation,
  retrieval,
  client,
  scorer,
  verdicts = null,
  outDir,
  answersFile = null,
  log = () => {},
  signal = null,
  memoryOptions = {},
  resetPrivate = false,
}) {
  if (!scorer) throw new HarnessError('usage', 'runConfig: scorer обязателен');
  const generator = configGenerator(config, matrix, client);
  const model = await generator.describeModel(config.expected_manifest_sha256);
  if (!model.present) {
    throw new HarnessError(
      'model_missing',
      `Ollama не знает тег ${config.model_tag}; сначала \`ollama pull ${config.model_tag}\``,
      { configId: config.id, tag: config.model_tag },
    );
  }
  if (model.digestMatches === false) {
    log(`[run] ${config.id}: digest ${model.digest} != expected ${config.expected_manifest_sha256}`);
  }

  const fixed = matrix.fixed;
  let unloadBefore = null;
  if (fixed.unload_between_configs !== false) {
    // Only unload something that is actually loaded: a keep_alive=0 request
    // against an unloaded tag would first load the model just to drop it.
    const before = await generator.psEntry();
    unloadBefore = before ? await generator.unload() : { unloaded: null, stillLoaded: false, skipped: true };
  }

  const sampler = new MemorySampler(memoryOptions);
  const baseline = await sampler.captureBaseline();
  sampler.start();

  const runStartedAt = isoNow();
  const startedMs = Date.now();

  // Warm-up: load the model and measure load_duration; the answer is discarded.
  let warmup;
  try {
    const warmResult = await generator.generate({
      system: prompt.text,
      user: WARMUP_PROMPT,
      numPredict: WARMUP_NUM_PREDICT,
      signal,
    });
    warmup = {
      ok: true,
      promptChars: WARMUP_PROMPT.length,
      promptTokens: warmResult.promptTokens,
      completionTokens: warmResult.completionTokens,
      ttftMs: warmResult.ttftMs === null ? null : Math.round(warmResult.ttftMs),
      loadDurationMs: warmResult.loadDurationMs,
      totalDurationMs: warmResult.totalDurationMs,
      evalDurationMs: warmResult.evalDurationMs,
      doneReason: warmResult.doneReason,
      thinkingChars: warmResult.thinkingChars,
    };
  } catch (error) {
    await sampler.stop();
    throw new HarnessError(
      'warmup_failed',
      `warm-up ${config.id} не удался: ${error?.kind ?? error?.code ?? error?.message ?? 'error'}`,
      { configId: config.id, kind: error?.kind ?? null },
    );
  }

  const offloadSamples = [];
  const recordOffload = async (label) => {
    const entry = await generator.psEntry();
    offloadSamples.push({
      at: isoNow(),
      label,
      offloadPct: entry?.offloadPct ?? null,
      size: entry?.size ?? null,
      sizeVram: entry?.sizeVram ?? null,
    });
    return entry;
  };
  await recordOffload('after-warmup');

  const items = [];
  const privateRows = [];
  const topK = fixed.top_k ?? 5;
  const abstainThreshold = fixed.abstain_threshold ?? 0.4;
  const maxAttempts = fixed.max_attempts_per_item ?? (fixed.retry_max ?? 2) + 1;
  let aborted = false;

  for (const [index, question] of dataset.questions.entries()) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    log(`[run] ${config.id} ${question.id} (${index + 1}/${dataset.questions.length})`);
    // eslint-disable-next-line no-await-in-loop
    const { item, privateAnswer } = await runItem({
      config,
      question,
      itemIndex: index,
      prompt,
      scorer,
      retrieval,
      generator,
      abstainThreshold,
      maxAttempts,
      topK,
      signal,
      log,
    });
    items.push(item);
    privateRows.push({
      runId: runStartedAt,
      configId: config.id,
      questionId: question.id,
      question: privateAnswer.question,
      expectedStatus: privateAnswer.expectedStatus,
      status: privateAnswer.status,
      answer: privateAnswer.answer,
      clarification: privateAnswer.clarification,
      sources: privateAnswer.sources,
      quotes: privateAnswer.quotes,
    });
    if (answersFile) {
      // eslint-disable-next-line no-await-in-loop
      await appendJsonLine(answersFile, privateRows[privateRows.length - 1]);
    }
    // VmHWM after the item is more informative than the sampling average.
    // eslint-disable-next-line no-await-in-loop
    const runner = await sampler.probeRunnerRss();
    sampler.lastRunner = runner;
    // eslint-disable-next-line no-await-in-loop
    await recordOffload(`after-${question.id}`);
  }

  if (aborted) log(`[run] ${config.id}: остановлено сигналом после ${items.length} items`);

  const memory = await sampler.stop();
  const psFinal = await generator.psEntry();
  offloadSamples.push({
    at: isoNow(),
    label: 'final',
    offloadPct: psFinal?.offloadPct ?? null,
    size: psFinal?.size ?? null,
    sizeVram: psFinal?.sizeVram ?? null,
  });
  let unloadAfter = null;
  if (fixed.unload_between_configs !== false) {
    unloadAfter = await generator.unload();
  }

  const partial = items.length !== 10;
  const environment = await probeEnvironment({ client, memoryOptions });
  const raw = {
    schemaVersion: 1,
    id: 'day29-config-run-v1',
    runId: runStartedAt,
    config: {
      id: config.id,
      series: config.series,
      axis: config.axis,
      label: config.label,
      model_tag: config.model_tag,
      model_alias: config.model_alias ?? null,
      quantization: config.quantization,
      parameters_b: config.parameters_b,
      num_ctx: config.num_ctx,
      num_predict: config.num_predict,
      prompt_id: config.prompt_id,
      prompt_sha256: config.prompt_sha256,
      expected_manifest_sha256: config.expected_manifest_sha256,
      driftOf: config.driftOf ?? null,
    },
    model,
    environment,
    retrieval: retrieval.provenance ?? null,
    warmup,
    unload: { before: unloadBefore, after: unloadAfter },
    offload: { samples: offloadSamples, last: offloadSamples[offloadSamples.length - 1] ?? null },
    sampling: {
      protocol: 'nvidia-smi global 1 Hz, runner VmRSS 2 Hz, /proc/meminfo 1 Hz',
      baseline,
      summary: memory,
    },
    // Persisted so `aggregate` can recompute G4 from raw alone: a raw file
    // without memory evidence would silently degrade every config to
    // `vram_unavailable` after a re-aggregation.
    memory: { ...memory, oomDetected: false },
    items,
    partial,
    startedAt: runStartedAt,
    finishedAt: isoNow(),
    durationMs: Math.max(0, Date.now() - startedMs),
  };
  raw.aggregate = buildAggregate({
    raw,
    matrix,
    evaluation,
    verdicts,
  });
  if (outDir) {
    await ensureDir(outDir);
    await writeJson(path.join(outDir, `${config.id}.json`), raw);
  }
  return { raw, items, privateRows };
}

/** Run an ordered list of configs, writing one raw JSON per configuration. */
export async function runMatrix({
  configs,
  dataset,
  prompts,
  matrix,
  evaluation,
  retrieval,
  client,
  outDir,
  answersFile = null,
  log = () => {},
  signal = null,
  memoryOptions = {},
  resetPrivate = false,
  scorer,
}) {
  if (resetPrivate && answersFile) {
    await writeText(answersFile, '');
    log(`[run] private answers reset: ${answersFile}`);
  }
  const raws = [];
  const allItems = [];
  for (const config of configs) {
    const prompt = prompts.get(config.prompt_id);
    if (!prompt) throw new HarnessError('prompt_missing', `нет prompt ${config.prompt_id}`);
    log(`[run] конфигурация ${config.id}: ${config.label}`);
    // eslint-disable-next-line no-await-in-loop
    const result = await runConfig({
      config,
      dataset,
      prompt,
      matrix,
      evaluation,
      retrieval,
      client,
      outDir,
      answersFile,
      log,
      signal,
      memoryOptions,
      scorer,
    });
    raws.push(result.raw);
    allItems.push(...result.items);
    log(`[run] ${config.id} готов: ${result.items.length} items, `
      + `auto ${result.raw.aggregate.correctAuto}/10, errors ${result.raw.aggregate.errors}`);
    if (signal?.aborted) break;
  }
  return { raws, items: allItems };
}
