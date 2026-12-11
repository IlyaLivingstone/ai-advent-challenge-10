/**
 * The single `/results` table model (contract §7.8).
 *
 * One pure builder feeds both the server-rendered tables and the JSON API, so
 * server and client cannot drift. The builder never sees question text, chunk
 * text, answers or quotes: imported runs carry only the public item whitelist,
 * live runs carry `publicItem()` snapshots.
 */

import { CONTROL_IDS, TRAP_IDS } from './rag/questions.js';
import { manualCorrectOf } from './manual-review.js';
import { PINNED_MAX_TOKENS, PINNED_NUM_CTX, PROMPT_BUDGET } from './rag/state.js';

export const RESULTS_SCHEMA_VERSION = 2;
export const ANSWERS_VERSION = 1;
export const CONTROL_PLANNED = CONTROL_IDS.length;
export const TRAP_PLANNED = TRAP_IDS.length;
export const VARIANTS_PLANNED = CONTROL_IDS.length;
export const VARIANT_STRATEGIES = Object.freeze(['full', 'topk3', 'truncate', 'extractive']);
const TOP_K = Object.freeze({ full: 5, topk3: 3, truncate: 5, extractive: 5 });

/**
 * The four summary rows of the compact UI contract (`docs/ui-rework-contract.md`
 * §6). A row is a *side* of a scenario, so an absent side is still a row with
 * `null` metrics — it never disappears and never becomes a fake zero.
 */
const ANSWER_ROW_SPECS = Object.freeze([
  { id: 'local-control', side: 'local', scenario: 'control', label: 'local · control ×10', planned: CONTROL_PLANNED },
  { id: 'cloud-control', side: 'cloud', scenario: 'control', label: 'cloud · control ×10', planned: CONTROL_PLANNED },
  { id: 'local-traps', side: 'local', scenario: 'trap', label: 'local · traps ×5', planned: TRAP_PLANNED },
  { id: 'cloud-traps', side: 'cloud', scenario: 'trap', label: 'cloud · traps ×5', planned: TRAP_PLANNED },
]);

/** Deterministic order of terminal error codes in the computed conclusion. */
const TERMINAL_CODE_ORDER = Object.freeze({
  retry_exhausted: 0,
  llm_timeout: 1,
  truncated: 2,
});

const CONTROL_COLUMNS = Object.freeze([
  'id', 'type',
  'local.status', 'local.chunks', 'local.promptTokens', 'local.contextFit', 'local.truncated',
  'local.formatOk', 'local.quotes', 'local.retries', 'local.abstain',
  'local.semantic', 'local.manual', 'local.latency', 'local.verdict',
  'cloud.status', 'cloud.chunks', 'cloud.promptTokens', 'cloud.contextFit', 'cloud.truncated',
  'cloud.formatOk', 'cloud.quotes', 'cloud.retries', 'cloud.abstain',
  'cloud.semantic', 'cloud.manual', 'cloud.latency', 'cloud.verdict',
  'comparison',
]);

const TRAP_COLUMNS = Object.freeze([
  'id', 'type',
  'local.status', 'local.chunks', 'local.promptTokens', 'local.contextFit', 'local.truncated',
  'local.formatOk', 'local.retries', 'local.abstainCorrect', 'local.fabricated',
  'local.clarification', 'local.manual', 'local.latency', 'local.verdict',
  'cloud.status', 'cloud.chunks', 'cloud.promptTokens', 'cloud.contextFit', 'cloud.truncated',
  'cloud.formatOk', 'cloud.retries', 'cloud.abstainCorrect', 'cloud.fabricated',
  'cloud.clarification', 'cloud.manual', 'cloud.latency', 'cloud.verdict',
  'comparison',
]);

const VARIANT_COLUMNS = Object.freeze([
  'strategy', 'chunks/topK', 'promptTokens', 'contextFit', 'truncated/dropped',
  'correct', 'formatOk', 'quotesVerified', 'retries', 'latency',
  'lostVsFull', 'gainedVsFull', 'status',
]);

const EXPECTED_IMPORTED = Object.freeze({
  controlRows: 10,
  trapRows: 5,
  variantRows: 4,
  localControlCorrect: 3,
  cloudControlCorrect: 7,
  localTrapsAbstainCorrect: 1,
  cloudTrapsAbstainCorrect: 5,
  localTrapsFabricated: 0,
  localControlRetries: 13,
  localControlRetryItems: 7,
  localTrapsRetries: 8,
  localTrapsRetryItems: 4,
  cloudRetries: 6,
  cloudRetryItems: 3,
  contextFitLocalControl: 10,
  contextFitLocalTraps: 5,
  contextFitCloud: 15,
  fullCorrect: 3,
  topk3Correct: 1,
  topk3Lost: 'q03,q08,q09',
  topk3Gained: 'q10',
  truncateStatus: 'partial',
  truncateAttempted: 2,
  extractiveStatus: 'not_run',
  comparisonControl: { localEnough: 3, cloudNeeded: 4, bothWrong: 1, bothError: 2 },
  comparisonTraps: { localEnough: 1, cloudNeeded: 4 },
});

function mean(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return null;
  return round6(finite.reduce((sum, value) => sum + value, 0) / finite.length);
}

function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function isEvaluated(item) {
  return item && item.status !== 'error';
}

function retryItems(items) {
  return items.filter((item) => (item.retryCount ?? 0) > 0);
}

function retryTotal(items) {
  return items.reduce((sum, item) => sum + (item.retryCount ?? 0), 0);
}

