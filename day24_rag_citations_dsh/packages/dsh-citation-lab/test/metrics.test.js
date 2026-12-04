import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeAggregates,
  computeGates,
  emptyAggregates,
  errorCodesOf,
  rate,
} from '../src/metrics.js';
import { emptyItem } from '../src/pipeline.js';
import { CONTROL_IDS, TRAP_IDS } from '../src/questions.js';

function controlItem(index, overrides = {}) {
  const id = CONTROL_IDS[index];
  return {
    ...emptyItem({ id, kind: 'control', expectedStatus: 'answered' }),
    status: 'answered',
    sourceCount: 1,
    draftQuoteCount: 1,
    verifiedQuoteCount: 1,
    quoteCount: 1,
    quoteVerification: 'ok',
    semanticMatch: 1,
    semanticMatchPass: true,
    durationMs: 100,
    _factRecall: 1,
    _draftAnswered: true,
    ...overrides,
  };
}

function trapItem(index, overrides = {}) {
  const id = TRAP_IDS[index];
  return {
    ...emptyItem({ id, kind: 'trap', expectedStatus: 'abstain' }),
    status: 'abstain',
    abstainReason: 'generator_abstain',
    clarificationPresent: true,
    durationMs: 100,
    ...overrides,
  };
}

function plan(overrides = {}) {
  return { control: 10, trap: 5, total: 15, ...overrides };
}

test('empty aggregates expose null rates instead of division by zero', () => {
  const aggregates = emptyAggregates();
  assert.equal(aggregates.evaluated, 0);
  assert.equal(aggregates.control.sourcesPresenceRate, null);
  assert.equal(aggregates.trap.trapAbstainRate, null);
  assert.equal(aggregates.quotes.unsupportedQuoteRate, null);
  assert.equal(aggregates.clarification.clarificationPresenceRate, null);
  assert.equal(rate(0, 0), null);
  assert.equal(rate(1, 3), 0.333333);
});

test('control aggregates follow the contract denominators', () => {
  const items = [];
  for (let index = 0; index < 10; index += 1) {
    if (index < 8) {
      items.push(controlItem(index, {
        semanticMatchPass: index < 7,
        _factRecall: index < 7 ? 1 : 0.5,
        durationMs: 200,
      }));
    } else {
      items.push(controlItem(index, {
        status: 'abstain',
        abstainReason: 'weak_context',
        clarificationPresent: true,
        sourceCount: 0,
        quoteCount: 0,
        verifiedQuoteCount: 0,
        draftQuoteCount: 0,
        quoteVerification: 'none',
        semanticMatch: 0,
        semanticMatchPass: false,
        durationMs: 50,
        _factRecall: 0,
      }));
    }
  }
  const aggregates = computeAggregates(items, plan({ trap: 0, total: 10 }));
  assert.equal(aggregates.evaluated, 10);
  assert.equal(aggregates.control.evaluated, 10);
  assert.equal(aggregates.control.answered, 8);
  assert.equal(aggregates.control.abstained, 2);
  assert.equal(aggregates.control.sourcesPresenceRate, 0.8);
  assert.equal(aggregates.control.quotesPresenceRate, 0.8);
  assert.equal(aggregates.control.answeredWithSourcesRate, 1);
  assert.equal(aggregates.control.answeredWithQuotesRate, 1);
  assert.equal(aggregates.control.answeredRate, 0.8);
  assert.equal(aggregates.control.semanticMatchPassRate, 0.7);
  assert.equal(aggregates.control.meanFactRecall, 0.75);
  assert.equal(aggregates.control.meanDurationMs, 170);
  assert.equal(aggregates.abstainReasons.weak_context, 2);
});

test('trap aggregates report abstain, fabrication and draft attempts separately', () => {
  const items = [];
  for (let index = 0; index < 4; index += 1) {
    items.push(trapItem(index, {
      _draftAnswered: index === 0,
      clarificationPresent: index !== 1,
    }));
  }
  items.push(trapItem(4, {
    status: 'answered',
    abstainReason: null,
    clarificationPresent: false,
    sourceCount: 1,
    quoteCount: 1,
    verifiedQuoteCount: 1,
    draftQuoteCount: 1,
    quoteVerification: 'ok',
    _draftAnswered: true,
  }));
  const aggregates = computeAggregates(items, plan({ control: 0, total: 5 }));
  assert.equal(aggregates.trap.evaluated, 5);
  assert.equal(aggregates.trap.abstained, 4);
  assert.equal(aggregates.trap.answered, 1);
  assert.equal(aggregates.trap.trapAbstainRate, 0.8);
  assert.equal(aggregates.trap.trapFabricationRate, 0.2);
  assert.equal(aggregates.trap.trapDraftAnswerRate, 0.4);
  assert.equal(aggregates.trap.trapCitationFabricationRate, 0.2);
  assert.equal(aggregates.trap.trapClarificationRate, 0.75);
});

