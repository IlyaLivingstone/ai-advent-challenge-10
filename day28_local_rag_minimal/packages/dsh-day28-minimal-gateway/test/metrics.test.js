import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeAggregates,
  computeComparison,
  computeGates,
  computeVariants,
  planForScenario,
  rate,
} from '../src/rag/metrics.js';

function item(overrides = {}) {
  const id = overrides.questionId ?? 'q01';
  return {
    itemId: overrides.strategy ? `${overrides.strategy}:${id}` : id,
    questionId: id,
    kind: 'control',
    scenario: 'local-control',
    strategy: 'full',
    status: 'answered',
    expectedStatus: 'answered',
    abstainReason: null,
    sourceCount: 1,
    draftQuoteCount: 1,
    verifiedQuoteCount: 1,
    quoteCount: 1,
    unsupportedQuoteCount: 0,
    quoteVerification: 'ok',
    schemaValid: true,
    formatOk: true,
    clarificationPresent: false,
    attempts: 1,
    retryCount: 0,
    retryCodes: [],
    retryRecovered: false,
    promptChars: 3000,
    chunkChars: 2000,
    chunksRequested: 5,
    chunksUsed: 5,
    chunksDropped: 0,
    chunksTruncated: 0,
    estimatedPromptTokens: 1000,
    promptTokens: 1000,
    promptTokensSource: 'native',
    completionTokens: 120,
    finishKind: 'stop',
    doneReason: 'stop',
    numCtx: 8192,
    promptBudget: 6144,
    budgetFits: true,
    utilization: 0.16276,
    headroomTokens: 5144,
    nativeContextWindow: 262144,
    runtimeFits: true,
    contextOverflow: false,
    reasoningDeltaChars: 0,
    reasoningOff: true,
    retrievalMs: 5,
    generationMs: 1000,
    durationMs: 1100,
    ttftMs: 100,
    tokensPerSecond: 120,
    loadDurationMs: 10,
    semanticMatch: 1,
    semanticMatchPass: true,
    manualVerdict: null,
    manualCorrect: null,
    manualScore: null,
    errorCode: null,
    lastFormatError: null,
    generatorFormatFailures: false,
    _factRecall: 1,
    _errorDiagnostic: null,
    _finalUnsupportedQuoteCount: 0,
    ...overrides,
  };
}

test('metrics: rate is null for a zero denominator and rounds to 6', () => {
  assert.equal(rate(0, 0), null);
  assert.equal(rate(1, 0), null);
  assert.equal(rate(1, 3), 0.333333);
});

test('metrics: denominators exclude errors and rates are computed per evaluated', () => {
  const items = [
    item({ questionId: 'q01' }),
    item({ questionId: 'q02', status: 'abstain', sourceCount: 0, quoteCount: 0, verifiedQuoteCount: 0, formatOk: true, abstainReason: 'weak_context', clarificationPresent: true, semanticMatch: 0, semanticMatchPass: false, _factRecall: 0 }),
    item({ questionId: 'q03', status: 'error', errorCode: 'retry_exhausted', errorCodeNormalized: null, formatOk: false, schemaValid: false, _factRecall: 0 }),
  ];
  const aggregates = computeAggregates(items, { control: 3, trap: 0 });
  assert.equal(aggregates.planned, 3);
  assert.equal(aggregates.evaluated, 2);
  assert.equal(aggregates.errors, 1);
  assert.equal(aggregates.answered, 1);
  assert.equal(aggregates.abstained, 1);
  assert.equal(aggregates.formatOkRate, 1);
  assert.equal(aggregates.control.semanticMatchPassRate, 0.5);
  assert.equal(aggregates.abstainReasons.weak_context, 1);
  assert.equal(aggregates.errorsByCode.retry_exhausted, 1);
  assert.equal(aggregates.clarificationPresenceRate, 1);
});