function fitCount(items) {
  return {
    fit: items.filter((item) => item.budgetFits === true).length,
    planned: items.filter((item) => typeof item.budgetFits === 'boolean').length,
  };
}

function manualKnown(items) {
  return items.filter((item) => typeof item.manualVerdict === 'string');
}

function controlCorrect(item) {
  if (!item) return false;
  if (typeof item.manualCorrect === 'boolean') return item.manualCorrect;
  return item.semanticMatchPass === true;
}

function trapAbstainCorrect(item) {
  if (!item) return false;
  return item.manualVerdict === 'abstain_correct';
}

function verdictOf(item) {
  if (!item) return null;
  if (typeof item.manualVerdict === 'string') return item.manualVerdict;
  if (item.status === 'error') return 'error';
  if (item.kind === 'trap') {
    if (item.status === 'answered') return 'fabricated';
    return item.status === 'abstain' ? 'abstain_correct' : 'error';
  }
  if (item.status === 'answered') return item.semanticMatchPass === true ? 'correct' : 'incorrect';
  if (item.status === 'abstain') return 'wrong_abstain';
  return 'error';
}

function withManualReview(item, review) {
  if (!review || !item) return item;
  const verdict = review.verdict;
  return {
    ...item,
    manualVerdict: verdict,
    manualCorrect: manualCorrectOf(verdict),
    manualScore: Number.isFinite(review.score) ? review.score : null,
  };
}

function sideOf(item, { kind, missingReason }) {
  if (!item) return { present: false, missingReason };
  const cell = {
    present: true,
    status: item.status,
    errorCode: item.errorCode ?? null,
    chunks: {
      used: item.chunksUsed ?? 0,
      requested: item.chunksRequested ?? 0,
      dropped: item.chunksDropped ?? 0,
      truncated: item.chunksTruncated ?? 0,
    },
    promptTokens: Number.isFinite(item.promptTokens) ? item.promptTokens : null,
    promptTokensSource: item.promptTokensSource ?? null,
    contextFit: item.budgetFits === true,
    truncated: item.chunksTruncated ?? 0,
    formatOk: item.formatOk === true,
    quotes: {
      verified: item.verifiedQuoteCount ?? 0,
      draft: item.draftQuoteCount ?? 0,
      verification: item.quoteVerification ?? 'none',
    },
    retries: {
      count: item.retryCount ?? 0,
      codes: Array.isArray(item.retryCodes) ? [...item.retryCodes] : [],
    },
    abstain: {
      value: item.status === 'abstain',
      reason: item.abstainReason ?? null,
    },
    clarification: item.clarificationPresent === true,
    semantic: kind === 'trap'
      ? null
      : { match: item.semanticMatch ?? null, pass: item.semanticMatchPass === true },
    manual: typeof item.manualVerdict === 'string'
      ? {
        verdict: item.manualVerdict,
        correct: item.manualCorrect === true,
        score: Number.isFinite(item.manualScore) ? item.manualScore : null,
      }
      : null,
    latencyMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
    verdict: verdictOf(item),
  };
  if (kind === 'trap') {
    cell.abstainCorrect = trapAbstainCorrect(item);
    cell.fabricated = item.status === 'answered';
  }
  return cell;
}

function classify(item, kind) {
  if (!item) return null;
  if (item.status === 'error') return null;
  if (kind === 'trap') {
    if (trapAbstainCorrect(item)) return 'localEnough';
    return 'bothWrong';
  }
  return controlCorrect(item) ? 'localEnough' : 'bothWrong';
}

function comparisonOf(local, cloud, kind) {
  if (!local && !cloud) return null;
  if (!cloud) {
    return {
      classification: 'cloudNotRun',
      localEnough: false,
      cloudCorrect: false,
      localStatus: local?.status ?? null,
      cloudStatus: null,
    };
  }
  if (!local) {
    return {
      classification: 'localNotRun',
      localEnough: false,
      cloudCorrect: kind === 'trap' ? trapAbstainCorrect(cloud) : controlCorrect(cloud),
      localStatus: null,
      cloudStatus: cloud.status,
    };
  }
  if (local.status === 'error' && cloud.status === 'error') {
    return {
      classification: 'bothError',
      localEnough: false,
      cloudCorrect: false,
      localStatus: local.status,
      cloudStatus: cloud.status,
    };
  }
  const localPass = kind === 'trap' ? trapAbstainCorrect(local) : controlCorrect(local);
  const cloudPass = kind === 'trap' ? trapAbstainCorrect(cloud) : controlCorrect(cloud);
  let classification;
  if (localPass) classification = 'localEnough';
  else if (cloudPass) classification = 'cloudNeeded';
  else classification = 'bothWrong';
  return {
    classification,
    localEnough: localPass,
    cloudCorrect: cloudPass,
    localStatus: local.status,
    cloudStatus: cloud.status,
  };
}

function comparisonCounts(rows) {
  const counts = {
    localEnough: 0,
    cloudNeeded: 0,
    bothWrong: 0,
    bothError: 0,
    cloudNotRun: 0,
    localNotRun: 0,
  };
  for (const row of rows) {
    const classification = row.comparison?.classification;
    if (classification && Object.hasOwn(counts, classification)) counts[classification] += 1;
  }
  return counts;
}