test('quote metrics distinguish draft quality from the final invariant', () => {
  const items = [
    controlItem(0, {
      draftQuoteCount: 4,
      verifiedQuoteCount: 3,
      unsupportedQuoteCount: 1,
      quoteCount: 2,
    }),
    controlItem(1, {
      draftQuoteCount: 2,
      verifiedQuoteCount: 2,
      unsupportedQuoteCount: 0,
      quoteCount: 2,
    }),
    trapItem(0, { draftQuoteCount: 0, verifiedQuoteCount: 0, quoteCount: 0 }),
  ];
  const aggregates = computeAggregates(items, plan({ control: 2, trap: 1, total: 3 }));
  assert.equal(aggregates.quotes.draftQuoteCount, 6);
  assert.equal(aggregates.quotes.verifiedDraftQuoteCount, 5);
  assert.equal(aggregates.quotes.unsupportedDraftQuoteCount, 1);
  assert.equal(aggregates.quotes.quoteVerificationRate, 0.833333);
  assert.equal(aggregates.quotes.unsupportedQuoteRate, 0.166667);
  assert.equal(aggregates.quotes.finalUnsupportedQuoteCount, 0);
  assert.equal(aggregates.quotes.quoteLossRate, 0.333333);
});

test('clarification and error aggregates are computed without averages-of-averages', () => {
  const items = [
    controlItem(0),
    controlItem(1, {
      status: 'abstain',
      abstainReason: 'no_verified_quotes',
      sourceCount: 0,
      quoteCount: 0,
      verifiedQuoteCount: 0,
      draftQuoteCount: 1,
      unsupportedQuoteCount: 1,
      quoteVerification: 'failed',
      semanticMatch: 0,
      semanticMatchPass: false,
      clarificationPresent: true,
      _factRecall: 0,
    }),
    controlItem(2, {
      status: 'error',
      errorCode: 'llm_error',
      sourceCount: 0,
      semanticMatch: null,
      semanticMatchPass: false,
    }),
    trapItem(0, { clarificationPresent: false }),
  ];
  const aggregates = computeAggregates(items, plan({ control: 3, trap: 1, total: 4 }));
  assert.equal(aggregates.evaluated, 3);
  assert.equal(aggregates.errors, 1);
  assert.equal(aggregates.control.evaluated, 2);
  assert.equal(aggregates.clarification.abstainedCount, 2);
  assert.equal(aggregates.clarification.abstainedWithValidClarification, 1);
  assert.equal(aggregates.clarification.clarificationPresenceRate, 0.5);
  assert.deepEqual(aggregates.errorsByCode, { llm_error: 1 });
  assert.deepEqual(errorCodesOf(items), [{
    questionId: 'q03',
    kind: 'control',
    code: 'llm_error',
    diagnostic: null,
  }]);
});

test('gates pass on a complete clean run and fail on each contract condition', () => {
  const clean = [
    ...Array.from({ length: 10 }, (_, index) => controlItem(index)),
    ...Array.from({ length: 5 }, (_, index) => trapItem(index)),
  ];
  const aggregates = computeAggregates(clean, plan());
  const gates = computeGates(aggregates, { items: clean });
  assert.deepEqual(gates, {
    allEvaluated: true,
    sourcesPresentOnAnswered: true,
    quotesPresentOnAnswered: true,
    finalUnsupportedQuotes: 0,
    trapAbstainRate: 1,
    trapFabricationRate: 0,
    clarificationPresent: true,
    semanticMatchPassRate: 1,
    pass: true,
  });

  const fabricated = [
    ...Array.from({ length: 10 }, (_, index) => controlItem(index)),
    ...Array.from({ length: 4 }, (_, index) => trapItem(index)),
    trapItem(4, {
      status: 'answered',
      abstainReason: null,
      clarificationPresent: false,
      sourceCount: 1,
      quoteCount: 1,
      verifiedQuoteCount: 1,
    }),
  ];
  const fabricatedGates = computeGates(
    computeAggregates(fabricated, plan()),
    { items: fabricated },
  );
  assert.equal(fabricatedGates.trapFabricationRate, 0.2);
  assert.equal(fabricatedGates.pass, false);

  const noSources = clean.map((item) => (
    item.kind === 'control' && item.status === 'answered'
      ? { ...item, sourceCount: 0 }
      : item
  ));
  const noSourcesGates = computeGates(
    computeAggregates(noSources, plan()),
    { items: noSources },
  );
  assert.equal(noSourcesGates.sourcesPresentOnAnswered, false);
  assert.equal(noSourcesGates.pass, false);

  const errored = [...clean.slice(0, 14), {
    ...clean[14],
    status: 'error',
    errorCode: 'service_error',
  }];
  const erroredGates = computeGates(
    computeAggregates(errored, plan()),
    { items: errored },
  );
  assert.equal(erroredGates.allEvaluated, false);
  assert.equal(erroredGates.pass, false);

  const weakSemantic = clean.map((item) => (
    item.kind === 'control' ? { ...item, semanticMatchPass: false } : item
  ));
  const weakGates = computeGates(
    computeAggregates(weakSemantic, plan()),
    { items: weakSemantic },
  );
  assert.equal(weakGates.semanticMatchPassRate, 0);
  assert.equal(weakGates.pass, false);
});

test('cancelled/partial runs never satisfy allEvaluated', () => {
  const items = [controlItem(0), trapItem(0)];
  const aggregates = computeAggregates(items, plan());
  const gates = computeGates(aggregates, { items });
  assert.equal(gates.allEvaluated, false);
  assert.equal(gates.pass, false);
  assert.equal(gates.trapAbstainRate, 1);
});
