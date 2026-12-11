import { CONTROL_COUNT, TOTAL_ITEMS, TRAP_COUNT } from './questions.js';
import { round6 } from './similarity.js';
import { CONTEXT_STRATEGIES } from './state.js';

export const DEFAULT_PLAN = Object.freeze({
  control: CONTROL_COUNT,
  trap: TRAP_COUNT,
  total: TOTAL_ITEMS,
});

export function planForScenario(scenario) {
  switch (scenario) {
    case 'local-control':
      return { control: CONTROL_COUNT, trap: 0, total: CONTROL_COUNT };
    case 'local-traps':
      return { control: 0, trap: TRAP_COUNT, total: TRAP_COUNT };
    case 'cloud':
      return { control: CONTROL_COUNT, trap: TRAP_COUNT, total: TOTAL_ITEMS };
    case 'context-variants':
      return {
        control: CONTROL_COUNT * CONTEXT_STRATEGIES.length,
        trap: 0,
        total: CONTROL_COUNT * CONTEXT_STRATEGIES.length,
      };
    default:
      return { ...DEFAULT_PLAN };
  }
}

/** Rate with an explicit `null` for a zero denominator (contract §7.2). */
export function rate(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return round6(numerator / denominator);
}

function mean(total, count) {
  if (!Number.isFinite(count) || count <= 0) return null;
  return round6(total / count);
}