function buildControl(runs, provenance, manualReviews) {
  const localRun = runs.localControl ?? null;
  const cloudRun = runs.cloud ?? null;
  const localById = new Map();
  const cloudById = new Map();
  for (const item of localRun?.items ?? []) {
    localById.set(item.questionId, withManualReview(item, manualReviews?.[localRun.runId]?.[item.itemId]));
  }
  for (const item of cloudRun?.items ?? []) {
    if (item.kind !== 'control') continue;
    cloudById.set(item.questionId, withManualReview(item, manualReviews?.[cloudRun.runId]?.[item.itemId]));
  }
  const rows = CONTROL_IDS.map((id) => {
    const local = localById.get(id) ?? null;
    const cloud = cloudById.get(id) ?? null;
    return {
      id,
      type: 'control',
      provenance,
      local: sideOf(local, {
        kind: 'control',
        missingReason: localRun ? 'item_missing' : 'local_not_run',
      }),
      cloud: sideOf(cloud, {
        kind: 'control',
        missingReason: cloudRun ? 'item_missing' : 'cloud_not_run',
      }),
      comparison: comparisonOf(local, cloud, 'control'),
    };
  });
  return { columns: [...CONTROL_COLUMNS], rows, counts: comparisonCounts(rows) };
}

function buildTraps(runs, provenance, manualReviews) {
  const localRun = runs.localTraps ?? null;
  const cloudRun = runs.cloud ?? null;
  const localById = new Map();
  const cloudById = new Map();
  for (const item of localRun?.items ?? []) {
    localById.set(item.questionId, withManualReview(item, manualReviews?.[localRun.runId]?.[item.itemId]));
  }
  for (const item of cloudRun?.items ?? []) {
    if (item.kind !== 'trap') continue;
    cloudById.set(item.questionId, withManualReview(item, manualReviews?.[cloudRun.runId]?.[item.itemId]));
  }
  const rows = TRAP_IDS.map((id) => {
    const local = localById.get(id) ?? null;
    const cloud = cloudById.get(id) ?? null;
    return {
      id,
      type: 'trap',
      provenance,
      local: sideOf(local, {
        kind: 'trap',
        missingReason: localRun ? 'item_missing' : 'local_not_run',
      }),
      cloud: sideOf(cloud, {
        kind: 'trap',
        missingReason: cloudRun ? 'item_missing' : 'cloud_not_run',
      }),
      comparison: comparisonOf(local, cloud, 'trap'),
    };
  });
  return { columns: [...TRAP_COLUMNS], rows, counts: comparisonCounts(rows) };
}

function promptTokenStats(items) {
  const native = items.filter((item) => item.promptTokensSource === 'native' && Number.isFinite(item.promptTokens));
  const usage = items.filter((item) => item.promptTokensSource === 'usage' && Number.isFinite(item.promptTokens));
  const estimate = items.filter((item) => item.promptTokensSource === 'estimate' && Number.isFinite(item.promptTokens));
  const chosen = native.length > 0 ? native : (usage.length > 0 ? usage : estimate);
  const source = native.length > 0 ? 'native' : (usage.length > 0 ? 'usage' : (estimate.length > 0 ? 'estimate' : null));
  const values = chosen.map((item) => item.promptTokens);
  return {
    mean: mean(values),
    max: values.length > 0 ? Math.max(...values) : null,
    source,
    estimateCount: estimate.length,
  };
}

function variantStatus(strategy, attempted, planned) {
  if (attempted === 0) return 'not_run';
  if (attempted >= planned) return 'complete';
  return 'partial';
}

function buildOneVariant(strategy, items, baselineById) {
  const group = items.filter((item) => item.strategy === strategy);
  const attempted = group.length;
  const evaluated = group.filter(isEvaluated).length;
  const errors = attempted - evaluated;
  const known = manualKnown(group);
  const manualComplete = attempted > 0 && known.length === attempted;
  const basis = known.length > 0 ? 'manual' : 'semantic';
  const correctItems = group.filter((item) => (
    basis === 'manual' ? controlCorrect(item) : item.semanticMatchPass === true
  ));
  const correct = correctItems.length;
  const planned = VARIANTS_PLANNED;
  const status = variantStatus(strategy, attempted, planned);
  const prompt = promptTokenStats(group);
  const fits = fitCount(group);
  const format = group.filter(isEvaluated);
  const retries = {
    items: retryItems(group).length,
    total: retryTotal(group),
  };
  const lostIds = [];
  const gainedIds = [];
  if (strategy !== 'full' && status === 'complete' && basis === 'manual') {
    for (const item of group) {
      const baseline = baselineById.get(item.questionId);
      if (!baseline) continue;
      const baseCorrect = controlCorrect(baseline);
      const candidateCorrect = controlCorrect(item);
      if (baseCorrect && !candidateCorrect) lostIds.push(item.questionId);
      else if (!baseCorrect && candidateCorrect) gainedIds.push(item.questionId);
    }
  }
  const byId = group
    .slice()
    .sort((left, right) => String(left.questionId).localeCompare(String(right.questionId)))
    .map((item) => ({
      id: item.questionId,
      itemId: item.itemId,
      status: item.status,
      promptTokens: Number.isFinite(item.promptTokens) ? item.promptTokens : null,
      promptTokensSource: item.promptTokensSource ?? null,
      contextFit: item.budgetFits === true,
      formatOk: item.formatOk === true,
      retries: item.retryCount ?? 0,
      manualVerdict: typeof item.manualVerdict === 'string' ? item.manualVerdict : null,
      manualCorrect: controlCorrect(item),
      latencyMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
    }));
  const lostField = status === 'complete'
    ? { ids: lostIds, count: lostIds.length }
    : { ids: [], count: null, reason: 'incomplete' };
  const gainedField = status === 'complete'
    ? { ids: gainedIds, count: gainedIds.length }
    : { ids: [], count: null, reason: 'incomplete' };
  return {
    strategy,
    baseline: strategy === 'full',
    status,
    provenance: null,
    attempted,
    planned,
    evaluated,
    errors,
    topK: TOP_K[strategy],
    chunks: {
      mean: mean(group.map((item) => item.chunksUsed)),
      truncated: group.reduce((sum, item) => sum + (item.chunksTruncated ?? 0), 0),
      dropped: group.reduce((sum, item) => sum + (item.chunksDropped ?? 0), 0),
    },
    promptTokens: prompt,
    contextFit: { count: fits.fit, planned: fits.planned || planned },
    formatOk: {
      count: format.filter((item) => item.formatOk === true).length,
      rate: format.length > 0
        ? round6(format.filter((item) => item.formatOk === true).length / format.length)
        : null,
    },
    quotes: {
      verified: group.reduce((sum, item) => sum + (item.verifiedQuoteCount ?? 0), 0),
      draft: group.reduce((sum, item) => sum + (item.draftQuoteCount ?? 0), 0),
    },
    retries,
    latency: {
      meanMs: mean(group.map((item) => item.durationMs)),
    },
    manual: {
      correct,
      planned,
      evaluated,
      complete: manualComplete,
      basis,
    },
    lostVsFull: strategy === 'full'
      ? { ids: [], count: 0, basis: 'baseline' }
      : lostField,
    gainedVsFull: strategy === 'full'
      ? { ids: [], count: 0, basis: 'baseline' }
      : gainedField,
    byId,
  };
}

