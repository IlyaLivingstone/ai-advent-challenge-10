/**
 * Retrieval/RAG/task-memory aggregates and run gates (contract §9, §12.2).
 *
 * Everything here is derived from privacy-safe item fields: message ids,
 * booleans, counters, ranks and chunk ids. Question text, assistant answers,
 * restored questions, memory text and chunk text never enter these structures.
 */

function comparisonOf(item) {
  return item?.comparison && typeof item.comparison === 'object' ? item.comparison : null;
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function boolCount(items, predicate) {
  return items.filter(predicate).length;
}

export function computeScenarioMetrics(scenario) {
  const items = Array.isArray(scenario?.items) ? scenario.items : [];
  const completed = items.filter((item) => item.status === 'completed');
  const followups = completed.filter((item) => item.followup === true);
  const compared = followups.map(comparisonOf).filter(Boolean);
  const rawMrr = compared.map((entry) => (typeof entry.rawMrr === 'number' ? entry.rawMrr : 0));
  const restoredMrr = compared.map((entry) => (
    typeof entry.restoredMrr === 'number' ? entry.restoredMrr : 0
  ));
  const rawHits = boolCount(compared, (entry) => entry.rawHitAtTopK === true);
  const restoredHits = boolCount(compared, (entry) => entry.restoredHitAtTopK === true);
  const memory = scenario?.memory ?? null;
  return {
    ragCalls: sum(completed.map((item) => (Number.isInteger(item.ragCalls) ? item.ragCalls : 0))),
    sourceTurns: boolCount(completed, (item) => (item.sourceCount ?? 0) > 0),
    assistantCitationTurns: boolCount(completed, (item) => item.assistantCitedSource === true),
    weakContextTurns: boolCount(completed, (item) => item.weakContext === true),
    emptyContextTurns: boolCount(completed, (item) => item.emptyContext === true),
    rawHits,
    restoredHits,
    rawCoverage: boolCount(compared, (entry) => entry.rawCoverageAtTopK === true),
    restoredCoverage: boolCount(compared, (entry) => entry.restoredCoverageAtTopK === true),
    meanRawMrr: compared.length > 0 ? sum(rawMrr) / compared.length : 0,
    meanRestoredMrr: compared.length > 0 ? sum(restoredMrr) / compared.length : 0,
    hitGain: restoredHits - rawHits,
    rawMissRestoredHit: boolCount(
      compared,
      (entry) => entry.rawHitAtTopK === false && entry.restoredHitAtTopK === true,
    ),
    restoreAppliedOnFollowups: boolCount(
      followups,
      (item) => item.restore?.changed === true && item.restore?.fallback !== true,
    ),
    followupsCompared: compared.length,
    goalRetained: scenario?.goalCheck ? scenario.goalCheck.goalRetained === true : null,
    memory: memory
      ? {
        goalSet: memory.goalSet === true,
        constraintsCount: memory.constraintsCount ?? 0,
        clarifiedCount: memory.clarifiedCount ?? 0,
        goalChangedCount: memory.goalChangedCount ?? 0,
      }
      : null,
  };
}

export function computeAggregates(scenarios) {
  const list = Array.isArray(scenarios) ? scenarios : [];
  const metrics = list.map(computeScenarioMetrics);
  const completedMessages = sum(list.map((scenario) => (scenario.items ?? []).length));
  const followups = sum(metrics.map((entry) => entry.restoredHits + entry.rawHits));
  const restoredFollowupHits = sum(metrics.map((entry) => entry.restoredHits));
  const rawFollowupHits = sum(metrics.map((entry) => entry.rawHits));
  const restoredFollowupCoverage = sum(metrics.map((entry) => entry.restoredCoverage));
  const rawFollowupCoverage = sum(metrics.map((entry) => entry.rawCoverage));
  const followupPairs = sum(list.map((scenario) => (
    (scenario.items ?? []).filter((item) => item.followup === true && item.status === 'completed').length
  )));
  const expectedFollowups = sum(list.map((scenario) => scenario.followupTotal ?? 0));
  return {
    totalMessages: sum(list.map((scenario) => scenario.messageCount ?? 0)),
    completedMessages,
    scenarios: Object.fromEntries(list.map((scenario, index) => [scenario.id, metrics[index]])),
    followups: {
      total: expectedFollowups,
      completed: followupPairs,
      rawHits: rawFollowupHits,
      restoredHits: restoredFollowupHits,
      restoredCoverage: restoredFollowupCoverage,
      rawCoverage: rawFollowupCoverage,
      hitGain: restoredFollowupHits - rawFollowupHits,
      rawMissRestoredHit: sum(metrics.map((entry) => entry.rawMissRestoredHit)),
      meanRawMrr: followupPairs > 0
        ? sum(metrics.map((entry) => entry.meanRawMrr * entry.followupsCompared)) / followupPairs
        : 0,
      meanRestoredMrr: followupPairs > 0
        ? sum(metrics.map((entry) => entry.meanRestoredMrr * entry.followupsCompared)) / followupPairs
        : 0,
      restoreAppliedOnFollowups: sum(metrics.map((entry) => entry.restoreAppliedOnFollowups)),
    },
    ragCallRate: completedMessages > 0
      ? sum(metrics.map((entry) => entry.ragCalls)) / completedMessages
      : 0,
    sourcePresenceRate: completedMessages > 0
      ? sum(metrics.map((entry) => entry.sourceTurns)) / completedMessages
      : 0,
    assistantCitationRate: completedMessages > 0
      ? sum(metrics.map((entry) => entry.assistantCitationTurns)) / completedMessages
      : 0,
    weakContextTurns: sum(metrics.map((entry) => entry.weakContextTurns)),
    emptyContextTurns: sum(metrics.map((entry) => entry.emptyContextTurns)),
    followupCount: followupPairs,
    rawHits: rawFollowupHits,
    restoredHits: restoredFollowupHits,
    hitGain: restoredFollowupHits - rawFollowupHits,
    rawCoverage: rawFollowupCoverage,
    restoredCoverage: restoredFollowupCoverage,
    rawMissRestoredHit: sum(metrics.map((entry) => entry.rawMissRestoredHit)),
    restoreAppliedOnFollowups: sum(metrics.map((entry) => entry.restoreAppliedOnFollowups)),
  };
}

export function computeGates(scenarios, { totalMessages, errorCodes } = {}) {
  const list = Array.isArray(scenarios) ? scenarios : [];
  const items = list.flatMap((scenario) => scenario.items ?? []);
  const completed = items.filter((item) => item.status === 'completed');
  const followupItems = completed.filter((item) => item.followup === true);
  const metrics = list.map(computeScenarioMetrics);
  const scenarioCount = list.length;
  const expectedFollowups = sum(list.map((scenario) => scenario.followupTotal ?? 0));
  const expectedMessages = Number.isInteger(totalMessages)
    ? totalMessages
    : sum(list.map((scenario) => scenario.messageCount ?? 0));
  const sessionIds = list.map((scenario) => scenario.sessionId).filter(Boolean);
  const eligibleCitations = completed.filter(
    (item) => item.weakContext !== true && item.emptyContext !== true && (item.sourceCount ?? 0) > 0,
  );
  const itemErrors = items.filter(
    (item) => item.errorCode !== null && item.errorCode !== undefined,
  ).length;
  const errors = itemErrors > 0 ? itemErrors : (Array.isArray(errorCodes) ? errorCodes.length : 0);
  const goalRetention = scenarioCount > 0
    && list.every((scenario) => scenario.goalCheck?.goalRetained === true);
  const restoredFollowupHits = sum(metrics.map((entry) => entry.restoredHits));
  const restoredFollowupCoverage = sum(metrics.map((entry) => entry.restoredCoverage));
  const restoredPerScenario = list.map((scenario, index) => ({
    hits: metrics[index].restoredHits,
    coverage: metrics[index].restoredCoverage,
    followups: (scenario.items ?? []).filter((item) => item.followup && item.status === 'completed').length,
    restoreApplied: metrics[index].restoreAppliedOnFollowups,
  }));
  const gates = {
    allMessagesCompleted: items.length === expectedMessages && expectedMessages > 0,
    visibleSessions: list.every((scenario) => typeof scenario.sessionId === 'string'
      && scenario.sessionId.length > 0),
    oneSessionPerScenario: sessionIds.length === scenarioCount
      && new Set(sessionIds).size === scenarioCount,
    userSourceKind: completed.every((item) => item.userSourceKindOk !== false),
    assistantEvents: completed.every((item) => item.assistantEventsOk !== false),
    ragOnEveryTurn: completed.length > 0 && completed.every((item) => (item.ragCalls ?? 0) >= 1),
    sourcesOnEveryTurn: completed.length > 0 && completed.every((item) => (item.sourceCount ?? 0) >= 1),
    assistantCitations: eligibleCitations.every((item) => item.assistantCitedSource === true),
    followups: followupItems.length,
    restoreOnFollowups: followupItems.length === expectedFollowups
      && followupItems.every((item) => item.restore?.changed === true && item.restore?.fallback !== true),
    restoredFollowupHits,
    restoredFollowupCoverage,
    goalRetention,
    weakContextTurns: sum(metrics.map((entry) => entry.weakContextTurns)),
    emptyContextTurns: sum(metrics.map((entry) => entry.emptyContextTurns)),
    errors,
    pass: false,
  };
  const memoryCountersOk = list.every((scenario) => {
    const memory = scenario.memory;
    return memory
      && memory.goalSet === true
      && (memory.constraintsCount ?? 0) >= 3
      && (memory.clarifiedCount ?? 0) >= 2;
  });
  gates.pass = gates.allMessagesCompleted
    && gates.visibleSessions
    && gates.oneSessionPerScenario
    && gates.userSourceKind
    && gates.assistantEvents
    && gates.ragOnEveryTurn
    && gates.sourcesOnEveryTurn
    && gates.assistantCitations
    && gates.followups === expectedFollowups
    && gates.restoreOnFollowups
    && restoredPerScenario.every((entry) => entry.hits === 5 && entry.coverage >= 4)
    && gates.goalRetention
    && memoryCountersOk
    && gates.weakContextTurns === 0
    && gates.emptyContextTurns === 0
    && gates.errors === 0;
  return gates;
}

export function errorCodesOf(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item.errorCode !== null && item.errorCode !== undefined)
    .map((item) => ({
      scenario: item.scenario ?? null,
      messageId: item.messageId,
      code: item.errorCode,
    }));
}