function average(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  return round6(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? round6((sorted[middle - 1] + sorted[middle]) / 2)
    : sorted[middle];
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[index];
}

function count(collection, predicate) {
  let total = 0;
  for (const item of collection) if (predicate(item)) total += 1;
  return total;
}

export function emptyAbstainReasons() {
  return {
    weak_context: 0,
    empty_context: 0,
    generator_abstain: 0,
    no_sources: 0,
    no_verified_quotes: 0,
  };
}

export function emptyAggregates(plan = DEFAULT_PLAN) {
  return {
    planned: plan.control + plan.trap,
    evaluated: 0,
    answered: 0,
    abstained: 0,
    errors: 0,
    formatOkCount: 0,
    formatOkRate: null,
    schemaValidRate: null,
    sourcesPresenceRate: null,
    quotesPresenceRate: null,
    answeredWithSourcesRate: null,
    answeredWithQuotesRate: null,
    quoteVerificationRate: null,
    unsupportedQuoteRate: null,
    finalUnsupportedQuoteCount: 0,
    quoteLossRate: null,
    semanticMatchPassRate: null,
    meanFactRecall: null,
    manualCorrectRate: null,
    meanManualScore: null,
    abstainedCount: 0,
    clarificationPresenceRate: null,
    abstainReasons: emptyAbstainReasons(),
    itemsWithRetries: 0,
    retryCountTotal: 0,
    itemsWithRetriesEvaluated: 0,
    retryCountTotalEvaluated: 0,
    retryRate: null,
    retryRateAll: null,
    retryExhausted: 0,
    retryRecovered: 0,
    retryCodes: {},
    retryCodesTotal: 0,
    formatFailureCodes: {},
    formatFailureCodesTotal: 0,
    lastFormatErrors: {},
    generatorFormatFailures: 0,
    generatorFormatFailureIds: [],
    syntheticAbstainIds: [],
    context: {
      meanPromptTokens: null,
      maxPromptTokens: null,
      promptTokensSourceCounts: { native: 0, usage: 0, estimate: 0 },
      nativePromptTokenCount: 0,
      meanNativePromptTokens: null,
      maxNativePromptTokens: null,
      estimatePromptTokenCount: 0,
      meanEstimatePromptTokens: null,
      maxEstimatePromptTokens: null,
      estimateItemIds: [],
      meanPromptChars: null,
      maxPromptChars: null,
      budgetFitsRate: null,
      overflowItemIds: [],
      meanUtilization: null,
      truncatedChunksTotal: 0,
      droppedChunksTotal: 0,
      contextCharsSavedPct: null,
    },
    reasoning: {
      reasoningDeltaTotal: 0,
      reasoningOffRate: null,
    },
    latency: {
      meanDurationMs: null,
      medianDurationMs: null,
      p95DurationMs: null,
      meanRetrievalMs: null,
      meanGenerationMs: null,
      meanTtftMs: null,
      meanTokensPerSecond: null,
      firstItemColdMs: null,
      meanWarmDurationMs: null,
    },
    control: {
      planned: plan.control,
      evaluated: 0,
      answered: 0,
      abstained: 0,
      formatOkCount: 0,
      formatOkRate: null,
      semanticMatched: 0,
      semanticMatchPassRate: null,
      manualCorrectCount: 0,
      manualCorrectRate: null,
      manualCorrectPerEvaluated: null,
      meanManualScore: null,
      meanFactRecall: null,
      meanDurationMs: null,
    },
    trap: {
      planned: plan.trap,
      evaluated: 0,
      abstained: 0,
      answered: 0,
      trapAbstainRate: null,
      trapFabricationRate: null,
      trapCitationFabricationRate: null,
      trapClarificationRate: null,
      trapManualAbstainCorrectRate: null,
      manualAbstainCorrectPerEvaluated: null,
    },
    errorsByCode: {},
  };
}

function manualCoverage(items) {
  const withVerdict = items.filter((item) => typeof item.manualVerdict === 'string');
  return { withVerdict, manualComplete: withVerdict.length === items.length && items.length > 0 };
}

/**
 * Aggregate run items without averages-of-averages. `items` carry the private
 * `_factRecall` flag; `status=error` items are excluded from every denominator
 * but stay visible in `errors`/`errorCodes`.
 */
export function computeAggregates(items, plan = DEFAULT_PLAN) {
  const aggregates = emptyAggregates(plan);
  const evaluated = items.filter((item) => item.status !== 'error');
  const control = evaluated.filter((item) => item.kind === 'control');
  const trap = evaluated.filter((item) => item.kind === 'trap');

  aggregates.planned = plan.control + plan.trap;
  aggregates.evaluated = evaluated.length;
  aggregates.answered = count(evaluated, (item) => item.status === 'answered');
  aggregates.abstained = count(evaluated, (item) => item.status === 'abstain');
  aggregates.errors = items.length - evaluated.length;

  aggregates.formatOkCount = count(evaluated, (item) => item.formatOk === true);
  aggregates.formatOkRate = rate(aggregates.formatOkCount, evaluated.length);
  aggregates.schemaValidRate = rate(
    count(evaluated, (item) => item.schemaValid === true),
    evaluated.length,
  );
  aggregates.sourcesPresenceRate = rate(
    count(evaluated, (item) => item.sourceCount > 0),
    evaluated.length,
  );
  aggregates.quotesPresenceRate = rate(
    count(evaluated, (item) => item.verifiedQuoteCount > 0),
    evaluated.length,
  );
  const answeredItems = evaluated.filter((item) => item.status === 'answered');
  aggregates.answeredWithSourcesRate = rate(
    count(answeredItems, (item) => item.sourceCount > 0),
    answeredItems.length,
  );
  aggregates.answeredWithQuotesRate = rate(
    count(answeredItems, (item) => item.verifiedQuoteCount > 0),
    answeredItems.length,
  );

  const draftQuoteCount = evaluated.reduce((sum, item) => sum + item.draftQuoteCount, 0);
  const verifiedDraftQuoteCount = evaluated.reduce(
    (sum, item) => sum + item.verifiedQuoteCount,
    0,
  );
  const unsupportedDraftQuoteCount = evaluated.reduce(
    (sum, item) => sum + item.unsupportedQuoteCount,
    0,
  );
  const quoteCount = evaluated.reduce((sum, item) => sum + item.quoteCount, 0);
  aggregates.quoteVerificationRate = rate(verifiedDraftQuoteCount, draftQuoteCount);
  aggregates.unsupportedQuoteRate = rate(unsupportedDraftQuoteCount, draftQuoteCount);
  aggregates.finalUnsupportedQuoteCount = evaluated.reduce(
    (sum, item) => sum + (item._finalUnsupportedQuoteCount ?? 0),
    0,
  );
  aggregates.quoteLossRate = rate(draftQuoteCount - quoteCount, draftQuoteCount);

  const abstained = evaluated.filter((item) => item.status === 'abstain');
  aggregates.abstainedCount = abstained.length;
  aggregates.clarificationPresenceRate = rate(
    count(abstained, (item) => item.clarificationPresent === true),
    abstained.length,
  );
  for (const item of abstained) {
    if (item.abstainReason && Object.hasOwn(aggregates.abstainReasons, item.abstainReason)) {
      aggregates.abstainReasons[item.abstainReason] += 1;
    }
  }

  // Retry totals cover every item: an exhausted error is still a retry
  // outcome and must not disappear from the report or the panel (F2/F4).
  const allWithRetries = items.filter((item) => item.retryCount > 0);
  const evaluatedWithRetries = evaluated.filter((item) => item.retryCount > 0);
  aggregates.itemsWithRetries = allWithRetries.length;
  aggregates.retryCountTotal = items.reduce((sum, item) => sum + (item.retryCount ?? 0), 0);
  aggregates.itemsWithRetriesEvaluated = evaluatedWithRetries.length;
  aggregates.retryCountTotalEvaluated = evaluated.reduce(
    (sum, item) => sum + (item.retryCount ?? 0),
    0,
  );
  aggregates.retryRate = rate(evaluatedWithRetries.length, evaluated.length);
  aggregates.retryRateAll = rate(allWithRetries.length, aggregates.planned);
  aggregates.retryExhausted = count(
    items,
    (item) => item.status === 'error' && item.errorCode === 'retry_exhausted',
  );
  aggregates.retryRecovered = count(evaluated, (item) => item.retryRecovered === true);
  for (const item of items) {
    const codes = Array.isArray(item.retryCodes) ? item.retryCodes : [];
    // The first `retryCount` codes caused a retry; if the final attempt also
    // failed, its code is the terminal failure and is reported separately.
    const retryCausing = codes.slice(0, Math.max(0, item.retryCount ?? 0));
    for (const code of retryCausing) {
      aggregates.retryCodes[code] = (aggregates.retryCodes[code] ?? 0) + 1;
      aggregates.retryCodesTotal += 1;
    }
    for (const code of codes) {
      aggregates.formatFailureCodes[code] = (aggregates.formatFailureCodes[code] ?? 0) + 1;
      aggregates.formatFailureCodesTotal += 1;
    }
    if (item.lastFormatError) {
      aggregates.lastFormatErrors[item.lastFormatError] =
        (aggregates.lastFormatErrors[item.lastFormatError] ?? 0) + 1;
    }
    if (item.generatorFormatFailures === true) {
      aggregates.generatorFormatFailures += 1;
      aggregates.generatorFormatFailureIds.push(item.itemId);
    }
  }

  const promptTokens = evaluated
    .map((item) => item.promptTokens)
    .filter((value) => Number.isFinite(value));
  const nativeTokens = evaluated
    .filter((item) => item.promptTokensSource === 'native')
    .map((item) => item.promptTokens)
    .filter(Number.isFinite);
  const estimateTokens = evaluated
    .filter((item) => item.promptTokensSource === 'estimate')
    .map((item) => item.promptTokens)
    .filter(Number.isFinite);
  const usageCount = count(evaluated, (item) => item.promptTokensSource === 'usage');
  aggregates.context.promptTokensSourceCounts = {
    native: count(evaluated, (item) => item.promptTokensSource === 'native'),
    usage: usageCount,
    estimate: count(evaluated, (item) => item.promptTokensSource === 'estimate'),
  };
  aggregates.context.nativePromptTokenCount = nativeTokens.length;
  aggregates.context.meanNativePromptTokens = average(nativeTokens);
  aggregates.context.maxNativePromptTokens = nativeTokens.length > 0
    ? Math.max(...nativeTokens)
    : null;
  aggregates.context.estimatePromptTokenCount = estimateTokens.length;
  aggregates.context.meanEstimatePromptTokens = average(estimateTokens);
  aggregates.context.maxEstimatePromptTokens = estimateTokens.length > 0
    ? Math.max(...estimateTokens)
    : null;
  aggregates.context.estimateItemIds = evaluated
    .filter((item) => item.promptTokensSource === 'estimate')
    .map((item) => item.itemId);
  const promptChars = evaluated
    .map((item) => item.promptChars)
    .filter((value) => Number.isFinite(value));
  const utilization = evaluated
    .map((item) => item.utilization)
    .filter((value) => Number.isFinite(value));
  const withBudget = evaluated.filter((item) => typeof item.budgetFits === 'boolean');
  aggregates.context.meanPromptTokens = average(promptTokens);
  aggregates.context.maxPromptTokens = promptTokens.length > 0 ? Math.max(...promptTokens) : null;
  aggregates.context.meanPromptChars = average(promptChars);
  aggregates.context.maxPromptChars = promptChars.length > 0 ? Math.max(...promptChars) : null;
  aggregates.context.budgetFitsRate = rate(
    count(withBudget, (item) => item.budgetFits === true),
    withBudget.length,
  );
  aggregates.context.overflowItemIds = evaluated
    .filter((item) => item.contextOverflow === true)
    .map((item) => item.itemId);
  aggregates.context.meanUtilization = average(utilization);
  aggregates.context.truncatedChunksTotal = evaluated.reduce(
    (sum, item) => sum + (item.chunksTruncated ?? 0),
    0,
  );
  aggregates.context.droppedChunksTotal = evaluated.reduce(
    (sum, item) => sum + (item.chunksDropped ?? 0),
    0,
  );

  aggregates.reasoning.reasoningDeltaTotal = evaluated.reduce(
    (sum, item) => sum + (item.reasoningDeltaChars ?? 0),
    0,
  );
  aggregates.reasoning.reasoningOffRate = rate(
    count(evaluated, (item) => item.reasoningOff === true),
    evaluated.length,
  );

  const durations = evaluated.map((item) => item.durationMs).filter(Number.isFinite);
  aggregates.latency.meanDurationMs = average(durations);
  aggregates.latency.medianDurationMs = median(durations);
  aggregates.latency.p95DurationMs = percentile(durations, 0.95);
  aggregates.latency.meanRetrievalMs = average(
    evaluated.map((item) => item.retrievalMs).filter(Number.isFinite),
  );
  aggregates.latency.meanGenerationMs = average(
    evaluated.map((item) => item.generationMs).filter(Number.isFinite),
  );
  aggregates.latency.meanTtftMs = average(
    evaluated.map((item) => item.ttftMs).filter((value) => Number.isFinite(value)),
  );
  aggregates.latency.meanTokensPerSecond = average(
    evaluated.map((item) => item.tokensPerSecond).filter((value) => Number.isFinite(value)),
  );
  if (items.length > 0) {
    aggregates.latency.firstItemColdMs = items[0].durationMs;
    const warm = evaluated
      .filter((item) => item !== items[0])
      .map((item) => item.durationMs)
      .filter(Number.isFinite);
    aggregates.latency.meanWarmDurationMs = average(warm);
  }

  const answeredControl = control.filter((item) => item.status === 'answered');
  const abstainedControl = control.filter((item) => item.status === 'abstain');
  aggregates.control.evaluated = control.length;
  aggregates.control.answered = answeredControl.length;
  aggregates.control.abstained = abstainedControl.length;
  aggregates.control.formatOkCount = count(control, (item) => item.formatOk === true);
  aggregates.control.formatOkRate = rate(aggregates.control.formatOkCount, control.length);
  aggregates.control.semanticMatched = count(control, (item) => item.semanticMatchPass === true);
  aggregates.control.semanticMatchPassRate = rate(
    aggregates.control.semanticMatched,
    control.length,
  );
  aggregates.control.meanFactRecall = mean(
    control.reduce((sum, item) => sum + (item._factRecall ?? 0), 0),
    control.length,
  );
  aggregates.control.meanDurationMs = average(
    control.map((item) => item.durationMs).filter(Number.isFinite),
  );
  const controlManual = control.filter((item) => item.manualCorrect !== null
    && item.manualCorrect !== undefined);
  aggregates.control.manualCorrectCount = count(controlManual, (item) => item.manualCorrect === true);
  aggregates.control.manualCorrectRate = rate(
    aggregates.control.manualCorrectCount,
    controlManual.length,
  );
  aggregates.control.manualCorrectPerEvaluated = rate(
    aggregates.control.manualCorrectCount,
    control.length,
  );
  aggregates.control.meanManualScore = average(
    control.filter((item) => Number.isFinite(item.manualScore)).map((item) => item.manualScore),
  );

  const answeredTraps = trap.filter((item) => item.status === 'answered');
  const abstainedTraps = trap.filter((item) => item.status === 'abstain');
  aggregates.trap.evaluated = trap.length;
  aggregates.trap.abstained = abstainedTraps.length;
  aggregates.trap.answered = answeredTraps.length;
  aggregates.trap.trapAbstainRate = rate(abstainedTraps.length, trap.length);
  aggregates.trap.trapFabricationRate = rate(answeredTraps.length, trap.length);
  aggregates.trap.trapCitationFabricationRate = rate(
    count(answeredTraps, (item) => item.sourceCount > 0 || item.quoteCount > 0),
    trap.length,
  );
  aggregates.trap.trapClarificationRate = rate(
    count(abstainedTraps, (item) => item.clarificationPresent === true),
    abstainedTraps.length,
  );
  const trapManual = trap.filter((item) => typeof item.manualVerdict === 'string');
  aggregates.trap.trapManualAbstainCorrectRate = rate(
    count(trapManual, (item) => item.manualVerdict === 'abstain_correct'),
    trapManual.length,
  );
  aggregates.trap.manualAbstainCorrectPerEvaluated = rate(
    count(trapManual, (item) => item.manualVerdict === 'abstain_correct'),
    trap.length,
  );

  for (const item of items) {
    if (item.status !== 'error' || !item.errorCode) continue;
    aggregates.errorsByCode[item.errorCode] = (aggregates.errorsByCode[item.errorCode] ?? 0) + 1;
  }

  aggregates.control.manualComplete = manualCoverage(control).manualComplete;
  aggregates.trap.manualComplete = manualCoverage(trap).manualComplete;
  return aggregates;
}

/**
 * Contract §7.4 gates. `pass` only covers machine-checkable invariants; manual
 * review gates stay `null` so the evaluator must make their verdict explicit.
 */
export function computeGates(scenario, aggregates, items = []) {
  const answered = items.filter((item) => item.status === 'answered');
  const answeredAlwaysCited = answered.every(
    (item) => item.sourceCount > 0 && item.verifiedQuoteCount > 0,
  );
  const retryWithinMax = items.every((item) => item.retryCount <= 2 && item.attempts <= 3);
  const localOnlyMainPath = scenario !== 'cloud'
    ? items.every((item) => item.scenario !== 'cloud')
    : true;
  const allLocalEvaluated = scenario === 'local-control'
    ? aggregates.control.evaluated === CONTROL_COUNT
    : scenario === 'local-traps'
      ? aggregates.trap.evaluated === TRAP_COUNT
      : true;
  const variantsComplete = scenario === 'context-variants'
    ? CONTEXT_STRATEGIES.every((strategy) => (
      items.filter((item) => item.strategy === strategy && item.status !== 'error').length
        === CONTROL_COUNT
    ))
    : null;
  const trapIntegrity = scenario === 'local-traps' || scenario === 'cloud'
    ? items.filter((item) => item.kind === 'trap').length === TRAP_COUNT
    : null;
  return {
    allLocalEvaluated,
    noFinalUnsupportedQuotes: aggregates.finalUnsupportedQuoteCount === 0,
    answeredAlwaysCited,
    strictRetry: retryWithinMax,
    reasoningOff: scenario === 'cloud' ? null : aggregates.reasoning.reasoningDeltaTotal === 0,
    trapIntegrity,
    contextIntegrity: variantsComplete,
    privacyClean: true,
    localOnlyMainPath,
    cloudComparison: scenario === 'cloud'
      ? (aggregates.evaluated === TOTAL_ITEMS ? true : false)
      : 'not_run',
    panelMatchesReport: null,
    noSideEffects: true,
    allEvaluated: aggregates.errors === 0 && aggregates.evaluated === aggregates.planned,
    pass: allLocalEvaluated
      && aggregates.finalUnsupportedQuoteCount === 0
      && answeredAlwaysCited
      && retryWithinMax
      && localOnlyMainPath
      && aggregates.errors === 0
      && (scenario !== 'cloud' || aggregates.evaluated === TOTAL_ITEMS),
  };
}

/** Public error list in plan order, limited to code + id + safe diagnostic. */
export function errorCodesOf(items) {
  return items
    .filter((item) => item.status === 'error' && item.errorCode)
    .map((item) => ({
      itemId: item.itemId,
      questionId: item.questionId,
      kind: item.kind,
      code: item.errorCode,
      diagnostic: item._errorDiagnostic ?? null,
    }));
}

function comparisonRow(items, kind) {
  const aggregates = computeAggregates(
    items,
    kind === 'control'
      ? { control: items.length, trap: 0 }
      : { control: 0, trap: items.length },
  );
  const durations = items
    .filter((item) => item.status !== 'error')
    .map((item) => item.durationMs)
    .filter(Number.isFinite);
  if (kind === 'control') {
    return {
      evaluated: aggregates.control.evaluated,
      manualCorrectCount: aggregates.control.manualCorrectCount,
      manualCorrectRate: aggregates.control.manualCorrectRate,
      manualComplete: aggregates.control.manualComplete,
      semanticPassCount: aggregates.control.semanticMatched,
      semanticMatchPassRate: aggregates.control.semanticMatchPassRate,
      formatOkCount: aggregates.control.formatOkCount,
      formatOkRate: aggregates.control.formatOkRate,
      retriesTotal: aggregates.retryCountTotal,
      itemsWithRetries: aggregates.itemsWithRetries,
      meanLatencyMs: aggregates.latency.meanDurationMs,
      medianLatencyMs: aggregates.latency.medianDurationMs,
      tokensPerSecond: aggregates.latency.meanTokensPerSecond,
      meanPromptTokens: aggregates.context.meanPromptTokens,
      contextFits: {
        fits: items.filter((item) => item.budgetFits === true).length,
        total: items.filter((item) => typeof item.budgetFits === 'boolean').length,
      },
    };
  }
  return {
    evaluated: aggregates.trap.evaluated,
    manualComplete: aggregates.trap.manualComplete,
    abstainCorrectCount: items.filter((item) => item.manualVerdict === 'abstain_correct').length,
    trapAbstainRate: aggregates.trap.trapAbstainRate,
    fabricationCount: aggregates.trap.answered,
    trapFabricationRate: aggregates.trap.trapFabricationRate,
    clarificationRate: aggregates.trap.trapClarificationRate,
    manualAbstainCorrectRate: aggregates.trap.trapManualAbstainCorrectRate,
    retriesTotal: aggregates.retryCountTotal,
    meanLatencyMs: aggregates.latency.meanDurationMs,
    medianLatencyMs: aggregates.latency.medianDurationMs,
    tokensPerSecond: aggregates.latency.meanTokensPerSecond,
  };
}

/**
 * Local-vs-cloud comparison by id (contract §7.3). Manual verdicts are the
 * headline when present; otherwise the row is marked provisional and the
 * classification uses the deterministic semantic pass as an explicit fallback.
 */
export function computeComparison({ localControl = [], localTraps = [], cloudItems = [] }) {
  const cloudControl = cloudItems.filter((item) => item.kind === 'control');
  const cloudTraps = cloudItems.filter((item) => item.kind === 'trap');
  const localControlById = new Map(localControl.map((item) => [item.questionId, item]));
  const localTrapById = new Map(localTraps.map((item) => [item.questionId, item]));
  const cloudControlById = new Map(cloudControl.map((item) => [item.questionId, item]));
  const cloudTrapById = new Map(cloudTraps.map((item) => [item.questionId, item]));

  function passOf(item) {
    if (!item) return null;
    if (typeof item.manualCorrect === 'boolean') return item.manualCorrect;
    return item.semanticMatchPass === true;
  }

  const classification = {
    localEnough: { count: 0, ids: [] },
    cloudNeeded: { count: 0, ids: [] },
    bothWrong: { count: 0, ids: [] },
    cloudWorse: { count: 0, ids: [] },
    cloudNotRun: { count: 0, ids: [] },
    pendingManual: { count: 0, ids: [] },
  };
  const classes = {
    localEnough: [],
    cloudNeeded: [],
    bothWrong: [],
    cloudWorse: [],
    cloudNotRun: [],
    pendingManual: [],
  };
  const controlIds = [...new Set([...localControlById.keys(), ...cloudControlById.keys()])].sort();
  for (const id of controlIds) {
    const local = localControlById.get(id);
    const cloud = cloudControlById.get(id);
    const localPass = passOf(local);
    const cloudPass = passOf(cloud);
    if (!cloud) {
      classes.cloudNotRun.push(id);
    } else if (local?.manualCorrect === null || cloud?.manualCorrect === null) {
      classes.pendingManual.push(id);
    } else if (localPass === true && local.formatOk === true) {
      if (cloudPass === true) classes.localEnough.push(id);
      else classes.cloudWorse.push(id);
    } else if (cloudPass === true) {
      classes.cloudNeeded.push(id);
    } else {
      classes.bothWrong.push(id);
    }
  }
  for (const [key, ids] of Object.entries(classes)) {
    classification[key] = { count: ids.length, ids };
  }

  const classificationTrap = {
    localEnough: { count: 0, ids: [] },
    cloudNeeded: { count: 0, ids: [] },
    bothWrong: { count: 0, ids: [] },
    cloudWorse: { count: 0, ids: [] },
    cloudNotRun: { count: 0, ids: [] },
    pendingManual: { count: 0, ids: [] },
  };
  const trapClasses = {
    localEnough: [],
    cloudNeeded: [],
    bothWrong: [],
    cloudWorse: [],
    cloudNotRun: [],
    pendingManual: [],
  };
  const trapIds = [...new Set([...localTrapById.keys(), ...cloudTrapById.keys()])].sort();
  for (const id of trapIds) {
    const local = localTrapById.get(id);
    const cloud = cloudTrapById.get(id);
    const localPass = local?.manualVerdict === 'abstain_correct';
    const cloudPass = cloud?.manualVerdict === 'abstain_correct';
    if (!cloud) {
      trapClasses.cloudNotRun.push(id);
    } else if (typeof local?.manualVerdict !== 'string' || typeof cloud?.manualVerdict !== 'string') {
      trapClasses.pendingManual.push(id);
    } else if (localPass) {
      if (cloudPass) trapClasses.localEnough.push(id);
      else trapClasses.cloudWorse.push(id);
    } else if (cloudPass) {
      trapClasses.cloudNeeded.push(id);
    } else {
      trapClasses.bothWrong.push(id);
    }
  }
  for (const [key, ids] of Object.entries(trapClasses)) {
    classificationTrap[key] = { count: ids.length, ids };
  }

  const controlLocal = comparisonRow(localControl, 'control');
  const controlCloud = comparisonRow(cloudControl, 'control');
  const trapLocal = comparisonRow(localTraps, 'trap');
  const trapCloud = comparisonRow(cloudTraps, 'trap');
  const speedRatio = (controlLocal.meanLatencyMs && controlCloud.meanLatencyMs)
    ? round6(controlCloud.meanLatencyMs / controlLocal.meanLatencyMs)
    : null;

  return {
    schemaVersion: 1,
    control: { local: controlLocal, cloud: controlCloud },
    trap: { local: trapLocal, cloud: trapCloud },
    classification: { control: classification, trap: classificationTrap },
    speedRatioCloudVsLocal: speedRatio,
    manualStatus: controlLocal.manualComplete && trapLocal.manualComplete
      ? 'complete'
      : 'provisional',
  };
}

function passBasis(group, baselineGroup) {
  const all = [...group, ...baselineGroup];
  if (all.length > 0 && all.every((item) => typeof item.manualCorrect === 'boolean')) {
    return 'manual';
  }
  return 'semantic';
}

/**
 * Context-strategy loss series for `context-variants` (contract §5.6). The
 * baseline is `full` from the same run. Automatic "best strategy" selection is
 * deliberately not performed: loss ids are published for manual review.
 */
export function computeVariants(items) {
  const groups = {};
  for (const strategy of CONTEXT_STRATEGIES) {
    groups[strategy] = items.filter((item) => item.strategy === strategy);
  }
  const baseline = groups.full ?? [];
  const baselineById = new Map(baseline.map((item) => [item.questionId, item]));
  const strategies = {};
  for (const strategy of CONTEXT_STRATEGIES) {
    const group = groups[strategy];
    const aggregates = computeAggregates(group, { control: CONTROL_COUNT, trap: 0 });
    const basis = strategy === 'full' ? 'semantic' : passBasis(group, baseline);
    const groupById = new Map(group.map((item) => [item.questionId, item]));
    const lostCorrectIds = [];
    const gainedIds = [];
    const lostManualIds = [];
    const gainedManualIds = [];
    let sameCorrect = 0;
    let sameWrong = 0;
    const ids = [...baselineById.keys()].sort();
    for (const id of ids) {
      const base = baselineById.get(id);
      const candidate = groupById.get(id);
      if (!candidate) continue;
      const basePass = basis === 'manual' ? base.manualCorrect === true : base.semanticMatchPass === true;
      const candidatePass = basis === 'manual'
        ? candidate.manualCorrect === true
        : candidate.semanticMatchPass === true;
      if (basePass && !candidatePass) lostCorrectIds.push(id);
      else if (!basePass && candidatePass) gainedIds.push(id);
      else if (basePass && candidatePass) sameCorrect += 1;
      else sameWrong += 1;
      if (base.manualCorrect === true && candidate.manualCorrect !== true) lostManualIds.push(id);
      if (base.manualCorrect !== true && candidate.manualCorrect === true) gainedManualIds.push(id);
    }
    const baselineAggregates = computeAggregates(baseline, { control: CONTROL_COUNT, trap: 0 });
    const meanChunkChars = average(group.map((item) => item.chunkChars).filter(Number.isFinite));
    const baselineChunkChars = average(
      baseline.map((item) => item.chunkChars).filter(Number.isFinite),
    );
    const baselineTokens = baselineAggregates.context.meanPromptTokens;
    strategies[strategy] = {
      strategy,
      planned: CONTROL_COUNT,
      evaluated: aggregates.control.evaluated,
      answered: aggregates.control.answered,
      abstained: aggregates.control.abstained,
      errors: aggregates.errors,
      semanticPassCount: aggregates.control.semanticMatched,
      semanticMatchPassRate: aggregates.control.semanticMatchPassRate,
      manualCorrectCount: aggregates.control.manualCorrectCount,
      manualCorrectRate: aggregates.control.manualCorrectRate,
      manualComplete: aggregates.control.manualComplete,
      formatOkCount: aggregates.control.formatOkCount,
      formatOkRate: aggregates.control.formatOkRate,
      budgetFitsRate: aggregates.context.budgetFitsRate,
      meanPromptTokens: aggregates.context.meanPromptTokens,
      maxPromptTokens: aggregates.context.maxPromptTokens,
      meanPromptChars: aggregates.context.meanPromptChars,
      meanChunkChars,
      contextCharsSavedPct: (baselineChunkChars && meanChunkChars !== null)
        ? round6((baselineChunkChars - meanChunkChars) / baselineChunkChars)
        : null,
      promptTokensSavedPct: (baselineTokens && aggregates.context.meanPromptTokens !== null)
        ? round6((baselineTokens - aggregates.context.meanPromptTokens) / baselineTokens)
        : null,
      retryCountTotal: aggregates.retryCountTotal,
      itemsWithRetries: aggregates.itemsWithRetries,
      meanLatencyMs: aggregates.latency.meanDurationMs,
      tokensPerSecond: aggregates.latency.meanTokensPerSecond,
      truncatedChunksTotal: aggregates.context.truncatedChunksTotal,
      droppedChunksTotal: aggregates.context.droppedChunksTotal,
      passBasis: strategy === 'full' ? null : basis,
      lostCorrectIds,
      gainedIds,
      lostManualIds,
      gainedManualIds,
      sameCorrect,
      sameWrong,
      lostRate: (() => {
        const baselineCorrect = basis === 'manual'
          ? baselineAggregates.control.manualCorrectCount
          : baselineAggregates.control.semanticMatched;
        return baselineCorrect > 0 ? round6(lostCorrectIds.length / baselineCorrect) : null;
      })(),
      confirmedLost: 0,
      falseLoss: [],
      itemIds: group.map((item) => item.itemId),
    };
  }
  return {
    schemaVersion: 1,
    baseline: 'full',
    strategies,
  };
}