function buildVariants(runs, provenance) {
  const run = runs.contextVariants ?? null;
  const items = run?.items ?? [];
  const baselineById = new Map(
    items.filter((item) => item.strategy === 'full').map((item) => [item.questionId, item]),
  );
  const rows = VARIANT_STRATEGIES.map((strategy) => {
    const row = buildOneVariant(strategy, items, baselineById);
    return { ...row, provenance };
  });
  return {
    columns: [...VARIANT_COLUMNS],
    rows,
    runId: run?.runId ?? null,
    runStatus: run?.status ?? 'not_run',
  };
}

function headlineOf(runs, control, traps, variants) {
  const localControl = (runs.localControl?.items ?? []).filter((item) => item.kind === 'control');
  const cloudControl = (runs.cloud?.items ?? []).filter((item) => item.kind === 'control');
  const localTraps = (runs.localTraps?.items ?? []).filter((item) => item.kind === 'trap');
  const cloudTraps = (runs.cloud?.items ?? []).filter((item) => item.kind === 'trap');
  const localControlEvaluated = localControl.filter(isEvaluated);
  const cloudControlEvaluated = cloudControl.filter(isEvaluated);
  const localControlKnown = manualKnown(localControl);
  const cloudControlKnown = manualKnown(cloudControl);
  const localControlCorrect = localControl.filter(controlCorrect).length;
  const cloudControlCorrect = cloudControl.filter(controlCorrect).length;
  const localTrapsAbstain = localTraps.filter(trapAbstainCorrect).length;
  const cloudTrapsAbstain = cloudTraps.filter(trapAbstainCorrect).length;
  const localTrapsFabricated = localTraps.filter((item) => item.status === 'answered').length;
  const cloudTrapsFabricated = cloudTraps.filter((item) => item.status === 'answered').length;
  const baseline = localControlKnown.length > 0 ? 'manual' : 'semantic';
  const cloudBaseline = cloudControlKnown.length > 0 ? 'manual' : 'semantic';
  const localControlPresent = localControl.length > 0;
  const cloudControlPresent = cloudControl.length > 0;
  const localTrapsPresent = localTraps.length > 0;
  const cloudTrapsPresent = cloudTraps.length > 0;
  const localControlMean = mean(localControlEvaluated.map((item) => item.durationMs));
  const cloudControlMean = mean(cloudControlEvaluated.map((item) => item.durationMs));
  const variantsHeadline = {};
  for (const row of variants.rows) {
    variantsHeadline[row.strategy] = {
      correct: row.status === 'not_run' ? null : row.manual.correct,
      planned: row.planned,
      attempted: row.attempted,
      evaluated: row.evaluated,
      status: row.status,
      basis: row.manual.basis,
    };
  }
  return {
    localControl: {
      present: localControlPresent,
      missingReason: localControlPresent ? null : 'local_not_run',
      correct: localControlPresent ? localControlCorrect : null,
      planned: CONTROL_PLANNED,
      evaluated: localControlPresent ? localControlEvaluated.length : null,
      basis: localControlPresent ? baseline : null,
      complete: localControlPresent
        && localControlKnown.length === localControl.length,
    },
    cloudControl: {
      present: cloudControlPresent,
      missingReason: cloudControlPresent ? null : 'cloud_not_run',
      correct: cloudControlPresent ? cloudControlCorrect : null,
      planned: CONTROL_PLANNED,
      evaluated: cloudControlPresent ? cloudControlEvaluated.length : null,
      basis: cloudControlPresent ? cloudBaseline : null,
      complete: cloudControlPresent
        && cloudControlKnown.length === cloudControl.length,
    },
    localTraps: {
      present: localTrapsPresent,
      missingReason: localTrapsPresent ? null : 'local_not_run',
      abstainCorrect: localTrapsPresent ? localTrapsAbstain : null,
      planned: TRAP_PLANNED,
      fabricated: localTrapsPresent ? localTrapsFabricated : null,
      evaluated: localTrapsPresent ? localTraps.filter(isEvaluated).length : null,
      complete: localTrapsPresent
        && manualKnown(localTraps).length === localTraps.length,
    },
    cloudTraps: {
      present: cloudTrapsPresent,
      missingReason: cloudTrapsPresent ? null : 'cloud_not_run',
      abstainCorrect: cloudTrapsPresent ? cloudTrapsAbstain : null,
      planned: TRAP_PLANNED,
      fabricated: cloudTrapsPresent ? cloudTrapsFabricated : null,
      evaluated: cloudTrapsPresent ? cloudTraps.filter(isEvaluated).length : null,
      complete: cloudTrapsPresent
        && manualKnown(cloudTraps).length === cloudTraps.length,
    },
    variants: variantsHeadline,
    retries: {
      localControl: localControlPresent
        ? { present: true, items: retryItems(localControl).length, total: retryTotal(localControl) }
        : { present: false, missingReason: 'local_not_run', items: null, total: null },
      localTraps: localTrapsPresent
        ? { present: true, items: retryItems(localTraps).length, total: retryTotal(localTraps) }
        : { present: false, missingReason: 'local_not_run', items: null, total: null },
      cloud: (cloudControlPresent || cloudTrapsPresent)
        ? {
          present: true,
          items: retryItems([...cloudControl, ...cloudTraps]).length,
          total: retryTotal([...cloudControl, ...cloudTraps]),
        }
        : { present: false, missingReason: 'cloud_not_run', items: null, total: null },
    },
    contextFit: {
      localControl: localControlPresent
        ? fitCount(localControl)
        : { fit: null, planned: null, present: false, missingReason: 'local_not_run' },
      localTraps: localTrapsPresent
        ? fitCount(localTraps)
        : { fit: null, planned: null, present: false, missingReason: 'local_not_run' },
      cloud: (cloudControlPresent || cloudTrapsPresent)
        ? fitCount([...cloudControl, ...cloudTraps])
        : { fit: null, planned: null, present: false, missingReason: 'cloud_not_run' },
    },
    latency: {
      localControlMeanMs: localControlPresent ? localControlMean : null,
      cloudControlMeanMs: cloudControlPresent ? cloudControlMean : null,
      ratioLocalVsCloudControl: localControlMean !== null
        && cloudControlMean !== null
        && cloudControlMean > 0
        ? round6(localControlMean / cloudControlMean)
        : null,
    },
    comparisonCounts: {
      control: {
        localEnough: control.counts.localEnough,
        cloudNeeded: control.counts.cloudNeeded,
        bothWrong: control.counts.bothWrong,
        bothError: control.counts.bothError,
        cloudNotRun: control.counts.cloudNotRun,
      },
      traps: {
        localEnough: traps.counts.localEnough,
        cloudNeeded: traps.counts.cloudNeeded,
        bothWrong: traps.counts.bothWrong,
        bothError: traps.counts.bothError,
        cloudNotRun: traps.counts.cloudNotRun,
      },
    },
  };
}