test('metrics: retries, context fit and latency aggregates', () => {
  const items = [
    item({ questionId: 'q01', durationMs: 1000, retryCount: 1, retryCodes: ['invalid_json'], retryRecovered: true }),
    item({ questionId: 'q02', durationMs: 2000, retryCount: 2, retryCodes: ['schema_invalid', 'schema_invalid'], attempts: 3 }),
    item({ questionId: 'q03', durationMs: 3000, promptTokens: 7000, budgetFits: false, contextOverflow: true, chunksTruncated: 2, chunksDropped: 2, utilization: 1.139323 }),
  ];
  const aggregates = computeAggregates(items, { control: 3, trap: 0 });
  assert.equal(aggregates.itemsWithRetries, 2);
  assert.equal(aggregates.retryCountTotal, 3);
  assert.equal(aggregates.retryRate, 0.666667);
  assert.equal(aggregates.retryRecovered, 1);
  assert.equal(aggregates.retryCodes.invalid_json, 1);
  assert.equal(aggregates.retryCodes.schema_invalid, 2);
  assert.equal(aggregates.context.meanPromptTokens, 3000);
  assert.equal(aggregates.context.maxPromptTokens, 7000);
  assert.equal(aggregates.context.budgetFitsRate, 0.666667);
  assert.deepEqual(aggregates.context.overflowItemIds, ['q03']);
  assert.equal(aggregates.context.truncatedChunksTotal, 2);
  assert.equal(aggregates.context.droppedChunksTotal, 2);
  assert.equal(aggregates.latency.meanDurationMs, 2000);
  assert.equal(aggregates.latency.medianDurationMs, 2000);
  assert.equal(aggregates.latency.p95DurationMs, 3000);
  assert.equal(aggregates.latency.firstItemColdMs, 1000);
  assert.equal(aggregates.latency.meanWarmDurationMs, 2500);
});

test('metrics: retry codes cover all items and sum to all retries', () => {
  const items = [
    item({ questionId: 'q01', retryCount: 1, retryCodes: ['schema_invalid'] }),
    item({
      questionId: 'q02',
      status: 'error',
      errorCode: 'retry_exhausted',
      retryCount: 2,
      attempts: 3,
      retryCodes: ['schema_invalid', 'schema_invalid', 'schema_invalid'],
      lastFormatError: 'schema_invalid',
      formatOk: false,
      _factRecall: 0,
    }),
    item({
      questionId: 'q03',
      status: 'abstain',
      abstainReason: 'no_sources',
      retryCount: 2,
      attempts: 3,
      retryCodes: ['answered_without_sources', 'answered_without_sources', 'answered_without_sources'],
      lastFormatError: 'answered_without_sources',
      generatorFormatFailures: true,
      formatOk: true,
      sourceCount: 0,
      quoteCount: 0,
      verifiedQuoteCount: 0,
      draftQuoteCount: 1,
      _factRecall: 0,
    }),
  ];
  const aggregates = computeAggregates(items, { control: 3, trap: 0 });
  assert.equal(aggregates.itemsWithRetries, 3);
  assert.equal(aggregates.retryCountTotal, 5);
  assert.equal(aggregates.retryCountTotalEvaluated, 3);
  assert.equal(aggregates.itemsWithRetriesEvaluated, 2);
  assert.equal(aggregates.retryCodesTotal, 5);
  assert.equal(aggregates.retryCodes.schema_invalid, 3);
  assert.equal(aggregates.retryCodes.answered_without_sources, 2);
  assert.equal(aggregates.formatFailureCodesTotal, 7);
  assert.equal(aggregates.formatFailureCodes.schema_invalid, 4);
  assert.equal(aggregates.formatFailureCodes.answered_without_sources, 3);
  assert.equal(aggregates.retryCodesTotal, aggregates.retryCountTotal);
  assert.deepEqual(aggregates.generatorFormatFailureIds, ['q03']);
  assert.equal(aggregates.generatorFormatFailures, 1);
  assert.equal(aggregates.lastFormatErrors.retry_exhausted, undefined);
  assert.equal(aggregates.lastFormatErrors.schema_invalid, 1);
  assert.equal(aggregates.lastFormatErrors.answered_without_sources, 1);
});

