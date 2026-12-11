import { HarnessError } from './errors.js';
import { evaluateMemoryGate, GPU_OFFLOAD_MIN_PCT, RAM_GATE_PCT, VRAM_GATE_MIB } from './memory.js';
import { isTerminalError } from './pipeline.js';

export const MANUAL_VERDICTS = Object.freeze([
  'correct',
  'partial',
  'incorrect',
  'wrong_abstain',
]);

export function round2(value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

export function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (sorted.length - 1) * p;
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

export function mean(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return null;
  return finite.reduce((sum, value) => sum + value, 0) / finite.length;
}

/**
 * Wilson score interval for correct/10. Reported with the headline; it never
 * replaces the pre-registered lexicographic selection rule.
 */
export function wilsonInterval(successes, n, z = 1.96) {
  if (!Number.isInteger(successes) || !Number.isInteger(n) || n <= 0) return null;
  const p = successes / n;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return {
    n,
    successes,
    p: round2(p),
    low: Math.round(Math.max(0, center - margin) * 1000) / 1000,
    high: Math.round(Math.min(1, center + margin) * 1000) / 1000,
    z,
  };
}

function verdictKey(configId, questionId) {
  return `${configId}\u0000${questionId}`;
}

export function indexVerdicts(verdictsFile) {
  const map = new Map();
  if (!verdictsFile) return map;
  for (const entry of verdictsFile.verdicts ?? []) {
    if (!entry || typeof entry.configId !== 'string' || typeof entry.questionId !== 'string') {
      throw new HarnessError('verdicts_invalid', 'verdicts: запись без configId/questionId');
    }
    if (!MANUAL_VERDICTS.includes(entry.verdict)) {
      throw new HarnessError(
        'verdicts_invalid',
        `verdicts: недопустимый verdict ${String(entry.verdict)}`,
      );
    }
    const key = verdictKey(entry.configId, entry.questionId);
    if (map.has(key)) {
      throw new HarnessError(
        'verdicts_invalid',
        `verdicts: повторяющаяся запись ${entry.configId}/${entry.questionId}`,
      );
    }
    map.set(key, entry.verdict);
  }
  return map;
}

/** Core counts for one configuration, with no text fields. */
export function summarizeItems({ config, items, verdicts = new Map(), evaluation }) {
  const verdictLookup = verdicts instanceof Map ? verdicts : new Map();
  const statusCounts = { answered: 0, abstain: 0, error: 0 };
  const verdictCounts = { correct: 0, partial: 0, incorrect: 0, wrong_abstain: 0, unreviewed: 0 };
  const errorCodes = {};
  const retryCodeHistogram = {};
  let retries = 0;
  let itemsWithRetries = 0;
  let retryExhausted = 0;
  let errors = 0;
  let formatOk = 0;
  let contextTruncated = 0;
  let budgetExceeded = 0;
  let forcedAbstain = 0;
  let generatorFormatFailures = 0;
  let correctAuto = 0;
  let manualReviewed = 0;
  let correctManual = 0;

  for (const item of items) {
    statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
    if (item.formatOk) formatOk += 1;
    if (item.autoCorrect) correctAuto += 1;
    if (item.contextTruncated) contextTruncated += 1;
    if (item.budgetExceeded) budgetExceeded += 1;
    if (item.forcedAbstain) forcedAbstain += 1;
    if (item.generatorFormatFailures) generatorFormatFailures += 1;
    if (item.retryExhausted) retryExhausted += 1;
    retries += item.retryCount ?? 0;
    if ((item.retryCount ?? 0) > 0) itemsWithRetries += 1;
    for (const code of item.retryCodes ?? []) {
      retryCodeHistogram[code] = (retryCodeHistogram[code] ?? 0) + 1;
    }
    if (item.status === 'error' && isTerminalError(item.errorCode)) {
      errors += 1;
      const code = item.errorCode ?? 'internal';
      errorCodes[code] = (errorCodes[code] ?? 0) + 1;
    } else if (item.status === 'error') {
      const code = item.errorCode ?? 'internal';
      errorCodes[code] = (errorCodes[code] ?? 0) + 1;
    }
    const verdict = verdictLookup.get(verdictKey(config.id, item.questionId));
    if (verdict) {
      manualReviewed += 1;
      verdictCounts[verdict] = (verdictCounts[verdict] ?? 0) + 1;
      if (verdict === 'correct') correctManual += 1;
      item.manualVerdict = verdict;
    } else {
      verdictCounts.unreviewed += 1;
      item.manualVerdict = null;
    }
  }

  const manualComplete = manualReviewed === items.length && items.length > 0;
  const ttftValues = items
    .filter((item) => item.status !== 'error' && !item.forcedAbstain)
    .map((item) => item.ttftMs)
    .filter((value) => Number.isFinite(value));
  const genTpsValues = items
    .filter((item) => item.status !== 'error')
    .map((item) => item.genTpsNative)
    .filter((value) => Number.isFinite(value));
  const genTpsWallValues = items
    .filter((item) => item.status !== 'error')
    .map((item) => item.genTpsWall)
    .filter((value) => Number.isFinite(value));
  const promptEvalTpsValues = items
    .filter((item) => item.status !== 'error')
    .map((item) => item.promptEvalTps)
    .filter((value) => Number.isFinite(value));
  const latencyValues = items.map((item) => item.e2eLatencyMs).filter((value) => Number.isFinite(value));
  const llmLatencyValues = items
    .map((item) => item.llmLatencyMs)
    .filter((value) => Number.isFinite(value));
  const promptTokenValues = items
    .map((item) => item.promptTokens)
    .filter((value) => Number.isFinite(value));
  const completionTokenValues = items
    .map((item) => item.completionTokens)
    .filter((value) => Number.isFinite(value));
  const divergenceValues = items
    .map((item) => item.genTpsDivergencePct)
    .filter((value) => Number.isFinite(value));

  const aggregate = {
    configId: config.id,
    series: config.series ?? 'main',
    axis: config.axis ?? null,
    label: config.label,
    modelTag: config.model_tag,
    modelAlias: config.model_alias ?? config.model_tag,
    quantization: config.quantization,
    parametersB: config.parameters_b,
    numCtx: config.num_ctx,
    numPredict: config.num_predict,
    promptId: config.prompt_id,
    promptSha256: config.prompt_sha256,
    itemCount: items.length,
    expectedItems: 10,
    statusCounts,
    formatOk,
    correctAuto,
    abstain: statusCounts.abstain,
    wrongAbstain: statusCounts.abstain,
    forcedAbstain,
    generatorFormatFailures,
    retries,
    itemsWithRetries,
    retryExhausted,
    errors,
    errorCodes,
    retryCodeHistogram,
    contextTruncated,
    budgetExceeded,
    correctManual: manualComplete ? correctManual : null,
    correctManualInterval: manualComplete ? wilsonInterval(correctManual, items.length) : null,
    manualReviewed,
    manualComplete,
    verdictCounts,
    ttftMs: {
      n: ttftValues.length,
      p50: round2(percentile(ttftValues, 0.5)),
      p95: round2(percentile(ttftValues, 0.95)),
      mean: round2(mean(ttftValues)),
      min: ttftValues.length > 0 ? Math.min(...ttftValues) : null,
      max: ttftValues.length > 0 ? Math.max(...ttftValues) : null,
    },
    genTpsMean: round2(mean(genTpsValues)),
    genTpsP50: round2(percentile(genTpsValues, 0.5)),
    genTpsN: genTpsValues.length,
    genTpsWallMean: round2(mean(genTpsWallValues)),
    genTpsDivergenceMaxPct: divergenceValues.length > 0 ? Math.max(...divergenceValues) : null,
    promptEvalTpsMean: round2(mean(promptEvalTpsValues)),
    latencyMeanMs: round2(mean(latencyValues)),
    latencyP50Ms: round2(percentile(latencyValues, 0.5)),
    latencyP95Ms: round2(percentile(latencyValues, 0.95)),
    llmLatencyMeanMs: round2(mean(llmLatencyValues)),
    promptTokensMax: promptTokenValues.length > 0 ? Math.max(...promptTokenValues) : null,
    promptTokensMean: round2(mean(promptTokenValues)),
    completionTokensMean: round2(mean(completionTokenValues)),
    reasoningCharsTotal: items.reduce((sum, item) => sum + (item.thinkingChars ?? 0), 0),
    evaluationVersion: evaluation?.id ?? null,
  };
  aggregate.ttftP50Ms = aggregate.ttftMs.p50;
  aggregate.ttftP95Ms = aggregate.ttftMs.p95;
  aggregate.formatOkCount = formatOk;
  return aggregate;
}

function gate(status, detail, extra = {}) {
  return { status, detail, ...extra };
}

/**
 * G1..G6 for one configuration. G7 is global (drift check across C1/C1b) and is
 * attached by `aggregateMatrix`.
 */
export function evaluateGates({ aggregate, raw, evaluation, privacy }) {
  const gates = {};
  const attempted = aggregate.itemCount;
  const modelDigest = raw.model?.digest ?? null;
  const digestMatches = raw.model?.digestMatches ?? null;
  if (attempted === 10 && modelDigest !== null) {
    gates.G1 = gate(
      'pass',
      digestMatches === false
        ? '10/10 attempted; digest отличается от ожидаемого (зафиксировано в provenance)'
        : '10/10 attempted; tag и digest разрешены',
      { digest: modelDigest, digestMatches },
    );
  } else {
    gates.G1 = gate(
      'fail',
      `attempted=${attempted}/10, digest=${modelDigest === null ? 'нет' : 'есть'}`,
      { digest: modelDigest, digestMatches },
    );
  }

  gates.G2 = aggregate.contextTruncated === 0
    ? gate('pass', 'context_truncated=0')
    : gate('fail', `context_truncated=${aggregate.contextTruncated}/10`);

  gates.G3 = aggregate.errors === 0
    ? gate('pass', 'terminal errors=0')
    : gate('fail', `terminal errors=${aggregate.errors}/10 (${JSON.stringify(aggregate.errorCodes)})`);

  const memoryCheck = evaluateMemoryGate(raw.memory, {
    vramGateMiB: evaluation?.metrics?.vram?.gate_mib ?? VRAM_GATE_MIB,
    ramGatePct: evaluation?.metrics?.ram?.gate_pct ?? RAM_GATE_PCT,
  });
  const offload = aggregate.gpuOffloadPct;
  const memoryReasons = [...memoryCheck.reasons];
  if (offload === null) memoryReasons.push('gpu_offload_unavailable');
  else if (offload < GPU_OFFLOAD_MIN_PCT) memoryReasons.push(`gpu_offload=${offload}% < ${GPU_OFFLOAD_MIN_PCT}%`);
  gates.G4 = memoryReasons.length === 0
    ? gate('pass', `VRAM ${aggregate.vramPeakMib} MiB, RAM ${aggregate.systemRamPeakPct}%, GPU offload ${offload}%`)
    : gate('fail', memoryReasons.join('; '));

  gates.G5 = aggregate.formatOk >= 8
    ? gate('pass', `format_ok=${aggregate.formatOk}/10`)
    : gate('fail', `format_ok=${aggregate.formatOk}/10 < 8`);

  // G6 is a release-level privacy gate; `privacy` is computed by scanning the
  // committed report files, not by trusting this run.
  if (!privacy) {
    gates.G6 = gate('pending', 'privacy scan не выполнен');
  } else if (privacy.ok) {
    gates.G6 = gate('pass', 'в отчётах нет текста вопросов/ответов/цитат');
  } else {
    gates.G6 = gate('fail', `privacy: ${privacy.errors.join('; ')}`);
  }
  gates.G7 = gate('global', 'drift check C1/C1b вычисляется на уровне матрицы');

  const perConfigPass = ['G1', 'G2', 'G3', 'G4', 'G5'].every((id) => gates[id].status === 'pass');
  return { gates, gatesAllPass: perConfigPass };
}

function parsePercent(text) {
  const match = /(\d+(?:\.\d+)?)\s*%/.exec(String(text ?? ''));
  return match ? Number(match[1]) / 100 : null;
}

/** C1 vs C1b drift: same correct/10, gen tok/s within ±10 %, VRAM within ±5 %. */
export function computeDrift({ aggregates, matrix }) {
  const config = matrix.driftCheckConfig ?? {};
  const base = aggregates.find((entry) => entry.configId === (config.basedOn ?? 'C1')) ?? null;
  const repeat = aggregates.find((entry) => entry.configId === (config.id ?? 'C1b')) ?? null;
  if (!base || !repeat) {
    return {
      available: false,
      status: 'pending',
      detail: `нет пары ${config.basedOn ?? 'C1'}/${config.id ?? 'C1b'}`,
      baseId: config.basedOn ?? 'C1',
      repeatId: config.id ?? 'C1b',
    };
  }
  const genTolerance = parsePercent(config.tolerance?.gen_tps) ?? 0.1;
  const vramTolerance = parsePercent(config.tolerance?.vram_peak) ?? 0.05;
  const genRatio = base.genTpsMean && repeat.genTpsMean
    ? (repeat.genTpsMean - base.genTpsMean) / base.genTpsMean
    : null;
  const vramRatio = base.vramPeakMib && repeat.vramPeakMib
    ? (repeat.vramPeakMib - base.vramPeakMib) / base.vramPeakMib
    : null;
  const correctEqual = base.correctManual !== null && repeat.correctManual !== null
    ? base.correctManual === repeat.correctManual
    : null;
  const genOk = genRatio === null ? null : Math.abs(genRatio) <= genTolerance;
  const vramOk = vramRatio === null ? null : Math.abs(vramRatio) <= vramTolerance;
  const pending = correctEqual === null;
  const ok = correctEqual === true && genOk === true && vramOk !== false;
  return {
    available: true,
    status: pending ? 'pending' : (ok ? 'pass' : 'fail'),
    baseId: base.configId,
    repeatId: repeat.configId,
    correct: { base: base.correctManual, repeat: repeat.correctManual, equal: correctEqual },
    genTps: {
      base: base.genTpsMean,
      repeat: repeat.genTpsMean,
      deltaPct: genRatio === null ? null : round2(genRatio * 100),
      tolerancePct: round2(genTolerance * 100),
      ok: genOk,
    },
    vramPeakMib: {
      base: base.vramPeakMib,
      repeat: repeat.vramPeakMib,
      deltaPct: vramRatio === null ? null : round2(vramRatio * 100),
      tolerancePct: round2(vramTolerance * 100),
      ok: vramOk,
    },
    detail: pending
      ? 'ручная разметка C1/C1b не завершена'
      : (ok
        ? 'C1b воспроизводит C1: correct равен, tok/s и VRAM в допуске'
        : 'C1b не воспроизводит C1: матрицу нельзя считать сопоставимой'),
  };
}

function findAggregate(aggregates, id) {
  return aggregates.find((entry) => entry.configId === id) ?? null;
}

function metric(value, digits = 2) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

/**
 * Axis decisions from the frozen evaluation rules. Each decision reports the
 * numbers it used; `decision` is null when the rule cannot be applied because a
 * config is missing or the manual review is incomplete.
 */
export function computeAxisDecisions({ aggregates, matrix, drift }) {
  const get = (id) => findAggregate(aggregates, id);
  const c1 = get('C1');
  const c2 = get('C2');
  const c3 = get('C3');
  const c4 = get('C4');
  const c5 = get('C5');
  const c6 = get('C6');
  const gateOk = (agg) => Boolean(agg && agg.gates && agg.gates.G1.status === 'pass'
    && agg.gates.G2.status === 'pass'
    && agg.gates.G3.status === 'pass'
    && agg.gates.G4.status === 'pass'
    && agg.gates.G5.status === 'pass');
  const manual = (agg) => agg?.correctManual ?? null;
  const ready = [c1, c2, c3, c4, c5, c6].every((agg) => agg && manual(agg) !== null);

  const decisions = {};

  // 1. Quantization: Q8_0 vs Q4_K_M.
  if (!c1 || !c2 || manual(c1) === null || manual(c2) === null) {
    decisions.quantization = {
      axis: 'quantization',
      decision: null,
      rule: 'Q8_0 выбирается только если correct(C2) >= correct(C1)+1 и C2 проходит G4',
      reason: 'нет полной ручной разметки C1/C2',
    };
  } else {
    const gain = manual(c2) - manual(c1);
    const chooseQ8 = gain >= 1 && gateOk(c2);
    decisions.quantization = {
      axis: 'quantization',
      decision: chooseQ8 ? 'Q8_0' : 'Q4_K_M',
      rule: 'Q8_0 выбирается только если correct(C2) >= correct(C1)+1 и C2 проходит G4',
      qualityGainC2MinusC1: gain,
      correctC1: manual(c1),
      correctC2: manual(c2),
      vramDeltaMiB: c2.vramPeakMib !== null && c1.vramPeakMib !== null
        ? c2.vramPeakMib - c1.vramPeakMib
        : null,
      c2GatesPass: gateOk(c2),
      reason: chooseQ8
        ? `Q8_0 даёт +${gain} correct при прохождении G4 — точность важнее памяти`
        : (c2.gates?.G4?.status === 'fail'
          ? 'Q8_0 не проходит G4 (память/offload) — остаётся Q4_K_M'
          : `прирост качества ${gain >= 0 ? '+' : ''}${gain} < +1 — точность не оправдывает VRAM`),
    };
  }

  // 2. Smaller model: 2b Q4_K_M vs 4b Q4_K_M.
  if (!c1 || !c3 || manual(c1) === null || manual(c3) === null) {
    decisions.smallerModel = {
      axis: 'smaller_model',
      decision: null,
      rule: '2b выбирается только если correct(C3) >= correct(C1)-1 и VRAM(C3) <= 0.75*VRAM(C1)',
      reason: 'нет полной ручной разметки C1/C3',
    };
  } else {
    const loss = manual(c1) - manual(c3);
    const vramRatio = c1.vramPeakMib && c3.vramPeakMib ? c3.vramPeakMib / c1.vramPeakMib : null;
    const choose2b = loss <= 1 && vramRatio !== null && vramRatio <= 0.75 && gateOk(c3);
    decisions.smallerModel = {
      axis: 'smaller_model',
      decision: choose2b ? 'Q4_K_M_2b' : 'Q4_K_M_4b',
      rule: '2b выбирается только если correct(C3) >= correct(C1)-1 и VRAM(C3) <= 0.75*VRAM(C1)',
      correctC1: manual(c1),
      correctC3: manual(c3),
      lossC1MinusC3: loss,
      vramRatioC3toC1: metric(vramRatio, 3),
      vramC1Mib: c1.vramPeakMib,
      vramC3Mib: c3.vramPeakMib,
      c3GatesPass: gateOk(c3),
      note: loss >= 2
        ? 'меньшая модель теряет >=2 correct: на этой задаче она не замена 4b'
        : null,
      reason: choose2b
        ? `2b теряет не более 1 correct и занимает ${metric(vramRatio, 2)}× VRAM от 4b — выгодна`
        : (loss >= 2
          ? '2b теряет >=2 correct — не замена 4b'
          : `2b не даёт экономии VRAM <= 0.75× (${metric(vramRatio, 2)}×) или не проходит гейты`),
    };
  }

  // 3. Context 6144 vs 8192.
  if (!c1 || !c4 || manual(c1) === null || manual(c4) === null) {
    decisions.contextWindow = {
      axis: 'context',
      decision: null,
      rule: '6144 выбирается только если G2 пройден, correct(C4)>=correct(C1) и (VRAM<=VRAM(C1) или TTFT<=0.95*TTFT(C1))',
      reason: 'нет полной ручной разметки C1/C4',
    };
  } else {
    const g2 = c4.gates?.G2?.status === 'pass';
    const noLoss = manual(c4) >= manual(c1);
    const cheaperVram = c4.vramPeakMib !== null && c1.vramPeakMib !== null
      ? c4.vramPeakMib <= c1.vramPeakMib
      : false;
    const fasterTtft = c4.ttftP50Ms !== null && c1.ttftP50Ms !== null
      ? c4.ttftP50Ms <= 0.95 * c1.ttftP50Ms
      : false;
    const choose6144 = g2 && noLoss && (cheaperVram || fasterTtft);
    decisions.contextWindow = {
      axis: 'context',
      decision: choose6144 ? '6144' : '8192',
      rule: '6144 выбирается только если G2 пройден, correct(C4)>=correct(C1) и (VRAM<=VRAM(C1) или TTFT<=0.95*TTFT(C1))',
      correctC1: manual(c1),
      correctC4: manual(c4),
      contextTruncatedC4: c4.contextTruncated,
      vramC1Mib: c1.vramPeakMib,
      vramC4Mib: c4.vramPeakMib,
      ttftP50C1Ms: c1.ttftP50Ms,
      ttftP50C4Ms: c4.ttftP50Ms,
      fasterTtft,
      cheaperVram,
      reason: !g2
        ? 'C4 обрезает контекст (G2 fail) — 6144 небезопасен, остаётся 8192'
        : (choose6144
          ? '6144 не теряет correct и даёт выигрыш по VRAM или TTFT'
          : '6144 не даёт измеримого выигрыша по VRAM/TTFT при равном качестве — остаётся 8192'),
    };
  }

  // 4. Compact prompt vs strict-v1.
  if (!c1 || !c5 || manual(c1) === null || manual(c5) === null) {
    decisions.prompt = {
      axis: 'prompt',
      decision: null,
      rule: 'compact выбирается только если C5 проходит гейты, correct(C5)>=correct(C1) и (TTFT<=0.95*TTFT(C1) или tok/s>=1.05*tok/s(C1))',
      reason: 'нет полной ручной разметки C1/C5',
    };
  } else {
    const noLoss = manual(c5) >= manual(c1);
    const fasterTtft = c5.ttftP50Ms !== null && c1.ttftP50Ms !== null
      ? c5.ttftP50Ms <= 0.95 * c1.ttftP50Ms
      : false;
    const fasterGen = c5.genTpsMean !== null && c1.genTpsMean !== null
      ? c5.genTpsMean >= 1.05 * c1.genTpsMean
      : false;
    const chooseCompact = gateOk(c5) && noLoss && (fasterTtft || fasterGen);
    decisions.prompt = {
      axis: 'prompt',
      decision: chooseCompact ? 'strict-compact-v2' : 'strict-v1',
      rule: 'compact выбирается только если C5 проходит гейты, correct(C5)>=correct(C1) и (TTFT<=0.95*TTFT(C1) или tok/s>=1.05*tok/s(C1))',
      correctC1: manual(c1),
      correctC5: manual(c5),
      ttftP50C1Ms: c1.ttftP50Ms,
      ttftP50C5Ms: c5.ttftP50Ms,
      genTpsC1: c1.genTpsMean,
      genTpsC5: c5.genTpsMean,
      fasterTtft,
      fasterGen,
      reason: chooseCompact
        ? (manual(c5) > manual(c1)
          ? 'compact-промпт выигрывает и по качеству, и по скорости'
          : 'compact-промпт не хуже по качеству и быстрее — остаётся compact')
        : (noLoss
          ? 'измеримого эффекта compact-промпта нет — остаётся проверенный strict-v1'
          : 'compact-промпт теряет качество — остаётся strict-v1'),
    };
  }

  // 5. Memory trade-off: compress the larger model or take the smaller one.
  if (!c1 || !c3 || !c6 || manual(c1) === null || manual(c3) === null || manual(c6) === null) {
    decisions.memoryTradeoff = {
      axis: 'memory_tradeoff',
      decision: null,
      rule: 'сравнение C1 (4b Q4), C3 (2b Q4), C6 (2b Q8) по quality/VRAM',
      reason: 'нет полной ручной разметки C1/C3/C6',
    };
  } else {
    const vramRatioC1C3 = c1.vramPeakMib && c3.vramPeakMib ? c1.vramPeakMib / c3.vramPeakMib : null;
    const vramRatioC3C1 = c1.vramPeakMib && c3.vramPeakMib ? c3.vramPeakMib / c1.vramPeakMib : null;
    const compressBetter = manual(c1) >= manual(c3) + 2 && vramRatioC1C3 !== null && vramRatioC1C3 <= 2;
    const smallerBetter = manual(c3) >= manual(c1) - 1 && vramRatioC3C1 !== null && vramRatioC3C1 <= 0.75;
    const c6Dominates = manual(c6) >= manual(c1)
      && c6.vramPeakMib !== null && c1.vramPeakMib !== null
      && c6.vramPeakMib <= c1.vramPeakMib;
    let decision = 'numeric_tradeoff';
    let reason = 'явного доминирования нет — сравнение остаётся числовым';
    if (c6Dominates) {
      decision = 'smaller_high_precision_dominates';
      reason = '2b Q8_0 не хуже 4b Q4_K_M по correct и не дороже по VRAM';
    } else if (smallerBetter) {
      decision = 'smaller_model';
      reason = '2b Q4_K_M теряет <=1 correct и занимает <=0.75× VRAM — выгоднее меньшая модель';
    } else if (compressBetter) {
      decision = 'compress_larger';
      reason = '4b Q4_K_M даёт >=+2 correct и занимает не более 2× VRAM — выгоднее сжимать большую модель';
    }
    decisions.memoryTradeoff = {
      axis: 'memory_tradeoff',
      decision,
      rule: 'compare C1 (4b Q4), C3 (2b Q4), C6 (2b Q8) by quality and VRAM',
      correctC1: manual(c1),
      correctC3: manual(c3),
      correctC6: manual(c6),
      vramC1Mib: c1.vramPeakMib,
      vramC3Mib: c3.vramPeakMib,
      vramC6Mib: c6.vramPeakMib,
      vramRatioC1toC3: metric(vramRatioC1C3, 2),
      vramRatioC3toC1: metric(vramRatioC3C1, 2),
      reason,
    };
  }

  const missingManual = !ready;
  return { decisions, manualComplete: !missingManual, driftChecked: drift?.status === 'pass' };
}

/**
 * Pre-registered selection: lexicographic over gate-passing configs, plus the
 * explicit budget pick. Requires the manual review for every main config.
 */
export function selectConfiguration({ aggregates, matrix, evaluation, drift, privacy }) {
  const main = aggregates.filter((entry) => entry.series !== 'drift-check');
  // G6 is a release-level privacy gate and G7 a matrix-level drift gate: they
  // block the release, not an individual configuration. Config selection uses
  // the per-config quality/memory gates G1..G5.
  const gatePassing = main.filter((entry) => entry.qualityGatesPass === true);
  const manualComplete = main.length > 0 && main.every((entry) => entry.correctManual !== null);
  const g7 = drift?.status ?? 'pending';
  const g6Pending = main.some((entry) => entry.gates?.G6?.status !== 'pass');
  const excluded = main
    .filter((entry) => entry.qualityGatesPass !== true)
    .map((entry) => ({
      configId: entry.configId,
      reason: ['G1', 'G2', 'G3', 'G4', 'G5']
        .filter((id) => entry.gates?.[id]?.status === 'fail')
        .map((id) => `${id}: ${entry.gates[id].detail}`)
        .join('; ') || 'гейты не пройдены',
    }));

  const base = {
    schemaVersion: 1,
    status: 'pending_manual_review',
    mainConfigs: main.map((entry) => entry.configId),
    gatePassing: gatePassing.map((entry) => entry.configId),
    excluded,
    g7Status: g7,
    g6Pending,
    manualComplete,
    primary: null,
    budget: null,
    rationale: [],
    note: 'n=10; разница в 1 вопрос = 10 п.п.; Wilson CI приводится, но решение принимается по заранее зафиксированному правилу',
  };

  if (!manualComplete) {
    const reviewed = main.reduce((sum, entry) => sum + entry.manualReviewed, 0);
    const total = main.reduce((sum, entry) => sum + entry.itemCount, 0);
    base.rationale.push(
      `Ручная разметка не завершена: ${reviewed}/${total} items. `
        + 'Headline correct_manual/10 и выбор конфигурации появятся после слепой проверки.',
    );
    return base;
  }
  if (gatePassing.length === 0) {
    base.status = 'insufficient_configs';
    base.rationale.push('Ни одна конфигурация не проходит G1–G6: выбирать нечего, нужен rerun/фикс окружения.');
    return base;
  }

  const sorted = [...gatePassing].sort((left, right) => (
    (right.correctManual - left.correctManual)
    || (right.correctAuto - left.correctAuto)
    || ((left.vramPeakMib ?? Number.POSITIVE_INFINITY) - (right.vramPeakMib ?? Number.POSITIVE_INFINITY))
    || ((left.rssPeakMib ?? Number.POSITIVE_INFINITY) - (right.rssPeakMib ?? Number.POSITIVE_INFINITY))
    || ((left.ttftP50Ms ?? Number.POSITIVE_INFINITY) - (right.ttftP50Ms ?? Number.POSITIVE_INFINITY))
    || ((right.genTpsMean ?? 0) - (left.genTpsMean ?? 0))
    || ((left.modelSizeBytes ?? Number.POSITIVE_INFINITY) - (right.modelSizeBytes ?? Number.POSITIVE_INFINITY))
    || left.configId.localeCompare(right.configId)
  ));
  const winner = sorted[0];
  const budgetPool = gatePassing.filter(
    (entry) => entry.correctManual >= winner.correctManual - 1,
  );
  const budget = [...budgetPool].sort((left, right) => (
    ((left.vramPeakMib ?? Number.POSITIVE_INFINITY) - (right.vramPeakMib ?? Number.POSITIVE_INFINITY))
    || ((left.ttftP50Ms ?? Number.POSITIVE_INFINITY) - (right.ttftP50Ms ?? Number.POSITIVE_INFINITY))
    || ((right.genTpsMean ?? 0) - (left.genTpsMean ?? 0))
    || left.configId.localeCompare(right.configId)
  ))[0] ?? null;

  const axisDecisions = computeAxisDecisions({ aggregates, matrix, drift });
  base.status = (g7 === 'pass' || g7 === 'pending') && !g6Pending ? 'decided' : 'blocked_by_gates';
  base.provisional = base.status !== 'decided';
  base.primary = {
    configId: winner.configId,
    label: winner.label,
    correctManual: winner.correctManual,
    correctAuto: winner.correctAuto,
    vramPeakMib: winner.vramPeakMib,
    rssPeakMib: winner.rssPeakMib,
    ttftP50Ms: winner.ttftP50Ms,
    genTpsMean: winner.genTpsMean,
    interval: winner.correctManualInterval,
    rule: 'lexicographic: correct_manual → correct_auto → VRAM → RSS → TTFT p50 → gen tok/s → model bytes → id',
  };
  base.budget = budget
    ? {
      configId: budget.configId,
      label: budget.label,
      correctManual: budget.correctManual,
      vramPeakMib: budget.vramPeakMib,
      ttftP50Ms: budget.ttftP50Ms,
      genTpsMean: budget.genTpsMean,
      rule: `correct_manual >= max-1 (${winner.correctManual - 1}) → min VRAM → min TTFT p50 → max tok/s`,
    }
    : null;
  base.axisDecisions = axisDecisions.decisions;
  base.axisManualComplete = axisDecisions.manualComplete;
  base.rationale.push(
    `Лучшая по правилу: ${winner.configId} (${winner.label}) — `
      + `correct_manual ${winner.correctManual}/10 ${formatInterval(winner.correctManualInterval)}, `
      + `correct_auto ${winner.correctAuto}/10, VRAM ${formatNumber(winner.vramPeakMib)} MiB, `
      + `TTFT p50 ${formatNumber(winner.ttftP50Ms)} мс, ${formatNumber(winner.genTpsMean)} tok/s.`,
  );
  if (budget && budget.configId !== winner.configId) {
    base.rationale.push(
      `Бюджетный выбор: ${budget.configId} — в пределах 1 correct от лидера, `
        + `VRAM ${formatNumber(budget.vramPeakMib)} MiB, TTFT p50 ${formatNumber(budget.ttftP50Ms)} мс.`,
    );
  }
  for (const [axis, decision] of Object.entries(axisDecisions.decisions)) {
    if (decision.decision !== null) {
      base.rationale.push(`${axis}: ${decision.decision} — ${decision.reason}`);
    }
  }
  if (excluded.length > 0) {
    base.rationale.push(
      `Исключены из выбора: ${excluded.map((entry) => `${entry.configId} (${entry.reason})`).join('; ')}.`,
    );
  }
  if (g7 !== 'pass') {
    base.rationale.push(
      g7 === 'pending'
        ? 'Drift check C1b ожидает ручной разметки; сопоставимость будет подтверждена после неё.'
        : 'Drift check C1b не пройден: результаты нельзя считать сопоставимыми, нужен rerun матрицы.',
    );
  }
  if (g6Pending) {
    base.rationale.push('G6 (privacy) ещё не подтверждён: релиз блокируется до чистого privacy check.');
  }
  return base;
}

function formatInterval(interval) {
  if (!interval) return '(CI n/a)';
  return `[95% CI ${interval.low}–${interval.high}]`;
}

function formatNumber(value) {
  return Number.isFinite(value) ? String(value) : 'n/a';
}

/**
 * Attach memory/model/offload metrics and compute gates + summary for one raw
 * config run.
 */
export function buildAggregate({ raw, matrix, evaluation, verdicts = new Map(), privacy = null }) {
  const verdictLookup = verdicts instanceof Map ? verdicts : new Map();
  if (!raw?.config?.id) throw new HarnessError('run_invalid', 'raw run без config.id');
  if (!Array.isArray(raw.items)) throw new HarnessError('run_invalid', 'raw run без items');
  const aggregate = summarizeItems({
    config: raw.config,
    items: raw.items,
    verdicts: verdictLookup,
    evaluation,
  });
  const memory = raw.memory ?? {};
  aggregate.gpuName = memory.gpu?.name ?? null;
  aggregate.gpuTotalMib = memory.gpu?.totalMiB ?? null;
  aggregate.gpuDriver = memory.gpu?.driver ?? null;
  aggregate.vramPeakMib = memory.gpu?.peakMiB ?? null;
  aggregate.vramPeakUsedMib = memory.gpu?.peakUsedMiB ?? null;
  aggregate.vramBaselineMib = memory.gpu?.baselineUsedMiB ?? null;
  aggregate.vramTotalMib = memory.gpu?.totalMiB ?? null;
  aggregate.rssPeakMib = memory.rss?.peakMiB ?? null;
  aggregate.rssHwmMib = memory.rss?.hwmMiB ?? null;
  aggregate.systemRamPeakPct = memory.system?.peakPct ?? null;
  aggregate.systemRamPeakGib = memory.system?.peakGiB ?? null;
  aggregate.systemRamTotalGib = memory.system?.totalGiB ?? null;
  aggregate.swapDeltaBytes = memory.system?.swapDeltaBytes ?? null;
  aggregate.oomDetected = memory.oomDetected === true;
  aggregate.memorySamples = memory.samples ?? 0;
  aggregate.memoryAvailable = {
    vram: memory.gpu?.available === true,
    rss: memory.rss?.available === true,
    system: memory.system?.available === true,
  };
  const offloadSamples = (raw.offload?.samples ?? [])
    .map((entry) => entry?.offloadPct)
    .filter((value) => Number.isFinite(value));
  aggregate.gpuOffloadPct = offloadSamples.length > 0 ? Math.min(...offloadSamples) : null;
  aggregate.gpuOffloadLastPct = raw.offload?.last?.offloadPct ?? null;
  aggregate.partialCpuOffload = aggregate.gpuOffloadPct !== null
    && aggregate.gpuOffloadPct < GPU_OFFLOAD_MIN_PCT;
  aggregate.modelDigest = raw.model?.digest ?? null;
  aggregate.modelDigestExpected = raw.model?.expectedDigest ?? null;
  aggregate.modelDigestMatches = raw.model?.digestMatches ?? null;
  aggregate.modelSizeBytes = raw.model?.sizeBytes ?? null;
  aggregate.templateSha256 = raw.model?.templateSha256 ?? null;
  aggregate.parametersSha256 = raw.model?.parametersSha256 ?? null;
  aggregate.parametersNormalizedSha256 = raw.model?.parametersNormalizedSha256 ?? null;
  aggregate.nativeContextLength = raw.model?.nativeContextLength ?? null;
  aggregate.warmup = raw.warmup ?? null;
  aggregate.partial = raw.partial === true;
  const gates = evaluateGates({ aggregate, raw, evaluation, privacy });
  aggregate.gates = gates.gates;
  aggregate.qualityGatesPass = gates.gatesAllPass && aggregate.partial === false;
  aggregate.gatesAllPass = aggregate.qualityGatesPass
    && aggregate.gates.G6.status === 'pass';
  aggregate.decision = null;
  return aggregate;
}

/**
 * Build the privacy-safe matrix result from per-config raw runs. Includes the
 * drift check, the global gates and the selection (when verdicts are present).
 */
export function aggregateMatrix({
  raws,
  matrix,
  evaluation,
  verdictsFile = null,
  privacy = null,
  matrixSha256 = null,
  evaluationSha256 = null,
  retrievalProvenance = null,
}) {
  const verdicts = indexVerdicts(verdictsFile);
  const byId = new Map();
  for (const raw of raws) {
    if (byId.has(raw.config.id)) {
      throw new HarnessError('run_invalid', `повторяющийся raw run для ${raw.config.id}`);
    }
    byId.set(raw.config.id, raw);
  }
  const order = Array.isArray(matrix.fixed?.order) ? matrix.fixed.order : [];
  const orderedIds = [...order.filter((id) => byId.has(id)), ...byId.keys()].filter(
    (id, index, list) => list.indexOf(id) === index,
  );
  const aggregates = orderedIds.map((id) => buildAggregate({
    raw: byId.get(id),
    matrix,
    evaluation,
    verdicts,
    privacy,
  }));
  const drift = computeDrift({ aggregates, matrix });
  const privacyResult = privacy ?? { ok: false, errors: ['privacy scan не выполнен'] };
  for (const aggregate of aggregates) {
    if (!aggregate.gates.G6) continue;
    aggregate.gates.G6 = privacyResult.ok
      ? { status: 'pass', detail: 'в отчётах нет текста вопросов/ответов/цитат' }
      : { status: 'fail', detail: `privacy: ${privacyResult.errors.join('; ')}` };
    aggregate.qualityGatesPass = ['G1', 'G2', 'G3', 'G4', 'G5']
      .every((id) => aggregate.gates[id].status === 'pass') && aggregate.partial === false;
    aggregate.gatesAllPass = aggregate.qualityGatesPass
      && aggregate.gates.G6.status === 'pass';
  }
  const matrixGates = {
    G7: drift.status === 'pass'
      ? { status: 'pass', detail: drift.detail }
      : (drift.status === 'pending'
        ? { status: 'pending', detail: drift.detail }
        : { status: 'fail', detail: drift.detail }),
    G6: privacyResult.ok
      ? { status: 'pass', detail: 'committed reports text-free' }
      : { status: 'fail', detail: privacyResult.errors.join('; ') },
  };
  const selection = selectConfiguration({
    aggregates,
    matrix,
    evaluation,
    drift: { ...drift, status: matrixGates.G7.status === 'pass' ? 'pass' : matrixGates.G7.status },
    privacy: privacyResult,
  });
  // Surface the winning decision in the per-config rows for the table.
  if (selection.primary) {
    for (const aggregate of aggregates) {
      if (aggregate.configId === selection.primary.configId) aggregate.decision = 'primary';
      else if (selection.budget && aggregate.configId === selection.budget.configId) {
        aggregate.decision = aggregate.decision === 'primary' ? 'primary+budget' : 'budget';
      } else if (aggregate.qualityGatesPass !== true) aggregate.decision = 'excluded';
      else aggregate.decision = 'candidate';
    }
  } else {
    for (const aggregate of aggregates) {
      aggregate.decision = aggregate.qualityGatesPass ? 'candidate' : 'excluded';
    }
  }
  const modelLayers = new Map();
  let templateDataMissing = false;
  for (const aggregate of aggregates) {
    if (!aggregate.templateSha256 || !aggregate.parametersSha256) templateDataMissing = true;
    // Normalized params hash ignores the per-tag line order of the same layer;
    // without it identical settings would look like three different templates.
    const paramsKey = aggregate.parametersNormalizedSha256 ?? aggregate.parametersSha256;
    const key = `${aggregate.templateSha256 ?? 'n/a'}\u0000${paramsKey ?? 'n/a'}`;
    modelLayers.set(key, (modelLayers.get(key) ?? 0) + 1);
  }
  const environment = raws[0]?.environment ?? null;
  const matrixResult = {
    schemaVersion: 1,
    id: 'day29-matrix-results-v1',
    generatedAt: new Date().toISOString(),
    provenance: {
      matrixSha256,
      evaluationSha256,
      datasetSha256: matrix.dataset?.sha256 ?? null,
      chunksSha256: matrix.corpusIndex?.chunksSha256 ?? null,
      corpusIndex: matrix.corpusIndex ?? null,
      prompts: Object.fromEntries(
        Object.entries(matrix.prompts ?? {}).map(([id, prompt]) => [id, prompt.sha256]),
      ),
      order: orderedIds,
      missingConfigs: order.filter((id) => !byId.has(id)),
      retrieval: retrievalProvenance,
      environment,
      modelPackagingCheck: templateDataMissing && modelLayers.size <= 1
        ? {
          ok: null,
          uniqueTemplateParamLayers: modelLayers.size,
          note: 'template/parameters layer не получен через /api/show — confound не проверен',
        }
        : (modelLayers.size <= 1
          ? {
            ok: true,
            uniqueTemplateParamLayers: modelLayers.size,
            note: 'template layer и параметры (без учёта порядка строк) совпадают у всех тегов',
          }
          : {
            ok: false,
            uniqueTemplateParamLayers: modelLayers.size,
            note: 'шаблон/параметры Ollama различаются между тегами — возможен confound',
          }),
      modelPackaging: {
        templateSha256: aggregates[0]?.templateSha256 ?? null,
        parametersSha256: aggregates[0]?.parametersSha256 ?? null,
        parametersNormalizedSha256: aggregates[0]?.parametersNormalizedSha256 ?? null,
      },
    },
    configs: aggregates,
    driftCheck: drift,
    gates: matrixGates,
    selection,
    privacy: {
      ok: privacyResult.ok,
      checkedFiles: privacyResult.checkedFiles ?? [],
      errors: privacyResult.errors ?? [],
      privateArtifacts: privacyResult.privateArtifacts ?? null,
    },
  };
  return matrixResult;
}