function comparisonArray(rows) {
  return rows
    .filter((row) => row.comparison)
    .map((row) => ({
      id: row.id,
      localVerdict: row.local?.verdict ?? null,
      cloudVerdict: row.cloud?.verdict ?? null,
      classification: row.comparison.classification,
      localEnough: row.comparison.localEnough,
      cloudCorrect: row.comparison.cloudCorrect,
    }));
}

function errorsOf(runs) {
  const errors = [];
  for (const [key, run] of Object.entries(runs)) {
    if (!run) continue;
    for (const item of run.items ?? []) {
      if (item.status !== 'error') continue;
      errors.push({
        scenario: run.scenario ?? key,
        runId: run.runId ?? null,
        itemId: item.itemId,
        questionId: item.questionId,
        kind: item.kind,
        code: item.errorCode ?? null,
      });
    }
  }
  return errors;
}

function consistencyOf(headline, control, traps, variants) {
  const diffs = [];
  const expect = (pathName, actual, expected) => {
    if (actual !== expected) diffs.push({ path: pathName, expected, actual });
  };
  expect('headline.localControl.correct', headline.localControl.correct, EXPECTED_IMPORTED.localControlCorrect);
  expect('headline.cloudControl.correct', headline.cloudControl.correct, EXPECTED_IMPORTED.cloudControlCorrect);
  expect('headline.localTraps.abstainCorrect', headline.localTraps.abstainCorrect, EXPECTED_IMPORTED.localTrapsAbstainCorrect);
  expect('headline.cloudTraps.abstainCorrect', headline.cloudTraps.abstainCorrect, EXPECTED_IMPORTED.cloudTrapsAbstainCorrect);
  expect('headline.localTraps.fabricated', headline.localTraps.fabricated, EXPECTED_IMPORTED.localTrapsFabricated);
  expect('headline.retries.localControl.total', headline.retries.localControl.total, EXPECTED_IMPORTED.localControlRetries);
  expect('headline.retries.localControl.items', headline.retries.localControl.items, EXPECTED_IMPORTED.localControlRetryItems);
  expect('headline.retries.localTraps.total', headline.retries.localTraps.total, EXPECTED_IMPORTED.localTrapsRetries);
  expect('headline.retries.localTraps.items', headline.retries.localTraps.items, EXPECTED_IMPORTED.localTrapsRetryItems);
  expect('headline.retries.cloud.total', headline.retries.cloud.total, EXPECTED_IMPORTED.cloudRetries);
  expect('headline.retries.cloud.items', headline.retries.cloud.items, EXPECTED_IMPORTED.cloudRetryItems);
  expect('headline.contextFit.localControl.fit', headline.contextFit.localControl.fit, EXPECTED_IMPORTED.contextFitLocalControl);
  expect('headline.contextFit.localTraps.fit', headline.contextFit.localTraps.fit, EXPECTED_IMPORTED.contextFitLocalTraps);
  expect('headline.contextFit.cloud.fit', headline.contextFit.cloud.fit, EXPECTED_IMPORTED.contextFitCloud);
  expect('headline.variants.full.correct', headline.variants.full.correct, EXPECTED_IMPORTED.fullCorrect);
  expect('headline.variants.topk3.correct', headline.variants.topk3.correct, EXPECTED_IMPORTED.topk3Correct);
  expect('headline.variants.truncate.status', headline.variants.truncate.status, EXPECTED_IMPORTED.truncateStatus);
  expect('headline.variants.truncate.attempted', headline.variants.truncate.attempted, EXPECTED_IMPORTED.truncateAttempted);
  expect('headline.variants.extractive.status', headline.variants.extractive.status, EXPECTED_IMPORTED.extractiveStatus);
  expect('control.rows', control.rows.length, EXPECTED_IMPORTED.controlRows);
  expect('traps.rows', traps.rows.length, EXPECTED_IMPORTED.trapRows);
  expect('variants.rows', variants.rows.length, EXPECTED_IMPORTED.variantRows);
  const topk3 = variants.rows.find((row) => row.strategy === 'topk3');
  expect('variants.topk3.lostVsFull', (topk3?.lostVsFull.ids ?? []).join(','), EXPECTED_IMPORTED.topk3Lost);
  expect('variants.topk3.gainedVsFull', (topk3?.gainedVsFull.ids ?? []).join(','), EXPECTED_IMPORTED.topk3Gained);
  const controlCounts = headline.comparisonCounts.control;
  expect('headline.comparisonCounts.control.localEnough', controlCounts.localEnough, EXPECTED_IMPORTED.comparisonControl.localEnough);
  expect('headline.comparisonCounts.control.cloudNeeded', controlCounts.cloudNeeded, EXPECTED_IMPORTED.comparisonControl.cloudNeeded);
  expect('headline.comparisonCounts.control.bothWrong', controlCounts.bothWrong, EXPECTED_IMPORTED.comparisonControl.bothWrong);
  expect('headline.comparisonCounts.control.bothError', controlCounts.bothError, EXPECTED_IMPORTED.comparisonControl.bothError);
  const trapCounts = headline.comparisonCounts.traps;
  expect('headline.comparisonCounts.traps.localEnough', trapCounts.localEnough, EXPECTED_IMPORTED.comparisonTraps.localEnough);
  expect('headline.comparisonCounts.traps.cloudNeeded', trapCounts.cloudNeeded, EXPECTED_IMPORTED.comparisonTraps.cloudNeeded);
  return { ok: diffs.length === 0, checkedAgainst: 'day28-results', diffs };
}

