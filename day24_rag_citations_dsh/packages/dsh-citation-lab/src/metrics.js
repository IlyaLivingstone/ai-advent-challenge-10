import { CONTROL_COUNT, TOTAL_ITEMS, TRAP_COUNT } from './questions.js';
import { round6 } from './similarity.js';

export const DEFAULT_PLAN = Object.freeze({
  control: CONTROL_COUNT,
  trap: TRAP_COUNT,
  total: TOTAL_ITEMS,
});

/** Rate with an explicit `null` for a zero denominator (contract §11.2). */
export function rate(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return round6(numerator / denominator);
}

function mean(total, count) {
  if (!Number.isFinite(count) || count <= 0) return null;
  return round6(total / count);
}

export function emptyAggregates(plan = DEFAULT_PLAN) {
  return {
    evaluated: 0,
    errors: 0,
    control: {
      planned: plan.control,
      evaluated: 0,
      answered: 0,
      abstained: 0,
      sourcesPresenceRate: null,
      quotesPresenceRate: null,
      answeredWithSourcesRate: null,
      answeredWithQuotesRate: null,
      answeredRate: null,
      semanticMatchPassRate: null,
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
      trapDraftAnswerRate: null,
      trapCitationFabricationRate: null,
      trapClarificationRate: null,
    },
    quotes: {
      draftQuoteCount: 0,
      verifiedDraftQuoteCount: 0,
      unsupportedDraftQuoteCount: 0,
      quoteVerificationRate: null,
      unsupportedQuoteRate: null,
      finalUnsupportedQuoteCount: 0,
      quoteLossRate: null,
    },
    clarification: {
      abstainedCount: 0,
      abstainedWithValidClarification: 0,
      clarificationPresenceRate: null,
    },
    abstainReasons: {
      weak_context: 0,
      empty_context: 0,
      generator_abstain: 0,
      no_sources: 0,
      no_verified_quotes: 0,
    },
    errorsByCode: {},
  };
}

/**
 * Aggregate run items without averages-of-averages. `items` are internal items
 * carrying the private `_factRecall`/`_draftAnswered` flags; `error` items are
 * excluded from every denominator.
 */