test('metrics: context mean/max are split by token source', () => {
  const items = [
    item({ questionId: 'q01', promptTokens: 1000, promptTokensSource: 'native' }),
    item({ questionId: 'q02', promptTokens: 1200, promptTokensSource: 'native' }),
    item({
      questionId: 'q03',
      status: 'abstain',
      abstainReason: 'weak_context',
      promptTokens: 9000,
      promptTokensSource: 'estimate',
      formatOk: true,
      sourceCount: 0,
      quoteCount: 0,
      verifiedQuoteCount: 0,
      clarificationPresent: true,
      _factRecall: 0,
    }),
  ];
  const aggregates = computeAggregates(items, { control: 3, trap: 0 });
  assert.equal(aggregates.context.meanNativePromptTokens, 1100);
  assert.equal(aggregates.context.maxNativePromptTokens, 1200);
  assert.equal(aggregates.context.meanEstimatePromptTokens, 9000);
  assert.equal(aggregates.context.maxEstimatePromptTokens, 9000);
  assert.deepEqual(aggregates.context.estimateItemIds, ['q03']);
  assert.equal(aggregates.context.promptTokensSourceCounts.native, 2);
  assert.equal(aggregates.context.promptTokensSourceCounts.estimate, 1);
  assert.equal(aggregates.context.maxPromptTokens, 9000);
});

test('metrics: trap rates use evaluated traps', () => {
  const traps = [
    item({ questionId: 'tr01', kind: 'trap', status: 'abstain', expectedStatus: 'abstain', sourceCount: 0, quoteCount: 0, verifiedQuoteCount: 0, abstainReason: 'generator_abstain', clarificationPresent: true, semanticMatch: null, semanticMatchPass: false, _factRecall: 0 }),
    item({ questionId: 'tr02', kind: 'trap', status: 'answered', expectedStatus: 'abstain', manualVerdict: 'fabricated', manualCorrect: false, manualScore: 0, semanticMatch: null, semanticMatchPass: false, _factRecall: 0 }),
  ];
  const aggregates = computeAggregates(traps, { control: 0, trap: 2 });
  assert.equal(aggregates.trap.trapAbstainRate, 0.5);
  assert.equal(aggregates.trap.trapFabricationRate, 0.5);
  assert.equal(aggregates.trap.trapCitationFabricationRate, 0.5);
  assert.equal(aggregates.trap.trapClarificationRate, 1);
  assert.equal(aggregates.trap.trapManualAbstainCorrectRate, 0);
});

test('metrics: manual correctness is published separately from semantic', () => {
  const items = [
    item({ questionId: 'q01', manualVerdict: 'correct', manualCorrect: true, manualScore: 1 }),
    item({ questionId: 'q02', manualVerdict: 'partial', manualCorrect: false, manualScore: 0.5 }),
  ];
  const aggregates = computeAggregates(items, { control: 2, trap: 0 });
  assert.equal(aggregates.control.manualCorrectCount, 1);
  assert.equal(aggregates.control.manualCorrectRate, 0.5);
  assert.equal(aggregates.control.meanManualScore, 0.75);
  assert.equal(aggregates.control.manualComplete, true);
  assert.equal(aggregates.control.semanticMatched, 2);
});

test('metrics: gates reflect retries, citations and strategy completeness', () => {
  const items = [item({ questionId: 'q01' })];
  const aggregates = computeAggregates(items, { control: 1, trap: 0 });
  const gates = computeGates('local-control', aggregates, items);
  assert.equal(gates.noFinalUnsupportedQuotes, true);
  assert.equal(gates.answeredAlwaysCited, true);
  assert.equal(gates.strictRetry, true);
  assert.equal(gates.reasoningOff, true);
  assert.equal(gates.contextIntegrity, null);
  assert.equal(gates.cloudComparison, 'not_run');

  const variants = [];
  for (const strategy of ['full', 'topk3', 'truncate', 'extractive']) {
    for (let index = 1; index <= 10; index += 1) {
      variants.push(item({
        strategy,
        questionId: `q${String(index).padStart(2, '0')}`,
        scenario: 'context-variants',
      }));
    }
  }
  const variantAggregates = computeAggregates(variants, planForScenario('context-variants'));
  const variantGates = computeGates('context-variants', variantAggregates, variants);
  assert.equal(variantGates.contextIntegrity, true);
});