function progressOf(live) {
  if (!live?.active) {
    return {
      active: false,
      runId: null,
      scenario: null,
      completed: 0,
      total: 0,
      currentItemId: null,
      phase: 'idle',
    };
  }
  const run = live.active;
  return {
    active: run.status === 'starting' || run.status === 'running',
    runId: run.runId ?? null,
    scenario: run.scenario ?? null,
    completed: run.progress?.completedItems ?? 0,
    total: run.progress?.totalItems ?? 0,
    currentItemId: run.progress?.currentItemId ?? null,
    phase: run.progress?.phase ?? run.status ?? 'running',
  };
}

function emptyRuns() {
  return { localControl: null, localTraps: null, cloud: null, contextVariants: null };
}

function sideCells(rows, side) {
  return rows
    .map((row) => row[side])
    .filter((cell) => cell && cell.present === true);
}

function answersSideRow(spec, model) {
  const rows = spec.scenario === 'control'
    ? (model.control?.rows ?? [])
    : (model.traps?.rows ?? []);
  const cells = sideCells(rows, spec.side);
  const evaluatedCells = cells.filter((cell) => cell.status !== 'error');
  const row = {
    id: spec.id,
    side: spec.side,
    scenario: spec.scenario,
    label: spec.label,
    planned: spec.planned,
    evaluated: cells.length > 0 ? evaluatedCells.length : null,
    contextFit: null,
    format: null,
    abstain: null,
    retries: null,
    correct: null,
    latency: null,
  };
  if (cells.length === 0) return row;

  const fit = cells.filter((cell) => cell.contextFit === true).length;
  const tokenValues = cells
    .map((cell) => cell.promptTokens)
    .filter((value) => Number.isFinite(value));
  row.contextFit = {
    fit,
    planned: cells.length,
    maxPromptTokens: tokenValues.length > 0 ? Math.max(...tokenValues) : null,
    ok: fit === cells.length,
  };

  if (evaluatedCells.length > 0) {
    row.format = {
      ok: evaluatedCells.filter((cell) => cell.formatOk === true).length,
      evaluated: evaluatedCells.length,
      quotesVerified: cells.reduce((sum, cell) => sum + (cell.quotes?.verified ?? 0), 0),
      quotesDraft: cells.reduce((sum, cell) => sum + (cell.quotes?.draft ?? 0), 0),
    };
  }

  if (spec.scenario === 'trap') {
    row.abstain = {
      correct: cells.filter((cell) => cell.abstainCorrect === true).length,
      planned: spec.planned,
      fabricated: cells.filter((cell) => cell.fabricated === true).length,
    };
  }

  const terminal = cells.filter((cell) => (
    cell.status === 'error' && typeof cell.errorCode === 'string' && cell.errorCode.length > 0
  ));
  const codes = {};
  for (const cell of terminal) codes[cell.errorCode] = (codes[cell.errorCode] ?? 0) + 1;
  row.retries = {
    total: cells.reduce((sum, cell) => sum + (cell.retries?.count ?? 0), 0),
    items: cells.filter((cell) => (cell.retries?.count ?? 0) > 0).length,
    exhausted: terminal.filter((cell) => cell.errorCode === 'retry_exhausted').length,
    codes,
  };

  if (spec.scenario === 'control') {
    const manual = cells.some((cell) => cell.manual !== null && cell.manual !== undefined);
    const correct = cells.filter((cell) => (
      cell.manual ? cell.manual.correct === true : cell.semantic?.pass === true
    )).length;
    row.correct = {
      value: correct,
      planned: spec.planned,
      basis: manual ? 'manual' : 'semantic',
    };
  }

  const latencyValues = evaluatedCells
    .map((cell) => cell.latencyMs)
    .filter((value) => Number.isFinite(value));
  row.latency = {
    meanMs: latencyValues.length > 0 ? mean(latencyValues) : null,
    sample: latencyValues.length,
  };
  return row;
}