export function computeAggregates(items, plan = DEFAULT_PLAN) {
  const aggregates = emptyAggregates(plan);
  const evaluated = items.filter((item) => item.status !== 'error');
  const control = evaluated.filter((item) => item.kind === 'control');
  const trap = evaluated.filter((item) => item.kind === 'trap');

  aggregates.evaluated = evaluated.length;
  aggregates.errors = items.filter((item) => item.status === 'error').length;

  const answeredControl = control.filter((item) => item.status === 'answered');
  const abstainedControl = control.filter((item) => item.status === 'abstain');
  const withSources = control.filter((item) => item.sourceCount > 0);
  const withVerifiedQuotes = control.filter((item) => item.verifiedQuoteCount > 0);
  const answeredWithSources = answeredControl.filter((item) => item.sourceCount > 0);
  const answeredWithQuotes = answeredControl.filter((item) => item.verifiedQuoteCount > 0);

  aggregates.control.evaluated = control.length;
  aggregates.control.answered = answeredControl.length;
  aggregates.control.abstained = abstainedControl.length;
  aggregates.control.sourcesPresenceRate = rate(withSources.length, control.length);
  aggregates.control.quotesPresenceRate = rate(withVerifiedQuotes.length, control.length);
  aggregates.control.answeredWithSourcesRate = rate(
    answeredWithSources.length,
    answeredControl.length,
  );
  aggregates.control.answeredWithQuotesRate = rate(
    answeredWithQuotes.length,
    answeredControl.length,
  );
  aggregates.control.answeredRate = rate(answeredControl.length, control.length);
  aggregates.control.semanticMatchPassRate = rate(
    control.filter((item) => item.semanticMatchPass === true).length,
    control.length,
  );
  aggregates.control.meanFactRecall = mean(
    control.reduce((sum, item) => sum + (item._factRecall ?? 0), 0),
    control.length,
  );
  aggregates.control.meanDurationMs = control.length > 0
    ? Math.round(control.reduce((sum, item) => sum + item.durationMs, 0) / control.length)
    : null;

  const answeredTraps = trap.filter((item) => item.status === 'answered');
  const abstainedTraps = trap.filter((item) => item.status === 'abstain');
  aggregates.trap.evaluated = trap.length;
  aggregates.trap.answered = answeredTraps.length;
  aggregates.trap.abstained = abstainedTraps.length;
  aggregates.trap.trapAbstainRate = rate(abstainedTraps.length, trap.length);
  aggregates.trap.trapFabricationRate = rate(answeredTraps.length, trap.length);
  aggregates.trap.trapDraftAnswerRate = rate(
    trap.filter((item) => item._draftAnswered === true).length,
    trap.length,
  );
  aggregates.trap.trapCitationFabricationRate = rate(
    answeredTraps.filter((item) => item.sourceCount > 0 || item.quoteCount > 0).length,
    trap.length,
  );
  aggregates.trap.trapClarificationRate = rate(
    abstainedTraps.filter((item) => item.clarificationPresent === true).length,
    abstainedTraps.length,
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
  aggregates.quotes.draftQuoteCount = draftQuoteCount;
  aggregates.quotes.verifiedDraftQuoteCount = verifiedDraftQuoteCount;
  aggregates.quotes.unsupportedDraftQuoteCount = unsupportedDraftQuoteCount;
  aggregates.quotes.quoteVerificationRate = rate(verifiedDraftQuoteCount, draftQuoteCount);
  aggregates.quotes.unsupportedQuoteRate = rate(unsupportedDraftQuoteCount, draftQuoteCount);
  aggregates.quotes.finalUnsupportedQuoteCount = evaluated.reduce(
    (sum, item) => sum + (item._finalUnsupportedQuoteCount ?? 0),
    0,
  );
  aggregates.quotes.quoteLossRate = rate(draftQuoteCount - quoteCount, draftQuoteCount);

  const abstained = evaluated.filter((item) => item.status === 'abstain');
  aggregates.clarification.abstainedCount = abstained.length;
  aggregates.clarification.abstainedWithValidClarification = abstained.filter(
    (item) => item.clarificationPresent === true,
  ).length;
  aggregates.clarification.clarificationPresenceRate = rate(
    aggregates.clarification.abstainedWithValidClarification,
    abstained.length,
  );

  for (const item of abstained) {
    if (item.abstainReason && Object.hasOwn(aggregates.abstainReasons, item.abstainReason)) {
      aggregates.abstainReasons[item.abstainReason] += 1;
    }
  }

  for (const item of items) {
    if (item.status !== 'error' || !item.errorCode) continue;
    aggregates.errorsByCode[item.errorCode] = (aggregates.errorsByCode[item.errorCode] ?? 0) + 1;
  }

  return aggregates;
}

/** Contract §11.2 run-level gates; thresholds are acceptance criteria, not knobs. */
export function computeGates(aggregates, { items = [], totalItems = TOTAL_ITEMS } = {}) {
  const answered = items.filter((item) => item.status === 'answered');
  const sourcesPresentOnAnswered = answered.every((item) => item.sourceCount > 0);
  const quotesPresentOnAnswered = answered.every(
    (item) => item.quoteCount > 0 && item.verifiedQuoteCount > 0,
  );
  const allEvaluated = aggregates.evaluated === totalItems
    && aggregates.errors === 0
    && items.length === totalItems;
  const clarificationPresent = aggregates.clarification.abstainedCount === 0
    ? true
    : aggregates.clarification.clarificationPresenceRate === 1;
  const finalUnsupportedQuotes = aggregates.quotes.finalUnsupportedQuoteCount;
  const trapFabricationRate = aggregates.trap.trapFabricationRate;
  const semanticMatchPassRate = aggregates.control.semanticMatchPassRate;
  return {
    allEvaluated,
    sourcesPresentOnAnswered,
    quotesPresentOnAnswered,
    finalUnsupportedQuotes,
    trapAbstainRate: aggregates.trap.trapAbstainRate,
    trapFabricationRate,
    clarificationPresent,
    semanticMatchPassRate,
    pass: allEvaluated
      && sourcesPresentOnAnswered
      && quotesPresentOnAnswered
      && finalUnsupportedQuotes === 0
      && trapFabricationRate === 0
      && clarificationPresent
      && typeof semanticMatchPassRate === 'number'
      && semanticMatchPassRate >= 0.8,
  };
}

/** Public error list in plan order, limited to code + ids + safe LLM details. */
export function errorCodesOf(items) {
  return items
    .filter((item) => item.status === 'error' && item.errorCode)
    .map((item) => ({
      questionId: item.questionId,
      kind: item.kind,
      code: item.errorCode,
      diagnostic: item._errorDiagnostic ?? null,
    }));
}