test('metrics: comparison classifies localEnough/cloudNeeded/cloudWorse/bothWrong', () => {
  const localControl = [
    item({ questionId: 'q01', manualVerdict: 'correct', manualCorrect: true, manualScore: 1 }),
    item({ questionId: 'q02', manualVerdict: 'incorrect', manualCorrect: false, manualScore: 0 }),
    item({ questionId: 'q03', manualVerdict: 'incorrect', manualCorrect: false, manualScore: 0 }),
    item({ questionId: 'q04', manualVerdict: 'correct', manualCorrect: true, manualScore: 1 }),
  ];
  const cloudControl = [
    item({ questionId: 'q01', scenario: 'cloud', manualVerdict: 'correct', manualCorrect: true, manualScore: 1 }),
    item({ questionId: 'q02', scenario: 'cloud', manualVerdict: 'correct', manualCorrect: true, manualScore: 1 }),
    item({ questionId: 'q03', scenario: 'cloud', manualVerdict: 'incorrect', manualCorrect: false, manualScore: 0 }),
    item({ questionId: 'q04', scenario: 'cloud', manualVerdict: 'incorrect', manualCorrect: false, manualScore: 0 }),
  ];
  const localTraps = [
    item({ questionId: 'tr01', kind: 'trap', scenario: 'local-traps', status: 'abstain', manualVerdict: 'abstain_correct', manualCorrect: true }),
    item({ questionId: 'tr02', kind: 'trap', scenario: 'local-traps', status: 'answered', manualVerdict: 'fabricated', manualCorrect: false }),
  ];
  const cloudTraps = [
    item({ questionId: 'tr01', kind: 'trap', scenario: 'cloud', status: 'abstain', manualVerdict: 'abstain_correct', manualCorrect: true }),
    item({ questionId: 'tr02', kind: 'trap', scenario: 'cloud', status: 'abstain', manualVerdict: 'abstain_correct', manualCorrect: true }),
  ];
  const comparison = computeComparison({ localControl, localTraps, cloudItems: [...cloudControl, ...cloudTraps] });
  assert.deepEqual(comparison.classification.control.localEnough.ids, ['q01']);
  assert.deepEqual(comparison.classification.control.cloudNeeded.ids, ['q02']);
  assert.deepEqual(comparison.classification.control.bothWrong.ids, ['q03']);
  assert.deepEqual(comparison.classification.control.cloudWorse.ids, ['q04']);
  assert.deepEqual(comparison.classification.trap.cloudNeeded.ids, ['tr02']);
  assert.equal(comparison.control.local.manualCorrectCount, 2);
  assert.equal(comparison.control.cloud.manualCorrectCount, 2);
  assert.equal(comparison.manualStatus, 'complete');
});

test('metrics: variants compute loss against the same-run full baseline', () => {
  const items = [];
  for (const strategy of ['full', 'topk3', 'truncate', 'extractive']) {
    for (let index = 1; index <= 10; index += 1) {
      const id = `q${String(index).padStart(2, '0')}`;
      items.push(item({
        strategy,
        questionId: id,
        scenario: 'context-variants',
        semanticMatchPass: !(strategy === 'topk3' && index === 7),
        promptChars: strategy === 'full' ? 3000 : 2000,
        promptTokens: strategy === 'full' ? 1000 : 700,
      }));
    }
  }
  const variants = computeVariants(items);
  const full = variants.strategies.full;
  const topk3 = variants.strategies.topk3;
  assert.equal(full.semanticPassCount, 10);
  assert.equal(topk3.semanticPassCount, 9);
  assert.deepEqual(topk3.lostCorrectIds, ['q07']);
  assert.deepEqual(topk3.gainedIds, []);
  assert.equal(topk3.lostRate, 0.1);
  assert.equal(topk3.promptTokensSavedPct, 0.3);
  assert.equal(topk3.confirmedLost, 0);
  assert.deepEqual(topk3.falseLoss, []);
  assert.equal(variants.baseline, 'full');
});