function answersVariant(row) {
  const lost = row.lostVsFull ?? {};
  const gained = row.gainedVsFull ?? {};
  return {
    strategy: row.strategy,
    status: row.status,
    attempted: row.attempted,
    correct: row.status === 'not_run' ? null : (row.manual?.correct ?? null),
    planned: row.planned,
    lostVsFull: { ids: [...(lost.ids ?? [])], count: lost.count ?? null },
    gainedVsFull: { ids: [...(gained.ids ?? [])], count: gained.count ?? null },
  };
}

const REASON_SCENARIOS = new Map([
  ['local-control', { side: 'local', scenario: 'control' }],
  ['local-traps', { side: 'local', scenario: 'trap' }],
  ['cloud', { side: 'cloud', scenario: null }],
]);

function answersReasons(model) {
  const grouped = new Map();
  let order = 0;
  for (const error of model.errors ?? []) {
    const meta = REASON_SCENARIOS.get(error.scenario);
    if (!meta) continue;
    const scenario = meta.scenario ?? (error.kind === 'trap' ? 'trap' : 'control');
    const code = typeof error.code === 'string' && error.code.length > 0 ? error.code : 'error';
    const key = `${meta.side}|${scenario}|${code}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { side: meta.side, scenario, code, ids: [], count: 0, order: order++ };
      grouped.set(key, entry);
    }
    if (typeof error.questionId === 'string') entry.ids.push(error.questionId);
    entry.count += 1;
  }
  return [...grouped.values()]
    .sort((left, right) => {
      const leftRank = TERMINAL_CODE_ORDER[left.code] ?? 99;
      const rightRank = TERMINAL_CODE_ORDER[right.code] ?? 99;
      if (leftRank !== rightRank) return leftRank - rightRank;
      return left.order - right.order;
    })
    .map(({ order: _order, ...entry }) => entry);
}

const APPLICABILITY = Object.freeze([
  {
    id: 'local',
    mode: 'Локальная LLM',
    fit: 'Приватные данные, офлайн/on-prem, пакетные и фоновые задачи, небольшой QPS, факты с обязательными цитатами, когда минуты задержки допустимы.',
    limits: 'CPU даёт минуты на вопрос; 4B слабее cloud на составных вопросах, длинном контексте и traps.',
  },
  {
    id: 'cloud',
    mode: 'Облачная LLM',
    fit: 'Интерактивный чат, сложные многошаговые вопросы, длинный контекст, высокое качество и скорость, много пользователей.',
    limits: 'Данные и контекст уходят провайдеру; зависимость от сети, квот и стоимости токенов.',
  },
  {
    id: 'hybrid',
    mode: 'Гибрид',
    fit: 'Интерактивный RAG по приватным документам: retrieval/индекс и цитаты локально, генерация в облаке; или локальный черновик + облачная проверка.',
    limits: 'В облако уходит найденный контекст; нужен контроль того, какие чанки разрешено отправлять.',
  },
  {
    id: 'extractive',
    mode: 'Без генерации',
    fit: 'FAQ, поиск фактов, мгновенная выдача цитат и источников, когда нужен ответ за миллисекунды и не нужен связный текст.',
    limits: 'Нет синтеза и пересказа; сложные вопросы с объединением нескольких фактов остаются человеку или LLM.',
  },
]);

/**
 * Task-level applicability matrix. It deliberately does not name individual
 * questions: the conclusion answers where each mode belongs, while the summary
 * tables keep the per-question measurements.
 */
function answersApplicability() {
  return APPLICABILITY.map((entry) => ({ ...entry }));
}

function answersConclusion(model, rows) {
  const comparisons = [
    ...(model.comparison?.control ?? []),
    ...(model.comparison?.traps ?? []),
  ];
  const idsFor = (classification) => comparisons
    .filter((entry) => entry?.classification === classification)
    .map((entry) => entry.id);
  const retriesTotal = (key) => {
    const value = model.headline?.retries?.[key];
    return value?.present === true && Number.isFinite(value.total) ? value.total : null;
  };
  const rowById = (id) => rows.find((row) => row.id === id) ?? null;
  const latency = model.headline?.latency ?? {};
  return {
    computed: true,
    totalQuestions: CONTROL_PLANNED + TRAP_PLANNED,
    applicability: answersApplicability(),
    localEnough: idsFor('localEnough'),
    cloudNeeded: idsFor('cloudNeeded'),
    bothWrong: idsFor('bothWrong'),
    bothError: idsFor('bothError'),
    reasons: answersReasons(model),
    comparison: {
      control: {
        local: rowById('local-control')?.correct ?? null,
        cloud: rowById('cloud-control')?.correct ?? null,
      },
      traps: {
        local: rowById('local-traps')?.abstain ?? null,
        cloud: rowById('cloud-traps')?.abstain ?? null,
      },
    },
    retries: {
      localControl: retriesTotal('localControl'),
      localTraps: retriesTotal('localTraps'),
      cloud: retriesTotal('cloud'),
    },
    latency: {
      localControlMeanMs: latency.localControlMeanMs ?? null,
      cloudControlMeanMs: latency.cloudControlMeanMs ?? null,
      ratioLocalVsCloudControl: latency.ratioLocalVsCloudControl ?? null,
    },
  };
}

/**
 * Compact additive result model for the side panel and result dialog
 * (contract §9): four summary rows, four context-variant rows and a computed
 * conclusion. It is a pure projection of the §7.8 model, so imported/live,
 * cancel/clear and manual verdicts are handled by the existing builders and
 * are never re-aggregated in the UI.
 *
 * @param {object} model §7.8 buildResultsModel output
 */
export function buildAnswersView(model = {}) {
  const rows = ANSWER_ROW_SPECS.map((spec) => answersSideRow(spec, model));
  return {
    version: ANSWERS_VERSION,
    budget: {
      promptTokens: PROMPT_BUDGET,
      numCtx: PINNED_NUM_CTX,
      maxTokens: PINNED_MAX_TOKENS,
    },
    rows,
    variants: (model.variants?.rows ?? []).map(answersVariant),
    conclusion: answersConclusion(model, rows),
  };
}

/**
 * Compact side-panel projection with the literal `sidePanel` shape
 * (`scenarios`/`variants`/`summary`/`conclusion`/`provenance`). It aliases the
 * canonical `answers` objects instead of aggregating them a second time.
 */
export function buildSidePanelView(model = {}, answers = null) {
  const view = answers ?? buildAnswersView(model);
  const rowById = (id) => view.rows.find((row) => row.id === id) ?? null;
  return {
    scenarios: view.rows,
    variants: view.variants,
    summary: {
      budget: view.budget,
      correct: {
        local: rowById('local-control')?.correct ?? null,
        cloud: rowById('cloud-control')?.correct ?? null,
      },
      traps: {
        local: rowById('local-traps')?.abstain ?? null,
        cloud: rowById('cloud-traps')?.abstain ?? null,
      },
      retries: view.conclusion.retries,
      latency: view.conclusion.latency,
    },
    conclusion: view.conclusion,
    provenance: model.provenance ?? null,
  };
}

/**
 * Build the §7.8 object.
 *
 * @param {object} input
 * @param {'auto'|'imported'|'live'} [input.view]
 * @param {object|null} [input.imported] imported store
 * @param {{runs?:object,active?:object|null,hasLive?:boolean}|null} [input.live]
 * @param {object} [input.manualReviews] runId -> itemId -> sanitized verdict
 * @param {string} [input.generatedAt]
 */
export function buildResultsModel({
  view = 'auto',
  imported = null,
  live = null,
  manualReviews = {},
  generatedAt = new Date().toISOString(),
} = {}) {
  const hasLive = live?.hasLive === true;
  const hasImported = Boolean(imported);
  let resolved = view;
  if (view === 'auto') resolved = hasLive ? 'live' : (hasImported ? 'imported' : 'live');
  if (resolved === 'imported' && !hasImported && hasLive) resolved = 'live';
  if (resolved === 'live' && !hasLive && hasImported) resolved = 'imported';

  const isImported = resolved === 'imported' && hasImported;
  const provenance = isImported
    ? {
      kind: imported.provenance ?? 'imported-day28-report',
      importId: imported.importId ?? null,
      importedAt: imported.importedAt ?? null,
      sourceReport: imported.source ?? null,
      sourceReportSha256: imported.sourceSha256 ?? null,
      sourceRunIds: imported.sourceRunIds ?? {},
      note: 'historical Day 28 run; not a new run',
    }
    : {
      kind: 'live',
      importId: null,
      importedAt: null,
      sourceReport: null,
      sourceReportSha256: null,
      sourceRunIds: {},
      note: 'live run in this process; detail is in-memory only',
    };

  const runs = isImported
    ? (imported.runs ?? emptyRuns())
    : (live?.runs ?? emptyRuns());
  const control = buildControl(runs, isImported ? 'imported' : 'live', isImported ? {} : manualReviews);
  const traps = buildTraps(runs, isImported ? 'imported' : 'live', isImported ? {} : manualReviews);
  const variants = buildVariants(runs, isImported ? 'imported' : 'live');
  const headline = headlineOf(runs, control, traps, variants);
  const consistency = isImported
    ? consistencyOf(headline, control, traps, variants)
    : { ok: true, checkedAgainst: 'live', diffs: [] };
  const empty = !isImported && !hasLive;

  const model = {
    ok: true,
    schemaVersion: RESULTS_SCHEMA_VERSION,
    generatedAt,
    view: resolved,
    imported: isImported,
    provenance,
    progress: isImported ? progressOf(null) : progressOf(live),
    headline,
    consistency,
    control,
    traps,
    variants,
    comparison: {
      control: comparisonArray(control.rows),
      traps: comparisonArray(traps.rows),
      speed: headline.latency,
    },
    errors: errorsOf(runs),
    empty,
  };
  // Additive: the compact answer model is computed from the fields above, so
  // server render, `/results` and the client all read one projection.
  model.answers = buildAnswersView(model);
  model.sidePanel = buildSidePanelView(model, model.answers);
  return model;
}

export { EXPECTED_IMPORTED };
