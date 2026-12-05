import assert from 'node:assert/strict';
import test from 'node:test';

import { computeAggregates, computeGates, computeScenarioMetrics } from '../src/metrics.js';

function comparison({ rawHit = false, restoredHit = true, rawRanks = [0], restoredRanks = [1] } = {}) {
  return {
    messageId: 'm',
    rawHitAtTopK: rawHit,
    restoredHitAtTopK: restoredHit,
    rawCoverageAtTopK: rawHit,
    restoredCoverageAtTopK: restoredHit,
    rawRequiredRanks: rawRanks,
    restoredRequiredRanks: restoredRanks,
    rawMrr: rawHit ? 1 / rawRanks[0] : 0,
    restoredMrr: restoredHit ? 1 / restoredRanks[0] : 0,
  };
}

function item(index, { followup = false, compare = null, overrides = {} } = {}) {
  return {
    messageId: `m${index}`,
    scenario: 'a',
    turn: index,
    kind: followup ? 'followup' : 'question',
    status: 'completed',
    followup,
    followupIndex: followup ? index : null,
    ragCalls: 1,
    sourceCount: 1,
    sources: [{ file: 'docs/a.md', section: 'A', chunk_id: '0000000000000001' }],
    assistantCitedSource: true,
    weakContext: false,
    emptyContext: false,
    restore: { changed: followup, reason: followup ? 'resolved_pronoun' : 'standalone', fallback: false },
    comparison: compare,
    durationMs: 10,
    errorCode: null,
    userSourceKindOk: true,
    assistantEventsOk: true,
    ...overrides,
  };
}

function scenario(id = 'a', options = {}) {
  const items = [];
  for (let index = 1; index <= 15; index += 1) {
    const followup = [3, 5, 7, 9, 11].includes(index);
    items.push(item(index, {
      followup,
      compare: followup ? comparison(options.comparison) : null,
      overrides: options.itemOverrides ?? {},
    }));
  }
  return {
    id,
    messageCount: 15,
    followupTotal: 5,
    sessionId: `session-${id}`,
    items,
    memory: {
      goalSet: true,
      constraintsCount: 4,
      clarifiedCount: 2,
      goalChangedCount: 0,
    },
    goalCheck: { goalRetained: options.goalRetained !== false },
  };
}

test('scenario metrics aggregate follow-up raw/restored hits, coverage, MRR and gain', () => {
  const metrics = computeScenarioMetrics(scenario());
  assert.equal(metrics.ragCalls, 15);
  assert.equal(metrics.sourceTurns, 15);
  assert.equal(metrics.assistantCitationTurns, 15);
  assert.equal(metrics.rawHits, 0);
  assert.equal(metrics.restoredHits, 5);
  assert.equal(metrics.hitGain, 5);
  assert.equal(metrics.rawMissRestoredHit, 5);
  assert.equal(metrics.restoredCoverage, 5);
  assert.equal(metrics.meanRawMrr, 0);
  assert.equal(metrics.meanRestoredMrr, 1);
  assert.equal(metrics.restoreAppliedOnFollowups, 5);
  assert.equal(metrics.memory.constraintsCount, 4);
});

test('aggregates sum both scenarios without leaking private fields', () => {
  const aggregates = computeAggregates([scenario('a'), scenario('b')]);
  assert.deepEqual(Object.keys(aggregates.followups).sort(), [
    'completed',
    'hitGain',
    'meanRawMrr',
    'meanRestoredMrr',
    'rawCoverage',
    'rawHits',
    'rawMissRestoredHit',
    'restoreAppliedOnFollowups',
    'restoredCoverage',
    'restoredHits',
    'total',
  ]);
  assert.equal(aggregates.followups.total, 10);
  assert.equal(aggregates.followups.restoredHits, 10);
  assert.equal(aggregates.followups.hitGain, 10);
  assert.equal(JSON.stringify(aggregates).includes('fixture chunk'), false);
});

test('gates pass on a complete two-scenario happy path', () => {
  const scenarios = [scenario('a'), scenario('b')];
  const gates = computeGates(scenarios, { totalMessages: 30, errorCodes: [] });
  assert.equal(gates.pass, true);
  assert.equal(gates.followups, 10);
  assert.equal(gates.restoredFollowupHits, 10);
  assert.equal(gates.restoredFollowupCoverage, 10);
  assert.equal(gates.goalRetention, true);
  assert.equal(gates.errors, 0);
});

test('gates fail when a follow-up loses its restored hit', () => {
  const scenarios = [scenario('a'), scenario('b', { comparison: { restoredHit: false } })];
  const gates = computeGates(scenarios, { totalMessages: 30 });
  assert.equal(gates.pass, false);
  assert.equal(gates.restoredFollowupHits, 5);
});

test('gates fail on weak context, missing citations, order errors and goal loss', () => {
  const weak = scenario();
  weak.items[0] = { ...weak.items[0], weakContext: true };
  assert.equal(computeGates([weak], { totalMessages: 15 }).pass, false);
  assert.equal(computeGates([weak], { totalMessages: 15 }).weakContextTurns, 1);

  const uncited = scenario();
  uncited.items[0] = { ...uncited.items[0], assistantCitedSource: false };
  assert.equal(computeGates([uncited], { totalMessages: 15 }).assistantCitations, false);

  const goalLost = scenario('a', { goalRetained: false });
  assert.equal(computeGates([goalLost], { totalMessages: 15 }).goalRetention, false);

  const withError = scenario();
  withError.items[1] = { ...withError.items[1], status: 'error', errorCode: 'turn_timeout', ragCalls: 0 };
  const gates = computeGates([withError], { totalMessages: 15, errorCodes: [{ code: 'turn_timeout' }] });
  assert.equal(gates.allMessagesCompleted, true);
  assert.equal(gates.pass, false);
  assert.ok(gates.errors >= 1);
});

test('gates require one visible session per scenario and every message completed', () => {
  const duplicate = scenario('a');
  const second = scenario('b');
  second.sessionId = duplicate.sessionId;
  assert.equal(computeGates([duplicate, second], { totalMessages: 30 }).oneSessionPerScenario, false);

  const partial = scenario();
  partial.items = partial.items.slice(0, 14);
  assert.equal(computeGates([partial], { totalMessages: 15 }).allMessagesCompleted, false);
});
